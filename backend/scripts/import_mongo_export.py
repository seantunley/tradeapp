"""
Load a MongoDB JSON export (db-export/<collection>.json, written with bson.json_util) into Postgres, safely.

    npm run import-data                                   # from repo root; reads ./db-export
    npm run import-data -- --dir D:\\export                # another folder
    npm run import-data -- --replace                      # replace data in a database that already has some
    npm run import-data -- --replace --confirm-target NAME   # required for a non-local or production target
    npm run import-data -- --rollback NAME_backup_<time>  # undo an import (same target rules)

How it stays safe (PR #3 review R3-3; re-review #37 RR-6, RR-13):
  1. One import or rollback at a time per database (a lock held for the whole run; a second one is refused).
  2. Preflight: every file is parsed before anything is touched; one bad file stops the run.
  3. Without --replace, a database holding any data at all is refused, checked again under the cut-over locks.
  4. Everything is loaded into a separate staging schema and verified there: each collection is read back and
     compared byte for byte, and every required unique index is built. A mismatch or a duplicate stops the run
     with the live data untouched.
  5. Cut-over is one transaction holding exclusive locks (every live table without --replace; every replaced
     table with it), so running servers wait instead of writing in between, then carry on against the new data.
     Only the collections in the export are replaced; any other live collection is left exactly as it is (and
     listed). The replaced data is copied to <name>_backup_<time> first, with a manifest recording a fingerprint
     of each table as imported. In the same transaction the live tables are given every required unique rule; if
     one can't be built, all of it is rolled back (exit 8). Start-up migrations that run after an import count as
     later changes for --rollback.
  6. --rollback restores exactly what the import replaced. If a replaced table changed after the import (new
     writes), it refuses and names the tables, unless --discard-later-changes says those writes may be lost.
  7. A non-local DATABASE_URL, or APP_ENV=production (the default) even on localhost or a tunnel, is refused
     unless --confirm-target names the database. An unknown APP_ENV is refused.

Operating it on production: stop the app servers (or put them in maintenance) for the cut-over and any rollback,
freeze writes on the source (Emergent) before exporting (the export is the snapshot), and rehearse the import and
the rollback on a copy of production first.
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
for _limit in ("DB_STATEMENT_TIMEOUT_MS", "DB_LOCK_TIMEOUT_MS", "DB_IDLE_TX_TIMEOUT_MS"):
    os.environ.setdefault(_limit, "0")  # a one-off import of a whole database outlasts any request limit (#105)
import docstore  # noqa: E402
from docstore import AsyncIOMotorClient, _LOAD, _table_name  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND / ".env")
MANIFEST = "_import_manifest"
APP_ENVS = ("production", "development", "test")


class Refused(Exception):
    """Stop without changing anything: (exit code, message)."""


def _is_local(url: str) -> bool:
    return (urlparse(url).hostname or "") in ("127.0.0.1", "localhost", "::1")


def q(*parts: str) -> str:
    return ".".join('"' + p.replace('"', '""') + '"' for p in parts)


async def _tables(c, schema: str) -> dict[str, int]:
    """table -> row count, for every docstore table in `schema`."""
    names = [r["table_name"] for r in await c.fetch(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'", schema)]
    return {t: await c.fetchval(f"SELECT count(*) FROM {q(schema, t)}") for t in names if t != MANIFEST}


async def _digest(c, schema: str, table: str) -> str:
    """A fingerprint of a table's content: any insert, update or delete changes it."""
    return await c.fetchval(
        f"SELECT md5(coalesce(string_agg(_id || ':' || md5(raw), ',' ORDER BY seq), '')) FROM {q(schema, table)}")


async def _replace_contents(c, dst: str, src: str, table: str) -> None:
    """dst.table gets exactly src.table's rows (same seq order), keeping its identity, indexes and grants, so
    sessions with cached plans on it keep working."""
    await c.execute(f"TRUNCATE {q(dst, table)}")
    await c.execute(f"INSERT INTO {q(dst, table)} (seq, _id, raw, doc) SELECT seq, _id, raw, doc FROM {q(src, table)} ORDER BY seq")
    await c.execute(f"SELECT setval(pg_get_serial_sequence($1, 'seq'), COALESCE((SELECT max(seq) FROM {q(dst, table)}), 0) + 1, false)",
                    q(dst, table))


