"""Scheduled scans of the audit trail and the system log (#293): anything bad is found and shown, not left in a table.

Every SCAN_EVERY_S a pass runs each rule below over a recent window and raises a finding for what it sees. A finding
is a row in `audit_findings`: what, how serious, the evidence, and `open` until an admin acknowledges it with a
note. Serious findings (critical, high) are e-mailed to the admins once, as one digest per pass, through the notice
outbox (which retries and reports its own failures).

The owner chose three kinds (4 December 2026): security, system failures and data handling. Money and pricing
scans were not chosen.

Nothing here fails silently:
  * a rule that throws is logged and raises its own finding ("a scan rule failed"), and the other rules still run;
  * a finding that can't be stored is logged as an ERROR and counted;
  * the scan is a tracked job (core/job_loop.py): if it stops, the operations cockpit shows it overdue.

One finding per thing per window: each has a `key` (rule, subject, time bucket). Seeing it again inside the bucket
updates the same row (last seen, count); a later bucket raises a new one, so acknowledging today's finding never
hides tomorrow's.

Thresholds are starting values, at the top of this file, to tune against real traffic."""
from __future__ import annotations

import hashlib
import html
import logging
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

import docstore
import governance

logger = logging.getLogger("audit.scans")
FINDINGS, KNOWN_ERRORS, STATE = "audit_findings", "log_scan_known_errors", "log_scan_state"
SCAN_EVERY_S = 300
SEVERITIES = ("critical", "high", "medium", "low")
EMAILED = ("critical", "high")
CATEGORIES = {"security": "Security", "system": "System failures", "data": "Data handling"}

# --- thresholds (starting values) ---
FAILED_SIGNIN_ACCOUNTS_PER_ADDRESS = 5   # distinct accounts failing from one address in 15 minutes
FAILED_SIGNIN_ADDRESSES_PER_ACCOUNT = 4  # distinct addresses failing on one account in an hour
SAME_ERROR_AN_HOUR = 20
ERROR_RISE_FACTOR, ERROR_RISE_MIN = 3.0, 10  # last hour against the hourly average of the 7 days before
CLIENT_ERRORS_AN_HOUR = 20
REFUSALS_A_PASS = 50
DOWNLOADS_A_DAY, DOWNLOAD_RISE_FACTOR = 30, 3.0
WORK_HOURS = os.environ.get("AUDIT_WORK_HOURS", "6-20")  # local hours admins normally work, start-end
TIMEZONE = os.environ.get("AUDIT_TIMEZONE", "Africa/Johannesburg")
OWNED = ("submissions", "stock_items", "suppliers", "submission_drafts", "saved_searches")  # records a dealership owns
PRIVILEGE_EVENTS = {
    "security.admin_created": ("high", "An admin or staff account was created"),
    "security.operator_granted": ("medium", "Security operator rights were granted"),
    "auth.mfa_reset": ("high", "A user's second sign-in factor was reset by an admin"),
    "user.permissions_changed": ("low", "A user's permissions changed"),
    "user.password_set": ("medium", "An admin set a user's password"),
    "partner.client_created": ("medium", "A partner API client was created"),
    "partner.key_rotated": ("low", "A partner API key was replaced"),
}
COUNTS = {"store_failures": 0, "rule_failures": 0, "last_pass_at": None, "raised_last_pass": 0}


def _iso(dt: datetime) -> str:
    return dt.isoformat()


def _bucket(now: datetime, hours: int = 24) -> str:
    """The time bucket a finding's key carries: the day by default, the hour for hours=1."""
    return now.strftime("%Y-%m-%d") if hours >= 24 else now.strftime("%Y-%m-%dT%H")


def signature(scope: str, message: str) -> str:
    """What makes two log lines "the same error": the scope and the message with numbers and ids taken out."""
    text = re.sub(r"[0-9a-f]{8}-[0-9a-f-]{27}|\b[0-9a-f]{12,}\b", "#", message or "", flags=re.I)
    text = re.sub(r"\d+", "#", text)
    return f"{scope}: {text.splitlines()[0][:160] if text else ''}"


def _finding(rule: str, category: str, severity: str, key: str, title: str, detail: str, **evidence) -> dict:
    return {"rule": rule, "category": category, "severity": severity, "key": f"{rule}:{key}", "title": title[:200],
            "detail": detail[:1000], "evidence": governance.sanitize(evidence)}


