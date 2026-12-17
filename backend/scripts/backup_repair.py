"""Development owner approves one exact plan offline. The web service has no owner credentials."""
import argparse
import asyncio
import os
import re
import ssl
import time
from contextlib import asynccontextmanager
from urllib.parse import parse_qs, urlsplit

import asyncpg
import docstore
from core import backup_preflight as reader, backup_store as store


def require(value):
    if not value:
        raise ValueError("Request or reader plan changed. Check the development database and run Check now.")


async def apply(conn, revision):
    async with conn.transaction():
        await conn.execute("SET LOCAL lock_timeout = '3s'")
        require(await conn.fetchval("""SELECT current_user=session_user AND nspowner=current_user::regrole
            FROM pg_namespace WHERE nspname='tradeapp'"""))
        plan = await reader.inspect(conn)
        require(plan["status"] == "missing" and plan["revision"] == revision)
        for item in plan["missing"]:
            table = '"tradeapp".' + docstore._ident(item["table"])
            await conn.execute(f"LOCK TABLE {table} IN ACCESS SHARE MODE")
            sequence = item["kind"] == "sequence"
            target = await conn.fetchval("SELECT pg_get_serial_sequence($1,'seq')", table) if sequence else table
            # Obtain the identifier from the catalogue with server-side quoting, never from the request.
            name = await conn.fetchval("""
                SELECT format('%I.%I',n.nspname,c.relname) FROM pg_class c
                JOIN pg_namespace n ON c.relnamespace=n.oid WHERE c.oid=to_regclass($1)
                AND n.nspname='tradeapp' AND c.relowner=current_user::regrole AND c.relkind::text=$2
            """, target, "S" if sequence else "r")
            require(name)
            kind = "SEQUENCE" if sequence else "TABLE"
            await conn.execute(f"GRANT SELECT ON {kind} {name} TO tradeapp_backup")
        require((await reader.inspect(conn))["status"] == "ok")


@asynccontextmanager
async def journal_connection():
    # Do not boot the API or require its signing keys in an owner process.
    url = os.environ["OPS_DATABASE_URL"]
    parsed = urlsplit(url)
    require(parsed.hostname and parsed.path == "/tradeapp_ops" and
            parse_qs(parsed.query) == {"sslmode": ["verify-full"]})
    conn = await asyncpg.connect(url, ssl=ssl.create_default_context(), timeout=5, command_timeout=10)
    try:
        require(await conn.fetchval("""SELECT current_database()='tradeapp_ops'
            AND current_user='tradeapp_ops_app' AND session_user=current_user
            AND NOT has_table_privilege('backup.journal','UPDATE,DELETE,TRUNCATE,TRIGGER')
            AND NOT has_any_column_privilege('backup.journal','UPDATE')"""))
        yield conn
    finally:
        await conn.close()


async def approve(request, revision):
    require(os.getenv("APP_STAGE") == "development" and os.getenv("DB_NAME") == "tradeapp"
            and os.getenv("DB_SCHEMA_MODE") == "manage")
    require(re.fullmatch("[a-f0-9]{32}", request) and re.fullmatch("[a-f0-9]{64}", revision))
    url = os.environ["DATABASE_URL"]
    parsed = urlsplit(url)
    require(parsed.hostname and parsed.path == "/tradeapp" and parse_qs(parsed.query) == {"sslmode": ["verify-full"]})
    async with journal_connection() as journal, journal.transaction():
        require(await store.verify(journal))
        require(await journal.fetchval("""SELECT EXISTS(SELECT 1 FROM backup.journal
            WHERE source='operator' AND kind='repair' AND result='requested' AND detail->>'request'=$1
            AND run=$2 AND occurred BETWEEN $3::bigint-600 AND $3::bigint)""", request, revision, int(time.time())))
        require(await store.claim(journal, "repair-" + request, 3600))
        await store.append(journal, [store.event("operator", "repair", "approved", actor="owner",
                                                 run=revision, request=request)])
    result = "failed"
    try:
        conn = await asyncpg.connect(url, ssl=ssl.create_default_context(), timeout=5, command_timeout=10)
        try:
            await apply(conn, revision)
            result = "applied"
        finally:
            await conn.close()
    finally:
        async with journal_connection() as journal:
            await store.append(journal, [store.event("operator", "repair", result, actor="owner",
                                                     run=revision, request=request)])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("request")
    parser.add_argument("revision")
    args = parser.parse_args()
    try:
        asyncio.run(approve(args.request, args.revision))
    except Exception:
        raise SystemExit("Repair unconfirmed. Inspect Backup Logs and run Check now before retrying.") from None
    print("Reader grants verified. Run Check now before copying.")
