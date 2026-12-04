"""Reports over the audit trail and the system log (#292): the questions an admin asks of a period, answered as
tables instead of read entry by entry.

    activity        who did what: named actions, changes by person and by dealership
    access          sign-in failures, locks, password and factor changes, refused requests
    data_handling   deletions, bulk changes, downloads and exports, the trash, changes to the trail itself
    admin_actions   everything admin and staff accounts changed
    system_health   errors and warnings by area, new kinds of error, findings raised, notices not delivered

Every report is one shape (title, period, sections of columns and rows), so the screen and the CSV export are each
written once. Grouping is done in SQL over the stored JSON; the field names are fixed here, never taken from a
request. A weekly summary of the headline numbers is e-mailed to admins on Monday morning."""
from __future__ import annotations

import csv
import hashlib
import html
import io
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

import docstore
import governance

logger = logging.getLogger("audit.reports")
REPORTS = {
    "activity": ("Activity summary", "Who did what: named actions, changes by person and by dealership."),
    "access": ("Sign-in and access", "Failed sign-ins, locks, password and second-factor changes, refused requests."),
    "data_handling": ("Data handling", "Deletions, bulk changes, downloads and exports, the trash, and changes to the trail itself."),
    "admin_actions": ("Admin actions", "Everything admin and staff accounts changed."),
    "system_health": ("System health", "Errors and warnings by area, new kinds of error, findings raised, notices not delivered."),
}
MAX_DAYS = 366
TOP = 50
A, L = governance.AUDIT_COLLECTION, governance.SYSTEM_LOG_COLLECTION


def period(since: Optional[str], until: Optional[str], now: Optional[datetime] = None) -> tuple[str, str]:
    """The report's period as two ISO instants: the last 7 days unless given. ValueError on a date that can't be read
    or a period that is backwards or longer than MAX_DAYS."""
    now = now or datetime.now(timezone.utc)

    def read(value: Optional[str], default: datetime) -> datetime:
        if not value:
            return default
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    end = read(until, now)
    start = read(since, end - timedelta(days=7))
    if start >= end:
        raise ValueError("The period ends before it starts.")
    if end - start > timedelta(days=MAX_DAYS):
        raise ValueError(f"A report covers at most {MAX_DAYS} days.")
    return start.isoformat(), end.isoformat()


def _col(field: str) -> str:
    """`actor_name` -> doc->>'actor_name'; `details.status` -> doc->'details'->>'status'. Names are fixed in this file."""
    parts = field.split(".")
    assert all(p.replace("_", "").isalnum() for p in parts), field
    return "doc" + "".join(f"->'{p}'" for p in parts[:-1]) + f"->>'{parts[-1]}'"


async def _group(db, collection: str, by: list[str], since: str, until: str, where: str = "", args: tuple = (),
                 time_field: str = "at", limit: int = TOP) -> list[list]:
    """Rows of [value per `by` field..., count], biggest first."""
    coll = db[collection]
    pool = await coll._conn_pool()
    cols = ", ".join(f"coalesce({_col(f)}, '')" for f in by)
    sql = (f"SELECT {cols}, count(*) AS n FROM {coll._tbl} WHERE {_col(time_field)} >= $1 AND {_col(time_field)} < $2"
           + (f" AND ({where})" if where else "") + f" GROUP BY {', '.join(str(i + 1) for i in range(len(by)))} ORDER BY n DESC LIMIT {int(limit)}")
    async with docstore._pooled(pool) as conn:
        return [list(r.values()) for r in await conn.fetch(sql, since, until, *args)]


def _section(title: str, columns: list[str], rows: list[list], note: str = "") -> dict:
    return {"title": title, "columns": columns, "rows": rows, **({"note": note} if note else {})}


async def _activity(db, s, u) -> list[dict]:
    return [
        _section("Named actions", ["Action", "Count"],
                 await _group(db, A, ["event"], s, u, "doc->>'op' = 'event' AND doc->>'event' <> 'api.request'")),
        _section("Changes made, by person", ["Person", "Role", "Requests that changed something"],
                 await _group(db, A, ["actor_name", "actor_role"], s, u,
                              "doc->>'event' = 'api.request' AND doc->>'method' <> 'GET' AND doc->>'actor_type' = 'user'")),
        _section("Records changed, by dealership", ["Dealership", "Record type", "Changes"],
                 await _group(db, A, ["dealership_id", "collection"], s, u,
                              "doc->>'op' IN ('insert','update','delete') AND coalesce(doc->>'dealership_id','') <> ''")),
        _section("Work done by background jobs and scripts", ["Job", "Record type", "Changes"],
                 await _group(db, A, ["actor_name", "collection"], s, u, "doc->>'actor_type' = 'system' AND doc->>'op' <> 'event'")),
    ]


