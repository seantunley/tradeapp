"""Shared market dispatch. Only synthetic public searches and isolated, expiring test keys."""
import asyncio
import json
import os
import time
import uuid

import pytest

from core import scale_store
from services import live_listings as ll
from services import live_listings_net as net
from services import market_queue as queue

SITE = "autotrader"
CAR = ll.Criteria(2019, 2021, "Petrol", "Manual")


def _activate(monkeypatch):
    monkeypatch.setenv("MARKET_QUEUE_ENABLED", "1")
    monkeypatch.setattr(ll, "enabled", lambda: True)


def test_missing_store_never_falls_back_to_local_work_or_cached_data(monkeypatch):
    _activate(monkeypatch)
    monkeypatch.setattr(queue, "enabled", lambda: False)
    monkeypatch.setattr(ll, "_cache", {("autotrader", "toyota", "corolla", CAR): (1e30, {})})
    calls = []

    async def local(*args, **kwargs):
        calls.append(True)
        raise AssertionError("No local fetch")

    monkeypatch.setattr(ll, "_admitted", local)
    result = asyncio.run(ll.search(SITE, "Toyota", "Corolla", CAR, defer=True))
    assert result["status"] == "unavailable" and not calls
    assert asyncio.run(ll.search("carscoza", "Toyota", "Corolla", CAR, defer=True))["status"] == "link"


def test_queue_keeps_only_public_fields_and_canonical_criteria():
    data = {"listings": [{"year": 2020, "url": "https://www.autotrader.co.za/car-for-sale/toyota/corolla/1?private=q",
                          "seller": "private", "photo": "private", "note": "private", "extra": "private"}],
            "read": 1, "total_on_site": 1, "fetched_at": 1,
            "left_out": {"year": 0, "other_vehicle": 0, "duplicate": 0, "fuel_or_gearbox": 0, "extra": "private"}}
    result = queue._public(data, SITE)
    assert "private" not in json.dumps(result)
    assert result["listings"][0]["url"].endswith("/1")
    assert not queue._valid(SITE, "Toyota", "WVWZZZ1KZAW000001", CAR)
    assert not queue._valid("carscoza", "Toyota", "Corolla", CAR)
    assert queue._digest(SITE, "Toyota", "Corolla", CAR) == queue._digest(SITE, "TOYOTA", "COROLLA", CAR)
    assert queue._digest(SITE, "Toyota", "Corolla", CAR) != queue._digest(SITE, "Toyota", "Corolla", CAR._replace(fuel=None))


@pytest.mark.parametrize("site,host,path", [
    ("autotrader", "img.autotrader.co.za", "/example/Fit420x315"),
    ("webuycars", "photos.webuycars.co.za", "/feed/example.jpg"),
])
def test_shared_photos_are_optional_and_source_scoped(site, host, path):
    photo = f"https://{host}{path}"
    link = f"https://www.{site}.co.za/car-for-sale/1"
    other = "photos.webuycars.co.za" if site == SITE else "img.autotrader.co.za"
    rejected = [None, 123, link, f"https://{other}{path}", f"http://{host}{path}",
                f"https://user@{host}{path}", f"https://{host}:444{path}",
                f"https://offsite.invalid\\@{host}{path}", photo + "x" * 512]
    rows = [{"url": link}, {"url": link, "photo": photo + "?private=1#private"}]
    rows.extend({"url": link, "photo": value} for value in rejected)
    data = {"listings": rows, "read": len(rows), "total_on_site": len(rows), "fetched_at": 1,
            "left_out": {"year": 0, "other_vehicle": 0, "duplicate": 0, "fuel_or_gearbox": 0}}
    public = queue._public(data, site)
    assert [r.get("photo") for r in public["listings"]] == [None, photo] + [None] * len(rejected)
    assert queue._answer("D" + json.dumps(data), site) == ("ok", public)
    assert queue._public(public, site) == public


def test_photos_yield_to_result_limit_without_changing_the_observation(monkeypatch):
    original = {"listings": [{"price": 100000}], "features": [["trim", "key", {}]]}
    data = {**original, "listings": [{"price": 100000, "photo": "https://img.autotrader.co.za/1"}]}
    monkeypatch.setattr(queue, "MAX_RESULT", len(queue.encode_result(original)))
    assert json.loads(queue.encode_result(data)) == original
    assert "photo" in data["listings"][0]


