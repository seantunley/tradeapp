"""Prepare an initialised database as the owner, then check via the actual application login (#365, #642).

Run separately with PYTHONPATH=backend, DATABASE_URL, DB_NAME, AUDIT_APP_ROLE and DB_SCHEMA_MODE.
This job never loads the server, its credentials, seed tasks, legacy cleanup or data repair routines.

`prepare` records what it prepared (the schema shape, commit, environment and time) in the `migrations` table.
`check` names anything this build needs that the last owner job did not prepare, and records when it verified.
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
from query_indexes import QUERY_INDEXES, ensure_query_indexes, index_specs, missing_query_indexes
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
    # No duplicate cleanup. Every unique rule is required, including lazy and governance registrations.
    if failures := await ensure_unique_indexes(db, migrate=set()):
        raise RuntimeError("Required unique index check failed: " + ", ".join(failures))
    for coll, field, options in EXTRA_UNIQUE:
        await db[coll].create_index(field, unique=True, **options)


def _h(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:8]


def _query_specs() -> dict[str, str]:
    """Every required query index and statistics object: name -> definition (CREATE statement)."""
    return {name: sql for coll, fields in QUERY_INDEXES.items() for name, sql in index_specs(coll, fields)}


def shape() -> list[str]:
    """What the owner job must have prepared for this build: every table, unique index and query index, by name and a
    hash of its definition, so a changed definition under the same name is a new entry. An entry that is new against
    the base branch means the owner job runs before the merge (#1103)."""
    items = {f"table:{t}" for t in runtime.COLLECTIONS | runtime.AUDIT}
    items |= {f"unique:{c}.{f}" for c, f in UNIQUE_FIELDS}
    items |= {f"unique:{c}.{f}:{_h(options)}" for c, f, options in EXTRA_UNIQUE}
    items |= {f"unique:{coll}:{name}:{_h([keys, rule])}" for coll, keys, name, rule in UNIQUE_RULES}
    items |= {f"query:{name}:{_h(sql)}" for name, sql in _query_specs().items()}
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


async def record(db, items: list[str], missing: list[str]) -> None:
    """The owner job's record: one current row (`check` compares its shape) and one small history row. Items the
    job could not build are left out of the shape, and the result says incomplete."""
    entry = {**_stamp(), "prepared_at": datetime.now(timezone.utc).isoformat(),
             "result": "incomplete" if missing else "complete", "missing": missing, "shape_hash": shape_hash(items)}
    gone = set(missing)
    prepared = [i for i in items if not (i.startswith("query:") and i.split(":")[1] in gone)]
    await db.migrations.replace_one({"_id": RECORD}, {"_id": RECORD, **entry, "shape": prepared}, upsert=True)
    await db.migrations.insert_one({"_id": f"{RECORD}:{entry['prepared_at']}", **entry})


async def _drop_changed_query_indexes(db, conn) -> list[str]:
    """A query index or statistics object whose definition changed under the same name since the last recorded owner
    job is dropped, so the build below recreates it (CREATE ... IF NOT EXISTS would keep the old one)."""
    last = await db.migrations.find_one({"_id": RECORD}, {"shape": 1})
    before = {i.split(":")[1]: i for i in (last or {}).get("shape") or [] if i.startswith("query:")}
    dropped = []
    for name, sql in _query_specs().items():
        if name in before and before[name] != f"query:{name}:{_h(sql)}":
            kind = "STATISTICS" if sql.startswith("CREATE STATISTICS") else "INDEX CONCURRENTLY"
            await conn.execute(f"DROP {kind} IF EXISTS {docstore._ident(db._schema)}.{docstore._ident(name)}")
            dropped.append(name)
    return dropped


async def prepare(db) -> None:
    """Only an offline, owner-authenticated job can do this. No role creation or password handling."""
    if db._runtime_only:
        raise RuntimeError("prepare requires DB_SCHEMA_MODE=manage")
    role = docstore._ident(runtime.app_role())
    schema = docstore._ident(db._schema)
    pool = await db.client._pool.get()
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
    await docstore.index_builds_done()
    await indexes(db)
    async with docstore._pooled(pool) as conn:  # DROP ... CONCURRENTLY: outside a transaction
        await _drop_changed_query_indexes(db, conn)
    await ensure_query_indexes(db)  # skips everything if another build holds its lock: the check below catches that
    if not await audit_integrity.install_guard(db):
        raise RuntimeError("The owner could not establish the audit guard")
    async with docstore._pooled(pool) as conn, conn.transaction():
        await runtime.check_role(conn, owner=True)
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
    # Complete only when every required object is in the catalogue and valid: a contended lock or a failed build
    # leaves query indexes out, and then the record says incomplete and the job fails.
    missing = await missing_query_indexes(db)
    await record(db, shape(), missing)
    if missing:
        raise runtime.MigrationNeeded("Owner job incomplete, query indexes not built: " + ", ".join(missing[:12])
                                      + ". Another build may hold the lock, or a build failed (see the log). Run prepare again.")


async def check(db) -> dict:
    """Verification through the runtime login. No owner impersonation or data returned. Its only write is the
    verification time on the owner job's record, after everything required is present and valid."""
    if not db._runtime_only:
        raise RuntimeError("check requires DB_SCHEMA_MODE=runtime")
    await db._ensure_schema(await db.client._pool.get())
    await indexes(db)
    await audit_integrity.install_guard(db)  # runtime path only inspects catalogues
    if missing_query := await missing_query_indexes(db):  # required, not optional: they are in the shape
        raise runtime.MigrationNeeded("Required query indexes are missing or invalid: " + ", ".join(missing_query[:12])
                                      + ". Run the owner job (database_roles.py prepare) before this deploy.")
    now = datetime.now(timezone.utc).isoformat()
    last = await db.migrations.find_one({"_id": RECORD}, {"_id": 0})
    shown = _shown(last) if last else None
    if last:  # no record yet: a database prepared before #1103, checked by the catalogue checks above
        if missing := sorted(set(shape()) - set(last.get("shape") or [])):
            raise runtime.MigrationNeeded(
                f"This build needs {len(missing)} schema item(s) that the last owner job (commit {shown['commit'][:8]}, "
                f"{shown['environment']}, {shown['prepared_at']}, {shown['result']}) did not prepare: "
                + ", ".join(missing[:12]) + ". Run the owner job (database_roles.py prepare) before this deploy.")
        await db.migrations.update_one({"_id": RECORD}, {"$set": {"verified_at": now, "verified_commit": _stamp()["commit"]}})
    return {"checked_at": now, "runtime_login": "verified", "owner_job": shown or "not recorded",
            "missing_query_indexes": [],
            "tables": len(runtime.COLLECTIONS | runtime.AUDIT), "audit_guard": audit_integrity.STATE["guard"],
            "audit_privilege_problems": audit_integrity.STATE["privilege_problems"]}


async def main(action: str) -> None:
    if action == "shape":  # no database: CI compares this build with its base (#1103)
        print("\n".join(shape()))
        return
    if action == "shape-hash":  # what a PR declares once the owner job has prepared this shape
        print(shape_hash(shape()))
        return
    url, name = os.environ["DATABASE_URL"], os.environ["DB_NAME"]
    parsed = urlsplit(url)
    query = parse_qs(parsed.query, keep_blank_values=True)
    if parsed.hostname not in ("127.0.0.1", "::1", "localhost") and (
            query.get("sslmode") != ["verify-full"] or {"ssl", "sslrootcert", "sslcert", "sslkey"} & query.keys()):
        raise RuntimeError("Use a verified database connection")
    if not re.fullmatch("[a-z_][a-z_0-9]{0,62}", name) or name in ("public", "docstore_internal", "information_schema") or name.startswith("pg_"):
        raise RuntimeError("Specify the exact dedicated database schema")
    client = docstore.AsyncIOMotorClient(url)
    try:
        if action == "prepare":
            await prepare(client[name])
            print(f"Owner preparation complete: {len(shape())} schema items, shape {shape_hash(shape())}. "
                  "Verify with the restricted login, then declare the shape in the PR body.")
        else:
            print(json.dumps(await check(client[name])))
    finally:
        await client._pool.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "check", "shape", "shape-hash"))
    try:
        asyncio.run(main(parser.parse_args().action))
    except runtime.MigrationNeeded as exc:  # names only schema objects: safe to print, and says what to do (#1103)
        raise SystemExit(f"Database role job failed: {exc}") from None
    except Exception as exc:
        # Connection errors can contain URLs. Even migration logs must not contain credentials.
        raise SystemExit(f"Database role job failed ({type(exc).__name__}). Check owner, grants and migration prerequisites.") from None
