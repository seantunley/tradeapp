"""Report values that must be unique but aren't, before the unique indexes are created.

Run: DATABASE_URL=... python scripts/find_duplicates.py   (read-only; exit code 1 when duplicates exist)
"""
import asyncio
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from docstore import AsyncIOMotorClient  # noqa: E402
from unique_indexes import UNIQUE_FIELDS  # noqa: E402


async def main() -> int:
    db = AsyncIOMotorClient(os.environ["DATABASE_URL"])[os.environ.get("DB_NAME", "tradeapp")]
    found = 0
    for coll, field in UNIQUE_FIELDS:
        values = [d.get(field) async for d in db[coll].find({field: {"$type": "string"}}, {"_id": 0, field: 1})]
        if field == "email":
            values = [v.strip().lower() for v in values]
        dupes = {v: n for v, n in Counter(values).items() if n > 1}
        if dupes:
            found += len(dupes)
            print(f"{coll}.{field}: {len(dupes)} duplicated value(s), e.g. {list(dupes.items())[:3]}")
    print("no duplicates" if not found else f"{found} duplicated value(s) in total")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