def _redis(monkeypatch, scenario):
    url = os.environ.get("TEST_SCALE_REDIS_URL")
    if not url:
        pytest.skip("TEST_SCALE_REDIS_URL is not set")
    monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", url)
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-market-" + uuid.uuid4().hex)
    _activate(monkeypatch)
    monkeypatch.setenv("MARKET_LISTINGS_STORE", "0")

    async def run():
        try:
            assert scale_store.enabled()
            await scenario(scale_store.redis_client())
        finally:
            await scale_store.close()

    asyncio.run(run())


def test_redis_burst_dispatches_once_and_reuses_only_public_rows(monkeypatch):
    called = []
    photo = "https://img.autotrader.co.za/example/Fit420x315"

    async def provider(make, model, criteria):
        called.append((make, model, criteria))
        return [{"year": 2020, "variant": "Corolla 1.8", "price": 120000, "mileage_km": 80000,
                 "fuel": "Petrol", "transmission": "Manual", "seller": "private", "note": "private",
                 "photo": photo + "?private=1#private",
                 "url": "https://www.autotrader.co.za/car-for-sale/toyota/corolla/123"}], 1, True

    monkeypatch.setitem(ll._FETCH, SITE, provider)
    monkeypatch.setattr(net, "USER_SEARCHES", (1, 600))
    monkeypatch.setattr(net, "DEALERSHIP_SEARCHES", (1, 600))

    async def scenario(r):
        def search(model="Corolla", user="private-actor", **kw):
            return ll.search(SITE, "Toyota", model, CAR, user_id=user, dealership_id="private-group",
                             submission_id="private-car", derivative="private-trim", defer=True, **kw)

        assert (await search(poll=True))["status"] == "unavailable"
        results = []
        for _ in range(5):
            results.extend(await asyncio.gather(*(search() for _ in range(40))))
        assert {v["status"] for v in results} == {"pending"} and not called
        assert (await search("Yaris"))["reason"] == "busy"
        assert (await search("Yaris", "other"))["reason"] == "busy"
        digest = queue._digest(SITE, "Toyota", "Corolla", CAR)
        state = queue._key("state:" + digest)
        assert "private" not in await r.get(state)
        assert sum(await asyncio.gather(*(queue.process_one(SITE) for _ in range(4)))) == 1
        assert len(called) == 1 and "private" not in await r.get(state)
        assert 0 < await r.pttl(state) <= 1000 * ll.CACHE_TTL_S
        assert await r.zcard(queue._key("pending")) == 0
        compact = await search(poll=True, card=True, card_year=2020)
        full = await search(poll=True)
        assert compact["status"] == full["status"] == "ok"
        assert "figures" in compact and full["listings"][0]["price"] == 120000
        assert full["listings"][0]["photo"] == photo
        assert photo not in str(compact) and photo not in str(await search(poll=True, card=True))
        assert not await queue.process_one(SITE)

    _redis(monkeypatch, scenario)


def test_redis_different_searches_complete_with_two_site_slots(monkeypatch):
    """CI uses a short deterministic delay. Set TEST_MARKET_HOP_MS=500 to replay a slower site."""
    delay = int(os.environ.get("TEST_MARKET_HOP_MS", "5")) / 1000
    active = peak = 0
    completed = set()

    async def permitted():
        return True

    async def provider(make, model, criteria):
        nonlocal active, peak
        await queue.before_hop(SITE)
        active += 1
        peak = max(active, peak)
        await asyncio.sleep(delay)
        active -= 1
        completed.add(model)
        return [], 0, True

    monkeypatch.setattr(queue, "_permitted", permitted)
    monkeypatch.setitem(ll._FETCH, SITE, provider)

    async def scenario(r):
        async def read(i, poll=False):
            return await queue.dispatch(SITE, "Toyota", f"Model {i}", CAR, f"user-{i}", f"dealer-{i}",
                                        defer=True, poll=poll)

        start = time.monotonic()
        responses = await asyncio.gather(*(read(i) for i in range(200)))
        admitted = time.monotonic() - start
        assert responses == [("pending", None)] * 200
        assert await read(201) == ("busy", None)
        wake = queue._key("wake:" + SITE)
        assert await r.zcard(wake) == net.PER_SITE_CONCURRENCY
        assert 0 < await r.pttl(wake) <= queue.WAIT_MS
        tasks = [asyncio.create_task(queue._consume(SITE)) for _ in range(2)]
        try:
            async with asyncio.timeout(queue.WAIT_MS / 1000 + 1):
                while await r.zcard(queue._key("pending")):
                    await asyncio.sleep(0.05)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        results = await asyncio.gather(*(read(i, True) for i in range(200)))
        assert len(completed) == 200 and peak == 2
        assert all(state == "ok" for state, _ in results)
        assert await r.zcard(queue._key("hops")) == 200
        print(f"200 unique searches, peak {peak}, hop {delay}s, admitted {admitted:.3f}s, "
              f"all results {time.monotonic() - start:.3f}s")

    _redis(monkeypatch, scenario)


