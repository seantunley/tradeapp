"""#148, part 1: copy the photos records still name by a Cloudinary link into our own photo store (core/legacy_images).
Run it with the service's own settings (DATABASE_URL, FIELD_ENCRYPTION_KEY, and the R2_* settings and MEDIA_STORE
when photos live in R2), e.g. `railway run`:

    cd backend && PYTHONPATH=. python scripts/cloudinary_import.py            # what is left, counts only: no change
    cd backend && PYTHONPATH=. python scripts/cloudinary_import.py --apply    # import, then what is left

Resumable and idempotent: a row already imported names no link any more. It never deletes anything, here or on
Cloudinary. Prints table and field names and counts only, never a link or a record. Exits 1 when a download failed
(run it again), 0 otherwise; links Cloudinary no longer has are counted as "gone" and left as they are.
"""
import argparse
import asyncio
import sys


def _show(left: dict) -> None:
    if not left:
        print("Cloudinary links left: none")
        return
    print("Cloudinary links left:")
    for table, found in left.items():
        print(f"  {table}: {found['rows']:,} rows ({', '.join(f'{k} {n:,}' for k, n in found['fields'].items())})")


async def main(apply: bool) -> int:
    from core import legacy_images
    failed = 0
    if apply:
        result = await legacy_images.import_all()
        print("entries imported", ", ".join(f"{k} {v:,}" for k, v in result["entries"].items()) or "none")
        print("rows changed", ", ".join(f"{k} {v:,}" for k, v in result["rows"].items()) or "none")
        print("links", ", ".join(f"{k} {v:,}" for k, v in result["links"].items()) or "none")
        failed = result["links"].get("failed", 0)
    _show(await legacy_images.inventory())
    return 1 if failed else 0


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    p.add_argument("--apply", action="store_true", help="import the photos (without it: counts only, no change)")
    sys.exit(asyncio.run(main(p.parse_args().apply)))
