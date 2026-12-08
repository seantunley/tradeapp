"""Give the cars written before #556 their `list_until` (when a car leaves My submissions), in small batches. Start-up
does the same in the background; this is for running it by hand. Safe to re-run and to stop at any point: only cars
without one are touched, and until a car has one My submissions judges it by its dates.

    PYTHONPATH=backend python backend/scripts/backfill_list_until.py
"""
import asyncio
import sys


async def main() -> int:
    from core.deals import backfill_list_until
    print(f"[backfill] list_until set on {await backfill_list_until()} cars")
    return 0


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    sys.exit(asyncio.run(governance.run_script("backfill-list-until", main)))
