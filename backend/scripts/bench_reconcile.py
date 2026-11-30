"""Benchmark daily invoice reconciliation at production size (#37 RR-27, RR-31): time and peak Python memory of a
full sweep and of a daily (incremental) run. Every charge is already invoiced (the normal state), except
--uninvoiced charges for one dealership in last month: the worst case, where one invoice is built from all of them.

    DATABASE_URL=postgresql://... python scripts/bench_reconcile.py --rows 200000 --dealers 100 --months 24 --uninvoiced 5000

Uses a throwaway schema, dropped at the end. Never point it at a production database."""
import argparse
import asyncio
import os
import sys
import time
import tracemalloc
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("JWT_SECRET", "bench-only")
os.environ.setdefault("ADMIN_PASSWORD", "bench-only")
os.environ.setdefault("DB_NAME", "unused")


async def main(rows: int, dealers: int, months: int, uninvoiced: int) -> None:
    import server  # noqa: F401  (wires billing)
    from docstore import AsyncIOMotorClient
    from query_indexes import ensure_query_indexes
    from unique_indexes import ensure_unique_indexes
    from routes import billing

    client = AsyncIOMotorClient(os.environ["DATABASE_URL"])
    db = client[f"bench_{uuid.uuid4().hex[:8]}"]
    billing._db = db
    try:
        now = datetime(2027, 1, 10, tzinfo=timezone.utc)
        first = now - timedelta(days=31 * months)
        step = (now - first) / rows
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "supplement": 0, "line_items": [],
                                             "period_start": f"{first.year}-{first.month:02d}-01"})
        t = time.perf_counter()
        for i in range(0, rows, 5000):
            batch = range(i, min(i + 5000, rows))
            await db.submissions.insert_many([{"id": f"s{n}", "dealership_id": f"D{n % dealers}", "billing_charge_cents": 5000,
                                               "created_at": (first + step * n).isoformat()} for n in batch])
            # Every charge already invoiced: what reconciliation normally finds.
            await db.invoice_allocations.insert_many([{"id": f"submission:s{n}", "charge_key": f"submission:s{n}",
                                                       "invoice_id": "x"} for n in batch])
        last_month = datetime(now.year, now.month, 1, tzinfo=timezone.utc) - timedelta(days=10)
        for i in range(0, uninvoiced, 5000):
            await db.submissions.insert_many([{"id": f"u{n}", "dealership_id": "D0", "billing_charge_cents": 5000,
                                               "created_at": (last_month + timedelta(seconds=n)).isoformat()}
                                              for n in range(i, min(i + 5000, uninvoiced))])
        await db.dealerships.insert_one({"id": "D0", "name": "Bench"})
        await ensure_unique_indexes(db)
        await ensure_query_indexes(db)
        print(f"seeded {rows} charges ({uninvoiced} uninvoiced for one dealership), {dealers} dealerships, {months} months "
              f"in {time.perf_counter() - t:.1f}s")
        for label, full in (("full sweep", True), ("daily run", False)):
            tracemalloc.start()
            t = time.perf_counter()
            result = await billing.reconcile_uninvoiced_charges(now=now, full=full)
            took = time.perf_counter() - t
            peak = tracemalloc.get_traced_memory()[1]
            tracemalloc.stop()
            lines = sum(len(i.get("line_items") or []) for i in await db.dealer_invoices.find({"id": {"$ne": "first"}}).to_list(None))
            print(f"{label}: {took:.2f}s, peak {peak / 1e6:.1f} MB, generated {result['generated']} invoice(s) "
                  f"with {lines} lines so far, from {result['from']}")
    finally:
        pool = await client._pool.get()
        async with pool.acquire() as c:
            await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
        await client._pool.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--rows", type=int, default=200000)
    p.add_argument("--dealers", type=int, default=100)
    p.add_argument("--months", type=int, default=24)
    p.add_argument("--uninvoiced", type=int, default=0)
    a = p.parse_args()
    asyncio.run(main(a.rows, a.dealers, a.months, a.uninvoiced))