async def _access(db, s, u) -> list[dict]:
    return [
        _section("Failed sign-ins, by account", ["Account", "Failures"],
                 await _group(db, A, ["details.email"], s, u, "doc->>'event' = 'auth.login_failed'")),
        _section("Failed sign-ins, by address", ["Address", "Failures"],
                 await _group(db, A, ["ip"], s, u, "doc->>'event' = 'auth.login_failed'")),
        _section("Sign-in locks", ["User id", "Locks"], await _group(db, A, ["entity_id"], s, u, "doc->>'event' = 'auth.locked'")),
        _section("Password and second-factor changes", ["Event", "Count"],
                 await _group(db, A, ["event"], s, u, "doc->>'event' LIKE 'auth.%' AND doc->>'event' NOT IN "
                                                      "('auth.login','auth.login_failed','auth.logout','auth.locked')")),
        _section("Refused requests (401 and 403)", ["Person", "Path", "Status", "Count"],
                 await _group(db, A, ["actor_name", "path", "details.status"], s, u,
                              "doc->>'event' = 'api.request' AND doc->'details'->>'status' IN ('401','403')")),
        _section("Successful sign-ins, by person", ["Person", "Role", "Sign-ins"],
                 await _group(db, A, ["actor_name", "actor_role"], s, u, "doc->>'event' = 'auth.login'")),
    ]


async def _data_handling(db, s, u) -> list[dict]:
    bulk = await db[A].find({"op": {"$in": ["bulk_delete", "bulk_update", "bulk_insert", "drop"]}, "at": {"$gte": s, "$lt": u}},
                            {"_id": 0, "at": 1, "actor_name": 1, "op": 1, "collection": 1, "count": 1}).sort("at", -1).to_list(200)
    return [
        _section("Deletions, by person and record type", ["Person", "Record type", "How", "Count"],
                 await _group(db, A, ["actor_name", "collection", "op"], s, u, "doc->>'op' IN ('delete','bulk_delete','drop')")),
        _section("Bulk changes and dropped collections", ["When", "Person", "What", "Record type", "Records"],
                 [[b.get("at"), b.get("actor_name"), b.get("op"), b.get("collection"), b.get("count")] for b in bulk]),
        _section("Downloads and exports, by person", ["Person", "Documents"],
                 await _group(db, A, ["actor_name"], s, u, "doc->>'event' = 'api.request' AND doc->>'method' = 'GET' "
                                                           "AND doc->'details'->>'status' = '200'")),
        _section("Most downloaded", ["Path", "Times"],
                 await _group(db, A, ["path"], s, u, "doc->>'event' = 'api.request' AND doc->>'method' = 'GET' "
                                                     "AND doc->'details'->>'status' = '200'")),
        _section("The trash", ["Event", "Person", "Count"],
                 await _group(db, A, ["event", "actor_name"], s, u, "doc->>'event' LIKE 'trash.%'")),
        _section("Changes to the audit trail itself, and scripts", ["Event or script", "Person", "Count"],
                 await _group(db, A, ["event", "actor_name"], s, u,
                              "doc->>'event' = 'audit.maintenance' OR doc->>'actor_name' LIKE 'script:%'")),
    ]


async def _admin_actions(db, s, u) -> list[dict]:
    staff = "doc->>'actor_role' IN ('admin','staff')"
    return [
        _section("Changes by admin and staff accounts", ["Person", "Method", "Path", "Count"],
                 await _group(db, A, ["actor_name", "method", "path"], s, u, f"{staff} AND doc->>'event' = 'api.request' AND doc->>'method' <> 'GET'", limit=200)),
        _section("Named actions by admin and staff", ["Action", "Person", "Count"],
                 await _group(db, A, ["event", "actor_name"], s, u, f"{staff} AND doc->>'op' = 'event' AND doc->>'event' <> 'api.request'", limit=200)),
        _section("Admin and staff sign-ins, by address", ["Person", "Address", "Sign-ins"],
                 await _group(db, A, ["actor_name", "ip"], s, u, f"{staff} AND doc->>'event' = 'auth.login'")),
    ]


async def _system_health(db, s, u) -> list[dict]:
    from core import log_scans, notify_outbox
    return [
        _section("Errors and warnings, by area", ["Level", "Area", "Count"], await _group(db, L, ["level", "scope"], s, u)),
        _section("New kinds of error in this period", ["Error", "Times seen"],
                 [[r[0], r[1]] for r in await _group(db, log_scans.KNOWN_ERRORS, ["signature", "count"], s, u, time_field="first_seen")]),
        _section("Findings raised", ["Severity", "Rule", "Status", "Count"],
                 await _group(db, log_scans.FINDINGS, ["severity", "rule", "status"], s, u, time_field="first_seen")),
        _section("Notices not delivered", ["Channel", "Count"],
                 await _group(db, notify_outbox.COLL, ["channel"], s, u, "doc->>'status' = 'dead'", time_field="created_at")),
        _section("Errors reported by the app", ["Platform", "Count"],
                 await _group(db, L, ["scope"], s, u, "doc->>'scope' LIKE 'client.%'")),
    ]


