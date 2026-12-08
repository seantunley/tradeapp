"""#148, the way back from scripts/r2_drop_postgres_copies.py: every car photo and stored PDF that is only in R2 copied
into Postgres again, each one checked against its SHA-256 before it is written and read back after.

    cd backend && PYTHONPATH=. python scripts/r2_back_to_postgres.py

Refuses, changing nothing, unless MEDIA_STORE=postgres (set on the service and restarted, and in this run's settings)
with the R2 settings still set. Leaves the R2 copies where they are. Safe to stop and run again. Prints counts and
bytes only. Exits 1 when it refused or anything failed.
"""
import asyncio
import sys


async def main() -> int:
    from core import r2
    try:
        result = await r2.back_to_postgres()
    except RuntimeError as e:
        print(e)
        return 1
    print(", ".join(f"{k} {v:,}" for k, v in result.items()))
    return 1 if result["failed"] else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