def test_redis_idle_consumer_wakes_without_popping_the_job(monkeypatch):
    from unittest.mock import AsyncMock

    provider = AsyncMock(return_value=([], 0, True))
    monkeypatch.setitem(ll._FETCH, SITE, provider)

    async def scenario(r):
        waiting = asyncio.Event()
        hints = scale_store.wake_client()
        assert hints is not r
        assert hints.connection_pool.connection_kwargs["socket_timeout"] == 25
        assert r.connection_pool.connection_kwargs["socket_timeout"] == 2
        pop = hints.bzpopmin

        async def block(keys, timeout):
            assert timeout == 20
            waiting.set()
            return await pop(keys, timeout=timeout)

        monkeypatch.setattr(hints, "bzpopmin", block)
        claims = AsyncMock(wraps=queue.process_one)
        monkeypatch.setattr(queue, "process_one", claims)
        task = asyncio.create_task(queue._consume(SITE))
        try:
            await asyncio.wait_for(waiting.wait(), 2)
            waiting.clear()
            assert claims.await_count == 1
            await queue.dispatch(SITE, "Toyota", "Corolla", CAR, "a", "b", defer=True)
            await asyncio.wait_for(waiting.wait(), 2)
            provider.assert_awaited_once()
            assert await r.zcard(queue._key("wake:" + SITE)) == 0
            assert await r.zcard(queue._key("ready:" + SITE)) == 0
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    _redis(monkeypatch, scenario)


def test_redis_lost_wake_and_unsupported_blocking_still_check_ready_queue(monkeypatch):
    from unittest.mock import AsyncMock

    from redis.exceptions import ResponseError

    async def scenario(r):
        # Model one lost wake and a server that disables the command.
        assert await queue.dispatch(SITE, "Toyota", "Corolla", CAR, "a", "b", defer=True) == ("pending", None)
        await r.delete(queue._key("wake:" + SITE))
        pop = AsyncMock(side_effect=[None, ResponseError("command unavailable")])
        monkeypatch.setattr(scale_store.wake_client(), "bzpopmin", pop)
        provider = AsyncMock(return_value=([], 0, True))
        monkeypatch.setitem(ll._FETCH, SITE, provider)
        process = queue.process_one
        checks = 0

        async def check(site):
            nonlocal checks
            checks += 1
            if checks == 1:
                return False  # a job arrived just after the initial empty read
            if checks == 5:
                raise asyncio.CancelledError
            return await process(site)

        monkeypatch.setattr(queue, "process_one", check)
        with pytest.raises(asyncio.CancelledError):
            await queue._consume(SITE)
        assert checks == 5 and pop.await_count == 2
        provider.assert_awaited_once()
        assert not await r.zcard(queue._key("pending"))

    _redis(monkeypatch, scenario)


