"""The bounded usage cache and the jobs' locks are disposable. The rest of billing_state remains audited, with billing
switched on as it is in service (#1255, #1498 review)."""
import asyncio
import os
import time
import uuid

import pytest
from fastapi import FastAPI

import docstore
import governance
from billing import balances, dunning, install

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="requires PostgreSQL")


def test_estimate_saves_do_not_copy_usage_into_the_trail(monkeypatch):
    for key, value in {"BILLING_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "test-api-key"}.items():
        monkeypatch.setenv(key, value)
    before = set(governance.NOT_AUDITED)
    assert install(FastAPI(), set()) is True
    assert governance.NOT_AUDITED == before  # switching billing on changes nothing for the rest of the process

    async def scenario():
        client = docstore.AsyncIOMotorClient(URL)
        db = client["t_" + uuid.uuid4().hex[:12]]
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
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
            # The jobs' locks are renewed at every step: taken, renewed and released without an entry.
            monkeypatch.setattr(dunning, "db", db)
            monkeypatch.setattr(balances.sync, "db", db)
            for take in (balances.sync._lease, balances.sync._lease, dunning._lease, dunning._lease):
                assert await take()
            await balances.sync._release()
            assert await state.count_documents({"id": {"$in": ["lease", "dunning-lease"]}}) == 2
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
