"""Bounded wall and replay reads. Build a fresh snapshot only when an administrator requests one."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
import secrets
from datetime import datetime, timezone

import docstore
from core import audit_integrity, config, log_scans, security_edge, threat
from docstore.query import string_key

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
            doc->>'ip' AS ip, doc->'details'->>'status' AS status
            FROM {db[docstore.AUDIT_COLLECTION]._tbl}
            WHERE {at} >= $1 AND {at} < $2
              AND (doc->>'event' = ANY($4::text[]) OR
                (doc->>'event' = 'api.request' AND (doc->'details'->>'status' IN ('401','403')
                OR (doc->'details'->>'document' = 'true' AND doc->'details'->>'status' LIKE '2%'))))
            ORDER BY {at} DESC NULLS LAST, doc->>'id' DESC LIMIT $3"""
    if source == "threats":
        # Threat times are BSON datetime values (relaxed Extended JSON), unlike the audit's ISO strings.
        # Windows start on whole UTC seconds. Compare that prefix even if the milliseconds were omitted.
        return f"""SELECT doc->'at'->>'$date' AS at, doc->>'signal' AS code, doc->>'user_id' AS uid,
            doc->>'ip' AS ip, doc->>'action' AS action, doc->>'severity' AS severity,
            doc->>'closed_at' AS outcome_at, doc->>'id' AS id
            FROM {db[threat.EVENTS]._tbl}
            WHERE left(doc->'at'->>'$date', 19) >= left($1, 19) AND left(doc->'at'->>'$date', 19) < left($2, 19)
            ORDER BY left(doc->'at'->>'$date', 19) DESC, doc->'at'->>'$date' DESC, doc->>'id' DESC LIMIT $3"""
    return f"""SELECT doc->>'first_seen' AS at, doc->>'rule' AS code, doc->>'severity' AS severity,
        doc->>'status' AS status, doc->>'id' AS id, doc->'evidence'->>'user_id' AS uid,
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
    if text == "locked":
        return "locked"
    return "recorded"


def _events(row, source, lo, hi, can_ack):
    at = _time(row["at"])
    if not lo <= at < hi:
        raise ValueError("Outside the requested interval")
    code = row["code"]
    account = _alias("account", row["uid"])
    extra = {}
    if source == "audit":
        kind = ("denied" if row["status"] in ("401", "403") else "document") if code == "api.request" else _KINDS[code]
        if kind == "failure" and not account:
            account = _alias("unknown", row["unknown_login"])
    else:
        kind = (code if code in _SIGNALS else "detected") if source == "threats" else (
            code if code in _RULES else "finding")
        extra["severity"] = row["severity"] if row["severity"] in _SEVERITIES else "unknown"
        extra["case"] = _alias(source, row["id"])
        if source == "threats":
            extra["action"] = _action(row["action"])
        elif can_ack and row["status"] == "open" and not row["outcome_at"] and re.fullmatch(
                "[a-f0-9]{24}", row["id"] or ""):
            extra["finding_id"] = row["id"]
    if account:
        extra["account"] = account
    if source != "findings" and (address := _alias("source", row["ip"])):
        extra["source"] = address
    result = [{"at": at, "kind": kind, "feed": source, **extra}]
    if source != "audit" and row["outcome_at"]:
        when = _time(row["outcome_at"])
        if at <= when < hi:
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
            result.extend(_events(row, name, start, end, operator and not replay))
        except (ValueError, TypeError, AttributeError, LookupError, OverflowError, OSError):
            partial = True
    return ("limited" if partial else "available"), result


async def _local(db, start, end, replay, operator):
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


async def snapshot(db, replay: bool, operator: bool):
    end = int(datetime.now(timezone.utc).timestamp())
    start = end - (86400 if replay else 900)
    (sources, records), edge = await asyncio.gather(_local(db, start, end, replay, operator), _edge(replay, end))
    data = {"start": start, "end": end, "replay": replay, "sources": sources, "records": records, "edge": edge}
    if not replay:
        verified = audit_integrity.STATE.get("last_verify") or {}
        status = verified.get("status") or ("ok" if verified.get("ok") else "unknown")
        data["current"] = {
            "mode": "enforce" if threat.MODE == "enforce" else "observe",
            "mfa_exception": config.MFA_TEST_OFF,
            "scan_at": log_scans.COUNTS.get("last_pass_at"),
            "notice_failures": log_scans.COUNTS.get("notice_failures"),
            "integrity": status if status in {"ok", "failed", "incomplete"} else "unknown",
            "verified_at": verified.get("at"),
            "audit": audit_integrity.wall_evidence(),
        }
    return data