def test_redis_partial_observation_does_not_mark_missing_adverts_gone(monkeypatch):
    from unittest.mock import AsyncMock, Mock

    from services import market_listings

    valid = {"year": 2020, "price": 120000, "url": "https://www.autotrader.co.za/car-for-sale/toyota/corolla/1"}
    bad = {"year": 2020, "url": "https://unapproved.invalid/private"}

    def observation(rows):
        return {"listings": rows, "read": len(rows), "total_on_site": len(rows), "fetched_at": time.time(),
                "left_out": {"year": 0, "other_vehicle": 0, "duplicate": 0, "fuel_or_gearbox": 0},
                "_complete": True}

    monkeypatch.setattr(ll, "_fetch", AsyncMock(side_effect=[
        observation([valid, bad]), observation([bad]), observation([]),
    ]))
    store = Mock()
    monkeypatch.setattr(market_listings, "store_soon", store)

    async def scenario(r):
        monkeypatch.setenv("MARKET_LISTINGS_STORE", "1")

        async def lookup(model):
            args = (SITE, "Toyota", model, CAR, "a", "b")
            assert await queue.dispatch(*args, defer=True) == ("pending", None)
            assert await queue.process_one(SITE)
            return await queue.dispatch(*args, defer=True, poll=True)

        status, mixed = await lookup("Corolla")
        assert status == "ok" and mixed["read"] == mixed["total_on_site"] == 2
        assert mixed["left_out"]["invalid_url"] == 1
        assert [row["url"] for row in mixed["listings"]] == [valid["url"]]
        assert "private" not in str(mixed)
        assert store.call_args.kwargs["complete"] is False
        assert store.call_args.args[4] == mixed["listings"]
        assert await lookup("Hilux") == ("unavailable", None)
        state = queue._key("state:" + queue._digest(SITE, "Toyota", "Hilux", CAR))
        assert await r.get(state) == "F" and 0 < await r.pttl(state) <= ll.FAILED_TTL_S * 1000
        store.assert_called_once()
        status, empty = await lookup("Yaris")
        assert status == "ok" and empty["listings"] == []
        assert store.call_count == 2 and store.call_args.kwargs["complete"] is True

    _redis(monkeypatch, scenario)


def test_redis_shared_limits_refusal_and_fenced_completion(monkeypatch):
    async def allowed():
        return True

    monkeypatch.setattr(queue, "_permitted", allowed)
    monkeypatch.setattr(net, "GLOBAL_PER_HOUR", 1)
    monkeypatch.setattr(net, "PER_SITE_CONCURRENCY", 1)

    async def scenario(r):
        for model in ("Corolla", "Yaris"):
            assert await queue.dispatch(SITE, "Toyota", model, CAR, "a", "b", defer=True) == ("pending", None)
        digest = queue._digest(SITE, "Toyota", "Corolla", CAR)
        state = "state:" + digest
        ready = "ready:" + SITE
        active = "active:" + SITE
        claim = await queue._eval(queue._CLAIM, [ready, active, state], digest, 1, queue.LEASE_MS, "lease1")
        assert claim and not await queue.process_one(SITE)
        _, _, _, _, owner, nonce = json.loads(claim)
        lease = net.market_lease.set((SITE, digest, "lease1"))
        try:
            await queue.before_hop(SITE)
            with pytest.raises(net.Busy):
                await queue.before_hop(SITE)
            await queue.pause(SITE, 30)
            await queue.pause(SITE, 1)
            assert await r.pttl(queue._key("pause:" + SITE)) > 1000
            assert (await queue.dispatch(SITE, "Toyota", "Hilux", CAR, "c", "d", defer=True))[0] == "unavailable"
            # Simulate expiry followed by a different owner. The first worker can never overwrite it.
            await r.set(queue._key(state), "Rlease2", px=30000)
            published = await queue._eval(queue._PUBLISH, [state, active, "pending", "owned:" + owner],
                                          "lease1", digest, nonce, "F", 1000)
            assert published == 0 and await r.get(queue._key(state)) == "Rlease2"
        finally:
            net.market_lease.reset(lease)

    _redis(monkeypatch, scenario)