class Pass:
    """One scan pass: the database, the moment, and the readings the rules share."""

    def __init__(self, db, now: datetime, last_run: Optional[datetime], state: dict):
        self.db, self.now, self.state = db, now, state
        self.since = max(last_run or now - timedelta(seconds=SCAN_EVERY_S), now - timedelta(hours=6))
        self.first_run = last_run is None

    async def audit(self, flt: dict, since: datetime, limit: int = 5000) -> list[dict]:
        return await self.db[governance.AUDIT_COLLECTION].find({**flt, "at": {"$gte": _iso(since)}}, {"_id": 0}).to_list(limit)

    async def logs(self, flt: dict, since: datetime, limit: int = 5000) -> list[dict]:
        return await self.db[governance.SYSTEM_LOG_COLLECTION].find({**flt, "at": {"$gte": _iso(since)}}, {"_id": 0}).to_list(limit)


# ----------------------------------------------------------------------------- security

async def failed_signins(p: Pass) -> list[dict]:
    out = []
    quarter = await p.audit({"event": "auth.login_failed"}, p.now - timedelta(minutes=15))
    by_ip: dict[str, set] = {}
    for e in quarter:
        by_ip.setdefault(e.get("ip") or "unknown", set()).add((e.get("details") or {}).get("email") or e.get("entity_id"))
    for ip, accounts in by_ip.items():
        if len(accounts) >= FAILED_SIGNIN_ACCOUNTS_PER_ADDRESS:
            out.append(_finding("signin_spray", "security", "high", f"{ip}:{_bucket(p.now, 1)}",
                                f"Failed sign-ins on {len(accounts)} accounts from one address",
                                f"{len(accounts)} different accounts failed to sign in from {ip} in 15 minutes: "
                                "someone may be trying one password on many accounts.", ip=ip, accounts=len(accounts)))
    hour = await p.audit({"event": "auth.login_failed"}, p.now - timedelta(hours=1))
    by_account: dict[str, set] = {}
    for e in hour:
        if e.get("entity_id"):
            by_account.setdefault(e["entity_id"], set()).add(e.get("ip") or "unknown")
    for user_id, ips in by_account.items():
        if len(ips) >= FAILED_SIGNIN_ADDRESSES_PER_ACCOUNT:
            out.append(_finding("signin_many_addresses", "security", "medium", f"{user_id}:{_bucket(p.now, 1)}",
                                f"Failed sign-ins on one account from {len(ips)} addresses",
                                f"User {user_id} had failed sign-ins from {len(ips)} different addresses in an hour.",
                                user_id=user_id, addresses=len(ips)))
    return out


async def staff_signin_from_a_new_address(p: Pass) -> list[dict]:
    out = []
    for e in await p.audit({"event": "auth.login", "actor_role": {"$in": ["admin", "staff"]}}, p.since):
        user_id, ip = e.get("actor_id") or e.get("entity_id"), e.get("ip")
        if not user_id or not ip:
            continue
        audit = p.db[governance.AUDIT_COLLECTION]
        earlier = {"event": "auth.login", "entity_id": user_id, "at": {"$gte": _iso(p.now - timedelta(days=90)), "$lt": e["at"]}}
        if not await audit.find_one(earlier, {"_id": 0, "id": 1}):
            continue  # their first sign-in on record: nothing to compare with
        if await audit.find_one({**earlier, "ip": ip}, {"_id": 0, "id": 1}):
            continue
        out.append(_finding("staff_new_address", "security", "medium", f"{user_id}:{ip}",
                            f"{e.get('actor_name') or 'An admin'} signed in from an address not seen before",
                            f"A {e.get('actor_role')} account signed in from {ip}, an address it has not used in the last 90 days.",
                            user_id=user_id, ip=ip, entry_id=e.get("id"), at=e.get("at")))
    return out


async def privilege_changes(p: Pass) -> list[dict]:
    out = []
    for e in await p.audit({"event": {"$in": list(PRIVILEGE_EVENTS)}}, p.since):
        severity, title = PRIVILEGE_EVENTS[e["event"]]
        out.append(_finding("privilege_change", "security", severity, e["id"], title,
                            f"{e.get('summary') or title}. By {e.get('actor_name') or 'unknown'}.", event=e["event"],
                            entry_id=e["id"], entity_id=e.get("entity_id"), actor_id=e.get("actor_id"), at=e.get("at")))
    return out


