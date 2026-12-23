"""Prepare an initialised database as the owner, then check via the actual application login (#365, #642).

Run separately with PYTHONPATH=backend, DATABASE_URL, DB_NAME, AUDIT_APP_ROLE and DB_SCHEMA_MODE.
This job never loads the server, its credentials, seed tasks, legacy cleanup or data repair routines.

`prepare` records what it prepared (the schema shape, commit, environment and time) in the `migrations` table. It runs
one at a time per schema, never drops anything, and refuses an index whose definition differs from the code: a changed
definition gets a new name, so an older build rolled back to still finds its own (#1103).
`check` names anything this build needs that the owner jobs have not prepared, and records when it verified.
`shape` prints this build's schema shape without a database; CI compares it with the base branch (#1103).
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit

import docstore
from core import audit_integrity
from docstore import runtime
from query_indexes import QUERY_INDEXES, changed_query_indexes, ensure_query_indexes, index_specs, missing_query_indexes
from unique_indexes import UNIQUE_FIELDS, UNIQUE_RULES, ensure_unique_indexes

# Unique indexes kept outside unique_indexes.py: (collection, field, options).
EXTRA_UNIQUE = [
    ("audit_events", "id", {"name": "uniq_id", "partialFilterExpression": {"id": {"$type": "string"}}}),
    ("passkeys", "credential_id", {}),
    ("login_lock_notices", "id", {}),
    ("public_submissions", "reference", {}),
]
RECORD = "owner_job"  # the latest owner job, in the migrations table; history rows are "owner_job:<time>"


async def indexes(db) -> None:
    # No duplicate cleanup. Every unique rule is required, including lazy and governance registrations. Both modes
    # compare each index's keys and filter with the code (docstore create_index), so a same-named index built
    # differently is never taken as prepared.
    failures = await ensure_unique_indexes(db, migrate=set())
    for coll, field, options in EXTRA_UNIQUE:
        try:
            await db[coll].create_index(field, unique=True, **options)
        except Exception:
            failures.append(f"{coll}.{_unique_name(field, options)}")
    if failures:
        raise runtime.MigrationNeeded(
            "Required unique indexes are missing or built differently from the code: " + ", ".join(failures)
            + ". Fix existing duplicates, or give a changed definition a new name, then run the owner job.")


def _unique_name(field: str, options: dict) -> str:
    return options.get("name") or f"{field}_1"  # docstore create_index's default name


def _h(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:8]


def _query_specs() -> dict[str, str]:
    """Every required query index and statistics object: name -> definition (CREATE statement)."""
    return {name: sql for coll, fields in QUERY_INDEXES.items() for name, sql in index_specs(coll, fields)}


def shape() -> list[str]:
    """What the owner job must have prepared for this build: every table, unique index and query index, by name and a
    hash of its definition. An entry that is new against the base branch means the owner job runs before the merge;
    the same name with another hash is refused there (a changed definition needs a new name) (#1103)."""
    items = {f"table:{t}" for t in runtime.COLLECTIONS | runtime.AUDIT}
    items |= {f"unique:{c}.{f}" for c, f in UNIQUE_FIELDS}
    items |= {f"unique:{c}:{_unique_name(f, options)}:{_h([f, options])}" for c, f, options in EXTRA_UNIQUE}
    items |= {f"unique:{coll}:{name}:{_h([keys, rule])}" for coll, keys, name, rule in UNIQUE_RULES}
    items |= {f"query:{name}:{_h(sql)}" for name, sql in _query_specs().items()}
    items |= {f"column:{coll}.light:{_h(docstore.light_sql(coll))}" for coll in docstore.LIGHT}  # #1459
    return sorted(items)


def shape_hash(items: list[str]) -> str:
    """The short fingerprint a PR declares for the shape it prepared (schema-migration check)."""
    return hashlib.sha256("\n".join(items).encode()).hexdigest()[:16]


def _stamp() -> dict:
    return {"commit": os.environ.get("RAILWAY_GIT_COMMIT_SHA") or os.environ.get("GIT_COMMIT") or "unknown",
            "environment": os.environ.get("APP_ENV") or "unknown"}


# The record is operational metadata in a table the runtime login can write, not tamper-proof evidence: the catalogue
# checks are what stop a deploy. Anything read back from it is validated before it is printed.
_SAFE = {"commit": r"[0-9a-f]{7,40}|unknown", "environment": r"[a-z0-9_-]{1,32}",
         "prepared_at": r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?\+00:00", "result": r"complete|incomplete"}


def _shown(last: dict) -> dict:
    return {k: (v if isinstance(v := last.get(k), str) and re.fullmatch(p, v) else "invalid") for k, p in _SAFE.items()}


def migration_evidence(last: dict | None) -> dict:
    """Expose only bounded operational evidence, never the stored schema shape or raw exception text."""
    if not last:
        return {"status": "not_recorded"}
    owner = _shown(last)
    verified_at = last.get("verified_at")
    if not isinstance(verified_at, str) or not re.fullmatch(_SAFE["prepared_at"], verified_at):
        verified_at = None
    failed = last.get("last_failed_check")
    if not isinstance(failed, str) or not re.fullmatch(_SAFE["prepared_at"], failed):
        failed = None
    if failed and (not verified_at or failed > verified_at):
        status = "blocked"
    elif owner["result"] != "complete":
        status = "incomplete"
    elif verified_at and verified_at >= owner["prepared_at"]:
        status = "verified"
    else:
        status = "prepared"
    return {"status": status, "prepared_at": owner["prepared_at"] if owner["prepared_at"] != "invalid" else None,
            "verified_at": verified_at, "failed_at": failed, "commit": owner["commit"] if owner["commit"] != "invalid" else None}


async def record(db, items: list[str], missing: list[str]) -> None:
    """The owner job's record: one current row (`check` compares its shape) and one small history row. The shape
    keeps what earlier jobs prepared, because nothing here drops it: an older build rolled back to still passes.
    Query objects the job could not build, or found built differently, are left out, and the result says incomplete."""
    entry = {**_stamp(), "prepared_at": datetime.now(timezone.utc).isoformat(),
             "result": "incomplete" if missing else "complete", "missing": missing, "shape_hash": shape_hash(items)}
    last = await db.migrations.find_one({"_id": RECORD}, {"shape": 1}) or {}
    gone = set(missing)
    prepared = sorted(i for i in set(last.get("shape") or []) | set(items)
                      if not (i.startswith("query:") and i.split(":")[1] in gone))
    await db.migrations.replace_one({"_id": RECORD}, {"_id": RECORD, **entry, "shape": prepared}, upsert=True)
    await db.migrations.insert_one({"_id": f"{RECORD}:{entry['prepared_at']}", **entry})


async def prepare(db) -> None:
    """Only an offline, owner-authenticated job can do this. No role creation or password handling. One job at a time
    per schema: the whole run, from the first change to the record, holds a lock, and a second job changes nothing."""
    if db._runtime_only:
        raise RuntimeError("prepare requires DB_SCHEMA_MODE=manage")
    pool = await db.client._pool.get()
    async with pool.acquire(timeout=docstore.ACQUIRE_TIMEOUT) as lock:  # a session lock: cleaned on release (#1459)
        key = f"owner_job:{db._schema}"
        if not await lock.fetchval("SELECT pg_try_advisory_lock(hashtext($1))", key):
            raise runtime.MigrationNeeded("Another owner job is running on this schema. Nothing was changed; "
                                          "run prepare again when it has finished.")
        try:
            await _prepare(db, pool)
        finally:
            await lock.execute("SELECT pg_advisory_unlock(hashtext($1))", key)


_BACKUP_SCHEMA = "tradeapp"
_BACKUP_READER = "tradeapp_backup"


def _development_backup(db):
    # Hosted development uses production app safety settings. APP_STAGE takes precedence.
    stage = (os.getenv("APP_STAGE") or os.getenv("APP_ENV") or "").strip().lower()
    return stage == "development" and db._schema == _BACKUP_SCHEMA


async def _backup_access(conn, schema, *, repair=False):
    """Check the same two schemas as the writer. Only the owner may repair registered objects (#1283)."""
    reader = _BACKUP_READER
    safe = await conn.fetchval("""
        SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
            AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
            AND 'default_transaction_read_only=on'=ANY(rolconfig)
            AND has_schema_privilege(r.oid,$1,'USAGE') AND NOT has_schema_privilege(r.oid,$1,'CREATE')
            AND has_schema_privilege(r.oid,'docstore_internal','USAGE')
            AND NOT has_schema_privilege(r.oid,'docstore_internal','CREATE')
        FROM pg_roles r WHERE rolname=$2 AND rolname<>current_user AND rolname<>session_user
    """, schema, reader)
    if not safe or reader == runtime.app_role():
        raise runtime.MigrationNeeded("Development backup login missing or unsafe. Review recovery provisioning.")
    # Query the full dump inventory, including objects unknown to this build. Never extend access to
    # an unrelated table or a free-standing sequence just because it shares a schema.
    rows = await conn.fetch("""
        SELECT n.nspname, c.relname, c.relkind::text AS kind,
            CASE WHEN c.relkind='S' THEN has_sequence_privilege(r.oid,c.oid,'SELECT')
                 ELSE has_table_privilege(r.oid,c.oid,'SELECT') END AS readable,
            CASE WHEN c.relkind='S' THEN has_sequence_privilege(r.oid,c.oid,'USAGE,UPDATE')
                 ELSE has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')
                      OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE') END AS writable,
            c.relowner=current_user::regrole AS owned,
            CASE WHEN c.relkind='S' THEN parent.relname ELSE c.relname END AS collection
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_roles r ON r.rolname=$2
        LEFT JOIN pg_depend d ON c.relkind='S' AND d.classid='pg_class'::regclass AND d.objid=c.oid
            AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i') AND d.refobjsubid>0
        LEFT JOIN pg_class parent ON parent.oid=d.refobjid AND parent.relnamespace=n.oid
        WHERE n.nspname IN ($1,'docstore_internal') AND c.relkind IN ('r','S')
        ORDER BY n.nspname,c.relname
    """, schema, reader)
    if any(r["writable"] for r in rows):
        raise runtime.MigrationNeeded("Development backup login has write access. Review grants before capture.")
    missing = [r for r in rows if not r["readable"]]
    registered = runtime.COLLECTIONS | runtime.AUDIT
    if missing and not repair:
        raise runtime.MigrationNeeded(f"Backup SELECT missing on {len(missing)} objects. Run owner preparation, "
                                      "or review any unregistered object.")
    for row in missing:
        if not row["owned"] or row["nspname"] != schema or row["collection"] not in registered:
            raise runtime.MigrationNeeded("Unregistered or externally owned backup object needs owner review.")
        kind = "SEQUENCE" if row["kind"] == "S" else "TABLE"
        target = docstore._ident(schema) + "." + docstore._ident(row["relname"])
        await conn.execute(f"GRANT SELECT ON {kind} {target} TO {docstore._ident(reader)}")
    if missing:
        return await _backup_access(conn, schema)
    return len(rows)


async def _prepare(db, pool) -> None:
    role = docstore._ident(runtime.app_role())
    schema = docstore._ident(db._schema)
    async with docstore._pooled(pool) as conn:
        await runtime.check_role(conn, owner=True)
        if not await conn.fetchval(
                "SELECT nspowner = current_user::regrole AND current_user = session_user FROM pg_namespace WHERE nspname = $1",
                db._schema):
            raise RuntimeError("Use the existing schema owner in a dedicated migration job")
        if not await conn.fetchval(f"SELECT EXISTS (SELECT FROM {db.migrations._tbl} WHERE _id = $1)",
                                   docstore.values._key("billing_removed_v1")):
            raise RuntimeError("Complete original database initialization first")
    await docstore.prepare(db, sorted(runtime.COLLECTIONS))
    if short := [name for name in docstore.LIGHT if not db[name]._light]:  # the indexes on it could not be built (#1459)
        raise runtime.MigrationNeeded("The light copy could not be added to " + ", ".join(short) + ": the table was in use, "
                                      "or has a column named light built differently (see the log). Nothing was recorded; "
                                      "run prepare again at a quiet moment.")
    await docstore.index_builds_done()
    await indexes(db)
    await ensure_query_indexes(db)  # skips everything if another build holds its lock: the check below catches that
    if not await audit_integrity.install_guard(db):
        raise RuntimeError("The owner could not establish the audit guard")
    async with docstore._pooled(pool) as conn, conn.transaction():
        await runtime.check_role(conn, owner=True)
        # Every schema's job grants on this one schema, and two at once fail with "tuple concurrently updated" (#1495).
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext('docstore_internal'))")  # as docstore._add_raw_only
        await conn.execute(f"GRANT USAGE ON SCHEMA {schema}, docstore_internal TO {role}")
        for name in sorted(runtime.COLLECTIONS | runtime.AUDIT):
            table = f"{schema}.{docstore._ident(name)}"
            if not await conn.fetchval(
                    "SELECT relowner = current_user::regrole AND relkind = 'r' FROM pg_class WHERE oid = to_regclass($1)", table):
                raise RuntimeError("The schema owner must own every managed table")
            access = "SELECT, INSERT" if name in runtime.AUDIT else "SELECT, INSERT, UPDATE, DELETE"
            await conn.execute(f"GRANT {access} ON TABLE {table} TO {role}")
            if name != audit_integrity.BYPASS:
                seq = await conn.fetchval("SELECT pg_get_serial_sequence($1, 'seq')", table)
                if not seq:
                    raise RuntimeError("Missing sequence on " + name)
                await conn.execute(f"GRANT USAGE ON SEQUENCE {seq} TO {role}")
        if _development_backup(db):
            await _backup_access(conn, db._schema, repair=True)
    # Complete only when every required object is in the catalogue, valid and built as the code says: a contended
    # lock or a failed build leaves query indexes out, and a same-named old definition is not rebuilt (dropping it
    # here would race the app's builds and break an older build rolled back to). The record says incomplete.
    missing = await missing_query_indexes(db)
    different = await changed_query_indexes(db)
    await record(db, shape(), sorted(set(missing) | set(different)))
    if missing or different:
        raise runtime.MigrationNeeded(
            "Owner job incomplete. " + (f"Query indexes not built: {', '.join(missing[:12])}. Another build may hold "
                                        "the lock, or a build failed (see the log); run prepare again. " if missing else "")
            + (f"Built differently from the code: {', '.join(different[:12])}. Give a changed definition a new name; "
               "this job never drops an index." if different else ""))


async def check(db) -> dict:
    """Verify through the runtime login. The owner record can hold the last success and last refusal timestamps."""
    if not db._runtime_only:
        raise RuntimeError("check requires DB_SCHEMA_MODE=runtime")
    try:
        return await _check(db)
    except runtime.MigrationNeeded:
        # A previous live replica can surface a newer failed pre-deploy check. This is best-effort: the
        # database or the migration record itself may be unavailable. Preserve the original failure.
        try:
            await db.migrations.update_one({"_id": RECORD}, {
                "$set": {"last_failed_check": datetime.now(timezone.utc).isoformat()}})
        except Exception:  # silent-ok: the original prerequisite failure is reported by the command
            pass
        raise


async def _check(db) -> dict:
    await db._ensure_schema(await db.client._pool.get())
    await indexes(db)
    await audit_integrity.install_guard(db)  # runtime path only inspects catalogues
    if missing_query := await missing_query_indexes(db):  # required, not optional: they are in the shape
        raise runtime.MigrationNeeded("Required query indexes are missing or invalid: " + ", ".join(missing_query[:12])
                                      + ". Run the owner job (database_roles.py prepare) before this deploy.")
    coverage = {}
    if _development_backup(db):
        async with docstore._pooled(await db.client._pool.get()) as conn:
            coverage["backup_objects_checked"] = await _backup_access(conn, db._schema)
    now = datetime.now(timezone.utc).isoformat()
    last = await db.migrations.find_one({"_id": RECORD}, {"_id": 0})
    shown = _shown(last) if last else None
    if last:  # no record yet: a database prepared before #1103, checked by the catalogue checks above
        if missing := sorted(set(shape()) - set(last.get("shape") or [])):
            raise runtime.MigrationNeeded(
                f"This build needs {len(missing)} schema item(s) that no owner job has prepared (last: commit "
                f"{shown['commit'][:8]}, {shown['environment']}, {shown['prepared_at']}, {shown['result']}): "
                + ", ".join(missing[:12]) + ". Run the owner job (database_roles.py prepare) before this deploy.")
        await db.migrations.update_one({"_id": RECORD}, {"$set": {"verified_at": now, "verified_commit": _stamp()["commit"]}})
    return {**coverage, "checked_at": now, "runtime_login": "verified", "owner_job": shown or "not recorded",
            "missing_query_indexes": [],
            "tables": len(runtime.COLLECTIONS | runtime.AUDIT), "audit_guard": audit_integrity.STATE["guard"],
            "audit_privilege_problems": audit_integrity.STATE["privilege_problems"]}


def backup_sql():
    from pathlib import Path
    return (Path(__file__).resolve().parents[1] / "backup_schema.sql").read_text(encoding="utf-8")


# Increment for every backup_schema.sql edit, including comments. The gate
# rejects a different definition under the same name, just as for indexes.
BACKUP_SCHEMA_VERSION = 1


def deployment_shape() -> list[str]:
    # The independent Operations store participates in CI, never in the business DB migration record.
    return sorted(shape() + [f"operations:backup-v{BACKUP_SCHEMA_VERSION}:{_h(backup_sql())}"])


BACKUP_CHECK = """SELECT current_database()='tradeapp_ops' AND current_user='tradeapp_ops_app'
    AND session_user=current_user AND to_regclass('ops.actions') IS NOT NULL AS restricted_login,
    has_schema_privilege('backup','USAGE') AND NOT has_schema_privilege('backup','CREATE')
    AND NOT pg_has_role(current_user,'tradeapp_ops_owner','MEMBER') AS isolated,
    has_table_privilege('backup.state','SELECT') AND has_table_privilege('backup.state','INSERT')
    AND has_table_privilege('backup.state','UPDATE')
    AND NOT has_table_privilege('backup.state','DELETE,TRUNCATE,TRIGGER,REFERENCES') AS state_grants,
    has_table_privilege('backup.journal','SELECT') AND has_table_privilege('backup.journal','INSERT')
    AND NOT has_table_privilege('backup.journal','UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
    AND NOT has_any_column_privilege('backup.journal','UPDATE') AS append_only,
    (SELECT count(*)=4 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        WHERE i.indrelid='backup.journal'::regclass AND i.indisvalid AND i.indisready
        AND c.relname IN ('backup_recent','backup_run','backup_attempt','backup_source')) AS indexes_valid,
    EXISTS (SELECT FROM pg_trigger WHERE tgrelid='backup.journal'::regclass AND tgname='backup_link'
        AND tgfoid='backup.chain()'::regprocedure AND tgenabled IN ('O','A') AND tgtype=7) AS chain_enabled,
    (SELECT count(*)=15 FROM information_schema.columns WHERE table_schema='backup'
        AND table_name IN ('state','journal') AND is_nullable='NO') AS required_columns"""


async def backup_job(action):
    import asyncpg
    url = os.environ["OPS_DATABASE_URL"]
    parsed = urlsplit(url)
    query = parse_qs(parsed.query, keep_blank_values=True)
    if parsed.hostname not in ("127.0.0.1", "::1", "localhost") and (
            query.get("sslmode") != ["verify-full"] or {"ssl", "sslrootcert", "sslcert", "sslkey"} & query.keys()):
        raise RuntimeError("Use a verified Operations database connection")
    conn = await asyncpg.connect(url, timeout=10, command_timeout=30)
    try:
        if action == "prepare":
            await conn.execute(backup_sql())
            print("Operations backup schema prepared. Run check --backup with the restricted login.")
        else:
            checks = dict(await conn.fetchrow(BACKUP_CHECK))
            if not all(checks.values()):
                raise RuntimeError("Backup schema or privileges differ from the required deployment")
            print(json.dumps({**checks, "shape": shape_hash(deployment_shape())}))
    finally:
        await conn.close()


async def main(action: str, backup: bool = False) -> None:
    if action == "shape":  # no database: CI compares this build with its base (#1103)
        print("\n".join(deployment_shape()))
        return
    if action == "shape-hash":  # what a PR declares once the owner job has prepared this shape
        print(shape_hash(deployment_shape()))
        return
    if backup:
        return await backup_job(action)
    url, name = os.environ["DATABASE_URL"], os.environ["DB_NAME"]
    parsed = urlsplit(url)
    query = parse_qs(parsed.query, keep_blank_values=True)
    if parsed.hostname not in ("127.0.0.1", "::1", "localhost") and (
            query.get("sslmode") != ["verify-full"] or {"ssl", "sslrootcert", "sslcert", "sslkey"} & query.keys()):
        raise RuntimeError("Use a verified database connection")
    if not re.fullmatch("[a-z_][a-z_0-9]{0,62}", name) or name in ("public", "docstore_internal", "information_schema") or name.startswith("pg_"):
        raise RuntimeError("Specify the exact dedicated database schema")
    client = docstore.AsyncIOMotorClient(url)
    # Its only data writes are its own record in the migrations table (operational metadata, see "The record" in
    # deployment-and-release.md). It never loads the server, so no audit hook is installed: say so by name (#324).
    with docstore.unaudited("owner job: its own record in the migrations table"):
        await _run(client, name, action)


async def _run(client, name: str, action: str) -> None:
    try:
        if action == "prepare":
            await prepare(client[name])
            print(f"Owner preparation complete: {len(shape())} business items, deployment shape {shape_hash(deployment_shape())}. "
                  "Verify with the restricted login, then declare the shape in the PR body.")
        else:
            report = await check(client[name])
            print(json.dumps({**report, "shape": shape_hash(deployment_shape())}))
    finally:
        await client._pool.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "check", "shape", "shape-hash"))
    parser.add_argument("--backup", action="store_true", help="Target the independent Operations schema only")
    args = parser.parse_args()
    try:
        asyncio.run(main(args.action, args.backup))
    except runtime.MigrationNeeded as exc:  # names only schema objects: safe to print, and says what to do (#1103)
        raise SystemExit(f"Database role job failed: {exc}") from None
    except Exception as exc:
        # Connection errors can contain URLs. Even migration logs must not contain credentials.
        raise SystemExit(f"Database role job failed ({type(exc).__name__}). Check owner, grants and migration prerequisites.") from None
