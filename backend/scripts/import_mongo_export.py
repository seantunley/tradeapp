"""
Load a MongoDB JSON export (db-export/<collection>.json, written with bson.json_util) into Postgres.

    npm run import-data                      # from repo root; reads ./db-export
    npm run import-data -- --dir D:\\export   # another folder
    npm run import-data -- --replace         # wipe collections that already have data first

Documents keep their original _id, field order, dates and numbers exactly. Refuses to touch a collection
that already holds data unless --replace is given, so re-running it can't silently duplicate or clobber.
"""
import argparse
import asyncio
import os
import sys
from pathlib import Path

from bson import json_util
from dotenv import load_dotenv

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from docstore import AsyncIOMotorClient, _LOAD  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND / ".env")


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(BACKEND.parent / "db-export"))
    ap.add_argument("--replace", action="store_true")
    args = ap.parse_args()

    src = Path(args.dir)
    files = sorted(src.glob("*.json"))
    if not files:
        print(f"No .json files in {src}")
        return 1
    db = AsyncIOMotorClient(os.environ["DATABASE_URL"])[os.environ["DB_NAME"]]
    print(f"Importing {len(files)} collections from {src} into database '{os.environ['DB_NAME']}'")

    plan = []
    for f in files:
        name = f.stem
        existing = await db[name].count_documents({})
        if existing and not args.replace:
            print(f"  ! {name}: already has {existing} documents. Re-run with --replace to overwrite. Nothing imported.")
            return 2
        plan.append((name, f))

    total = 0
    for name, f in plan:
        docs = json_util.loads(f.read_text(encoding="utf-8"), json_options=_LOAD)
        if args.replace:
            await db[name].drop()
        for i in range(0, len(docs), 1000):
            await db[name].insert_many(docs[i : i + 1000])
        # Read everything back and compare byte-for-byte (values, types, field order).
        back = await db[name].find({}).to_list(None)
        want = sorted(json_util.dumps(d) for d in docs)
        got = sorted(json_util.dumps(d) for d in back)
        if want != got:
            diff = next((i for i, (a, b) in enumerate(zip(want, got)) if a != b), min(len(want), len(got)))
            print(f"  x {name}: {len(docs)} in file, {len(back)} in Postgres, first difference at #{diff}")
            return 3
        total += len(back)
        print(f"  ok {name}: {len(back)} (identical)")
    print(f"Done: {total} documents in {len(plan)} collections.")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
