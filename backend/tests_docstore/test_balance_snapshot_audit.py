"""The bounded usage cache is disposable. The rest of billing_state remains audited (#1255)."""
import asyncio
import os
import time
import uuid

import pytest

import docstore
import governance
from billing import balances

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="requires PostgreSQL")


def test_estimate_saves_do_not_copy_usage_into_the_trail(monkeypatch):
    async def scenario():
        client = docstore.AsyncIOMotorClient(URL)
        db = client["t_" + uuid.uuid4().hex[:12]]
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        # Tests that switch billing on add billing_state to this set for the whole process (billing.install).
        monkeypatch.setattr(governance, "NOT_AUDITED", governance.NOT_AUDITED - {balances.sync.STATE})
        monkeypatch.setattr(balances, "db", db)
        monkeypatch.setattr(balances, "_cache", {})
        state = db[balances.sync.STATE]
        try:
            for amount in (100, 200):
                balances._cache["k"] = (time.monotonic(), {"usage": {"amount_cents": amount}})
                await balances._save({"payer": "k"})
                row = await state.find_one({"id": balances.SNAPSHOT})
                assert row["entries"]["k"][1]["usage"]["amount_cents"] == amount
                assert await db.audit_events.count_documents({}) == 0

            # Keep any non-cache change on this row, and all changes on other billing rows.
            await state.update_one({"id": balances.SNAPSHOT}, {"$set": {"entries": {}, "version": 2}})
            await state.insert_one({"id": "counters", "entries": 4})
            await state.update_one({"id": "counters"}, {"$inc": {"entries": 1}})
            events = await db.audit_events.find({"collection": "billing_state"}).to_list(None)
            assert len(events) == 3
            assert events[0]["changed_fields"] == ["version"]
            assert events[1]["document"]["entries"] == 4
            assert events[2]["changes"]["entries"] == [4, 5]
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                await conn.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    asyncio.run(scenario())