def _outside_work_hours(at: str) -> bool:
    try:
        start, end = (int(x) for x in WORK_HOURS.split("-"))
        local = datetime.fromisoformat(at).astimezone(ZoneInfo(TIMEZONE))
    except Exception:  # silent-ok: an unreadable setting or date is treated as inside hours; the setting is checked in scan()
        return False
    return not start <= local.hour < end


async def admin_actions_outside_hours(p: Pass) -> list[dict]:
    by_admin: dict[tuple, list] = {}
    flt = {"event": "api.request", "actor_role": {"$in": ["admin", "staff"]}, "method": {"$in": ["POST", "PUT", "PATCH", "DELETE"]}}
    for e in await p.audit(flt, p.since):
        if _outside_work_hours(e.get("at") or "") and (e.get("details") or {}).get("status", 500) < 400:
            local_day = datetime.fromisoformat(e["at"]).astimezone(ZoneInfo(TIMEZONE)).strftime("%Y-%m-%d")
            by_admin.setdefault((e.get("actor_id"), e.get("actor_name"), local_day), []).append(e)
    return [_finding("admin_outside_hours", "security", "low", f"{actor_id}:{day}",
                     f"{name or 'An admin'} made changes outside working hours",
                     f"{len(es)} change(s) outside {WORK_HOURS.replace('-', ':00 to ')}:00 ({TIMEZONE}), such as {es[0].get('summary')}.",
                     actor_id=actor_id, changes=len(es), first_at=min(x["at"] for x in es), paths=sorted({x.get("path") for x in es})[:10])
            for (actor_id, name, day), es in by_admin.items()]


async def trail_integrity(p: Pass) -> list[dict]:
    from core import audit_integrity
    out, day = [], _bucket(p.now)
    state, health = audit_integrity.STATE, governance.health()
    if state["guard"] != "installed":
        out.append(_finding("trail_unguarded", "security", "high", day, "The audit trail is not append-only at the database",
                            f"The trigger that refuses changes to audit entries is {state['guard']}.", guard=state["guard"]))
    verify = state.get("last_verify")
    if verify and not verify["ok"]:
        out.append(_finding("trail_tampered", "security", "critical", verify["at"][:13],
                            "Audit trail verification failed",
                            f"{verify['altered_count']} entr(ies) altered, {verify['missing_count']} missing without a maintenance "
                            f"record, {verify['chain_breaks']} break(s) in the chain, in the newest {verify['checked']} sealed entries.",
                            altered=verify["altered"][:20], missing=verify["missing"][:20], chain_breaks=verify["chain_breaks"]))
    before = p.state.get("health") or {}
    for field, title in (("events_lost", "Audit events were lost"), ("degraded_entries", "Audit entries could not be built in full"),
                         ("event_write_failures", "Audit events failed to write and were retried"),
                         ("system_log_write_failures", "System log lines could not be stored"),
                         ("early_log_records_dropped", "Log lines from start-up were dropped")):
        grew = (health.get(field) or 0) - (before.get(field) or 0)
        if grew > 0:
            lost = field in ("events_lost", "degraded_entries", "system_log_write_failures")
            out.append(_finding(f"trail_{field}", "system" if "log" in field else "security", "high" if lost else "medium",
                                _bucket(p.now, 1), title, f"{grew} since the last scan ({health.get(field)} since this server started). "
                                f"{health.get('events_waiting')} event(s) are waiting to be written.", count=grew))
    p.state["health"] = {k: v for k, v in health.items() if isinstance(v, int)}
    return out


# ----------------------------------------------------------------------------- system failures

