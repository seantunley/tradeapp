"""Read the catalogue as the app login. Never use backup credentials in the API."""
import asyncio
import hashlib
import json
import time
from datetime import datetime

from docstore import runtime
from core import backup_store as store
from core.noc_diagnostics import test

ROLE = "tradeapp_backup"
SCHEMA = "tradeapp"


async def inspect(conn):
    safe = await conn.fetchval("""
        SELECT current_database() = 'tradeapp' AND rolcanlogin
          AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
          AND 'default_transaction_read_only=on'=ANY(rolconfig)
          AND has_schema_privilege(r.oid,$1,'USAGE') AND NOT has_schema_privilege(r.oid,$1,'CREATE')
          AND has_schema_privilege(r.oid,'docstore_internal','USAGE')
          AND NOT has_schema_privilege(r.oid,'docstore_internal','CREATE')
        FROM pg_roles r WHERE rolname=$2 AND rolname<>current_user AND rolname<>session_user
    """, SCHEMA, ROLE)
    if not safe:
        return {"status": "unsafe"}
    rows = await conn.fetch("""
        SELECT n.nspname AS ns, c.relname AS name, c.relkind='S' AS seq, c.oid,
            CASE WHEN c.relkind='S' THEN has_sequence_privilege(r.oid,c.oid,'SELECT')
                 ELSE has_table_privilege(r.oid,c.oid,'SELECT') END AS readable,
            CASE WHEN c.relkind='S' THEN has_sequence_privilege(r.oid,c.oid,'USAGE,UPDATE')
                 ELSE has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')
                      OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE') END AS writable,
            CASE WHEN c.relkind='S' THEN parent.relname ELSE c.relname END AS collection
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_roles r ON r.rolname=$2
        LEFT JOIN pg_depend d ON c.relkind='S' AND d.classid='pg_class'::regclass AND d.objid=c.oid
            AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i') AND d.refobjsubid>0
        LEFT JOIN pg_class parent ON parent.oid=d.refobjid AND parent.relnamespace=n.oid
        WHERE n.nspname IN ($1,'docstore_internal') AND c.relkind IN ('r','S')
        ORDER BY n.nspname,c.relname
    """, SCHEMA, ROLE)
    return classify(rows)


def classify(rows):
    known = runtime.COLLECTIONS | runtime.AUDIT
    missing = [r for r in rows if not r["readable"]]
    safe = not any(r["writable"] for r in rows)
    registered = {r["name"] for r in rows if r["ns"] == SCHEMA and not r["seq"]}
    reviewable = all(r["ns"] == SCHEMA and r["collection"] in known for r in missing)
    status = ("unsafe" if not safe else "review" if not known <= registered or not reviewable
              else "missing" if missing else "ok")
    result = {"status": status, "write": not safe}
    for seq, key in ((False, "tables"), (True, "sequences")):
        group = [r for r in rows if r["seq"] == seq]
        result[key] = [sum(bool(r["readable"]) for r in group), len(group)]
    if status == "missing":
        # Only registered names, never untrusted catalogue text or SQL, enter the dashboard.
        result["missing"] = [{"table": r["collection"], "kind": "sequence" if r["seq"] else "table"}
                             for r in missing]
        result["revision"] = hashlib.sha256(json.dumps([(r["oid"], r["name"]) for r in missing]).encode()).hexdigest()
    return result


async def current():
    from core.db import db
    try:
        async with asyncio.timeout(5):
            pool = await db.client._pool.get()
            async with pool.acquire() as conn, conn.transaction(readonly=True):
                if db._schema != SCHEMA:
                    return {"status": "unavailable"}
                return await inspect(conn)
    except Exception:  # silent-ok: unknown must never imply missing permissions or enable a repair
        return {"status": "unavailable"}


def report(data, *, allow_plan=False):
    status = data["status"]
    rows = [test("Database catalogue", "Unavailable" if status == "unavailable" else "Connected",
                 None if status == "unavailable" else True, "Check application database connectivity.")]
    for key, label in (("tables", "Tables readable"), ("sequences", "Sequences readable")):
        if key in data:
            readable, count = data[key]
            rows.append(test(label, f"{readable} of {count}", readable == count, "Check missing SELECT permissions."))
    if "write" in data:
        rows.append(test("Backup write access", "Detected" if data["write"] else "None", not data["write"],
                         "Remove write privileges before copying."))
    if status in ("unsafe", "review"):
        rows.append(test("Reader and schema", "Owner review", False,
                         "Check login restrictions and unregistered tables. Automatic repair is blocked."))
    # Explicit response contract. Never forward arbitrary collector fields to a browser.
    result = {"checks": rows, "status": status, "at": data.get("at")}
    if allow_plan and status == "missing":
        objects = data.get("missing") or []
        known = runtime.COLLECTIONS | runtime.AUDIT
        revision = data.get("revision")
        if (isinstance(revision, str) and len(revision) == 64
                and all(c in "0123456789abcdef" for c in revision)
                and objects and all(o.get("table") in known and o.get("kind") in ("table", "sequence") for o in objects)):
            result["missing"] = [{"table": o["table"], "kind": o["kind"]} for o in objects]
            result["revision"] = revision
    return result


async def probe(actor="collector"):
    at = int(time.time())
    data = await current()
    data["at"] = at
    async with store.connection() as conn, conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext('backup-controls'))")
        previous = await store.state(conn, "preflight")
        if previous.get("at", 0) > at:
            return previous
        if data["status"] == "ok":
            data["success"] = at
        elif previous.get("success"):
            data["success"] = previous["success"]
        await store.put(conn, "preflight", data)
        await store.append(conn, [store.event("preflight", "preflight", data["status"], actor=actor,
                                              tables=data.get("tables"), sequences=data.get("sequences"))])
    return data


async def migration_due(last):
    """Compare only the latest owner record timestamp, never read migration payloads into the journal."""
    from core.db import db
    try:
        async with asyncio.timeout(2):
            row = await db.migrations.find_one({"_id": "owner_job"}, {"prepared_at": 1})
            return bool(row and datetime.fromisoformat(row["prepared_at"]).timestamp() > last)
    except Exception:  # silent-ok: run the bounded catalogue probe if the marker cannot be read
        return True


async def scheduled(now):
    # Check once on first use and once per day in the quarter-hour before the 23:00 UTC copy.
    due = 81900 <= now % 86400 < 82800
    async with store.connection() as conn:
        prior = await store.state(conn, "preflight")
        recent = prior and not due and 0 <= now - prior["at"] < (900 if prior["status"] != "ok" else 21600)
        # The marker touches the application database. Leave room for idle compute to suspend.
        # Operations requires two distinct observations. Confirm one failed daily probe
        # before the scheduled copy without polling the primary throughout the day.
        if due and prior.get("status") in ("missing", "review", "unsafe", "unavailable") and (
                81900 <= prior["at"] % 86400 < 82800 and 300 <= now-prior["at"] < 900):
            if not await store.claim(conn, "preflight-confirm", 1800):
                return
        elif recent:
            if now - prior["at"] < 3600 or not await store.claim(conn, "preflight-marker", 3600):
                return
        elif not await store.claim(conn, "preflight-daily" if due else "preflight-auto", 1800 if due else 300):
            return
    if not recent or await migration_due(prior["at"]):
        await probe()
