"""#148, after scripts/r2_copy.py: remove Postgres's copies of car photos and stored PDFs, so Neon keeps only records.

    cd backend && PYTHONPATH=. python scripts/r2_drop_postgres_copies.py

Refuses, changing nothing, unless MEDIA_STORE=r2 (set on the service and restarted, and in this run's settings). Then,
in batches, each under the lock its sweep and its writes take, every file's bytes are read from R2 right then and
checked against what the copy verified (same bucket, same object, sealed, same SHA-256); only a file that passes loses
its Postgres copy. Anything else is kept and counted as left. Safe to stop and run again.
scripts/r2_back_to_postgres.py brings the files back. Stored PDFs in the trash stay inline until purged. Prints counts
and bytes only. Exits 1 when it refused or anything was left.
"""
import asyncio
import sys


async def main() -> int:
    from core import r2
    try:
        result = await r2.drop_postgres_copies()
    except RuntimeError as e:
        print(e)
        return 1
    print(", ".join(f"{k} {v:,}" for k, v in result.items()))
    return 1 if result["left"] else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
