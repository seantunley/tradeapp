"""#148, after scripts/r2_copy.py: remove Postgres's copies of car photos and stored PDFs, so Neon keeps only records.

    cd backend && PYTHONPATH=. python scripts/r2_drop_postgres_copies.py

Refuses, changing nothing, unless MEDIA_STORE=r2 (set on the service and restarted, and in this run's settings) and
every photo blob and inline stored PDF is recorded as verified by the copy AND is in R2 now. Then it deletes the
photo_blobs rows and points each stored PDF row at its R2 copy. Not reversible from Postgres: the files are then only
in R2 (switching MEDIA_STORE back to postgres still reads them there). Stored PDFs in the trash stay inline until
purged. Prints counts and bytes only.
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
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
