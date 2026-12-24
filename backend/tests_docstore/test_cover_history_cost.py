"""Replay a deep Home page on synthetic Postgres data and measure the actual queries (#856)."""
from contextlib import asynccontextmanager
import json
import statistics
import time

import docstore
from query_indexes import ensure_query_indexes
from test_api_core import auth, pytestmark, run  # noqa: F401


def _work(plan):
    """Table tuples visited, including rejected ones. Count only the fixture's two tables."""
    name = plan.get("Relation Name")
    if name in ("submissions", "cover_offers"):
        yield (name, plan["Node Type"], plan["Actual Loops"] * (plan["Actual Rows"]
               + plan.get("Rows Removed by Filter", 0) + plan.get("Rows Removed by Index Recheck", 0)))
    for child in plan.get("Plans", ()):
        yield from _work(child)


def test_history_page_cost(monkeypatch):
    from routes import cover

    async def scenario(api, tokens, db):
        pool = await db.cover_offers._conn_pool()
        cars, offers = db.submissions, db.cover_offers
        async with pool.acquire() as conn:
            for table, fields in (
                    (cars, "'id', 'car-' || i, 'make_name', 'Example', 'model_name', 'Fixture', 'dealership_id', 'DB', "
                           "'mileage', i * 8, 'details', repeat(md5(i::text), 40)"),
                    (offers, "'id', 'offer-' || i, 'agent_user_id', CASE WHEN i <= 2000 THEN 'ua' ELSE 'ub' END, "
                             "'submission_id', 'car-' || i, 'price_zar', 120000 + i, 'notes', repeat(md5(i::text), 10)")):
                await conn.execute(
                    f"INSERT INTO {table._tbl} (_id, raw, doc) SELECT 's:sample-' || i, item::text, item FROM "
                    f"(SELECT i, jsonb_build_object('_id', 'sample-' || i, {fields}, "
                    "'created_at', to_char(timestamp '2026-12-01' + i * interval '1 minute', 'YYYY-MM-DD HH24:MI:SS')) item "
                    "FROM generate_series(1, 6000) i) fixture")
                await table.create_index("id", name="uniq_id", unique=True, partialFilterExpression={"id": {"$type": "string"}})
        built = await ensure_query_indexes(db, only={"cover_offers", "submissions"})
        assert {"cover_offers__agent_history", "cover_offers__agent_legacy"} <= set(built)
        pooled, statements = docstore._pooled, []

        class Trace:
            def __init__(self, conn):
                self.conn = conn

            def __getattr__(self, name):
                return getattr(self.conn, name)

            async def fetch(self, sql, *args):
                rows = await self.conn.fetch(sql, *args)
                statements.append((sql, args, len(rows)))
                return rows

            async def fetchval(self, sql, *args):
                value = await self.conn.fetchval(sql, *args)
                statements.append((sql, args, int(value is not None)))
                return value

        @asynccontextmanager
        async def traced(pool):
            async with pooled(pool) as conn:
                yield Trace(conn)

        monkeypatch.setattr(docstore, "_pooled", traced)
        times = []
        for _ in range(4):
            statements.clear()
            start = time.perf_counter()
            data = await cover.list_my_placed_covers(all=True, activity=True, page=4, limit=200,
                                                     current={"id": "ua", "dealership_id": "DA", "role": "dealer"})
            times.append(1000 * (time.perf_counter() - start))
            assert data["has_more"] and len(data["submissions"]) == 200
            assert [r["id"] for r in data["submissions"]] == [f"car-{i}" for i in range(1200, 1000, -1)]
        work, milliseconds, received = [], 0, 0
        async with pool.acquire() as conn:
            for sql, args, count in statements:
                if cars._tbl not in sql and offers._tbl not in sql:
                    continue
                plan = json.loads(await conn.fetchval("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql, *args))[0]
                work += list(_work(plan["Plan"]))
                milliseconds += plan["Execution Time"]
                received += count
        assert {w[0] for w in work} == {"cover_offers", "submissions"}
        assert received <= 402  # 200 covers plus the next-page sentinel, each with its car, in one statement (#1444)
        # Run this test with pytest -s for the measurements. CI checks bounds independent of runner load.
        print(f"History fixture #856: median {statistics.median(times[1:]):.2f} ms, "
              f"database {milliseconds:.2f} ms, returned {received} SQL rows, plan {work}")

    run(monkeypatch, scenario)


BASE = {"agent_user_id": "ua", "created_at": "2026-12-10", "price_zar": 12, "notes": "private"}


async def ambiguous(db):
    """An older store's cars and covers. Of these covers only `c` and `b` are ua's, on a car their ID names."""
    await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
    await db.submissions.insert_many([
        {"id": ["other"], "make_name": "unrelated"},
        {"id": ["sub-b", "array-only"], "make_name": "array is never the car"},
        {"id": "duplicate", "make_name": "first"},
        {"id": "duplicate", "make_name": "second"},
        {"id": "unrelated", "make_name": "a\x00b"},
        {"id": "raw", "make_name": "A\x00B", "dealer_id": "ub", "dealership_id": "DB"},
    ])
    await db.cover_offers.insert_many([
        {**BASE, "id": "z", "submission_id": "sub-b", "agent_user_id": ["ua", "ub"]},
        {**BASE, "id": "y", "submission_id": "sub-b", "agent_user_id": "ub", "created_at": ["later"]},
        {**BASE, "id": "g", "submission_id": "missing"},
        {**BASE, "id": "f", "submission_id": "duplicate"},
        {**BASE, "id": "e", "submission_id": "array-only"},
        {**BASE, "id": "d", "submission_id": ["sub-b"]},
        {**BASE, "id": "c", "submission_id": "sub-b"},
        {**BASE, "id": "b", "submission_id": "raw"},
    ])


def test_history_rejects_ambiguous_car_keys_and_preserves_the_agent_and_page_boundaries(monkeypatch):
    async def scenario(api, tokens, db):
        await ambiguous(db)
        headers = auth(tokens["a"])

        async def page(n):
            response = await api.get(f"/api/cover/mine?all=1&activity=1&limit=2&page={n}", headers=headers)
            response.raise_for_status()
            return response.json()

        for index in (0, 1):
            empty = await page(index)
            assert empty["has_more"] and empty["submissions"] == []
        last = await page(2)
        assert not last["has_more"]
        cards = last["submissions"]
        assert [(c["id"], c["my_cover"]["id"]) for c in cards] == [("sub-b", "c"), ("raw", "b")]
        assert cards[0]["make_name"] == "VW" and cards[1]["make_name"] == "A\x00B"
        assert all("notes" not in c["my_cover"] and "dealer_id" not in c for c in cards)

        # Exercise legacy ordering in this scope. NUL removal alone must not confer membership or shift the page.
        await db.cover_offers.insert_many([
            {**BASE, "id": "zz", "agent_user_id": "u\x00a", "submission_id": "sub-b"},
            {**BASE, "id": "a", "submission_id": "sub-b", "created_at": 1},
        ])
        before_last = await page(2)
        assert before_last["has_more"] and before_last["submissions"] == cards
        assert [c["my_cover"]["id"] for c in (await page(3))["submissions"]] == ["a"]

    run(monkeypatch, scenario)
