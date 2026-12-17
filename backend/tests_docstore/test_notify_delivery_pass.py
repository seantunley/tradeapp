"""Exercise the registered delivery worker with synthetic notices and no provider calls."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from core import notify_outbox as outbox


def _batch(monkeypatch):
    table = MagicMock()
    rows = [{"id": key, "channel": channel, "to": key, "payload": {}, "lease_token": None}
            for key, channel in [("slow", "email"), ("next", "email"), ("accepted", "push"),
                                 ("lost", "push"), ("search", "search_push"), ("weekly", "weekly_push")]]
    table.find.return_value.sort.return_value.limit.return_value.to_list = AsyncMock(return_value=rows)
    table.update_one = AsyncMock(return_value=SimpleNamespace(modified_count=1))
    monkeypatch.setattr(outbox, "db", {outbox.COLL: table})
    monkeypatch.setattr(outbox, "_wake", asyncio.Event())
    return table


def test_pushes_progress_in_order_while_email_waits(monkeypatch):
    async def scenario():
        table = _batch(monkeypatch)
        started, release, finished = asyncio.Event(), asyncio.Event(), asyncio.Event()
        claims, recorded, sent = {}, {}, []

        async def update(match, changes):
            key = match["id"]
            if "$inc" in changes:
                assert match["status"] == "pending" and match["lease_token"] is None
                assert changes["$inc"] == {"attempts": 1}
                if key == "lost":
                    return SimpleNamespace(modified_count=0)
                claims[key] = changes["$set"]["lease_token"]
            else:
                assert match["lease_token"] == claims[key]
                recorded[key] = changes["$set"]
            return SimpleNamespace(modified_count=1)

        async def send(key, payload):
            assert outbox.attempt() == 1
            if key == "slow":
                outbox.may_have_sent()
                started.set()
                await release.wait()
                raise TimeoutError
            await started.wait()
            sent.append(key)
            if key == "accepted":
                # The email's uncertain delivery must not suppress this push retry.
                raise TimeoutError
            if key == "weekly":
                finished.set()
            return True

        table.update_one.side_effect = update
        monkeypatch.setattr(outbox, "SENDERS", dict.fromkeys(("email", "push", "search_push", "weekly_push"), send))
        task = asyncio.create_task(outbox.drain())
        try:
            await asyncio.wait_for(finished.wait(), 2)
            assert sent == ["accepted", "search", "weekly"]
            assert "next" not in claims and "slow" not in recorded
        finally:
            release.set()
            total = await task
        assert sent[-1] == "next" and total == 3 and len(recorded) == 5
        assert recorded["slow"]["status"] == "failed"
        assert "next_at" in recorded["accepted"] and "status" not in recorded["accepted"]
        table.find.assert_called_once()

    asyncio.run(scenario())


def test_failed_group_waits_for_other_claims_to_finish(monkeypatch):
    async def scenario():
        _batch(monkeypatch)
        started, failed = asyncio.Event(), asyncio.Event()
        completed = []

        async def deliver(row, lease):
            if row["channel"] == "push":
                await started.wait()
                failed.set()
                raise RuntimeError("storage unavailable")
            started.set()
            await failed.wait()
            await asyncio.sleep(0)
            completed.append(row["id"])
            return True

        monkeypatch.setattr(outbox, "_deliver", deliver)
        with pytest.raises(RuntimeError, match="storage unavailable"):
            await asyncio.wait_for(outbox.drain(), 2)
        assert completed == ["slow", "next"]

    asyncio.run(scenario())


def test_transaction_and_fallback_keep_serial_claims(monkeypatch):
    async def scenario():
        for transaction in (True, False):
            _batch(monkeypatch)
            if not transaction:
                monkeypatch.setattr(outbox, "_wake", None)
            token = outbox.docstore._TX_CONN.set(object() if transaction else None)
            active = False

            async def deliver(row, lease):
                nonlocal active
                assert not active
                active = True
                await asyncio.sleep(0)
                active = False
                return True

            monkeypatch.setattr(outbox, "_deliver", deliver)
            try:
                assert await outbox.drain() == 6
            finally:
                outbox.docstore._TX_CONN.reset(token)

    asyncio.run(scenario())
