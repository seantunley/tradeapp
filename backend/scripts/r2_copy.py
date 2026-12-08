"""#148: copy every car photo (photo_blobs) and every stored PDF (stored_documents) from Postgres to the private R2
bucket, reading each one back and comparing its SHA-256 before recording it as verified (table r2_copies). Run it
with the service's own settings (R2_*, DATABASE_URL, FIELD_ENCRYPTION_KEY), e.g. `railway run`:

    cd backend && PYTHONPATH=. python scripts/r2_copy.py

Resumable and idempotent: run it again after a failure, or after switching MEDIA_STORE, and it copies only what isn't
verified yet. It never changes or deletes anything in Postgres (scripts/r2_drop_postgres_copies.py does that, later).
Prints counts and bytes only. Exits 1 when anything failed to copy.
"""
import asyncio
import sys


async def main() -> int:
    from core import r2
    result = await r2.copy_all()
    for what, counts in result.items():
        print(what, ", ".join(f"{k} {v:,}" for k, v in counts.items()))
    return 1 if any(c["failed"] for c in result.values()) else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
