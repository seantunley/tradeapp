"""Offline capacity checks. No provider traffic, credentials or database required."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock


def test_market_burst_shares_public_work_and_sheds_unique_misses(monkeypatch):
    from collections import OrderedDict
    from services import live_listings as market

    reads = []
    active = peak = 0

    async def fetch(source, make, model, criteria, submission_id):
        nonlocal active, peak
        reads.append(model)
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        return {"listings": [], "total_on_site": 0, "fetched_at": "fixture"}

    for field in ("_waiters", "_failed", "_inflight"):
        monkeypatch.setattr(market, field, {})
    monkeypatch.setattr(market, "_cache", OrderedDict())
    monkeypatch.setattr(market.net, "_budgets", {})
    monkeypatch.setenv("MAX_CONCURRENT_REQUESTS", "200")
    monkeypatch.setattr(market, "enabled", lambda: True)
    monkeypatch.setattr(market, "_fetch", fetch)

    async def burst(unique, count=200):
        return await asyncio.gather(*(market.search(
            "autotrader", "Example", f"Car {index}" if unique else "Shared", market.Criteria(2020, 2020),
            user_id=f"dealer-{index}", card=True, card_year=2020) for index in range(count)))

    async def scenario():
        assert market.MAX_SEARCHES_IN_FLIGHT + market.MAX_SEARCHES_WAITING == 200
        limit = market.local_wait_limit()
        assert limit == 200 // 4
        same = await burst(False)
        assert sum(item["status"] == "ok" for item in same) == limit
        assert sum(item.get("reason") == "busy" for item in same) == 200 - limit
        assert all(item["cached"] for item in await burst(False))
        assert reads == ["Shared"]
        monkeypatch.setenv("MAX_CONCURRENT_REQUESTS", "80")
        limit = market.local_wait_limit()
        assert limit == 80 // 4
        results = await burst(True, limit + 1)
        assert peak == market.MAX_SEARCHES_IN_FLIGHT
        assert sum(item["status"] == "ok" for item in results) == limit
        assert sum(item.get("reason") == "busy" for item in results) == 1
        assert len(reads) == limit + 1
        assert not market._waiters and not market._inflight and not market._pending_by_user
        assert not market.net._reserved

    asyncio.run(scenario())


def test_market_queue_timeout_and_cancellation_do_not_spend_a_search(monkeypatch):
    from collections import OrderedDict
    from services import live_listings as market

    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()
        charged = []

        async def fetch(source, make, model, criteria, submission_id):
            started.set()
            await release.wait()
            return {"listings": [], "total_on_site": 0, "fetched_at": "fixture"}

        for field in ("_waiters", "_failed", "_inflight"):
            monkeypatch.setattr(market, field, {})
        monkeypatch.setattr(market, "_cache", OrderedDict())
        monkeypatch.setattr(market.net, "charge_search", lambda user, dealer: charged.append(user))
        monkeypatch.setattr(market, "enabled", lambda: True)
        monkeypatch.setattr(market, "_fetch", fetch)
        monkeypatch.setattr(market, "MAX_SEARCHES_IN_FLIGHT", 1)
        monkeypatch.setattr(market, "QUEUE_WAIT_S", 0.02)
        monkeypatch.setattr(market, "CARD_WAIT_S", 0.02)

        def ask(name):
            return market.search("autotrader", "Make", name, market.Criteria(2020, 2020),
                                 user_id=name, card=True, card_year=2020)

        first = asyncio.create_task(ask("one"))
        await asyncio.wait_for(started.wait(), 1)
        assert (await ask("two"))["reason"] == "busy"
        monkeypatch.setattr(market, "MAX_PENDING_PER_USER", 1)
        restricted = await market.search("autotrader", "Make", "other", market.Criteria(2020, 2020),
                                         user_id="one", card=True, card_year=2020)
        assert restricted["reason"] == "busy" and len(market._inflight) == 1
        abandoned = asyncio.create_task(ask("three"))
        await asyncio.sleep(0)
        abandoned.cancel()
        await asyncio.gather(abandoned, return_exceptions=True)
        assert abandoned.cancelled()
        release.set()
        assert (await first)["status"] == "ok"
        assert charged == ["one"]
        assert (await ask("three"))["status"] == "ok"
        assert charged == ["one", "three"]
        assert not market._inflight and not market._waiters
        assert not market.net._reserved

    asyncio.run(scenario())


def test_committed_notices_wake_one_worker_and_recheck_full_batches(monkeypatch):
    from core import notify_outbox as outbox

    async def scenario():
        wake = asyncio.Event()
        monkeypatch.setattr(outbox, "_wake", wake)
        monkeypatch.setattr(outbox, "_BACKGROUND", set())
        for _ in range(200):
            outbox.kick()
        assert wake.is_set() and not outbox._BACKGROUND
        wake.clear()
        table = MagicMock()
        cursor = table.find.return_value.sort.return_value
        cursor.limit.return_value.to_list = AsyncMock(side_effect=[[{"id": str(i)} for i in range(20)], []])
        table.update_one = AsyncMock(return_value=SimpleNamespace(modified_count=1))
        monkeypatch.setattr(outbox, "db", {outbox.COLL: table})
        monkeypatch.setattr(outbox, "_deliver", AsyncMock(return_value=True))
        assert await outbox.drain(limit=20) == 20
        cursor.limit.assert_called_once_with(20)
        assert wake.is_set()
        wake.clear()
        assert await outbox.drain(limit=20) == 0
        assert not wake.is_set()

    asyncio.run(scenario())