def test_poll_rechecks_access_without_catalogue_or_history_work(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from fastapi import HTTPException
    from routes import live_listings as route

    _activate(monkeypatch)
    access = AsyncMock(side_effect=[True, False])
    dispatch = AsyncMock(return_value=("pending", None))
    drive, write = AsyncMock(), AsyncMock()
    find = AsyncMock(return_value={"mm_code": "synthetic"})
    monkeypatch.setattr(route, "db", SimpleNamespace(submissions=SimpleNamespace(find_one=find)))
    monkeypatch.setattr(route, "_can_access_submission", access)
    monkeypatch.setattr(route, "_catalogue_drive", drive)
    monkeypatch.setattr(route.market_listings, "remember_search", write)
    monkeypatch.setattr(route.market_listings, "storing", lambda: True)
    monkeypatch.setattr(queue, "dispatch", dispatch)
    monkeypatch.setattr(ll, "SHARED_WAIT_S", 0)  # one look; the waiting has its own tests below

    async def poll():
        return await route.get_live_listings(SITE, "Toyota", "Corolla", 2020, None, "", "", "", "",
                                             "vehicle", {"id": "user"}, poll=True)

    assert asyncio.run(poll())["status"] == "pending"
    with pytest.raises(HTTPException) as exc:
        asyncio.run(poll())
    assert exc.value.status_code == 403 and access.await_count == 2 and find.await_count == 2
    assert dispatch.await_count == 1 and dispatch.await_args.kwargs["poll"]
    drive.assert_not_awaited()
    write.assert_not_awaited()


def test_redis_worker_failure_is_terminal_and_never_requeued_by_a_poll(monkeypatch):
    from unittest.mock import AsyncMock

    failed = AsyncMock(side_effect=RuntimeError("private-error"))
    monkeypatch.setitem(ll._FETCH, SITE, failed)

    async def scenario(r):
        def request(poll):
            return ll.search(SITE, "Toyota", "Corolla", CAR, user_id="test", defer=True, poll=poll)

        assert (await request(False))["status"] == "pending"
        assert await queue.process_one(SITE)
        for poll in (True, False):
            result = await request(poll)
            assert result["status"] == "unavailable" and "private" not in str(result)
        state = queue._key("state:" + queue._digest(SITE, "Toyota", "Corolla", CAR))
        assert 0 < await r.pttl(state) <= ll.FAILED_TTL_S * 1000
        await r.delete(state)
        assert (await request(True))["status"] == "unavailable"
        assert not await queue.process_one(SITE)
        failed.assert_awaited_once()

    _redis(monkeypatch, scenario)


def test_worker_checks_the_database_switch_again_before_every_hop(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from core import db as database

    _activate(monkeypatch)
    read = AsyncMock(side_effect=[{}, {"engaged": {"live_listings": {}}}, RuntimeError("offline")])
    monkeypatch.setattr(database, "db", SimpleNamespace(operations_settings=SimpleNamespace(find_one=read)))
    spend = AsyncMock(return_value=1)
    monkeypatch.setattr(queue, "_eval", spend)

    async def scenario():
        with pytest.raises(net.Busy):
            await queue.before_hop(SITE)
        lease = net.market_lease.set((SITE, "digest", "lease"))
        try:
            await queue.before_hop(SITE)
            with pytest.raises(net.Busy):
                await queue.before_hop(SITE)
            with pytest.raises(RuntimeError):
                await queue.before_hop(SITE)
            spend.assert_awaited_once()
            assert read.await_count == 3
        finally:
            net.market_lease.reset(lease)

    asyncio.run(scenario())


def _answers(monkeypatch, replies):
    """A shared queue that gives these answers in turn, then the last one for good. Returns what it was asked."""
    _activate(monkeypatch)
    monkeypatch.delenv("MARKET_LOCAL_READS", raising=False)
    found = {"listings": [], "read": 0, "total_on_site": 0, "fetched_at": time.time(),
             "left_out": {"year": 0, "other_vehicle": 0, "duplicate": 0, "fuel_or_gearbox": 0}}
    asked = []

    async def dispatch(*args, poll=False, defer=False):
        asked.append(poll)
        state = replies[min(len(asked), len(replies)) - 1]
        return state, dict(found) if state == "ok" else None

    monkeypatch.setattr(queue, "dispatch", dispatch)
    return asked


def test_a_search_is_answered_as_soon_as_it_is_in(monkeypatch):
    """The app waits at least 1.25 s before it asks again, so "not yet" is for searches that really take long (#1565)."""
    asked = _answers(monkeypatch, ["pending", "pending", "pending", "ok"])
    start = time.monotonic()
    result = asyncio.run(ll.search(SITE, "Toyota", "Corolla", CAR, defer=True))
    assert result["status"] == "ok" and time.monotonic() - start < 1
    assert asked == [False, True, True, True]  # queued once; the waiting only looks
    assert ll._shared_waits == 0


@pytest.mark.parametrize("poll", [False, True])
def test_a_slow_search_still_says_not_yet(monkeypatch, poll):
    asked = _answers(monkeypatch, ["pending"])
    monkeypatch.setattr(ll, "SHARED_WAIT_S", 0.25)
    result = asyncio.run(ll.search(SITE, "Toyota", "Corolla", CAR, defer=True, poll=poll))
    assert result["status"] == "pending" and result["retry_after_ms"] == 1250
    assert 2 <= len(asked) <= 5 and all(asked[1:]) and ll._shared_waits == 0


def test_a_rush_of_searches_cannot_fill_the_server(monkeypatch):
    """Only half of the market requests may wait; the others hear "not yet" at once and leave their place free."""
    _answers(monkeypatch, ["pending"])
    monkeypatch.setenv("MAX_CONCURRENT_REQUESTS", "32")  # 8 market requests, so 4 may wait
    monkeypatch.setattr(ll, "SHARED_WAIT_S", 0.6)

    async def one():
        start = time.monotonic()
        assert (await ll.search(SITE, "Toyota", "Corolla", CAR, defer=True))["status"] == "pending"
        return time.monotonic() - start

    async def rush():
        return await asyncio.gather(*(one() for _ in range(20)))

    took = asyncio.run(rush())
    assert sum(t >= 0.5 for t in took) == 4 and sum(t < 0.4 for t in took) == 16
    assert ll._shared_waits == 0


def test_a_dealer_who_leaves_gives_the_place_back(monkeypatch):
    _answers(monkeypatch, ["pending"])

    async def leave():
        task = asyncio.create_task(ll.search(SITE, "Toyota", "Corolla", CAR, defer=True))
        await asyncio.sleep(0.05)
        assert ll._shared_waits == 1
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(leave())
    assert ll._shared_waits == 0


def test_a_failure_while_waiting_is_said_and_not_raised(monkeypatch):
    _activate(monkeypatch)
    monkeypatch.delenv("MARKET_LOCAL_READS", raising=False)

    async def dispatch(*args, poll=False, defer=False):
        if poll:
            raise ConnectionError("private address")
        return "pending", None

    monkeypatch.setattr(queue, "dispatch", dispatch)
    result = asyncio.run(ll.search(SITE, "Toyota", "Corolla", CAR, defer=True))
    assert result["status"] == "unavailable" and "private" not in json.dumps(result) and ll._shared_waits == 0


@pytest.mark.parametrize("pages,wanted", [(1, [1]), (2, [1, 2]), (9, [1, 2, 3])])
def test_autotraders_later_pages_are_read_together_and_kept_in_order(monkeypatch, pages, wanted):
    """No page more than before, each once, and never more than two requests at the site (#1565)."""
    import re

    asked, open_now, most = [], [0], [0]

    class Answer:
        status_code, headers = 200, {}

        def __init__(self, page):
            self.page = page

        async def __aenter__(self):
            open_now[0] += 1
            most[0] = max(most[0], open_now[0])
            await asyncio.sleep(0.05 / self.page)  # the later page answers first
            return self

        async def __aexit__(self, *_):
            open_now[0] -= 1

        async def aiter_bytes(self):
            yield str(self.page).encode()

    class Client:
        def stream(self, _method, url, **_kw):
            page = int((re.search(r"pagenumber=(\d+)", url) or [0, 1])[1])
            asked.append(page)
            return Answer(page)

    monkeypatch.delenv("MARKET_QUEUE_ENABLED", raising=False)
    monkeypatch.setattr(net, "client", Client)
    monkeypatch.setattr(ll, "parse_autotrader", lambda html, exact: ([f"{html}-{n}" for n in range(25)], 25 * pages, pages))
    rows, total, exact = asyncio.run(ll._autotrader("Toyota", "Corolla", CAR))
    assert sorted(asked) == wanted and asked[0] == 1
    assert rows == [f"{page}-{n}" for page in wanted for n in range(25)]
    assert total == 25 * pages and exact and most[0] == min(2, max(1, len(wanted) - 1))


def test_the_cars_co_za_check_is_one_request_that_never_stops_the_worker(monkeypatch, capsys):
    """Temporary (#1607), with market_queue._check_carscoza."""
    import httpx
    asked, allowed = [], True

    def site(request):
        asked.append(str(request.url))
        if status is None:
            raise httpx.ConnectError("down")
        return httpx.Response(status, text="<html>no results here</html>")

    async def permitted():
        return allowed

    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(site)) as http:
            monkeypatch.setattr(queue.net, "client", lambda: http)
            await queue._check_carscoza()

    monkeypatch.setattr(queue, "_permitted", permitted)
    for status, said in ((403, "status 403, 0 adverts"), (200, "no answer (SiteUnavailable)"), (None, "no answer (ConnectError)")):
        asyncio.run(check())
        assert said in capsys.readouterr().out
    assert len(asked) == 3 and all(u.startswith("https://www.cars.co.za/usedcars/?") for u in asked)
    allowed = False  # live listings paused: nothing is sent
    asyncio.run(check())
    assert len(asked) == 3