async def rollback(pool, live: str, backup: str, discard_later: bool) -> int:
    async with pool.acquire() as c:
        if not await c.fetchval("SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2", backup, MANIFEST):
            raise Refused(6, f"{backup} is not an import backup (no {MANIFEST}). Nothing was changed.")
        async with c.transaction():
            entries = sorted((r["table_name"], r["existed"], r["after_digest"]) for r in
                             await c.fetch(f"SELECT table_name, existed, after_digest FROM {q(backup, MANIFEST)}"))
            for t, _, _ in entries:
                await c.execute(f"LOCK TABLE {q(live, t)} IN ACCESS EXCLUSIVE MODE")
            changed = [t for t, _, after in entries if await _digest(c, live, t) != after]
            if changed and not discard_later:
                raise Refused(9, "These collections changed after the import, and a rollback would lose those changes: "
                                 f"{', '.join(changed)}. Nothing was changed. Re-run with --discard-later-changes to roll "
                                 "back anyway.")
            for t, existed, _ in entries:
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
    ap.add_argument("--discard-later-changes", action="store_true", help="with --rollback: allow losing writes made after the import")
    args = ap.parse_args()

    url, name = os.environ["DATABASE_URL"], os.environ["DB_NAME"]
    app_env = os.environ.get("APP_ENV", "production").strip().lower()
    if app_env not in APP_ENVS:
        print(f"Refusing: APP_ENV must be one of {', '.join(APP_ENVS)}, not {app_env!r}.")
        return 4
    if (app_env == "production" or not _is_local(url)) and args.confirm_target != name:
        why = "APP_ENV is production" if app_env == "production" else f"{urlparse(url).hostname} is not a local database"
        print(f"Refusing: {why}. Re-run with --confirm-target {name} if you really mean to change it.")
        return 4

    client = AsyncIOMotorClient(url)
    live = client[name]
    import governance  # late: the script sets its path and environment first
    governance.use_database(live)  # its named events (governance.record) are stored here too
    pool = await client._pool.get()
    run_lock = f"import:{live._schema}"
    try:
        async with pool.acquire() as holder:  # held for the whole run: one import or rollback at a time
            if not await holder.fetchval("SELECT pg_try_advisory_lock(hashtext($1))", run_lock):
                print(f"Refusing: another import or rollback is running on '{name}'. Nothing was changed.")
                return 7
            try:
                if args.rollback:
                    return await rollback(pool, live._schema, args.rollback, args.discard_later_changes)
                return await _import(args, client, live, pool)
            except Refused as r:
                print(f"  x {r.args[1]}")
                return r.args[0]
            finally:
                await holder.execute("SELECT pg_advisory_unlock(hashtext($1))", run_lock)
    finally:
        await client._pool.close()


async def _import(args, client, live, pool) -> int:
    # Preflight: parse everything first.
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
    # Only this server stamps an AI write-up with the prompt that produced it (core/cover_view.py): imported ones are
    # treated as unverified, so cover agents see their numbers only until they are regenerated here.
    for coll, docs in parsed:
        for d in docs if coll == "submissions" else ():
            for key in ("market_analysis", "tyre_estimate", "vehicle_insights"):
                if isinstance(d.get(key), dict):
                    d[key].pop("prompt_version", None)
    print(f"Preflight ok: {len(parsed)} collections, {sum(len(d) for _, d in parsed)} documents in {src}")

    # Without --replace, any existing data at all is refused (and checked again under the cut-over locks).
    async with pool.acquire() as c:
        before = await _tables(c, live._schema)
    if not args.replace and any(before.values()):
        raise Refused(2, f"'{live.name}' already has data: {_held(before)}. Re-run with --replace. Nothing was changed.")

    # Load and verify in a staging schema.
    # Down to the microsecond: two runs in the same second must not collide on the backup or staging schema name.
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f")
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
        await _cut_over(args, live, staging, parsed, stamp, pool)
    except Refused:
        await _drop(pool, staging._schema)
        raise
    except Exception as e:
        await _drop(pool, staging._schema)
        print(f"  x {e}. The live database was not touched.")
        return 3
    await _drop(pool, staging._schema)

    backup = f"{live._schema}_backup_{stamp}"
    rollback_cmd = f"npm run import-data -- --rollback {backup}" + (f" --confirm-target {live.name}" if args.confirm_target else "")

    kept = sorted(t for t, n in before.items() if n and t not in {_table_name(coll) for coll, _ in parsed})
    print(f"Done: {sum(len(d) for _, d in parsed)} documents in {len(parsed)} collections are live in '{live.name}'.")
    if kept:
        print(f"Not in the export, left exactly as they were: {', '.join(kept)}.")
    print(f"The replaced data is kept in schema '{backup}'. To undo this import:\n  {rollback_cmd}")
    return 0