async def errors(p: Pass) -> list[dict]:
    out = []
    known = p.db[KNOWN_ERRORS]
    recent = await p.logs({"level": {"$in": ["ERROR", "CRITICAL"]}}, p.now - timedelta(days=7) if p.first_run else p.since, 20000)
    seen: dict[str, dict] = {}
    for e in recent:
        sig = signature(e.get("scope") or "", e.get("message") or "")
        row = seen.setdefault(sig, {"count": 0, "first": e, "scope": e.get("scope")})
        row["count"] += 1
    for sig, row in seen.items():
        key = hashlib.sha256(sig.encode()).hexdigest()[:32]
        was = await known.find_one({"id": key}, {"_id": 0, "id": 1})
        if was:
            await known.update_one({"id": key}, {"$set": {"last_seen": _iso(p.now)}, "$inc": {"count": row["count"]}})
            continue
        await known.insert_one({"_id": key, "id": key, "signature": sig, "first_seen": _iso(p.now), "last_seen": _iso(p.now), "count": row["count"]})
        if p.first_run:
            continue  # the first pass learns what is already normal instead of raising all of it
        first = row["first"]
        out.append(_finding("new_error", "system", "medium", key, "An error never seen before",
                            f"{sig} ({row['count']} time(s) so far). At {first.get('where') or 'unknown'}.",
                            log_id=first.get("id"), scope=row["scope"], request_id=first.get("request_id"), count=row["count"]))
    hour = await p.logs({"level": {"$in": ["ERROR", "CRITICAL"]}}, p.now - timedelta(hours=1), 20000)
    by_sig: dict[str, int] = {}
    for e in hour:
        sig = signature(e.get("scope") or "", e.get("message") or "")
        by_sig[sig] = by_sig.get(sig, 0) + 1
    for sig, n in by_sig.items():
        if n >= SAME_ERROR_AN_HOUR:
            out.append(_finding("repeated_error", "system", "high", f"{hashlib.sha256(sig.encode()).hexdigest()[:16]}:{_bucket(p.now, 1)}",
                                f"The same error {n} times in an hour", sig, count=n))
    week = await p.db[governance.SYSTEM_LOG_COLLECTION].count_documents(
        {"level": {"$in": ["ERROR", "CRITICAL"]}, "at": {"$gte": _iso(p.now - timedelta(days=7, hours=1)), "$lt": _iso(p.now - timedelta(hours=1))}})
    average = week / (7 * 24)
    if len(hour) >= ERROR_RISE_MIN and len(hour) > ERROR_RISE_FACTOR * max(average, 1.0):
        out.append(_finding("error_rise", "system", "high", _bucket(p.now, 1), f"Errors are up: {len(hour)} in the last hour",
                            f"{len(hour)} errors in the last hour against an hourly average of {average:.1f} over the 7 days before.",
                            last_hour=len(hour), hourly_average=round(average, 1)))
    client = await p.db[governance.SYSTEM_LOG_COLLECTION].count_documents(
        {"scope": {"$in": ["client.web", "client.ios", "client.android"]}, "at": {"$gte": _iso(p.now - timedelta(hours=1))}})
    if client >= CLIENT_ERRORS_AN_HOUR:
        out.append(_finding("app_errors", "system", "medium", _bucket(p.now, 1), f"The app reported {client} errors in an hour",
                            "Phones or browsers are reporting crashes or failed requests. Filter the System log by scope client.",
                            count=client))
    return out


async def background_jobs(p: Pass) -> list[dict]:
    from routes.operations import job_health
    out = []
    for job in job_health():
        if job.get("health") == "failed":
            out.append(_finding("job_failed", "system", "high", f"{job['id']}:{_bucket(p.now)}",
                                f"Background job {job['id'].replace('_', ' ')} is not running properly",
                                f"Status {job.get('status')}; {job.get('health_error') or job.get('last_error') or 'no detail'}. "
                                f"Last success: {job.get('last_success') or 'never since this server started'}.",
                                job=job["id"], error=job.get("health_error"), last_success=job.get("last_success")))
    return out


async def undelivered_notices(p: Pass) -> list[dict]:
    from core import notify_outbox
    dead = await p.db[notify_outbox.COLL].find({"status": "dead", "dead_at": {"$gte": _iso(p.since)}},
                                               {"_id": 0, "id": 1, "channel": 1, "last_error": 1}).to_list(200)
    if not dead:
        return []
    return [_finding("notices_given_up", "system", "medium", _bucket(p.now, 1), f"{len(dead)} notice(s) could not be delivered",
                     "TradeAPP gave up on these after its retries: " + "; ".join(f"{d.get('channel')}: {str(d.get('last_error'))[:80]}" for d in dead[:5]),
                     count=len(dead), keys=[d["id"] for d in dead[:20]])]


