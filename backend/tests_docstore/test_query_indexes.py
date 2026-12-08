"""Query indexes: built once, skipped when present, rebuilt when an interrupted build left one invalid."""
import asyncio
import docstore
import os
import uuid

import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_build_skip_and_rebuild_invalid(monkeypatch):
    import query_indexes
    from docstore import AsyncIOMotorClient
    monkeypatch.setattr(query_indexes, "QUERY_INDEXES", {"things": ["at"]})

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        pool = await client._pool.get()
        try:
            await db.things.insert_one({"id": "a", "at": "2026-11-30"})
            first = await query_indexes.ensure_query_indexes(db)
            second = await query_indexes.ensure_query_indexes(db)
            async with pool.acquire() as c:  # what a crashed CREATE INDEX CONCURRENTLY leaves behind
                await c.execute("UPDATE pg_index SET indisvalid = false WHERE indexrelid = $1::regclass",
                                f'"{db._schema}"."things__s_at"')
            third = await query_indexes.ensure_query_indexes(db)
            async with pool.acquire() as c:
                valid = await c.fetchval("SELECT indisvalid FROM pg_index WHERE indexrelid = $1::regclass",
                                         f'"{db._schema}"."things__s_at"')
            return first, second, third, valid
        finally:
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    first, second, third, valid = asyncio.run(go())
    assert sorted(first) == ["things__nul", "things__o_at", "things__s_at", "things__st_at", "things__st_nul"]
    assert second == []
    assert third == ["things__s_at"] and valid is True