_BUILDERS = {"activity": _activity, "access": _access, "data_handling": _data_handling, "admin_actions": _admin_actions,
             "system_health": _system_health}


async def run(db, name: str, since: Optional[str] = None, until: Optional[str] = None) -> dict:
    if name not in REPORTS:
        raise KeyError(name)
    s, u = period(since, until)
    title, description = REPORTS[name]
    return {"name": name, "title": title, "description": description, "since": s, "until": u,
            "generated_at": datetime.now(timezone.utc).isoformat(), "sections": await _BUILDERS[name](db, s, u)}


def _cell(value) -> str:
    """A CSV cell that a spreadsheet won't run as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def to_csv(report: dict) -> str:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow([report["title"], f"{report['since']} to {report['until']}"])
    for section in report["sections"]:
        w.writerow([])
        w.writerow([_cell(section["title"])])
        w.writerow([_cell(c) for c in section["columns"]])
        for row in section["rows"]:
            w.writerow([_cell(v) for v in row])
    return out.getvalue()


def rows_to_csv(columns: list[str], items: list[dict]) -> str:
    """A filtered list (audit entries, log lines) as CSV: one row per item, nested values as JSON text."""
    import json
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(columns)
    for item in items:
        w.writerow([_cell(json.dumps(v, default=str) if isinstance(v, (dict, list)) else v) for v in (item.get(c) for c in columns)])
    return out.getvalue()


# ----------------------------------------------------------------------------- the weekly summary e-mail

WEEKLY_HOUR = 7  # Monday, from this local hour


async def weekly_summary(db, now: Optional[datetime] = None) -> int:
    """On Monday morning (local time), once a week: the last 7 days' headline numbers to every active admin.
    Returns how many e-mails were queued (0 when it isn't time, or it has been sent)."""
    from core import log_scans, notify_outbox
    now = now or datetime.now(timezone.utc)
    local = now.astimezone(ZoneInfo(log_scans.TIMEZONE))
    if local.weekday() != 0 or local.hour < WEEKLY_HOUR:
        return 0
    week = local.strftime("%G-W%V")
    s, u = period(None, None, now)

    async def count(collection, flt):
        return await db[collection].count_documents({**flt, "at": {"$gte": s, "$lt": u}})
    numbers = [
        ("Failed sign-ins", await count(A, {"event": "auth.login_failed"})),
        ("Sign-in locks", await count(A, {"event": "auth.locked"})),
        ("Records deleted", await count(A, {"op": {"$in": ["delete", "bulk_delete"]}})),
        ("Bulk changes", await count(A, {"op": {"$in": ["bulk_delete", "bulk_update"]}})),
        ("Permanent purges from the trash", await count(A, {"event": "trash.purged"})),
        ("Errors", await count(L, {"level": {"$in": ["ERROR", "CRITICAL"]}})),
        ("Warnings", await count(L, {"level": "WARNING"})),
        ("Findings still open", await db[log_scans.FINDINGS].count_documents({"status": "open"})),
        ("Serious findings still open", await db[log_scans.FINDINGS].count_documents({"status": "open", "severity": {"$in": ["critical", "high"]}})),
    ]
    extra = [a.strip() for a in os.environ.get("AUDIT_ALERT_EMAILS", "").split(",") if a.strip()]
    admins = [x["email"] for x in await db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "email": 1}).to_list(50)
              if x.get("email")]
    rows = "".join(f"<tr><td>{html.escape(k)}</td><td align='right'><b>{v}</b></td></tr>" for k, v in numbers)
    payload = {"subject": f"TradeAPP audit and logs: week {week}",
               "html": f"<p>The last 7 days, to {local.strftime('%A %d %B %Y %H:%M')}.</p><table cellpadding='6'>{rows}</table>"
                       "<p>The full reports are in the admin cockpit under Audit and logs, Reports.</p>"}
    queued = 0
    for address in sorted(set(admins + extra)):
        key = f"audit-weekly:{week}:{hashlib.sha256(address.encode()).hexdigest()[:12]}"  # the key makes it once a week
        queued += bool(await notify_outbox.enqueue(key, "email", address, payload))
    if queued:
        notify_outbox.kick()
        logger.info("Audit weekly summary queued for %d admin(s), week %s", queued, week)
    return queued


def start(db, background: set) -> None:
    from core import job_loop
    job_loop.start("audit_weekly_summary", 3600, lambda: weekly_summary(db), background, logger)