async def refusals_before_the_audit_layer(p: Pass) -> list[dict]:
    from core import edge_refusals
    out, before, now = [], p.state.get("refusals") or {}, edge_refusals.snapshot()
    for check, c in now.items():
        grew = c["count"] - (before.get(check) or 0)
        if grew >= REFUSALS_A_PASS:
            gate = check == "origin_gate"
            out.append(_finding("refusals", "security" if gate else "system", "high" if gate else "medium", f"{check}:{_bucket(p.now, 1)}",
                                f"{grew} requests refused by the {check.replace('_', ' ')}",
                                "If the Cloudflare Worker is live, its secret may not match the server's: every visitor is then refused."
                                if gate else f"{grew} requests were refused with HTTP {c['status']} since the last scan.", count=grew))
    p.state["refusals"] = {k: v["count"] for k, v in now.items()}
    return out


# ----------------------------------------------------------------------------- data handling

async def bulk_and_destructive_changes(p: Pass) -> list[dict]:
    out = []
    for e in await p.audit({"op": {"$in": ["bulk_delete", "bulk_update", "drop"]}}, p.since):
        person = e.get("actor_type") == "user"
        if e["op"] == "drop":
            out.append(_finding("collection_dropped", "data", "critical", e["id"], f"Collection {e['collection']} was dropped",
                                f"{e.get('count')} documents removed at once by {e.get('actor_name')}.", entry_id=e["id"],
                                collection=e["collection"], count=e.get("count"), actor=e.get("actor_name")))
        elif e["collection"] in governance.BULK_VALUES_EXEMPT:
            continue  # the vehicle catalogue is replaced wholesale on every upload
        elif e["op"] == "bulk_delete":
            out.append(_finding("bulk_delete", "data", "high" if person else "medium", e["id"],
                                f"{e.get('count')} {e['collection']} records deleted at once",
                                f"By {e.get('actor_name')} ({e.get('actor_type')}). Each record's values are kept on the trail under this bulk id.",
                                entry_id=e["id"], collection=e["collection"], count=e.get("count"), actor=e.get("actor_name")))
        elif person:
            out.append(_finding("bulk_update", "data", "medium", e["id"], f"{e.get('count')} {e['collection']} records changed at once",
                                f"By {e.get('actor_name')}. Fields: {', '.join(e.get('changed_fields') or []) or 'unknown'}.",
                                entry_id=e["id"], collection=e["collection"], count=e.get("count"), actor=e.get("actor_name")))
    for e in await p.audit({"event": "trash.purged", "actor_type": "user"}, p.since):
        out.append(_finding("trash_purged", "data", "medium", e["id"], "A record was permanently deleted from the trash",
                            f"{e.get('summary')}. By {e.get('actor_name')}.", entry_id=e["id"], actor=e.get("actor_name")))
    for e in await p.audit({"event": "audit.maintenance"}, p.since):
        out.append(_finding("trail_maintenance", "data", "low", e["id"], "The audit trail was changed through maintenance",
                            f"{e.get('summary')}. By {e.get('actor_name')}.", entry_id=e["id"], actor=e.get("actor_name")))
    scripts: dict[str, int] = {}
    for e in await p.audit({"actor_type": "system", "actor_name": {"$regex": "^script:"}}, p.since):
        scripts[e["actor_name"]] = scripts.get(e["actor_name"], 0) + 1
    for name, n in scripts.items():
        out.append(_finding("script_ran", "data", "low", f"{name}:{_bucket(p.now)}", "A maintenance script changed data",
                            f"{name} wrote {n} audit entr(ies) since the last scan.", script=name, entries=n))
    return out


