"""Prepare an initialised database as the owner, then check via the actual application login (#365, #642).

Run separately with PYTHONPATH=backend, DATABASE_URL, DB_NAME, AUDIT_APP_ROLE and DB_SCHEMA_MODE.
This job never loads the server, its credentials, seed tasks, legacy cleanup or data repair routines.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit

import docstore
from core import audit_integrity
from docstore import runtime
from query_indexes import ensure_query_indexes, missing_query_indexes
from unique_indexes import ensure_unique_indexes


async def indexes(db) -> None:
    # No duplicate cleanup. Every unique rule is required, including lazy and governance registrations.
    if failures := await ensure_unique_indexes(db, migrate=set()):
        raise RuntimeError("Required unique index check failed: " + ", ".join(failures))
    await db.audit_events.create_index("id", unique=True, name="uniq_id", partialFilterExpression={"id": {"$type": "string"}})
    await db.passkeys.create_index("credential_id", unique=True)
    await db.login_lock_notices.create_index("id", unique=True)
    await db.public_submissions.create_index("reference", unique=True)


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


async def check(db) -> dict:
    """Read-only verification through the runtime login. No owner impersonation or data returned."""
    if not db._runtime_only:
        raise RuntimeError("check requires DB_SCHEMA_MODE=runtime")
    await db._ensure_schema(await db.client._pool.get())
    await indexes(db)
    await audit_integrity.install_guard(db)  # runtime path only inspects catalogues
    return {"checked_at": datetime.now(timezone.utc).isoformat(), "runtime_login": "verified",
            "missing_query_indexes": await missing_query_indexes(db),
            "tables": len(runtime.COLLECTIONS | runtime.AUDIT), "audit_guard": audit_integrity.STATE["guard"],
            "audit_privilege_problems": audit_integrity.STATE["privilege_problems"]}


async def main(action: str) -> None:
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
            print("Owner preparation complete. Verify with the restricted login before switching.")
        else:
            print(json.dumps(await check(client[name])))
    finally:
        await client._pool.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "check"))
    try:
        asyncio.run(main(parser.parse_args().action))
    except Exception as exc:
        # Connection errors can contain URLs. Even migration logs must not contain credentials.
        raise SystemExit(f"Database role job failed ({type(exc).__name__}). Check owner, grants and migration prerequisites.") from None
