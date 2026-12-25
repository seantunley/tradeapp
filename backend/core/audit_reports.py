"""Reports over the audit trail and the system log (#292): the questions an admin asks of a period, answered as
tables instead of read entry by entry.

    activity        who did what: named actions, changes by person and by dealership
    access          sign-in failures, locks, password and factor changes, refused requests
    data_handling   deletions, bulk changes, downloads and exports, the trash, changes to the trail itself
    admin_actions   everything admin and staff accounts changed
    system_health   errors and warnings by area, new kinds of error, findings raised, notices not delivered

Every report is one shape (title, period, sections of columns and rows), so the screen and the CSV export are each
written once. Grouping is done in SQL over the stored JSON; the field names are fixed here, never taken from a
request. A weekly summary of the headline numbers is e-mailed to admins from Monday morning.

What a number counts is said in its column: a request to change something is not a change (it may have been refused
or failed, and those are counted apart), and an audit entry is not always one record (a bulk change is one entry
for many), so deletions and background work count records."""
from __future__ import annotations

import csv
import hashlib
import html
import io
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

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
        # Stored times are text in UTC (+00:00) and are compared as text, so a bound in another zone is converted:
        # 2026-12-01T00:00+02:00 is 2026-11-30T22:00+00:00, the same instant.
        return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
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


RECORDS = "sum(coalesce(nullif(doc->>'count', '')::bigint, 1))"  # a bulk or drop entry stands for `count` records, any other for one
# A bulk update or delete is stored as one summary entry (with `count`) AND one entry per record (each carrying the
# summary's `bulk_id`, #285). Counting records takes the summary and leaves its per-record entries out, or every
# record in a bulk change would be counted twice. A summary whose values were not kept, a drop, and an ordinary
# single change have no such entries and count as themselves.
NOT_BULK_DETAIL = "NOT (doc ? 'bulk_id')"
# A bulk summary that is the only record of its changes (a bulk insert, reference data, or over the cap for keeping
# each record): count it, by its `count`. Entries from before `per_record` existed are judged by what they carry.
SUMMARY_ONLY = ("(doc->>'op' LIKE 'bulk\\_%' AND (doc->>'per_record' = 'false' OR (NOT (doc ? 'per_record') AND "
                "(doc->>'op' = 'bulk_insert' OR doc ? 'values_not_kept'))))")
OK = "coalesce(nullif(doc->'details'->>'status', '')::int, 0) < 400"  # the request was carried out
REFUSED_OR_FAILED = "coalesce(nullif(doc->'details'->>'status', '')::int, 0) >= 400"


async def _group(db, collection: str, by: list[str], since: str, until: str, where: str = "", args: tuple = (),
                 time_field: str = "at", limit: int = TOP, measures: tuple = ("count(*)",), order: str = "") -> list[list]:
    """Rows of [value per `by` field..., one number per measure], biggest first by the first measure (or `order`).
    `measures` and `order` are SQL fixed in this file (count(*), RECORDS, a count with a FILTER), never request text."""
    coll = db[collection]
    pool = await coll._conn_pool()
    cols = ", ".join(f"coalesce({_col(f)}, '')" for f in by)
    numbers = ", ".join(f"{m} AS m{i}" for i, m in enumerate(measures))
    # "total": by all the measures added together (carried out + refused or failed)
    ordering = " + ".join(f"({m})" for m in measures) + " DESC" if order == "total" else (order or "m0 DESC")
    sql = (f"SELECT {cols}, {numbers} FROM {coll._tbl} WHERE {_col(time_field)} >= $1 AND {_col(time_field)} < $2"
           + (f" AND ({where})" if where else "") + f" GROUP BY {', '.join(str(i + 1) for i in range(len(by)))} "
           f"ORDER BY {ordering} LIMIT {int(limit)}")
    async with docstore._pooled(pool) as conn:
        return [[int(v) if isinstance(v, (int, float)) or type(v).__name__ == "Decimal" else v for v in r.values()]
                for r in await conn.fetch(sql, since, until, *args)]


def _filtered(condition: str) -> str:
    return f"count(*) FILTER (WHERE {condition})"


def _section(title: str, columns: list[str], rows: list[list], note: str = "") -> dict:
    return {"title": title, "columns": columns, "rows": rows, **({"note": note} if note else {})}


