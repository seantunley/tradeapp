"""Bounded wall and replay reads. Build a fresh snapshot only when an administrator requests one."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import secrets
from datetime import datetime, timezone

import docstore
from core import audit_integrity, config, log_scans, ops_jobs, read_budget, security_edge, security_worker, threat, turnstile
from docstore.query import string_key
from query_indexes import DATE_SECOND

_log = logging.getLogger(__name__)

# Per-process, non-reversible labels. Cross-window correlation is deliberately limited to one snapshot.
_KINDS = {
    "auth.login_failed": "failure", "auth.login": "login", "auth.locked": "lock",
    "auth.logout": "logout", "auth.password_changed": "password", "auth.mfa_code_failed": "factor",
    "security.lock": "restricted", "security.unlock": "unlocked", "security.release": "release",
    "security.sign-out": "revoked", **dict.fromkeys(log_scans.PRIVILEGE_EVENTS, "privilege"),
}
_SIGNALS = {"honeypot", "probing", "breadth", "rate", "budget", "automation", "dropped"}
_RULES = {"signin_spray", "signin_many_addresses", "trail_tampered", "trail_sealing_stopped",
          "unusual_downloads", "staff_new_address", "privilege_change", "admin_outside_hours", "refusals",
          "trail_events_lost", "trail_degraded_entries", "trail_event_write_failures",
          "trail_unguarded", "trail_not_production_ready", "trail_unverified", "trail_verify_stale", "trail_unsealed"}
_SEVERITIES = {"critical", "high", "medium", "low"}
_KEY = secrets.token_bytes(32)


def _alias(kind, value):
    if not value or value in ("unknown", "[redacted]"):
        return None
    return hmac.new(_KEY, f"{kind}/{value}".encode(), hashlib.sha256).hexdigest()[:10].upper()


def _time(value):
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if not dt.tzinfo:
        raise ValueError("Unknown time zone")
    return dt.timestamp()


def _optional_time(value):
    """A bad timestamp in supporting evidence must not hide the opening event."""
    if not isinstance(value, str) or not value:
        return None
    try:
        return _time(value)
    except (ValueError, OverflowError, OSError):
        return None


def _query(db, source):
    # All relations and SQL expressions are fixed. Read the existing tables only, even on a cold server.
    if source == "audit":
        # Match the collation and reverse order of query_indexes' ASC NULLS FIRST time index.
        at = string_key("at")
        return f"""SELECT doc->>'at' AS at, doc->>'event' AS code,
            CASE WHEN doc->>'collection' = 'users' THEN doc->>'entity_id'
                 WHEN doc->>'event' IN ('api.request','auth.logout') THEN doc->>'actor_id' END AS uid,
            CASE WHEN doc->>'event' = 'auth.login_failed' AND doc->>'entity_id' IS NULL
                THEN doc->'details'->>'email' END AS unknown_login,
            doc->>'ip' AS ip, doc->'details'->>'status' AS status,
            CASE WHEN doc->>'event' = 'api.request' THEN left(doc->>'path', 80) END AS path,
            CASE WHEN doc->>'event' = 'api.request' THEN doc->>'method' END AS method
            FROM {db[docstore.AUDIT_COLLECTION]._tbl}
            WHERE {at} >= $1 AND {at} < $2
              AND (doc->>'event' = ANY($4::text[]) OR
                (doc->>'event' = 'api.request' AND (doc->'details'->>'status' IN ('401','403')
                OR (doc->'details'->>'document' = 'true' AND doc->'details'->>'status' LIKE '2%'))))
            ORDER BY {at} DESC NULLS LAST, doc->>'id' DESC LIMIT $3"""
    if source == "threats":
        # Threat times are BSON datetime values (relaxed Extended JSON), unlike the audit's ISO strings.
        # Windows start on whole UTC seconds. Compare that prefix even if the milliseconds were omitted.
        # query_indexes holds an index on exactly this expression (#1465).
        second = DATE_SECOND
        return f"""SELECT doc->'at'->>'$date' AS at, doc->>'signal' AS code, doc->>'user_id' AS uid,
            doc->>'ip' AS ip, doc->>'action' AS action, doc->>'severity' AS severity,
            doc->>'closed_at' AS outcome_at, doc->>'id' AS id,
            left(doc->>'path', 80) AS path, doc->>'method' AS method, doc->>'kind' AS resource,
            doc->>'budget' AS budget, doc->>'dropped_total' AS dropped
            FROM {db[threat.EVENTS]._tbl}
            WHERE {second} >= left($1, 19) AND {second} < left($2, 19)
            ORDER BY {second} DESC NULLS LAST, doc->'at'->>'$date' DESC, doc->>'id' DESC LIMIT $3"""
    return f"""SELECT doc->>'first_seen' AS at, doc->>'rule' AS code, doc->>'severity' AS severity,
        doc->>'status' AS status, doc->>'id' AS id, doc->>'last_seen' AS seen,
        coalesce(doc->'evidence'->>'user_id', doc->'evidence'->>'actor_id') AS uid,
        doc->'evidence'->>'ip' AS ip,
        coalesce(doc->'evidence'->>'changes', doc->'evidence'->>'accounts',
                 doc->'evidence'->>'addresses', doc->'evidence'->>'count', doc->'evidence'->>'overdue') AS amount,
        doc->'evidence'->>'window_end' AS window_end, doc->'evidence'->>'at' AS event_at,
        doc->'evidence'->>'event' AS event,
        doc->'evidence'->>'renewals' AS renewals, doc->'evidence' ? 'actions' AS daily,
        doc->'evidence'->>'first_at' AS first_at, doc->'evidence'->>'last_at' AS last_at,
        doc->'evidence'->>'work_start' AS work_start, doc->'evidence'->>'work_end' AS work_end,
        doc->'evidence'->>'work_zone' AS work_zone,
        doc->'evidence'->>'methods' AS methods, doc->'evidence'->>'paths' AS paths,
        doc->>'acknowledged_at' AS outcome_at
        FROM {db[log_scans.FINDINGS]._tbl}
        WHERE doc->>'first_seen' >= $1 AND doc->>'first_seen' < $2 AND doc->>'category' = 'security'
        ORDER BY doc->>'first_seen' DESC, doc->>'id' DESC LIMIT $3"""


def _action(value):
    text = (value or "").lower()
    if text.startswith("observed"):
        return "observed"
    if text.startswith("throttled"):
        return "held" if "account held" in text else "throttled"
    if text.startswith("address blocked"):
        return "blocked"
    if text.startswith("refused with 429"):
        return "refused"
    if text == "locked":
        return "locked"
    return "recorded"


_AREAS = {"dealers": "Dealerships", "billing": "Billing", "auth": "Sign-in", "security": "Security",
          "users": "User accounts", "operations": "Operations", "findings": "Findings", "audit": "Audit",
          "submissions": "Submissions", "stock": "Stock", "covers": "Cover", "settings": "Settings",
          "dealer-groups": "Dealer groups", "reports": "Reports", "partners": "Partners"}


def _area(path):
    if path == "/api/auth/renew":
        return "Session renewal"
    match = re.match(r"^/(?:api/)?(?:admin/)?([a-z-]+)(?:/|$)", path)
    return _AREAS.get(match[1], "Other") if match else "Other"


def _items(raw):
    if not raw or len(raw) > 8192:
        return []
    try:
        items = json.loads(raw)
    except (ValueError, TypeError, RecursionError):
        return []
    return [item for item in items[:10] if isinstance(item, str)] if isinstance(items, list) else []


def _finding_context(row, kind, at):
    # Repeat findings overwrite their evidence. Never attach a later scan's details to an earlier event.
    info = {}
    if kind in {"signin_spray", "signin_many_addresses", "staff_new_address", "privilege_change"}:
        key = "window_end" if kind.startswith("signin_") else "event_at"
        stamp = _optional_time(row[key])
        if stamp is not None and 0 < stamp <= at:
            info[key] = stamp
    if kind in {"admin_outside_hours", "signin_spray", "signin_many_addresses", "refusals",
                "trail_events_lost", "trail_degraded_entries", "trail_event_write_failures", "trail_unsealed"}:
        if re.fullmatch(r"[0-9]{1,9}", row["amount"] or ""):
            info["affected"] = int(row["amount"])
    if kind == "privilege_change" and row["event"] in log_scans.PRIVILEGE_EVENTS:
        info["change"] = log_scans.PRIVILEGE_EVENTS[row["event"]][1]
    if kind != "admin_outside_hours":
        return info
    for key in ("first_at", "last_at"):
        stamp = _optional_time(row[key])
        if stamp is not None and 0 < stamp <= at:
            info[key] = stamp
    paths = _items(row["paths"])
    renewals = row["renewals"] or ""
    if row["daily"]:
        info["daily"] = True
    elif re.fullmatch(r"[0-9]{1,9}", renewals) and int(renewals) <= info.get("affected", 0):
        info["renewals"] = int(renewals)
    info["areas"] = sorted({_area(path) for path in paths})
    info["methods"] = sorted(set(_items(row["methods"])) & {"POST", "PUT", "PATCH", "DELETE"})
    start, end = row["work_start"] or "", row["work_end"] or ""
    if (re.fullmatch(r"\d{1,2}", start) and re.fullmatch(r"\d{1,2}", end)
            and 0 <= int(start) < int(end) <= 24 and row["work_zone"] in {"Africa/Johannesburg", "UTC"}):
        zone = "SAST" if row["work_zone"] == "Africa/Johannesburg" else "UTC"
        info["hours"] = f"{int(start):02}:00–{int(end):02}:00 {zone}"
    return info


def _events(row, source, lo, hi, can_ack, replay=False):
    at = _time(row["at"])
    if not lo <= at < hi:
        raise ValueError("Outside the requested interval")
    code = row["code"]
    account = _alias("account", row["uid"])
    extra = {}
    if source == "audit":
        kind = ("denied" if row["status"] in ("401", "403") else "document") if code == "api.request" else _KINDS[code]
        if code in log_scans.PRIVILEGE_EVENTS:
            extra["change"] = log_scans.PRIVILEGE_EVENTS[code][1]
        if kind == "denied":
            extra["response"] = int(row["status"])
        if kind == "failure" and not account:
            account = _alias("unknown", row["unknown_login"])
    else:
        kind = (code if code in _SIGNALS else "detected") if source == "threats" else (
            code if code in _RULES else "finding")
        extra["severity"] = row["severity"] if row["severity"] in _SEVERITIES else "unknown"
        extra["case"] = _alias(source, row["id"])
        if source == "threats":
            extra["action"] = _action(row["action"])
            if kind == "dropped" and re.fullmatch(r"[0-9]{1,9}", row["dropped"] or ""):
                extra["affected"] = int(row["dropped"])
            if kind == "budget" and row["resource"] in read_budget.BUDGETS:
                extra["resource"] = row["resource"]
                if re.fullmatch(r"[0-9]{1,9}", row["budget"] or ""):
                    extra["budget"] = int(row["budget"])
        elif can_ack and row["status"] == "open" and not row["outcome_at"] and re.fullmatch(
                "[a-f0-9]{24}", row["id"] or ""):
            extra["finding_id"] = row["id"]
    if source == "threats" or code == "api.request":
        if row["path"]:
            extra["areas"] = [_area(row["path"])]
        if row["method"] in {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"}:
            extra["methods"] = [row["method"]]
    if source == "findings":
        seen = _optional_time(row["seen"]) if row["seen"] is not None else at
        if seen is None or not at <= seen < hi or (replay and seen > at):
            # An unverified revision must not authorise acknowledgement or rewrite history.
            extra.pop("finding_id", None)
            account = None
        else:
            extra.update(_finding_context(row, kind, seen))
            if seen > at:
                extra["updated_at"] = seen
            if address := _alias("source", row["ip"]):
                extra["source"] = address
    if account:
        extra["account"] = account
    if source != "findings" and (address := _alias("source", row["ip"])):
        extra["source"] = address
    result = [{"at": at, "kind": kind, "feed": source, **extra}]
    if source != "audit" and row["outcome_at"]:
        when = _optional_time(row["outcome_at"])
        if when is not None and at <= when < hi:
            result.append({"at": when, "kind": "closed" if source == "threats" else "ack",
                           "feed": source, "case": extra["case"], **({"account": account} if account else {})})
    return result


async def _source(conn, db, name, start, end, replay, operator):
    cap = {"audit": 2000, "threats": 600, "findings": 120}[name] if replay else {
        "audit": 400, "threats": 100, "findings": 40}[name]
    bounds = [datetime.fromtimestamp(t, timezone.utc).isoformat() for t in (start, end)]
    args = [*bounds, cap + 1]
    if name == "audit":
        args.append(list(_KINDS))
    async with conn.transaction(readonly=True):
        await conn.execute("SET LOCAL statement_timeout = '1250ms'")
        rows = await conn.fetch(_query(db, name), *args)
    result = []
    partial = len(rows) > cap
    for row in rows[:cap]:
        try:
            result.extend(_events(row, name, start, end, operator and not replay, replay))
        except (ValueError, TypeError, AttributeError, LookupError, OverflowError, OSError):
            partial = True
    return ("limited" if partial else "available"), result


async def _still_open(conn, db):
    """Serious security findings nobody has acknowledged, however old. The wall lists only the last 15 minutes, so
    without this an open critical finding dropped off it (#1465). Counts and one date, never a finding."""
    async with conn.transaction(readonly=True):
        await conn.execute("SET LOCAL statement_timeout = '1250ms'")
        row = await conn.fetchrow(f"""SELECT count(*) FILTER (WHERE doc->>'severity' = 'critical') AS critical,
            count(*) FILTER (WHERE doc->>'severity' = 'high') AS high, min(doc->>'first_seen') AS oldest
            FROM {db[log_scans.FINDINGS]._tbl}
            WHERE doc->>'status' = 'open' AND doc->>'category' = 'security'
              AND doc->>'severity' IN ('critical', 'high')""")
    return dict(row)


async def open_findings(db):
    """The same counts on their own, for the panels' status and its alerts (core/noc_status, #1468)."""
    pool = await db[docstore.AUDIT_COLLECTION]._pool.get()
    async with docstore._pooled(pool) as conn:
        return await _still_open(conn, db)


async def _local(db, start, end, replay, operator, still_open=None):
    result = []
    status = {"audit": "unavailable", "threats": "unavailable", "findings": "unavailable"}
    try:
        async with asyncio.timeout(4.5):
            pool = await db[docstore.AUDIT_COLLECTION]._pool.get()
            async with docstore._pooled(pool) as conn:
                for name in status:
                    try:
                        status[name], values = await _source(conn, db, name, start, end, replay, operator)
                        result.extend(values)
                    except Exception:
                        # Never log query text, row content, handles or third-party exceptions.
                        _log.warning("Security wall source unavailable: %s", name)
                        continue
                if still_open is not None:
                    try:
                        still_open.update(await _still_open(conn, db))
                    except Exception:
                        _log.warning("Security wall source unavailable: open findings")
    except Exception:
        _log.warning("Security wall local read interrupted")
    return status, sorted(result, key=lambda e: e["at"])


async def _edge(replay, end):
    try:
        async with asyncio.timeout(4):
            return await security_edge.read_edge(replay, end)
    except Exception:
        _log.warning("Security wall zone read interrupted")
        return {"status": "unavailable"}


async def _worker(replay, end):
    try:
        async with asyncio.timeout(3):
            return await security_worker.for_wall(replay, end)
    except Exception:
        _log.warning("Development Worker reading interrupted")
        return None


def _scan_reading():
    coverage = log_scans.COUNTS.get("coverage") or {}
    job = ops_jobs.reading("log_scan")
    names = [rule.__name__ for rule in log_scans.RULES]
    result = {k: coverage.get(k) for k in (
        "complete", "rules", "windows_pending", "notices_owed", "notices_failed",
        "notices_more_owed", "notices_nobody_to_send_to", "notices_pending_delivery")}
    for key in ("failed", "behind", "capped"):
        result[key] = [name for name in names if name in (coverage.get(key) or [])]
    return {**result, "checks": names, "new": log_scans.COUNTS["raised_last_pass"] if coverage else None,
            "next_at": job.get("next_run"), "running": bool(job.get("in_progress")), "error": bool(job.get("last_error"))}


async def analytics():
    """Only the live provider window. Never repeat the local queries or return finding handles."""
    end = int(datetime.now(timezone.utc).timestamp())
    edge, worker = await asyncio.gather(_edge(False, end), _worker(False, end))
    data = {"edge": edge}
    if worker and edge["status"] == "not_configured":
        data["worker"] = worker
    return data


async def snapshot(db, replay: bool, operator: bool, *, local_only: bool = False):
    end = int(datetime.now(timezone.utc).timestamp())
    start = end - (86400 if replay else 900)
    still_open = None if replay else {}
    if local_only:
        sources, records = await _local(db, start, end, replay, operator, still_open)
        edge, worker = {"status": "loading"}, None
    else:
        (sources, records), edge, worker = await asyncio.gather(
            _local(db, start, end, replay, operator, still_open), _edge(replay, end), _worker(replay, end))
    data = {"start": start, "end": end, "replay": replay, "sources": sources, "records": records, "edge": edge}
    if worker and not replay and edge["status"] == "not_configured":
        data["worker"] = worker
    if not replay:
        verified = audit_integrity.STATE.get("last_verify") or {}
        status = verified.get("status") or ("ok" if verified.get("ok") else "unknown")
        data["current"] = {
            "verification": turnstile.reading(end),
            "read_mode": read_budget.MODE,
            "mode": "enforce" if threat.mode() == "enforce" else "observe",
            "mfa_exception": config.MFA_TEST_OFF,
            "mfa_scope": len(config.MFA_TEST_OFF_EMAILS) if config.MFA_TEST_OFF else None,
            "scan": _scan_reading(),
            "still_open": still_open or None,  # None: not read, never "nothing open"
            "missing_edge": security_edge.missing_inputs(),
            "scan_at": log_scans.COUNTS.get("last_pass_at"),
            "notice_failures": log_scans.COUNTS.get("notice_failures"),
            "integrity": status if status in {"ok", "failed", "incomplete"} else "unknown",
            "verified_at": verified.get("at"),
            "audit": audit_integrity.wall_evidence(),
        }
    return data
