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


def test_look_ups_use_the_fields_own_index_and_read_a_wide_row_once():
    """A containment test unpacks the whole document (photos included) on every row it is tried on, and PostgreSQL plans
    as if it were free. On 1,000 cars a page of 40 ids took 1.5 s that way, and 0.03 s as one text test (#1459)."""
    from docstore import AsyncIOMotorClient
    db = AsyncIOMotorClient(URL)["shapes"]

    def sql(coll, flt, w=None):
        w = w or coll._where()
        return coll._filter_sql(w, flt), w

    one, w = sql(db.users, {"id": "u1"})
    assert "@>" not in one and one.count("= ANY(") == 1 and w.args == [["u1"]] and w.exact and not w.odd
    assert "@>" in sql(db.users, {"id": 5})[0]                      # the index holds text only
    assert "@>" in sql(db.users, {"role": "dealer"})[0]             # no index of its own
    for n in (2, 10, 40):                                            # every list of car ids is one test
        cars, w = sql(db.submissions, {"id": {"$in": [f"s{i}" for i in range(n)]}})
        assert "@>" not in cars and len(w.args) == 1
    # A statement that reads several tables shares one builder: each table's own indexes count, never another's.
    w = db.users._where()
    assert "@>" not in sql(db.users, {"id": "u1"}, w)[0]
    assert "@>" in sql(db.session_families, {"id": "f1"}, w)[0]
    assert "@>" in w.filter({"id": "u1"})
