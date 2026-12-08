"""One-time backfill: mirror `market_values.*` into the legacy
`tu_values_*` fields on every submission that already has a successful
`market_values.status == "ok"` payload but whose `tu_values_trade` was
never stamped.

Why
---
Prior to Feb 2026 two separate endpoints wrote TU values into two
separate storage shapes on the submission doc:

    GET  /api/submissions/{id}   -> _ensure_market_values()
                                 -> sub.market_values.*
    POST /api/kredo/tu-values    -> sub.tu_values_*
                                   (hard-requires VIN + plate)

The web-desktop Vehicle Detail reads from `sub.tu_values_*`; the native
app reads from `sub.market_values`. Submissions that never had a plate
(e.g. TA-000040) therefore had a populated `market_values` but a null
`tu_values_trade`, and the web card rendered blank. The
`_run_market_values_fetch` helper now mirrors both shapes on every
successful fetch; this script backfills the historical records.

Idempotency
-----------
The query filter excludes any submission that already has a non-null
`tu_values_trade`, so a second run is a no-op.

Usage
-----
    python3 /app/backend/scripts/backfill_tu_values.py --dry-run
    python3 /app/backend/scripts/backfill_tu_values.py
    python3 /app/backend/scripts/backfill_tu_values.py --reference TA-000040
"""

import sys as _sys, pathlib as _pl
_sys.path.insert(0, str(_pl.Path(__file__).resolve().parents[1]))  # backend/ for docstore
import argparse
import asyncio
import os
import sys

# Allow importing the shared db handle without booting the FastAPI app.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

# Lazily grab the motor client — standalone to avoid the server.py
# import side-effects (which would open an unneeded Kredo client,
# scheduler, etc.) when we only need Mongo.
from docstore import AsyncIOMotorClient  # Postgres  # noqa: E402

DATABASE_URL = os.environ["DATABASE_URL"]
DB_NAME = os.environ["DB_NAME"]


# The 5 field pairs we're mirroring. Each entry is
# (destination_tu_field, source_market_values_field).
FIELD_MAP = [
    ("tu_values_trade", "trade_price_zar"),
    ("tu_values_retail", "retail_price_zar"),
    ("tu_values_mm_code", "mm_code"),
    ("tu_values_list_price", "new_list_price_zar"),
    ("tu_values_fetched_at", "fetched_at"),
]


def _build_query(reference: str | None) -> dict:
    """The matching filter. On idempotent runs this returns zero docs."""
    q: dict = {
        "market_values.status": "ok",
        "$or": [
            {"tu_values_trade": None},
            {"tu_values_trade": {"$exists": False}},
        ],
    }
    if reference:
        q["reference"] = reference
    return q


def _compute_set(sub: dict) -> dict:
    """Build the $set payload for a single sub — only includes fields
    whose source value is non-null, so we never overwrite a legit cached
    tu_values_* value with a null."""
    mv = sub.get("market_values") or {}
    out: dict = {}
    for tu_field, mv_field in FIELD_MAP:
        v = mv.get(mv_field)
        if v is not None and v != "":
            out[tu_field] = v
    return out


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true",
                        help="List what would be updated without writing.")
    parser.add_argument("--reference", type=str, default=None,
                        help="Backfill only this submission reference "
                             "(e.g. TA-000040) for targeted testing.")
    args = parser.parse_args()

    client = AsyncIOMotorClient(DATABASE_URL)
    db = client[DB_NAME]
    import governance  # late: the script sets its path and environment first
    governance.use_database(db)  # its named events (governance.record) are stored here too

    query = _build_query(args.reference)
    print(f"[backfill] mode={'DRY-RUN' if args.dry_run else 'WRITE'}  "
          f"reference={args.reference or '(all)'}")
    print(f"[backfill] query = {query}")

    projection = {
        "_id": 0, "id": 1, "reference": 1, "market_values": 1,
        "tu_values_trade": 1, "tu_values_retail": 1,
        "tu_values_mm_code": 1, "tu_values_list_price": 1,
        "tu_values_fetched_at": 1,
    }

    matched = 0
    updated = 0
    skipped_no_data = 0
    errors = 0
    async for sub in db.submissions.find(query, projection):
        matched += 1
        update_set = _compute_set(sub)
        if not update_set:
            skipped_no_data += 1
            print(f"  [skip ] {sub.get('reference','?'):>12s}  "
                  f"({sub.get('id','?')[:8]})  — market_values.ok but no "
                  f"non-null mirror values")
            continue

        preview_fields = ", ".join(
            f"{k}={v!r}"[:60] for k, v in update_set.items()
        )
        print(f"  [{'dry  ' if args.dry_run else 'write'}] "
              f"{sub.get('reference','?'):>12s}  ({sub.get('id','?')[:8]})  "
              f"-> {preview_fields}")

        if args.dry_run:
            continue

        try:
            r = await db.submissions.update_one(
                {"id": sub["id"]},
                {"$set": update_set},
            )
            if r.modified_count == 1:
                updated += 1
            else:
                errors += 1
                print(f"    !! update_one returned modified_count="
                      f"{r.modified_count}")
        except Exception as e:
            errors += 1
            print(f"    !! update failed: {e!r}")

    print()
    print(f"[backfill] matched         = {matched}")
    print(f"[backfill] updated         = {updated}"
          f"{'  (dry-run — no writes)' if args.dry_run else ''}")
    print(f"[backfill] skipped_no_data = {skipped_no_data}")
    print(f"[backfill] errors          = {errors}")
    return 1 if errors else 0


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    sys.exit(asyncio.run(governance.run_script("backfill-tu-values", main)))