async def unusual_downloads(p: Pass) -> list[dict]:
    out = []
    day = await p.audit({"event": "api.request", "method": "GET", "actor_type": "user"}, p.now - timedelta(hours=24), 20000)
    by_actor: dict[str, list] = {}
    for e in day:
        if (e.get("details") or {}).get("status", 500) < 400 and e.get("actor_id"):
            by_actor.setdefault(e["actor_id"], []).append(e)
    for actor_id, es in by_actor.items():
        if len(es) < DOWNLOADS_A_DAY:
            continue
        earlier = await p.db[governance.AUDIT_COLLECTION].count_documents(
            {"event": "api.request", "method": "GET", "actor_id": actor_id,
             "at": {"$gte": _iso(p.now - timedelta(days=15)), "$lt": _iso(p.now - timedelta(hours=24))}})
        usual = earlier / 14
        if len(es) > DOWNLOAD_RISE_FACTOR * max(usual, 1.0):
            out.append(_finding("downloads", "data", "medium", f"{actor_id}:{_bucket(p.now)}",
                                f"{es[0].get('actor_name') or 'A user'} downloaded {len(es)} documents in 24 hours",
                                f"Their usual is about {usual:.0f} a day. Reports, exports and PDFs are counted.",
                                actor_id=actor_id, count=len(es), usual=round(usual, 1)))
    return out


async def changes_outside_the_owners_dealership(p: Pass) -> list[dict]:
    out, groups = [], None
    flt = {"collection": {"$in": list(OWNED)}, "op": {"$in": ["update", "delete"]}, "actor_role": "dealer"}
    for e in await p.audit(flt, p.since):
        owner, actor = e.get("dealership_id"), e.get("actor_dealership_id")
        if not owner or not actor or owner == actor:
            continue
        if groups is None:
            groups = [set(g.get("dealership_ids") or []) for g in await p.db.dealer_groups.find({}, {"_id": 0, "dealership_ids": 1}).to_list(500)]
        if any(owner in g and actor in g for g in groups):
            continue  # a group manager working in another dealership of their group
        out.append(_finding("cross_dealership_change", "data", "high", e["id"],
                            f"A {e['collection']} record was changed by a dealer from another dealership",
                            f"{e.get('actor_name')} (dealership {actor}) changed record {e.get('entity_id')} of dealership {owner}. "
                            f"Fields: {', '.join(e.get('changed_fields') or []) or 'whole record'}.",
                            entry_id=e["id"], collection=e["collection"], entity_id=e.get("entity_id"), actor_id=e.get("actor_id")))
    return out


RULES = (failed_signins, staff_signin_from_a_new_address, privilege_changes, admin_actions_outside_hours, trail_integrity,
         errors, background_jobs, undelivered_notices, refusals_before_the_audit_layer,
         bulk_and_destructive_changes, unusual_downloads, changes_outside_the_owners_dealership)


# ----------------------------------------------------------------------------- findings

async def raise_finding(db, finding: dict, now: datetime) -> bool:
    """Store a finding, or update the open one with the same key. True when it is new."""
    coll = db[FINDINGS]
    existing = await coll.find_one({"key": finding["key"]}, {"_id": 0, "id": 1, "count": 1})
    if existing:
        await coll.update_one({"id": existing["id"]}, {"$set": {"last_seen": _iso(now), "detail": finding["detail"],
                                                                 "evidence": finding["evidence"]}, "$inc": {"count": 1}})
        return False
    fid = hashlib.sha256(finding["key"].encode()).hexdigest()[:24]
    try:
        await coll.insert_one({"_id": fid, "id": fid, **finding, "status": "open", "first_seen": _iso(now), "last_seen": _iso(now),
                               "count": 1, "acknowledged_at": None, "acknowledged_by": None, "note": None, "emailed": False})
    except Exception as e:
        if type(e).__name__ == "DuplicateKeyError":  # another server's pass stored it first
            return False
        raise
    await governance.record("finding.raised", f"{finding['severity'].upper()}: {finding['title']}", entity_type=FINDINGS,
                            entity_id=fid, details={"rule": finding["rule"], "category": finding["category"]}, db=db)
    return True


async def acknowledge(db, finding_id: str, note: str, by: dict) -> Optional[dict]:
    note = (note or "").strip()
    res = await db[FINDINGS].update_one({"id": finding_id, "status": "open"}, {"$set": {
        "status": "acknowledged", "acknowledged_at": _iso(datetime.now(timezone.utc)), "note": note[:1000],
        "acknowledged_by": {"id": by.get("id"), "email": by.get("email")}}})
    if not res.modified_count:
        return None
    fresh = await db[FINDINGS].find_one({"id": finding_id}, {"_id": 0})
    await governance.record("finding.acknowledged", f"Acknowledged: {fresh['title']}", entity_type=FINDINGS, entity_id=finding_id,
                            details={"note": note[:300], "rule": fresh["rule"]}, db=db)
    return fresh


