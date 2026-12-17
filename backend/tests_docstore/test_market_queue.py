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

    async def provider(make, model, criteria):
        called.append((make, model, criteria))
        return [{"year": 2020, "variant": "Corolla 1.8", "price": 120000, "mileage_km": 80000,
                 "fuel": "Petrol", "transmission": "Manual", "seller": "private", "note": "private",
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
