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


def shape() -> list[str]:
    """What the owner job must have prepared for this build, by name: tables, unique and query indexes.
    An entry that is new against the base branch means the owner job runs before the deploy (#1103)."""
    items = {f"table:{t}" for t in runtime.COLLECTIONS | runtime.AUDIT}
    items |= {f"unique:{c}.{f}" for c, f in UNIQUE_FIELDS} | {f"unique:{c}.{f}" for c, f, _ in EXTRA_UNIQUE}
    for coll, keys, name, rule in UNIQUE_RULES:  # a changed definition under the same name is a new entry
        items.add(f"unique:{coll}:{name}:" + hashlib.sha256(json.dumps([keys, rule], sort_keys=True).encode()).hexdigest()[:8])
    for coll, fields in QUERY_INDEXES.items():
        items |= {f"query:{name}" for name, _ in index_specs(coll, fields)}
    return sorted(items)


def _stamp() -> dict:
    return {"commit": os.environ.get("RAILWAY_GIT_COMMIT_SHA") or os.environ.get("GIT_COMMIT") or "unknown",
            "environment": os.environ.get("RAILWAY_ENVIRONMENT_NAME") or os.environ.get("APP_ENV") or "unknown"}


async def record(db, items: list[str]) -> None:
    """The owner job's record: one current row (its shape is what `check` compares) and one small history row."""
    entry = {**_stamp(), "prepared_at": datetime.now(timezone.utc).isoformat(), "result": "complete", "items": len(items)}
    await db.migrations.replace_one({"_id": RECORD}, {"_id": RECORD, **entry, "shape": items}, upsert=True)
    await db.migrations.insert_one({"_id": f"{RECORD}:{entry['prepared_at']}", **entry})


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
    await ensure_query_indexes(db)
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
    await record(db, shape())


async def check(db) -> dict:
    """Verification through the runtime login. No owner impersonation or data returned. Its only write is the
    verification time on the owner job's record."""
    if not db._runtime_only:
        raise RuntimeError("check requires DB_SCHEMA_MODE=runtime")
    await db._ensure_schema(await db.client._pool.get())
    await indexes(db)
    await audit_integrity.install_guard(db)  # runtime path only inspects catalogues
    now = datetime.now(timezone.utc).isoformat()
    last = await db.migrations.find_one({"_id": RECORD}, {"_id": 0})
    if last:  # no record yet: a database prepared before #1103, checked by the catalogue checks above
        if missing := sorted(set(shape()) - set(last.get("shape") or [])):
            raise runtime.MigrationNeeded(
                f"This build needs {len(missing)} schema item(s) that the last owner job (commit {last.get('commit', 'unknown')[:8]}, "
                f"{last.get('environment')}, {last.get('prepared_at')}) did not prepare: " + ", ".join(missing[:12])
                + ". Run the owner job (database_roles.py prepare) before this deploy.")
        await db.migrations.update_one({"_id": RECORD}, {"$set": {"verified_at": now, "verified_commit": _stamp()["commit"]}})
    return {"checked_at": now, "runtime_login": "verified",
            "owner_job": {k: last.get(k) for k in ("commit", "environment", "prepared_at", "result")} if last else "not recorded",
            "missing_query_indexes": await missing_query_indexes(db),
            "tables": len(runtime.COLLECTIONS | runtime.AUDIT), "audit_guard": audit_integrity.STATE["guard"],
            "audit_privilege_problems": audit_integrity.STATE["privilege_problems"]}


async def main(action: str) -> None:
    if action == "shape":  # no database: CI compares this build with its base (#1103)
        print("\n".join(shape()))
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
            print(f"Owner preparation complete ({len(shape())} schema items recorded). Verify with the restricted login.")
        else:
            print(json.dumps(await check(client[name])))
    finally:
        await client._pool.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "check", "shape"))
    try:
        asyncio.run(main(parser.parse_args().action))
    except runtime.MigrationNeeded as exc:  # names only schema objects: safe to print, and says what to do (#1103)
        raise SystemExit(f"Database role job failed: {exc}") from None
    except Exception as exc:
        # Connection errors can contain URLs. Even migration logs must not contain credentials.
        raise SystemExit(f"Database role job failed ({type(exc).__name__}). Check owner, grants and migration prerequisites.") from None