async def _email_digest(db, new: list[dict], now: datetime) -> int:
    """One e-mail per admin for this pass's serious findings, through the outbox. Returns how many were queued."""
    serious = [f for f in new if f["severity"] in EMAILED]
    if not serious:
        return 0
    from core import notify_outbox
    extra = [a.strip() for a in os.environ.get("AUDIT_ALERT_EMAILS", "").split(",") if a.strip()]
    admins = [u["email"] for u in await db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "email": 1}).to_list(50)
              if u.get("email")]
    to = sorted(set(admins + extra))
    if not to:
        logger.error("Log scans: %d serious finding(s) and nobody to e-mail (no active admin has an address)", len(serious))
        return 0
    rows = "".join(f"<tr><td><b>{html.escape(f['severity'].upper())}</b></td><td>{html.escape(CATEGORIES[f['category']])}</td>"
                   f"<td>{html.escape(f['title'])}<br><small>{html.escape(f['detail'][:300])}</small></td></tr>" for f in serious)
    payload = {"subject": f"TradeAPP: {len(serious)} serious finding(s) in the logs"[:120],
               "html": f"<p>The log scan at {now.strftime('%Y-%m-%d %H:%M')} UTC found:</p><table cellpadding='6'>{rows}</table>"
                       "<p>Each stays open in the admin cockpit (Audit and logs, Findings) until someone acknowledges it.</p>"}
    queued = 0
    for address in to:
        key = f"finding-digest:{now.strftime('%Y%m%dT%H%M')}:{hashlib.sha256(address.encode()).hexdigest()[:12]}"
        queued += bool(await notify_outbox.enqueue(key, "email", address, payload))
    if queued:
        await db[FINDINGS].update_many({"key": {"$in": [f["key"] for f in serious]}}, {"$set": {"emailed": True}})
        notify_outbox.kick()
    return queued


async def scan(db, now: Optional[datetime] = None) -> dict:
    """One pass of every rule. Returns what happened (for the job log, the admin endpoint and tests)."""
    now = now or datetime.now(timezone.utc)
    await docstore.prepare(db, [FINDINGS, KNOWN_ERRORS, STATE])
    state = await db[STATE].find_one({"id": "state"}, {"_id": 0}) or {}
    last = None
    try:
        last = datetime.fromisoformat(state["last_run_at"]) if state.get("last_run_at") else None
    except (ValueError, TypeError):
        logger.warning("Log scans: the stored last-run time can't be read; scanning as if for the first time")
    p = Pass(db, now, last, state)
    new, failed = [], []
    for rule in RULES:
        try:
            findings = await rule(p)
        except Exception as e:
            COUNTS["rule_failures"] += 1
            failed.append(rule.__name__)
            logger.exception("Log scan rule %s failed", rule.__name__)
            findings = [_finding("scan_rule_failed", "system", "high", f"{rule.__name__}:{_bucket(now)}",
                                 f"A log scan rule failed: {rule.__name__.replace('_', ' ')}",
                                 f"{type(e).__name__}. This check did not run, so what it looks for may be going unseen.", rule_name=rule.__name__)]
        for f in findings:
            try:
                if await raise_finding(db, f, now):
                    new.append(f)
            except Exception:
                COUNTS["store_failures"] += 1
                logger.exception("Log scans: a finding could not be stored: %s", f.get("title"))
    emailed = 0
    try:
        emailed = await _email_digest(db, new, now)
    except Exception:
        logger.exception("Log scans: the findings e-mail could not be queued")
    await db[STATE].update_one({"id": "state"}, {"$set": {"last_run_at": _iso(now), "health": p.state.get("health") or {},
                                                             "refusals": p.state.get("refusals") or {}}}, upsert=True)
    COUNTS.update(last_pass_at=_iso(now), raised_last_pass=len(new))
    if new:
        logger.info("Log scans: %d new finding(s), %d e-mail(s) queued", len(new), emailed)
    return {"at": _iso(now), "new": [{"key": f["key"], "severity": f["severity"], "title": f["title"]} for f in new],
            "rules_failed": failed, "emails_queued": emailed}


def start(db, background: set) -> None:
    from core import job_loop
    job_loop.start("log_scan", SCAN_EVERY_S, lambda: scan(db), background, logger)
