"""Query push-down never changes results: every filter returns exactly what full-scan Mongo matching returns,
with ranges, limits and counts now done in SQL. Data deliberately mixes types, arrays and missing fields."""
import asyncio
import docstore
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
    {"id": "j", "s": "a\x00b"}, {"id": "k", "s": "a"}, {"id": "l", "s": "ab"},  # jsonb drops NUL: must not sort in SQL
]


FILTERS = [
    {"at": {"$gte": "2026-11-01"}},
    {"at": {"$gte": "2026-10-31T22:00:00+00:00", "$lt": "2026-11-30T22:00:00+00:00"}},
    {"at": {"$lt": "2026"}},
    {"at": {"$not": {"$type": "string"}}},  # missing, null, array (#37 RR-36)
    {"s": {"$not": {"$type": "string"}}},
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
    {"s": {"$lt": "ab"}},                       # "a\x00b" matches, but its jsonb copy reads "ab": SQL must let it through
    {"s": {"$gte": "a", "$lte": "ab"}, "id": {"$ne": "k"}},
    {"$or": [{"at": {"$lt": "2026-10-15"}}, {"s": {"$gt": "a"}}]},
    {},
]

SORTS = [[("n", 1)], [("n", -1)], [("at", -1)], [("at", 1), ("n", -1)], [("deal.price", -1)], [("missing", 1)],
         [("s", 1)], [("s", -1)]]
SORT_FILTERS = FILTERS + [
    {"at": "2000-01-01"},                                                 # 450 rows, many ties: insertion order
    {"id": {"$in": ["b", "c", "e", "g", "h", "i", "z1", "z2"]}},          # numbers, strings, null and missing
    {"id": {"$in": ["j", "k", "l"]}},
    {"id": {"$in": ["k", "l", "e", "a", "z3"]}},                          # strings and missing only: one-key fast path
]


@pytest.mark.parametrize("with_indexes", [False, True])
def test_pushdown_matches_full_scan(monkeypatch, with_indexes):
    from docstore import AsyncIOMotorClient, _match, _sorted
    used = {"sql": 0, "python": 0}
    real = docstore.Collection._sorted_matches

    async def spy(self, *a):
        out = await real(self, *a)
        used["sql" if out is not None else "python"] += 1
        return out
    monkeypatch.setattr(docstore.Collection, "_sorted_matches", spy)

    async def go():
        # With indexes, sequential scans are switched off so the planner takes the index paths even on a tiny table.
        client = AsyncIOMotorClient(URL + ("&" if "?" in URL else "?") + "enable_seqscan=off" if with_indexes else URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        coll = db.things
        try:
            # Enough filler that the batched limit path needs several batches.
            await coll.insert_many([{"id": f"z{i}", "n": i % 3, "at": "2000-01-01"} for i in range(450)])
            await coll.insert_many([dict(d) for d in DOCS])
            if with_indexes:  # same results whichever plan Postgres picks
                import query_indexes
                monkeypatch.setattr(query_indexes, "QUERY_INDEXES", {"things": ["at", "s", "n"]})
                assert len(await query_indexes.ensure_query_indexes(db)) == 11
                assert await query_indexes.ensure_query_indexes(db) == []  # idempotent: nothing rebuilt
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
            for flt, spec in itertools.product(SORT_FILTERS, SORTS):
                expected = [d["id"] for d in _sorted([d for d in everything if _match(d, flt)], spec)]
                for skip, limit in ((0, 1), (0, 5), (3, 4), (0, 300)):
                    got = [d["id"] for d in await coll.find(flt, {"_id": 0}).sort(spec).skip(skip).limit(limit).to_list(None)]
                    if got != expected[skip: skip + limit]:
                        problems.append(("sort", flt, spec, skip, limit, got, expected[skip: skip + limit]))
            return problems, used
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    problems, used = asyncio.run(go())
    assert problems == []
    assert used["sql"] > 50 and used["python"] > 10   # both paths exercised, not just the fallback


def test_large_string_membership_preserves_scalar_array_and_raw_semantics():
    from docstore.query import _Where, _eq_match
    from docstore.values import _values
    wanted = [f"missing-{i}" for i in range(1000)] + ["abc", "123", "true", "é", "ab", "abc"]
    docs = [
        {"id": "scalar", "tag": "abc"}, {"id": "array", "tag": ["abc", 123]},
        {"id": "nested", "tag": [["abc"]]}, {"id": "number", "tag": 123},
        {"id": "string-number", "tag": "123"}, {"id": "bool", "tag": True},
        {"id": "unicode", "tag": "é"}, {"id": "nul", "tag": "a\x00b"},
        {"id": "plain", "tag": "ab"}, {"id": "null", "tag": None},
        {"id": "missing"}, {"id": "object", "tag": {"abc": 1}},
        {"id": "unmatched", "tag": ["no"]},
    ]
    async def go():
        client = docstore.AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await db.things.insert_many(docs)
            for ids in (wanted, wanted + ["a\x00b"], wanted + [123, None]):
                expected = [d["id"] for d in docs if any(_eq_match(_values(d, ["tag"]), a) for a in ids)]
                flt = {"tag": {"$in": ids}}
                got = await db.things.find(flt, {"_id": 0, "id": 1}).to_list(None)
                assert [d["id"] for d in got] == expected
                assert await db.things.count_documents(flt) == len(expected)
                got = await db.things.find(flt, {"_id": 0, "id": 1}).sort("id", 1).limit(3).to_list(None)
                assert [d["id"] for d in got] == sorted(expected)[:3]
            w = _Where()
            assert "ANY" in w.filter({"tag": {"$in": wanted}})
            assert len(w.args) == 1
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()
    asyncio.run(go())
