"""
Load a MongoDB JSON export (db-export/<collection>.json, written with bson.json_util) into Postgres, safely.

    npm run import-data                                   # from repo root; reads ./db-export
    npm run import-data -- --dir D:\\export                # another folder
    npm run import-data -- --replace                      # replace data in a database that already has some
    npm run import-data -- --replace --confirm-target NAME   # required for a non-local or production target
    npm run import-data -- --rollback NAME_backup_<time>  # undo an import (same target rules)

How it stays safe (PR #3 review R3-3; re-review #37 RR-6):
  1. Preflight: every file is parsed before anything is touched; one bad file stops the run.
  2. Without --replace, a database holding any data at all is refused.
  3. Everything is loaded into a separate staging schema and verified there: each collection is read back and
     compared byte for byte, and every required unique index is built. A mismatch or a duplicate stops the run
     with the live data untouched.
  4. Cut-over is one transaction holding an exclusive lock on every table it replaces, so running servers wait
     for it instead of writing in between, then carry on against the new data. Only the collections in the export
     are replaced; any other live collection is left exactly as it is (and listed). The replaced data is copied
     to <name>_backup_<time> first, with a manifest, so --rollback restores exactly what was there.
  5. A non-local DATABASE_URL, or APP_ENV=production (the default) even on localhost or a tunnel, is refused
     unless --confirm-target names the database.
Freeze writes on the source (Emergent) before exporting: the export itself is the snapshot.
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
from docstore import AsyncIOMotorClient, _LOAD, _table_name  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND / ".env")
MANIFEST = "_import_manifest"


def _is_local(url: str) -> bool:
    return (urlparse(url).hostname or "") in ("127.0.0.1", "localhost", "::1")


def q(*parts: str) -> str:
    return ".".join('"' + p.replace('"', '""') + '"' for p in parts)


async def _tables(c, schema: str) -> dict[str, int]:
    """table -> row count, for every docstore table in `schema`."""
    names = [r["table_name"] for r in await c.fetch(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'", schema)]
    return {t: await c.fetchval(f"SELECT count(*) FROM {q(schema, t)}") for t in names if t != MANIFEST}


async def _replace_contents(c, dst: str, src: str, table: str) -> None:
    """dst.table gets exactly src.table's rows (same seq order), keeping its identity, indexes and grants, so
    sessions with cached plans on it keep working."""
    await c.execute(f"TRUNCATE {q(dst, table)}")
    await c.execute(f"INSERT INTO {q(dst, table)} (seq, _id, raw, doc) SELECT seq, _id, raw, doc FROM {q(src, table)} ORDER BY seq")
    await c.execute(f"SELECT setval(pg_get_serial_sequence($1, 'seq'), COALESCE((SELECT max(seq) FROM {q(dst, table)}), 0) + 1, false)",
                    q(dst, table))


async def rollback(pool, live: str, backup: str) -> int:
    async with pool.acquire() as c:
        if not await c.fetchval("SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2", backup, MANIFEST):
            print(f"  x {backup} is not an import backup (no {MANIFEST}). Nothing was changed.")
            return 6
        async with c.transaction():
            entries = sorted((r["table_name"], r["existed"]) for r in await c.fetch(f"SELECT table_name, existed FROM {q(backup, MANIFEST)}"))
            for t, _ in entries:
                await c.execute(f"LOCK TABLE {q(live, t)} IN ACCESS EXCLUSIVE MODE")
            for t, existed in entries:
                if existed:
                    await _replace_contents(c, live, backup, t)
                else:  # added by the import: emptied (not dropped, so running servers keep a valid table)
                    await c.execute(f"TRUNCATE {q(live, t)}")
    print(f"Rolled back: {len(entries)} collections in '{live}' are as they were before that import.")
    return 0


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(BACKEND.parent / "db-export"))
    ap.add_argument("--replace", action="store_true")
    ap.add_argument("--confirm-target", default="", help="the database name; required for a non-local or production target")
    ap.add_argument("--rollback", default="", metavar="BACKUP_SCHEMA", help="undo an import using its backup schema")
    args = ap.parse_args()

    url, name = os.environ["DATABASE_URL"], os.environ["DB_NAME"]
    production = os.environ.get("APP_ENV", "production").strip().lower() == "production"
    if (production or not _is_local(url)) and args.confirm_target != name:
        why = "APP_ENV is production" if production else f"{urlparse(url).hostname} is not a local database"
        print(f"Refusing: {why}. Re-run with --confirm-target {name} if you really mean to change it.")
        return 4

    client = AsyncIOMotorClient(url)
    live = client[name]
    pool = await client._pool.get()
    try:
        if args.rollback:
            return await rollback(pool, live._schema, args.rollback)
        return await _import(args, client, live, pool)
    finally:
        await client._pool.close()


async def _import(args, client, live, pool) -> int:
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

    # 2. Without --replace, any existing data at all is refused.
    async with pool.acquire() as c:
        before = await _tables(c, live._schema)
    if not args.replace and any(before.values()):
        held = ", ".join(f"{t} ({n})" for t, n in sorted(before.items()) if n)
        print(f"  ! '{live.name}' already has data: {held}. Re-run with --replace. Nothing was changed.")
        return 2

    # 3. Load and verify in a staging schema.
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    staging = client[f"{live.name}_staging_{stamp}"]
    try:
        for coll, docs in parsed:
            await staging[coll]._conn_pool()  # create the table even for an empty collection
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
            await c.execute(f"DROP SCHEMA IF EXISTS {q(staging._schema)} CASCADE")
        print(f"  x {e}. The live database was not touched.")
        return 3

    # 4. Cut-over: one transaction, exclusive locks, only the exported collections replaced, a backup first.
    backup = f"{live._schema}_backup_{stamp}"
    exported = sorted({_table_name(coll) for coll, _ in parsed})
    async with pool.acquire() as c:
        async with c.transaction():
            await c.execute(f"CREATE SCHEMA IF NOT EXISTS {q(live._schema)}")
            existing = await _tables(c, live._schema)
            for t in exported:
                if t in existing:
                    await c.execute(f"LOCK TABLE {q(live._schema, t)} IN ACCESS EXCLUSIVE MODE")
            await c.execute(f"CREATE SCHEMA {q(backup)}")
            await c.execute(f"CREATE TABLE {q(backup, MANIFEST)} (table_name text PRIMARY KEY, existed boolean NOT NULL)")
            for t in exported:
                await c.execute(f"INSERT INTO {q(backup, MANIFEST)} VALUES ($1, $2)", t, t in existing)
                if t in existing:
                    await c.execute(f"CREATE TABLE {q(backup, t)} AS TABLE {q(live._schema, t)}")
                    await _replace_contents(c, live._schema, staging._schema, t)
                else:
                    await c.execute(f"ALTER TABLE {q(staging._schema, t)} SET SCHEMA {q(live._schema)}")
        await c.execute(f"DROP SCHEMA IF EXISTS {q(staging._schema)} CASCADE")

    kept = sorted(t for t, n in before.items() if n and t not in exported)
    print(f"Done: {sum(len(d) for _, d in parsed)} documents in {len(parsed)} collections are live in '{live.name}'.")
    if kept:
        print(f"Not in the export, left exactly as they were: {', '.join(kept)}.")
    print(f"The replaced data is kept in schema '{backup}'. To undo this import:\n"
          f"  npm run import-data -- --rollback {backup}" + (" --confirm-target " + live.name if args.confirm_target else ""))
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