def _held(tables: dict[str, int]) -> str:
    return ", ".join(f"{t} ({n})" for t, n in sorted(tables.items()) if n)


async def _drop(pool, schema: str) -> None:
    async with pool.acquire() as c:
        await c.execute(f"DROP SCHEMA IF EXISTS {q(schema)} CASCADE")


async def _cut_over(args, live, staging, parsed, stamp: str, pool) -> None:
    """One transaction under exclusive locks: back up and replace the exported collections, add new ones, and make
    the live tables carry every required unique rule. Any failure rolls all of it back (#37 RR-19)."""
    from unique_indexes import UNIQUE_FIELDS, UNIQUE_RULES, ensure_unique_indexes
    backup = f"{live._schema}_backup_{stamp}"
    exported = sorted({_table_name(coll) for coll, _ in parsed})
    # Every table the unique rules touch exists before the locks are taken, so building the rules inside the
    # transaction needs no second connection (which would wait on those locks).
    for coll in sorted({c for c, _ in UNIQUE_FIELDS} | {r[0] for r in UNIQUE_RULES}):
        await live[coll]._conn_pool()
    async with pool.acquire() as c:
        async with c.transaction():
            await c.execute(f"CREATE SCHEMA IF NOT EXISTS {q(live._schema)}")
            existing = await _tables(c, live._schema)
            # Without --replace every live table is locked, so nothing can be written in between; then emptiness is
            # checked again, now that no one can add a row (#37 RR-13).
            for t in sorted(existing if not args.replace else [t for t in exported if t in existing]):
                await c.execute(f"LOCK TABLE {q(live._schema, t)} IN ACCESS EXCLUSIVE MODE")
            if not args.replace:
                now = await _tables(c, live._schema)
                if any(now.values()):
                    raise Refused(2, f"'{live.name}' received data during the import: {_held(now)}. Nothing was changed. "
                                     "Stop the app servers, then re-run (with --replace if that data should be replaced).")
            await c.execute(f"CREATE SCHEMA {q(backup)}")
            await c.execute(f"CREATE TABLE {q(backup, MANIFEST)} (table_name text PRIMARY KEY, existed boolean NOT NULL, "
                            "after_digest text NOT NULL)")
            for t in exported:
                if t in existing:
                    await c.execute(f"CREATE TABLE {q(backup, t)} AS TABLE {q(live._schema, t)}")
                    await _replace_contents(c, live._schema, staging._schema, t)
                else:
                    await c.execute(f"ALTER TABLE {q(staging._schema, t)} SET SCHEMA {q(live._schema)}")
            # The required unique rules on the live tables, in this transaction (staging's indexes don't carry over to
            # copied rows). A failure aborts the transaction, so nothing above is kept. Their data migrations touch
            # only the imported collections, whose rows the backup and manifest cover (#37 RR-25); a table outside
            # the export is only checked, and left to the app's own start-up migration.
            imported = {coll for coll, _ in parsed}
            token = docstore._TX_CONN.set(c)
            try:
                failed = await ensure_unique_indexes(live, migrate=imported)
            finally:
                docstore._TX_CONN.reset(token)
            if failed:
                outside = sorted({f.split(".")[0] for f in failed} - imported)
                raise Refused(8, "The live database can't carry these required unique rules after the import: "
                                 f"{', '.join(failed)}. Nothing was changed."
                                 + (f" Not in the export: {', '.join(outside)}. Start the app once on this database "
                                    "to migrate them, or include them in the export." if outside else ""))
            # Fingerprints last, after the rules' own adjustments, so a rollback compares against what went live.
            for t in exported:
                await c.execute(f"INSERT INTO {q(backup, MANIFEST)} VALUES ($1, $2, $3)", t, t in existing,
                                await _digest(c, live._schema, t))


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    sys.exit(asyncio.run(governance.run_script("import-mongo-export", main)))