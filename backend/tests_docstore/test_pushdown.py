"""Query push-down never changes results: every filter returns exactly what full-scan Mongo matching returns,
with ranges, limits and counts now done in SQL. Data deliberately mixes types, arrays and missing fields."""
import asyncio
import itertools
import os
import uuid

import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

DOCS = [
    {"id": "a", "at": "2026-10-01T10:00:00+00:00", "n": 5, "tags": ["x", "y"], "deal": {"done": True, "price": 100}},
    {"id": "b", "at": "2026-10-31T23:30:00+00:00", "n": 5.5, "tags": "x", "deal": {"done": False}},
    {"id": "c", "at": "2026-11-15T08:00:00+00:00", "n": "7", "deal": {"price": 300}},
    {"id": "d", "at": ["2026-11-01T00:00:00+00:00", "2025-01-01"], "n": [1, 9], "deal": [{"price": 50}, {"price": 500}]},
    {"id": "e", "n": None, "tags": []},
    {"id": "f", "at": "Z-not-a-date", "n": True, "deal": None},
    {"id": "g", "at": "2026-11-30T21:59:59+00:00", "n": -3, "deal": {"done": True, "price": 0}},
    {"id": "h", "at": "2026-12-01", "n": 10**15, "tags": ["y"]},
    {"id": "i", "at": "ä-unicode", "n": 2},
]

FILTERS = [
    {"at": {"$gte": "2026-11-01"}},
    {"at": {"$gte": "2026-10-31T22:00:00+00:00", "$lt": "2026-11-30T22:00:00+00:00"}},
    {"at": {"$lt": "2026"}},
    {"at": {"$gt": "Z"}},
    {"n": {"$gt": 4}},
    {"n": {"$gte": 5, "$lte": 9}},
    {"n": {"$lt": 0}},
    {"n": {"$gt": "6"}},
    {"deal.price": {"$gte": 100}},
    {"deal.price": {"$lt": 60}},
    {"deal.done": True},
    {"tags": "x"},
    {"tags": {"$in": ["y", "z"]}},
    {"$or": [{"n": {"$gt": 9}}, {"tags": "x"}]},
    {"$and": [{"at": {"$gte": "2026-10"}}, {"n": {"$ne": 5}}]},
    {"id": {"$in": ["a", "c", "zz"]}},
    {"missing": {"$exists": False}, "n": {"$gte": 2}},
    {},
]


def test_pushdown_matches_full_scan(monkeypatch):
    from docstore import AsyncIOMotorClient, _match

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        coll = db.things
        try:
            # Enough filler that the batched limit path needs several batches.
            await coll.insert_many([{"id": f"z{i}", "n": i % 3, "at": "2000-01-01"} for i in range(450)])
            await coll.insert_many([dict(d) for d in DOCS])
            everything = await coll.find({}, {"_id": 0}).to_list(None)
            problems = []
            for flt in FILTERS:
                expected = [d["id"] for d in everything if _match(d, flt)]
                got = [d["id"] for d in await coll.find(flt, {"_id": 0}).to_list(None)]
                if got != expected:
                    problems.append(("find", flt, got, expected))
                for skip, limit in itertools.product((0, 3), (1, 2, 5)):
                    got = [d["id"] for d in await coll.find(flt, {"_id": 0}).skip(skip).limit(limit).to_list(None)]
                    if got != expected[skip: skip + limit]:
                        problems.append(("limit", flt, skip, limit, got))
                one = await coll.find_one(flt, {"_id": 0})
                if (one or {}).get("id") != (expected[0] if expected else None):
                    problems.append(("find_one", flt, one))
                if await coll.count_documents(flt) != len(expected):
                    problems.append(("count", flt, len(expected)))
            return problems
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    assert asyncio.run(go()) == []
