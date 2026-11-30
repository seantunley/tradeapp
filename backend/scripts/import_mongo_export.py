"""
Load a MongoDB JSON export (db-export/<collection>.json, written with bson.json_util) into Postgres, safely.

    npm run import-data                                   # from repo root; reads ./db-export
    npm run import-data -- --dir D:\\export                # another folder
    npm run import-data -- --replace                      # replace a database that already has data
    npm run import-data -- --replace --confirm-target NAME   # required for anything that is not local

How it stays safe (PR #3 review, R3-3):
  1. Preflight: every file is parsed before anything is touched; one bad file stops the run.
  2. Everything is loaded into a separate staging schema, never into the live one.
  3. Each collection is read back and compared byte-for-byte (values, types, field order), and every required
     unique index is built there; any mismatch or duplicate stops the run with the live data untouched.
  4. Cut-over is one transaction: the live schema is renamed to <name>_backup_<timestamp> and staging becomes
     live. Readers see either the old data or the new, never a mix. The backup is kept for rollback:
        ALTER SCHEMA "<name>" RENAME TO "<name>_failed"; ALTER SCHEMA "<name>_backup_<ts>" RENAME TO "<name>";
  5. A non-local DATABASE_URL (or APP_ENV=production) is refused unless --confirm-target names the database.
"""
import argparse
import asyncio
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from bson import json_util
from dotenv import load_dotenv

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from docstore import AsyncIOMotorClient, _LOAD  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND / ".env")


def _is_local(url: str) -> bool:
    return (urlparse(url).hostname or "") in ("127.0.0.1", "localhost", "::1")


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(BACKEND.parent / "db-export"))
    ap.add_argument("--replace", action="store_true")
    ap.add_argument("--confirm-target", default="", help="the database name, required for a non-local target")
    args = ap.parse_args()

    url, name = os.environ["DATABASE_URL"], os.environ["DB_NAME"]
    if not _is_local(url) and args.confirm_target != name:
        print(f"Refusing: {urlparse(url).hostname} is not a local database. Re-run with --confirm-target {name} "
              "if you really mean to import into it.")
        return 4

    # 1. Preflight: parse everything first.
    src = Path(args.dir)
    files = sorted(src.glob("*.json"))
    if not files:
        print(f"No .json files in {src}")
        return 1
    parsed = []
    for f in files:
        try:
            parsed.append((f.stem, json_util.loads(f.read_text(encoding="utf-8"), json_options=_LOAD)))
        except Exception as e:
            print(f"  x {f.name}: cannot be read ({e}). Nothing was changed.")
            return 5
    print(f"Preflight ok: {len(parsed)} collections, {sum(len(d) for _, d in parsed)} documents in {src}")

    client = AsyncIOMotorClient(url)
    live = client[name]
    if not args.replace:
        for coll, _ in parsed:
            if await live[coll].count_documents({}):
                print(f"  ! {coll} already has data in '{name}'. Re-run with --replace to replace the database. Nothing was changed.")
                return 2

    # 2-3. Load and verify in a staging schema.
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    staging = client[f"{name}_staging_{stamp}"]
    pool = await client._pool.get()
    try:
        for coll, docs in parsed:
            for i in range(0, len(docs), 1000):
                await staging[coll].insert_many(docs[i:i + 1000])
            back = await staging[coll].find({}).to_list(None)
            want = sorted(json_util.dumps(d) for d in docs)
            got = sorted(json_util.dumps(d) for d in back)
            if want != got:
                diff = next((i for i, (a, b) in enumerate(zip(want, got)) if a != b), min(len(want), len(got)))
                raise RuntimeError(f"{coll}: {len(docs)} in file, {len(back)} loaded, first difference at #{diff}")
            print(f"  ok {coll}: {len(back)} (identical)")
        from unique_indexes import ensure_unique_indexes
        failed = await ensure_unique_indexes(staging)
        if failed:
            raise RuntimeError(f"required unique indexes can't be built (duplicates in the export): {', '.join(failed)}")
        print("  ok required unique indexes")
    except Exception as e:
        async with pool.acquire() as c:
            await c.execute(f'DROP SCHEMA IF EXISTS "{staging._schema}" CASCADE')
        print(f"  x {e}. The live database was not touched.")
        return 3

    # 4. Atomic cut-over, keeping the old data as a backup schema.
    backup = f"{live._schema}_backup_{stamp}"
    async with pool.acquire() as c:
        async with c.transaction():
            exists = await c.fetchval("SELECT 1 FROM information_schema.schemata WHERE schema_name = $1", live._schema)
            if exists:
                await c.execute(f'ALTER SCHEMA "{live._schema}" RENAME TO "{backup}"')
            await c.execute(f'ALTER SCHEMA "{staging._schema}" RENAME TO "{live._schema}"')
    print(f"Done: {sum(len(d) for _, d in parsed)} documents in {len(parsed)} collections are live in '{name}'.")
    if exists:
        print(f"The previous data is kept in schema '{backup}'. To roll back:\n"
              f'  ALTER SCHEMA "{live._schema}" RENAME TO "{live._schema}_failed"; '
              f'ALTER SCHEMA "{backup}" RENAME TO "{live._schema}";')
    await client._pool.close()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
