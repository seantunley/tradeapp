"""Work out `list_until` (when a car leaves My submissions) for the cars whose value is unknown: written before #556,
left behind by another writer, or from another rule or setting. Small batches; start-up
does the same in the background; this is for running it by hand. Safe to re-run and to stop at any point: only those cars
are touched, and until a car's value is known My submissions judges it by its dates.

    PYTHONPATH=backend python backend/scripts/backfill_list_until.py
"""
import asyncio
import sys


async def main() -> int:
    import governance
    from core.db import db
    from core.deals import backfill_list_until
    governance.use_database(db)  # its named events (governance.record) are stored here too
    print(f"[backfill] list_until set on {await backfill_list_until()} cars")
    return 0


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    sys.exit(asyncio.run(governance.run_script("backfill-list-until", main)))
