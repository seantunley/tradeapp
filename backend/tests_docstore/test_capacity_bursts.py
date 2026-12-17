"""Offline capacity checks. No provider traffic, credentials or database required."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock


def test_market_burst_shares_public_work_and_sheds_unique_misses(monkeypatch):
    from collections import OrderedDict
    from services import live_listings as market

    reads = []

    async def fetch(source, make, model, criteria, submission_id):
        reads.append(model)
        await asyncio.sleep(0)
        return {"listings": [], "fetched_at": "fixture"}

    for field in ("_waiters", "_failed", "_inflight"):
        monkeypatch.setattr(market, field, {})
    monkeypatch.setattr(market, "_cache", OrderedDict())
    monkeypatch.setattr(market.net, "_budgets", {})
    monkeypatch.setattr(market, "enabled", lambda: True)
    monkeypatch.setattr(market, "_fetch", fetch)

    async def burst(unique):
        return await asyncio.gather(*(market.search(
            "autotrader", "Example", f"Car {index}" if unique else "Shared", market.Criteria(2020, 2020),
            user_id=f"dealer-{index}", card=True, card_year=2020) for index in range(200)))

    async def scenario():
        assert all(item["status"] == "ok" for item in await burst(False))
        assert all(item["cached"] for item in await burst(False))
        assert reads == ["Shared"]
        results = await burst(True)
        limit = market.MAX_SEARCHES_IN_FLIGHT
        assert sum(item["status"] == "ok" for item in results) == limit
        assert sum(item.get("reason") == "busy" for item in results) == 200 - limit
        assert len(reads) == limit + 1
        assert not market._waiters and not market._inflight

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
