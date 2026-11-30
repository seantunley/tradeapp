"""Capacity benchmark: typical TradeAPP queries on a production-sized submissions table (PR #3 review, R3-5).

    DATABASE_URL=postgresql://...local... python scripts/bench_queries.py [rows]      # default 100000
    WITH_INDEXES=1   build the query indexes (query_indexes.py) before timing
    PLANS=6          also print the first 6 lines of each statement's EXPLAIN ANALYZE

Seeds a throwaway schema, times each query (median of 7), and drops the schema. Local databases only."""
import asyncio
import os
import random
import statistics
import sys
import time
import uuid
from urllib.parse import urlparse

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from docstore import AsyncIOMotorClient  # noqa: E402
import asyncpg  # noqa: E402

SEEN = []
for _m in ("fetch", "fetchval"):
    _orig = getattr(asyncpg.connection.Connection, _m)

    def _wrap(self, sql, *a, _o=_orig, **k):
        SEEN.append((sql, a))
        return _o(self, sql, *a, **k)
    setattr(asyncpg.connection.Connection, _m, _wrap)

URL = os.environ.get("DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:5433/postgres")
if urlparse(URL).hostname not in ("127.0.0.1", "localhost", "::1"):
    sys.exit("Refusing: the benchmark writes 100k rows; point DATABASE_URL at a local database.")
N = int(sys.argv[1]) if len(sys.argv) > 1 else 100_000


async def main():
    client = AsyncIOMotorClient(URL)
    db = client[f"bench_{uuid.uuid4().hex[:8]}"]
    c = db.submissions
    rnd = random.Random(7)
    try:
        t0 = time.perf_counter()
        batch = []
        for i in range(N):
            month = 1 + i % 12
            batch.append({"id": f"s{i}", "reference": f"TA-{i:06d}", "dealership_id": f"D{i % 200}", "dealer_id": f"u{i % 900}",
                          "status": rnd.choice(["pending", "priced", "declined"]),
                          "created_at": f"2026-{month:02d}-{1 + i % 28:02d}T{i % 24:02d}:{i % 60:02d}:00.{i % 1000000:06d}+00:00",
                          "priced_at": f"2026-{month:02d}-{1 + (i * 7) % 28:02d}T10:00:00+00:00" if i % 3 else None,
                          "billing_charge_cents": 5000 if i % 10 else 0, "price": (i * 7919) % 500000,
                          "make_name": "VW", "model_name": "Polo", "notes": "x" * 300})
            if len(batch) == 5000:
                await c.insert_many(batch)
                batch = []
        if batch:
            await c.insert_many(batch)
        print(f"seeded {N} rows in {time.perf_counter() - t0:.0f}s")
        pool = await client._pool.get()
        async with pool.acquire() as conn:
            await conn.execute(f"VACUUM ANALYZE {c._tbl}")
        if os.environ.get("WITH_INDEXES"):
            from query_indexes import ensure_query_indexes
            t1 = time.perf_counter()
            print("query indexes:", await ensure_query_indexes(db, only={"submissions"}), f"({time.perf_counter() - t1:.1f}s)")

        queries = {
            "admin: newest 50 submissions": lambda: c.find({}, {"_id": 0}).sort("created_at", -1).limit(50).to_list(None),
            "dealer: newest 50 of own": lambda: c.find({"dealership_id": "D7"}, {"_id": 0}).sort("created_at", -1).limit(50).to_list(None),
            "month report: priced in March (count)": lambda: c.count_documents(
                {"priced_at": {"$gte": "2026-03-01", "$lt": "2026-04-01"}}),
            "billing: one dealership's charges in a month": lambda: c.find(
                {"dealership_id": "D7", "billing_charge_cents": {"$gt": 0},
                 "created_at": {"$gte": "2026-03-01", "$lt": "2026-04-01"}}, {"_id": 0}).to_list(None),
            "lookup by reference": lambda: c.find_one({"reference": "TA-054321"}),
            "pending queue oldest 50": lambda: c.find({"status": "pending"}, {"_id": 0}).sort("created_at", 1).limit(50).to_list(None),
        }
        for name, q in queries.items():
            await q()
            times = []
            for _ in range(7):
                s = time.perf_counter()
                await q()
                times.append((time.perf_counter() - s) * 1000)
            print(f"{statistics.median(times):8.1f} ms  {name}")
            if os.environ.get("PLANS"):
                SEEN.clear()
                await q()
                async with pool.acquire() as conn:
                    for sql, a in [x for x in SEEN if not x[0].startswith("EXPLAIN")]:
                        if "VACUUM" in sql or "information_schema" in sql:
                            continue
                        plan = await conn.fetch("EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) " + sql, *a)
                        print("      " + "\n      ".join(r[0] for r in plan[:int(os.environ["PLANS"])]))
    finally:
        pool = await client._pool.get()
        async with pool.acquire() as conn:
            await conn.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
        await client._pool.close()


asyncio.run(main())
