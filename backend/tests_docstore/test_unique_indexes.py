"""The database enforces the uniqueness the code assumes, and new references skip numbers already in use."""
from conftest import use_test_db
import asyncio
import docstore
import os
import uuid

import pytest
from pymongo.errors import DuplicateKeyError

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_unique_ids_emails_and_references(monkeypatch):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    from docstore import AsyncIOMotorClient
    from unique_indexes import ensure_unique_indexes

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        try:
            assert await ensure_unique_indexes(db) == []
            await db.users.insert_one({"id": "u1", "email": "a@x.co"})
            with pytest.raises(DuplicateKeyError):
                await db.users.insert_one({"id": "u2", "email": "a@x.co"})
            with pytest.raises(DuplicateKeyError):
                await db.users.insert_one({"id": "u1", "email": "b@x.co"})
            await db.users.insert_many([{"email": "legacy1@x.co"}, {"email": "legacy2@x.co"}])  # no id: allowed
            # A reference set by hand ahead of the counter is skipped, not reused.
            await db.submissions.insert_one({"id": "s1", "reference": "TA-000001"})
            return await server.next_reference_number()
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    assert asyncio.run(go()) == "TA-000002"


def test_duplicates_are_reported_so_startup_refuses(monkeypatch):
    from docstore import AsyncIOMotorClient
    from unique_indexes import ensure_unique_indexes

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await db.cover_offers.insert_many([{"id": "c1", "submission_id": "s", "agent_user_id": "a"},
                                               {"id": "c2", "submission_id": "s", "agent_user_id": "a"}])
            return await ensure_unique_indexes(db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    assert asyncio.run(go()) == ["cover_offers.uniq_cover_per_agent"]   # server.seed_data refuses to start on this