async def _activity(db, s, u) -> list[dict]:
    return [
        _section("Named actions", ["Action", "Count"],
                 await _group(db, A, ["event"], s, u, "doc->>'op' = 'event' AND doc->>'event' <> 'api.request'")),
        _section("Requests to change something, by person", ["Person", "Role", "Carried out", "Refused or failed"],
                 await _group(db, A, ["actor_name", "actor_role"], s, u,
                              "doc->>'event' = 'api.request' AND doc->>'method' <> 'GET' AND doc->>'actor_type' = 'user'",
                              measures=(_filtered(OK), _filtered(REFUSED_OR_FAILED)), order="total"),
                 note="A request is counted as carried out when the server answered below 400. One request can change "
                      "several records, or none; the records themselves are counted in the next table."),
        _section("Records changed, by dealership", ["Dealership", "Record type", "Records created, changed or deleted"],
                 [[r[0] or "Several dealerships, or none", *r[1:]] for r in await _group(
                     db, A, ["dealership_id", "collection"], s, u,
                     f"(doc->>'op' IN ('insert','update','delete') AND coalesce(doc->>'dealership_id','') <> '') OR {SUMMARY_ONLY}",
                     measures=(RECORDS,))],
                 note="Each record once: a change to one record, each record of a bulk change that keeps one entry per "
                      "record, and a bulk change kept as a summary only (a bulk insert, or more records than are kept "
                      "one by one) by its count. A summary covering several dealerships is shown as \"Several "
                      "dealerships, or none\"."),
        _section("Work done by background jobs and scripts", ["Job", "Record type", "Records"],
                 await _group(db, A, ["actor_name", "collection"], s, u,
                              f"doc->>'actor_type' = 'system' AND doc->>'op' <> 'event' AND {NOT_BULK_DETAIL}", measures=(RECORDS,)),
                 note="A change to many records at once is one audit entry; this counts the records in it."),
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
        _section("Deletions, by person and record type", ["Person", "Record type", "How", "Records deleted", "Audit entries"],
                 await _group(db, A, ["actor_name", "collection", "op"], s, u,
                              f"doc->>'op' IN ('delete','bulk_delete','drop') AND {NOT_BULK_DETAIL}", measures=(RECORDS, "count(*)")),
                 note="A bulk delete or a dropped collection is one audit entry for many records: both numbers are shown. "
                      "Each record of a bulk delete also has its own entry on the trail (with its old values); those are "
                      "not counted again here."),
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
    from core.log_scans import STAFF_ROLES
    staff = "doc->>'actor_role' IN (" + ",".join(f"'{role}'" for role in STAFF_ROLES) + ")"  # constants, no input
    return [
        _section("Requests to change something, by admin and staff accounts", ["Person", "Method", "Path", "Carried out", "Refused or failed"],
                 await _group(db, A, ["actor_name", "method", "path"], s, u,
                              f"{staff} AND doc->>'event' = 'api.request' AND doc->>'method' <> 'GET'", limit=200,
                              measures=(_filtered(OK), _filtered(REFUSED_OR_FAILED)), order="total"),
                 note="Carried out: the server answered below 400. Refused or failed: 400 and above; nothing was changed by those."),
        _section("Named actions by admin and staff", ["Action", "Person", "Count"],
                 await _group(db, A, ["event", "actor_name"], s, u, f"{staff} AND doc->>'op' = 'event' AND doc->>'event' <> 'api.request'", limit=200)),
        _section("Admin and staff sign-ins, by address", ["Person", "Address", "Sign-ins"],
                 await _group(db, A, ["actor_name", "ip"], s, u, f"{staff} AND doc->>'event' = 'auth.login'")),
    ]


async def _system_health(db, s, u) -> list[dict]:
    from core import log_scans, notify_outbox
    return [
        _section("Errors and warnings, by area", ["Level", "Area", "Count"], await _group(db, L, ["level", "scope"], s, u)),
        _section("New kinds of error in this period", ["Error", "First seen", "Times seen since then"],
                 [[r[0], r[1], int(r[2]) if str(r[2]).isdigit() else r[2]] for r in await _group(db, log_scans.KNOWN_ERRORS, ["signature", "first_seen", "count"], s, u,
                                                          time_field="first_seen", order="2 DESC")],
                 note="Newest first. \"Times seen since then\" runs from first seen to now, not only inside this period."),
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
WEEKLY_STATE = "audit_weekly"  # the row in log_scans.STATE that remembers which week was last sent


def _week_due(local: datetime) -> str:
    """The week whose summary is due at this local time: this week from Monday WEEKLY_HOUR, the one before until then."""
    if local.weekday() == 0 and local.hour < WEEKLY_HOUR:
        local = local - timedelta(days=1)
    return local.strftime("%G-W%V")


async def _records(db, flt_sql: str, s: str, u: str) -> int:
    """Records (not audit entries) matching a condition in the period: a bulk entry counts for all its records."""
    coll = db[A]
    pool = await coll._conn_pool()
    async with docstore._pooled(pool) as conn:
        return int(await conn.fetchval(f"SELECT coalesce({RECORDS}, 0) FROM {coll._tbl} WHERE doc->>'at' >= $1 AND doc->>'at' < $2 AND ({flt_sql})", s, u))


async def weekly_summary(db, now: Optional[datetime] = None) -> int:
    """Once a week, the last 7 days' headline numbers to every active admin. Due from Monday morning (local time), and
    sent at the first pass after that: a server that was down on Monday sends it when it is back, on whatever day,
    instead of skipping the week. The week last sent is stored, and each e-mail's outbox key holds the week and the
    address, so it is sent once. With nobody to send to, the week stays due and that is logged as an ERROR.
    Returns how many e-mails were queued (0 when this week's has been sent)."""
    from core import audit_integrity, log_scans, notify_outbox
    now = now or datetime.now(timezone.utc)
    local = now.astimezone(log_scans.work_hours()[2])
    week = _week_due(local)
    sent = await db[log_scans.STATE].find_one({"id": WEEKLY_STATE}, {"_id": 0})
    if sent and sent.get("week") == week:
        return 0
    if sent is None and not (local.weekday() == 0 and local.hour >= WEEKLY_HOUR):
        # The first run ever (a new deployment) waits for Monday: there is no missed week to catch up on.
        await db[log_scans.STATE].update_one({"id": WEEKLY_STATE}, {"$set": {"week": week, "at": now.isoformat(), "queued": 0}}, upsert=True)
        return 0
    s, u = period(None, None, now)

    async def count(collection, flt):
        return await db[collection].count_documents({**flt, "at": {"$gte": s, "$lt": u}})
    integrity = audit_integrity.state()
    verified = integrity.get("last_verify") or {}
    try:
        verified_at = datetime.fromisoformat(verified["at"]) if verified.get("at") else None
    except (ValueError, TypeError):
        verified_at = None
    zone = log_scans.work_hours()[2]
    as_of = verified_at.astimezone(zone).strftime("%d %B %H:%M") if verified_at else None
    stale = verified_at is None or (now - verified_at).total_seconds() > log_scans.VERIFY_STALE_S
    # what the last check on THIS server found, and when: a result from days ago is not today's health
    if not verified:
        verification = "not run on this server since it started"
    elif stale:
        verification = f"OUT OF DATE: last checked {as_of or 'at an unknown time'}"
    else:
        verification = {"ok": "passed", "incomplete": "INCOMPLETE", "failed": "FAILED"}.get(verified.get("status"), "unknown") + f" ({as_of})"
    numbers = [
        ("Failed sign-ins", await count(A, {"event": "auth.login_failed"})),
        ("Sign-in locks", await count(A, {"event": "auth.locked"})),
        ("Records deleted", await _records(db, f"doc->>'op' IN ('delete','bulk_delete','drop') AND {NOT_BULK_DETAIL}", s, u)),
        ("Changes to many records at once", await count(A, {"op": {"$in": ["bulk_delete", "bulk_update", "drop"]}})),
        ("Permanent purges from the trash", await count(A, {"event": "trash.purged"})),
        ("Errors", await count(L, {"level": {"$in": ["ERROR", "CRITICAL"]}})),
        ("Warnings", await count(L, {"level": "WARNING"})),
        ("Findings still open", await db[log_scans.FINDINGS].count_documents({"status": "open"})),
        ("Serious findings still open", await db[log_scans.FINDINGS].count_documents({"status": "open", "severity": {"$in": ["critical", "high"]}})),
        ("Audit trail verification", verification),
    ]
    to = await log_scans.recipients(db)
    if not to:
        logger.error("Audit weekly summary for %s has nobody to go to (no active admin has an address, and "
                     "AUDIT_ALERT_EMAILS is empty); it stays due", week)
        return 0
    rows = "".join(f"<tr><td>{html.escape(k)}</td><td align='right'><b>{html.escape(str(v))}</b></td></tr>" for k, v in numbers)
    head = verified.get("head") or {}
    anchor = head.get("anchor") if not stale and verified.get("status") != "failed" else None
    payload = {"subject": f"TradeApp audit and logs: week {week}",
               "html": f"<p>The last 7 days, to {local.strftime('%A %d %B %Y %H:%M')}.</p><table cellpadding='6'>{rows}</table>"
                       "<p>The full reports are in the admin cockpit under Audit and logs, Reports.</p>"
                       + (f"<p>Audit trail anchor, as of {html.escape(as_of or '')}: <code>{html.escape(anchor)}</code><br><small>Keep "
                          "this e-mail. The anchor is the newest seal on the trail when it was last verified. Entered under Audit "
                          "and logs, Trail health, Verify against an anchor, it shows whether the trail was rewritten after "
                          "that.</small></p>" if anchor else
                          "<p>No audit trail anchor this week: the trail has no recent verification that passed on this server."
                          "</p>")}
    queued = 0
    async with docstore.transaction(db):  # the e-mails and the note that this week is done commit together
        for address in to:
            key = f"audit-weekly:{week}:{hashlib.sha256(address.encode()).hexdigest()[:12]}"  # the key makes it once a week
            queued += bool(await notify_outbox.enqueue(key, "email", address, payload))
        await db[log_scans.STATE].update_one({"id": WEEKLY_STATE}, {"$set": {"week": week, "at": now.isoformat(), "queued": queued}}, upsert=True)
    if queued:
        notify_outbox.kick()
        logger.info("Audit weekly summary queued for %d admin(s), week %s", queued, week)
    return queued


def start(db, background: set) -> None:
    from core import job_loop
    job_loop.start("audit_weekly_summary", 3600, lambda: weekly_summary(db), background, logger)
