"""Data governance: an audit trail of every change and a system log of every warning and error.

Audit trail (`audit_events`)
    Every insert, update and delete made through docstore is recorded by `docstore.AUDIT_HOOK`, which this
    module installs. The entry is written on the same connection and in the same transaction as the change,
    so a change can't be committed without its audit entry. Each entry records who (the signed-in user, a
    partner API client, or the system task), what (collection, document id, the fields that changed with
    their old and new values, or the whole document for an insert or delete), when, and from where (request
    id, method, path, IP, user agent). Secrets are redacted and very long values truncated. Besides data
    changes, every API write, every data export (PDF/CSV) and every refused request (401/403) is
    recorded as an `api.request` event, so failed logins and access attempts are on the trail too. A refused
    request with no signed-in user is recorded once per address, method and status a minute; repeats are
    counted in the system log (#311).

System log (`system_logs`)
    Every WARNING, ERROR and CRITICAL log record from any module, every unhandled exception (with its stack
    and request id) and every crashed background task is stored, with emails, phone numbers and tokens
    masked. Nothing that fails is left only in a server console. System log entries are kept for
    SYSTEM_LOG_RETENTION_DAYS; audit entries are kept indefinitely.

Retention of sensitive values (SEC-03)
    SA ID numbers and bank account numbers (plain, sealed `_enc` and `_last4`) are never written to the audit
    trail: the field names are redacted wherever they appear, at any depth. Entries written before this rule
    are re-redacted in place at start-up (`scrub_history`): the entry is kept, only those values are replaced.
"""
from __future__ import annotations

import asyncio
import collections

from core import economy  # the shared wake-up in economy mode
import contextvars
import ipaddress
import json
import logging
import os
import re
import sys
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import asyncpg

import docstore
from core import live_changes, read_budget

AUDIT_COLLECTION = docstore.AUDIT_COLLECTION
SYSTEM_LOG_COLLECTION = "system_logs"
TRASH_COLLECTION = "trash"
SYSTEM_LOG_RETENTION_DAYS = int(os.environ.get("SYSTEM_LOG_RETENTION_DAYS", "90"))
# Proxies in front of the backend that append to X-Forwarded-For (Railway's edge: 1). 0 ignores the header.
TRUSTED_PROXY_HOPS = int(os.environ.get("TRUSTED_PROXY_HOPS", "1"))


def client_ip(headers, peer: str, *, scope=None) -> str:
    """The caller's address. X-Forwarded-For grows left to right and the caller controls everything before
    our proxies' entries, so the left-most value is whatever an attacker sends: it must never feed a rate
    limit or an allowlist. Take the entry our nearest trusted proxy added instead."""
    # Set only by the outer origin gate after credential and literal-IP validation.
    # This is an ASGI scope field, never an HTTP header supplied by a visitor.
    from core.origin_guard import CLIENT_IP_SCOPE_KEY
    if scope and scope.get(CLIENT_IP_SCOPE_KEY):
        return scope[CLIENT_IP_SCOPE_KEY]
    hops = [h.strip() for h in (headers.get("x-forwarded-for") or "").split(",") if h.strip()]
    if TRUSTED_PROXY_HOPS and len(hops) >= TRUSTED_PROXY_HOPS:
        return hops[-TRUSTED_PROXY_HOPS]
    return peer or ""


def request_ip(request) -> str:
    return client_ip(request.headers, request.client.host if request.client else "", scope=request.scope)


def limit_ip(ip: str) -> str:
    """The address as limits and blocks count it (#1459). An IPv6 address counts as its /64 network, written as that
    network's first address: one home, phone or server holds a whole /64, so a limit on the full address is no limit.
    IPv4, and anything that isn't an address, stays as it is. Never for the audit trail, the partner allowlist or a
    supplier's callback addresses: those need the whole address."""
    if ":" not in ip:
        return ip
    try:
        addr = ipaddress.IPv6Address(ip)
    except ValueError:
        return ip
    return str(addr.ipv4_mapped or ipaddress.IPv6Address(int(addr) >> 64 << 64))


def request_limit_ip(request) -> str:
    """The caller's address for a limit: `limit_ip` of request_ip, or "unknown"."""
    return limit_ip(request_ip(request)) or "unknown"

# Collections whose writes are not audited: the governance stores themselves, and high-churn housekeeping
# (counters, rate-limit windows, lookup caches). The trash keeps full copies and records its own events.
NOT_AUDITED = {
    AUDIT_COLLECTION, SYSTEM_LOG_COLLECTION, TRASH_COLLECTION, "audit_seals", "audit_seal_checkpoint", "audit_findings",
    "log_scan_known_errors", "log_scan_state", "log_scan_pending", "counters",
    "public_valuation_ratelimit", "public_valuation_ocr_ratelimit", "partner_api_rate", "login_failures", "security_events", "tu_lookup_log",
    "auth_challenges", "cartrust_callback_deliveries", "outside_limits",
    # A catalogue file staged for 30 minutes between its preview and confirm: vehicle data, not a decision. The
    # preview and the confirm are each recorded as an event with their counts.
    "catalogue_previews",
    # The vehicle market database (#345): public adverts re-read many times a day, no business decision or
    # personal data in them; each record carries its own first/last seen and price history.
    "market_listings", "market_searches", "market_snapshots",
    # Billing (#862): a row for every billable action, updated once when it is sent, is itself the permanent record; and
    # Lago's deliveries, one row each (the replay guard). Prices, clients, invoices, payments and holds are audited.
    "billing_charges", "billing_webhook_deliveries",
}
# The rows of billing_state that only say which server is running a billing job: renewed at every step, up to 96 passes a
# day while Lago is behind. The rest of billing_state changes a few times a day and is audited (#1255).
BILLING_LEASES = {"lease", "dunning-lease"}
# Only Ava's 128 live reservations and daily dashboard totals are disposable (#1639).
# Keep quota history, settings, corrections and every collection drop on the trail.
AVA_HOUSEKEEPING = {
    "ai_usage": re.compile(r"ava-live-[0-7][0-9a-f]"),
    "operations_settings": re.compile(r"ava-day-[0-9]{4}-[0-9]{2}-[0-9]{2}"),
}
# Fields that change as bookkeeping, not as data: a change touching only these is not recorded.
IGNORED_FIELDS = {"pdf_cache_etag", "pdf_cache_url", "updated_at", "wallet_updated_at", "last_seen_at",
                  "last_active_at", "reward_redeem_lease", "list_until"}  # list_until: worked out from the car (#556)
# Fields never copied into an audit entry, per collection: a stored PDF's bytes (core/stored_documents). Its
# metadata (who, when, which version, size) is still recorded on insert and delete.
AUDIT_OMIT_FIELDS = {"outside_contacts": {"contact_enc", "fingerprint"},
                     "outside_sales": {"buyer_enc", "access", "binding", "request_id", "history", "grant_hash", "application_id"},
                     "stored_documents": {"stored"}, "cover_preferences": {"picks", "learning"},
                     "users": {"cover_picks", "cover_learning"},
                     # A position stays on the car, or on its draft, never in the permanent trail (#1563).
                     "submissions": {"loaded_location"}, "submission_drafts": {"loaded_location"}}
# ^disc$: a scan link's decoded licence disc (routes/scan_links.py, #238) never reaches the trail.
# owner_?\d*_?id, idnumber, id_?no$: the vendors' names for an owner's ID number in CarTrust/Kredo reports (OwnerID,
# PreviousOwnerID, PreviousOwner1_ID, IDNumber), DS-01 of the 5 December 2026 audit.
SENSITIVE_KEY = re.compile(r"(password|secret|token|authorization|cookie|otp|jti|api_key|apikey|private_key|hash|id_number|bank_account_no|^disc$|owner_?\d*_?id|idnumber|id_?no$|_enc$|^sealed$|^topics_v1$)", re.I)
MAX_VALUE_CHARS = 2000
BULK_THRESHOLD = 50  # writes touching more documents than this get one summary entry
BULK_IDS_KEPT = 20000  # ids listed on the summary
BULK_VALUES_MAX = 20000  # above this a bulk update or delete keeps the summary only, and says so on it
BULK_VALUES_EXEMPT = {"vehicle_specs"}  # the vehicle catalogue: reference data replaced wholesale on each upload

# The current request: a mutable dict so the auth dependency can name the actor and the request
# middleware (outside it) still sees the name when it records the request.
_request: contextvars.ContextVar[Optional[dict]] = contextvars.ContextVar("governance_request", default=None)
# Name of the background task or job doing the work when there is no request (scheduler, startup, ...).
_system_actor: contextvars.ContextVar[str] = contextvars.ContextVar("governance_system_actor", default="system")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def set_actor(user: Optional[dict], actor_type: str = "user") -> None:
    """Called by the auth dependencies: everything written for the rest of the request is attributed to them."""
    ctx = _request.get()
    if ctx is not None and user:
        info = user.get("dealer_info") or {}
        name = f"{info.get('first_name', '')} {info.get('last_name', '')}".strip()
        ctx["actor"] = {"type": actor_type, "id": user.get("id"), "email": user.get("email"),
                        "name": name or user.get("email") or user.get("name"), "role": user.get("role"),
                        "dealership_id": user.get("dealership_id")}


def system_actor(name: str, *, in_request: bool = False):
    """Attribute work done outside a request, e.g. `with system_actor("trash-retention"): ...`. `in_request`: also when a
    request happens to set the work off (a car's automatic close, when somebody opens a screen): it is recorded as the
    system's, without that person, their address or their device (#1499)."""
    class _Scope:
        def __enter__(self):
            self._token = _system_actor.set(name)
            self._request = _request.set(None) if in_request else None

        def __exit__(self, *exc):
            if self._request is not None:
                _request.reset(self._request)
            _system_actor.reset(self._token)
    return _Scope()


def _actor() -> dict:
    ctx = _request.get()
    if ctx is not None:
        return ctx.get("actor") or {"type": "anonymous", "id": None, "name": "anonymous"}
    return {"type": "system", "id": None, "name": _system_actor.get()}


def _context_fields() -> dict:
    ctx = _request.get() or {}
    return {"request_id": ctx.get("request_id"), "method": ctx.get("method"), "path": ctx.get("path"),
            "ip": ctx.get("ip"), "user_agent": ctx.get("user_agent")}


# ----------------------------------------------------------------------------- redaction

def sanitize(value: Any, depth: int = 0) -> Any:
    """A copy safe to keep in the audit trail: secrets replaced, long values (photos, PDFs) truncated."""
    if depth > 8:
        return "[nested too deep]"
    if isinstance(value, dict):
        return {str(k): ("[REDACTED]" if SENSITIVE_KEY.search(str(k)) else sanitize(v, depth + 1)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        items = [sanitize(v, depth + 1) for v in value[:200]]
        return items + ([f"[{len(value) - 200} more items]"] if len(value) > 200 else [])
    if isinstance(value, (bytes, bytearray)):
        return f"[{len(value)} bytes]"
    if isinstance(value, str) and _json_like(value):
        value = _sanitize_json_text(value, depth)
    if isinstance(value, str) and len(value) > MAX_VALUE_CHARS:
        return value[:200] + f"… [{len(value)} characters]"
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


MAX_JSON_TEXT = 1_000_000  # characters parsed at most; a longer JSON-looking string is withheld whole
# Text that starts with [ or { (after spaces) is parsed. If it doesn't parse, it is kept only when it can't hold a
# key and its value: no quote, colon or equals sign anywhere ("[draft] see {ref}"). Otherwise it is withheld.
_KEY_MARKS = re.compile(r"[\"':=]")


def _json_like(text: str) -> bool:
    return text.lstrip()[:1] in ("[", "{")


def _sanitize_json_text(text: str, depth: int) -> str:
    """JSON kept as a string (a vendor callback, a report payload) gets the same key rules as a dict, so an owner's
    ID inside it isn't kept either (DS-01). Fails closed: bracketed text that doesn't parse (cut short, broken, too
    deep, a Python dict written as text) or is too long to parse is withheld whole, since its keys can't be checked,
    unless it can't carry a key at all."""
    if len(text) > MAX_JSON_TEXT:
        return text if not _KEY_MARKS.search(text) else f"[JSON text withheld: {len(text)} characters]"
    try:
        parsed = json.loads(text)
    except (ValueError, RecursionError):
        return text if not _KEY_MARKS.search(text) else f"[unparsed JSON text withheld: {len(text)} characters]"
    clean = sanitize(parsed, depth + 1)
    return text if clean == parsed else json.dumps(clean)


_EMAIL = re.compile(r"([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})")
_PHONE = re.compile(r"(?<!\d)(\+?27|0)(\d{2})\d{4}(\d{3})(?!\d)")
_LONG_TOKEN = re.compile(r"\b[A-Za-z0-9_\-]{32,}\b")


_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_BEARER = re.compile(r"(?i)\b(bearer)\s+[A-Za-z0-9._~+/=\-]{8,}")
_URL_SECRET = re.compile(r"(://[^/\s:@]+):[^@\s/]+@")  # the password in scheme://user:password@host


def redact_text(text: str, *, tokens: bool = True, keep_ids: bool = False) -> str:
    """Mask personal data and credentials in free text (log messages, stacks): POPIA-safe logs. `keep_ids` leaves
    record ids (UUIDs) readable and still masks every other long token."""
    text = _URL_SECRET.sub(r"\1:[secret]@", text)
    text = _BEARER.sub(lambda m: f"{m.group(1)} [token]", text)
    text = _EMAIL.sub(lambda m: f"{m.group(1)}***@{m.group(2)}", text)
    text = _PHONE.sub(lambda m: f"{m.group(1)}{m.group(2)}****{m.group(3)}", text)
    if not tokens:
        return text
    if keep_ids:
        return _LONG_TOKEN.sub(lambda m: m.group(0) if _UUID.match(m.group(0)) else "[token]", text)
    return _LONG_TOKEN.sub("[token]", text)


def console_text(text: str) -> str:
    """Free text made safe for the server console and stderr: what the system log masks, with record ids kept."""
    return redact_text(text, keep_ids=True)


def mask_query(target: str) -> str:
    """A request target with its query values removed: `/api/x?q=a%40b.com&page=2` becomes `/api/x?q=*&page=*`.
    Values arrive percent-encoded, so pattern masking would miss them; the names are enough to follow a request."""
    path, sep, query = target.partition("?")
    if not sep:
        return target
    return path + "?" + "&".join(part.split("=", 1)[0] + "=*" if "=" in part else "*" for part in query.split("&") if part)


ANCHOR_FIELD = "audit_anchor"
ANCHOR = re.compile(r"^\d{1,15}:[0-9a-f]{64}$")


class ConsoleRedaction(logging.Filter):
    """The server console gets the system log's masking (#299): the hosting provider keeps those lines under its
    own retention. The message, the traceback printed under it, and the access log's query strings are all masked;
    record ids stay readable. A line that can't be masked is replaced, never printed raw."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            args = record.args
            if record.name == "uvicorn.access" and isinstance(args, tuple) and len(args) == 5:
                # uvicorn's access formatter reads these five arguments itself, so they keep their shape
                record.args = (args[0], args[1], mask_query(str(args[2])), args[3], args[4])
            else:
                message = record.getMessage()
                masked = console_text(message)
                # The audit trail's anchor is a number and a 64-character digest, which the masking above treats as a
                # token. It has to reach the console (it is the copy of the trail's newest seal kept outside the
                # database), so it travels as its own field, `extra={"audit_anchor": ...}`, and is printed only if it
                # is exactly an anchor. Nothing else is exempt: the same digest written into a message is masked.
                anchor = getattr(record, ANCHOR_FIELD, None)
                if isinstance(anchor, str) and ANCHOR.match(anchor):
                    masked = f"{masked} anchor={anchor}"
                if masked != message:
                    record.msg, record.args = masked, None
            if record.exc_info and record.exc_info[0] is not None:
                # logging prints exc_text when it is set, so the traceback is formatted here, masked, and reused
                record.exc_text = console_text("".join(traceback.format_exception(*record.exc_info)).rstrip("\n"))
            elif record.exc_text:
                record.exc_text = console_text(record.exc_text)
            if record.stack_info:
                record.stack_info = console_text(record.stack_info)
        except Exception as e:  # silent-ok: the line is replaced by a notice naming the error, so the console still shows it
            record.msg, record.args = f"[log line withheld: it could not be masked ({type(e).__name__})]", None
            record.exc_info = record.exc_text = record.stack_info = None
        return True


def stderr_line(text: str) -> None:
    """The last resort when the database can't take a line: stderr, masked like the console."""
    print(console_text(text), file=sys.stderr)


# ----------------------------------------------------------------------------- audit trail

def _doc_id(doc: dict) -> Optional[str]:
    v = doc.get("id") or doc.get("reference") or doc.get("_id")
    return None if v is None else str(v)


def _entry(collection: str, op: str, **fields) -> dict:
    actor = _actor()
    return {
        # written redacted, so start-up's re-redaction of older entries has nothing to do here (scrub_history, #934)
        **({SCRUBBED: True} if collection in SCRUB_COLLECTIONS else {}),
        "id": str(uuid.uuid4()),
        "at": now_iso(),
        "event": f"{collection}.{op}",
        "collection": collection,
        "op": op,
        "actor_type": actor.get("type"),
        "actor_id": actor.get("id"),
        "actor_name": actor.get("name"),
        "actor_email": actor.get("email"),
        "actor_role": actor.get("role"),
        "actor_dealership_id": actor.get("dealership_id"),  # whose record a dealer changed can be compared with whose they are (#293)
        **_context_fields(),
        **fields,
    }


def _changes(before: dict, after: dict) -> dict:
    keys = (set(before) | set(after)) - {"_id"} - IGNORED_FIELDS
    # sanitized keyed by field name, so a redacted field (sa_id_number) is redacted here too, not only nested ones
    return sanitize({k: [before.get(k), after.get(k)] for k in sorted(keys) if before.get(k) != after.get(k)})


SCRUBBED, SCRUB_COLLECTIONS = "sec03_scrubbed", ("users", "dealerships")


async def scrub_history(db) -> int:
    """SEC-03: users and dealerships entries written before ID and bank numbers were redacted can hold them.
    Re-sanitizes them in place, once each (marked). Returns how many it rewrote.

    The trail is append-only, so this goes through maintenance, the one door (#284). It never stops start-up: where
    the trail refuses the rewrite (a role that may not run maintenance, #325), it warns and leaves the entries as
    they are, unmarked, for the next start."""
    from core import audit_integrity
    done = 0
    query = {"collection": {"$in": list(SCRUB_COLLECTIONS)}, SCRUBBED: {"$exists": False}}
    entries = await db[AUDIT_COLLECTION].find(query, {"_id": 0, "id": 1, "changes": 1, "document": 1}).to_list(None)
    if not entries:
        return 0
    reason = "SEC-03: ID and bank numbers redacted in older entries"
    try:
        async with audit_integrity.maintenance(db, reason):
            for e in entries:
                fixed = {k: sanitize(e[k]) for k in ("changes", "document") if e.get(k) is not None}
                await audit_integrity.rewrite_entry(db, e["id"], {**fixed, SCRUBBED: True}, reason)
                done += any(fixed[k] != e[k] for k in fixed)
    except Exception as exc:  # the warning below says so; start-up goes on
        logging.getLogger("governance").warning(
            "Audit trail: the trail refused the SEC-03 re-redaction of %d older entries (%s); they stay as they are "
            "until a start that can run audit maintenance (core.audit_integrity.maintenance).",
            len(entries), type(exc).__name__)
        return 0
    if done:
        logging.getLogger("governance").info("Audit trail: redacted ID/bank values in %d older entries (SEC-03)", done)
    return done


def change_entries(collection: str, op: str, pairs: list) -> list[dict]:
    """docstore.AUDIT_HOOK: the audit entries for one write (pairs of (before, after) documents)."""
    entries = _change_entries(collection, op, pairs)
    if entries:
        _note_activity()
    return entries


def _note_activity() -> None:
    """Something reached the trail or the system log: jobs that follow writes (sealing, the log scans) have work.
    Only matters in economy mode, where they otherwise wait for the shared wake-up (core/job_loop.py)."""
    from core import job_loop
    job_loop.note_activity()


def _change_entries(collection: str, op: str, pairs: list) -> list[dict]:
    if collection in live_changes.WATCHED and pairs:  # the lists' "anything new?" (#332), once committed
        scopes = set().union(*(live_changes.scopes_of_write(collection, b, a) for b, a in pairs))
        docstore.after_commit(lambda: live_changes.bump(scopes))
    elif collection == "session_families" and pairs:
        # A local version poll can use its verified deadline only while all
        # family changes are observed. Invalidate after commit, never on rollback.
        if op == "drop":
            docstore.after_commit(live_changes.forget_all)
        else:
            affected = set()
            for before, after in pairs:
                if not before:
                    continue  # new sign-in, no cached owner
                # An ordinary rotation only extends the deadline. The one we
                # already verified remains a safe upper bound for the poll.
                if (after and before.get("id") == after.get("id")
                        and before.get("user_id") == after.get("user_id")
                        and not before.get("revoked_at") and not after.get("revoked_at")
                        and type(before.get("deadline")) in (int, float)
                        and type(after.get("deadline")) in (int, float)
                        and before["deadline"] <= after["deadline"]):
                    continue
                affected.update(row["user_id"] for row in (before, after) if row and row.get("user_id"))
            if affected:
                docstore.after_commit(lambda: live_changes.forget(affected))
    elif collection == "users" and pairs:  # a suspension, sign-out everywhere or password change: no more signal
        ids = [str((a or b or {}).get("id") or "") for b, a in pairs]
        docstore.after_commit(lambda: live_changes.forget(ids))
    elif collection in ("dealerships", "dealer_groups") and pairs:  # suspended dealership, group membership change
        docstore.after_commit(live_changes.forget_all)
    if op == "drop":  # a whole collection removed (#296): always recorded, whatever the collection
        count = (pairs[0][0] or {}).get("count") if pairs else None
        return [_entry(collection, "drop", entity_id=None, count=count,
                       summary=f"Collection {collection} dropped ({count} documents)")]
    if collection in NOT_AUDITED:
        return []
    if pattern := AVA_HOUSEKEEPING.get(collection):
        pairs = [(b, a) for b, a in pairs if not pattern.fullmatch(str((a or b or {}).get("_id", "")))]
        if not pairs:
            return []
    if collection == "billing_state":
        # Only the leases and the short-lived estimate payload are housekeeping (#1255). Keep
        # schedules, counters, claims and any other fields on the estimates' row.
        def without_estimates(doc):
            if doc and doc.get("id") == "balance-estimates-v1":
                return {k: v for k, v in doc.items() if k != "entries"}
            return doc

        pairs = [(without_estimates(b), without_estimates(a)) for b, a in pairs
                 if (a or b or {}).get("id") not in BILLING_LEASES
                 and not (op == "insert" and a and a.get("id") == "balance-estimates-v1"
                          and "entries" in a and a.keys() <= {"_id", "id", "entries"})]
        if not pairs:
            return []
    omit = AUDIT_OMIT_FIELDS.get(collection)
    if omit:
        pairs = [tuple(d and {k: v for k, v in d.items() if k not in omit} for d in pair) for pair in pairs]
    try:
        out = []
        if len(pairs) > BULK_THRESHOLD:
            ids = [_doc_id(b or a) for b, a in pairs]
            fields = sorted({k for b, a in pairs if b and a for k in _changes(b, a)}) if op == "update" else []
            summary = _entry(collection, f"bulk_{op}", entity_id=None, count=len(pairs), entity_ids=ids[:BULK_IDS_KEPT],
                             changed_fields=fields, summary=f"{len(pairs)} {collection} documents ({op})")
            # A bulk update or delete destroys the old values, so each record's entry is kept too (#285), tied to
            # the summary by `bulk_id`. A bulk insert destroys nothing (the documents are in the table), and
            # reference data replaced wholesale (BULK_VALUES_EXEMPT) would bury the trail: summary only.
            # One dealership's records only: the summary is that dealership's, so reports can attribute it.
            dealerships = {(b or a or {}).get("dealership_id") for b, a in pairs}
            if len(dealerships) == 1 and next(iter(dealerships)):
                summary["dealership_id"] = next(iter(dealerships))
            if op == "insert" or collection in BULK_VALUES_EXEMPT or len(pairs) > BULK_VALUES_MAX:
                if op != "insert" and collection not in BULK_VALUES_EXEMPT:
                    summary["values_not_kept"] = f"more than {BULK_VALUES_MAX} records"
                summary["per_record"] = False  # this entry is the only record of these changes
                return [summary]
            summary["per_record"] = True  # each record also has its own entry, carrying this one's id as bulk_id
            out.append(summary)
            bulk = {"bulk_id": summary["id"]}
        else:
            bulk = {}
        for before, after in pairs:
            doc = after if after is not None else before
            base = {"entity_id": _doc_id(doc), "dealership_id": doc.get("dealership_id")}
            if op == "update":
                changes = _changes(before, after)
                if not changes:
                    continue
                out.append(_entry(collection, op, **base, **bulk, changed_fields=list(changes), changes=changes))
            else:
                out.append(_entry(collection, op, **base, **bulk, document=sanitize({k: v for k, v in doc.items() if k != "_id"})))
        return out
    except Exception as e:  # never let a bug here block the business write: record that the entry was degraded
        HEALTH["degraded_entries"] += 1
        HEALTH["last_failure_at"] = now_iso()
        logging.getLogger("governance").exception("Audit entry build failed for %s.%s", collection, op)
        return [_entry(collection, op, entity_id=None, error=f"audit entry could not be built: {type(e).__name__}")]


# What has gone wrong with the trail itself, per process since start (#286). Shown by
# GET /api/admin/governance/health and read by the log scans, so a hole in the trail is never only a log line.
HEALTH = {"event_write_failures": 0, "events_written_late": 0, "events_lost": 0, "degraded_entries": 0,
          "early_log_records_dropped": 0, "system_log_write_failures": 0, "system_log_lines_lost": 0,
          "last_failure_at": None}
PENDING_MAX = 2000
RETRY_EVERY_S = 30
_pending: collections.deque = collections.deque()  # (database, entry) whose write failed: tried again by _retry


def health() -> dict:
    from core import audit_integrity, edge_refusals
    return {**HEALTH, "events_waiting": len(_pending), "system_log_lines_waiting": len(_log_backlog),
            "refused_before_audit": edge_refusals.snapshot(), "integrity": audit_integrity.state()}


# Refused for what is in the entry (half a character in a supplier's text, a value that isn't JSON or is too large for
# it), not because the database is down: the same entry would be refused for ever.
REFUSED = (asyncpg.DataError, asyncpg.ProgramLimitExceededError, TypeError, ValueError)
_HALF = re.compile(r"[\ud800-\udfff]")


def _whole_text(value: Any) -> Any:
    """A copy whose text Postgres takes: half a character (a cut emoji) becomes the replacement mark."""
    if isinstance(value, str):
        return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace") if _HALF.search(value) else value
    if isinstance(value, dict):
        return {_whole_text(k): _whole_text(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_whole_text(v) for v in value]
    return value


async def _store(database, collection: str, entry: dict) -> None:
    """Insert one audit event or system log line. Raises when the database can't take any now (the caller keeps it). One
    refused for what is in it never holds up the entries behind it (#1499): it is stored with its text mended, else as
    a short entry with the same id, time and actor that says so; only if that is refused too is it counted as lost."""
    try:
        await database[collection].insert_one(dict(entry))
        return
    except REFUSED as e:  # silent-ok: handled below, and said on the entry when it can't be stored whole
        why = type(e).__name__
    try:
        await database[collection].insert_one(_whole_text({k: v for k, v in entry.items() if k != "_id"}))
        return
    except REFUSED:  # silent-ok: the short entry below says it
        pass
    HEALTH["degraded_entries"] += 1
    HEALTH["last_failure_at"] = now_iso()
    short = {k: v[:200] if isinstance(v, str) else v for k, v in entry.items()
             if k != "_id" and (v is None or isinstance(v, (str, int, float)))}
    try:
        await database[collection].insert_one(_whole_text({**short, "error": f"could not be stored in full: {why}"}))
    except REFUSED:
        HEALTH["events_lost" if collection == AUDIT_COLLECTION else "system_log_lines_lost"] += 1
        stderr_line(f"[{collection}] an entry was refused ({why}) and is lost: {entry.get('id')}")


_retry_lock: Optional[tuple] = None  # (loop, lock): one retry pass at a time, per event loop


def _one_retry_at_a_time() -> asyncio.Lock:
    global _retry_lock
    loop = asyncio.get_running_loop()
    if _retry_lock is None or _retry_lock[0] is not loop:
        _retry_lock = (loop, asyncio.Lock())
    return _retry_lock[1]


async def retry_pending() -> int:
    """Write the events whose first write failed. Returns how many were written; the rest wait for the next pass.

    An event leaves the queue only after its write is confirmed. If the pass is cancelled mid-write (shutdown, the
    flush timeout) or the write fails, the event is still at the head of the queue. A write that did commit but
    whose answer never arrived is tried again and refused as a duplicate of the entry's own id, which counts as
    written: so a retry can't store an event twice. The retry worker and the shutdown flush share one lock."""
    written = 0
    async with _one_retry_at_a_time():
        try:
            while _pending:
                item = _pending[0]
                database, entry = item
                try:
                    await _store(database, AUDIT_COLLECTION, entry)
                except Exception as e:  # silent-ok: record() logged the first failure; the event stays queued and health() counts it
                    if type(e).__name__ != "DuplicateKeyError":
                        break  # the database is still failing: keep the order and try again later
                if _pending and _pending[0] is item:  # record() may have given this one up to the cap meanwhile
                    _pending.popleft()
                written += 1
        finally:  # also on cancellation: what was written late is still counted and said
            if written:
                HEALTH["events_written_late"] += written
                logging.getLogger("governance").warning("Audit trail: %d event(s) written late after a failed write", written)
    return written


async def _retry() -> None:
    from core import ops_jobs
    while True:
        await asyncio.sleep(RETRY_EVERY_S)
        ops_jobs.start("audit_event_retry", RETRY_EVERY_S)
        error = None
        try:
            if _pending:
                await retry_pending()
        except Exception as exc:
            error = type(exc).__name__
            logging.getLogger("governance").exception("Audit event retry pass failed")
        ops_jobs.finish("audit_event_retry", RETRY_EVERY_S, error=error)


async def record(event: str, summary: str, *, entity_type: Optional[str] = None, entity_id: Optional[str] = None,
                 dealership_id: Optional[str] = None, details: Optional[dict] = None, db=None,
                 must_commit_with_change: bool = False) -> None:
    """A business event that isn't a single data change (an export, a login, a trash restore). Outside a
    transaction it never raises: a failure is logged as an ERROR (system log and console), counted (HEALTH) and the
    event is kept in memory and written again every RETRY_EVERY_S until it lands (#286). Inside
    docstore.transaction() the event is part of the change: it commits with it, a rollback takes it too, and a
    failure to write it raises and rolls the change back.

    `must_commit_with_change` is for events that may never exist without their change, or the change without them
    (changes to access and credentials): outside a transaction, or where the event could only be written after the
    commit, it raises instead of recording best effort."""
    db = db if db is not None else _db
    if db is None:  # before start(): there is no trail to write to yet. Said and counted, not dropped quietly.
        HEALTH["events_lost"] += 1
        logging.getLogger("governance").warning("Audit event %s was recorded before the audit trail started and is lost", event)
        return
    entry = event_entry(event, summary, entity_type=entity_type, entity_id=entity_id, dealership_id=dealership_id,
                        details=details)
    _note_activity()
    in_transaction = docstore._TX_CONN.get() is not None
    if must_commit_with_change and not in_transaction:
        raise RuntimeError(f"Audit event {event} must be recorded inside the transaction that makes the change")
    if in_transaction and not db[AUDIT_COLLECTION]._ready:
        if must_commit_with_change:
            # Deferring would let the change commit without its event. Fail instead: the transaction rolls back.
            raise RuntimeError(f"Audit event {event} must commit with its change, and the audit table is not open in this "
                               "process: open it before the transaction (business_events.change() does)")
        # Inside a transaction, in a process that has not opened the audit table yet (the server's start() does; a
        # script or a test may not have). Opening it here needs a second connection, which the transaction may be
        # holding the last of (#37 RR-22). So the event is written straight after the commit, and not at all if the
        # transaction rolls back. It then takes the same path as any event outside a transaction: a failed write is
        # counted, capped and retried.
        async def after():
            await _write_event(db, entry, event)
        docstore.after_commit(after)
        return
    if in_transaction:
        # All or nothing with the change: a failure raises, so it needs no savepoint (two round trips) of its own.
        await db[AUDIT_COLLECTION].insert_one(entry, join_transaction=True)
        return
    await _write_event(db, entry, event)


def event_entry(event: str, summary: str, *, entity_type: Optional[str] = None, entity_id: Optional[str] = None,
                dealership_id: Optional[str] = None, details: Optional[dict] = None) -> dict:
    """One named event's audit entry, as `record` writes it: who did it now, sanitised details and a unique `id`."""
    return _entry(entity_type or "app", "event", event=event, summary=summary, entity_id=entity_id,
                  dealership_id=dealership_id, details=sanitize(details or {}))


async def write_entry(entry: dict, event: str) -> None:
    """Write a built entry outside a transaction, counted and retried like any event (business_events.emit_paid)."""
    if _db is None:
        HEALTH["events_lost"] += 1
        logging.getLogger("governance").warning("Audit event %s was recorded before the audit trail started and is lost", event)
        return
    await _write_event(_db, entry, event)


async def _write_event(db, entry: dict, event: str) -> None:
    """Write one event outside a transaction. Never raises: a failed write is counted, kept (up to PENDING_MAX, the
    oldest giving way, counted) and tried again by the retry worker."""
    try:
        await _store(db, AUDIT_COLLECTION, entry)
    except Exception:
        HEALTH["event_write_failures"] += 1
        HEALTH["last_failure_at"] = now_iso()
        entry.pop("_id", None)
        if len(_pending) >= PENDING_MAX:  # the oldest gives way; that loss is counted and said
            _pending.popleft()
            HEALTH["events_lost"] += 1
        _pending.append((db, entry))
        logging.getLogger("governance").exception(
            "Audit event %s could not be written; kept to write again (%d waiting, %d lost since start)",
            event, len(_pending), HEALTH["events_lost"])


# ----------------------------------------------------------------------------- system log

class SystemLogHandler(logging.Handler):
    """Logging handler that copies WARNING+ records into `system_logs` (from any thread or task)."""

    def __init__(self):
        super().__init__(level=logging.WARNING)
        self.queue: Optional[asyncio.Queue] = None
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        # Records logged before start() (at import, early in start-up) wait here instead of vanishing (#281).
        self.early: list[dict] = []

    def emit(self, record: logging.LogRecord) -> None:
        if record.name == "governance.writer":
            return
        try:
            stack = "".join(traceback.format_exception(*record.exc_info)) if record.exc_info else None
            ctx = _request.get() or {}
            entry = {
                "id": str(uuid.uuid4()), "at": now_iso(), "level": record.levelname, "scope": record.name,
                "message": redact_text(record.getMessage())[:4000],
                "stack": redact_text(stack)[-12000:] if stack else None,
                "where": f"{record.pathname.rsplit(os.sep, 1)[-1]}:{record.lineno} in {record.funcName}",
                "request_id": ctx.get("request_id"), "path": ctx.get("path"),
                "actor_id": (ctx.get("actor") or {}).get("id"),
            }
            if self.queue is None or self.loop is None:
                if len(self.early) < EARLY_MAX:
                    self.early.append(entry)
                else:
                    HEALTH["early_log_records_dropped"] += 1
                return
            self.loop.call_soon_threadsafe(self.queue.put_nowait, entry)
        except Exception:
            self.handleError(record)


EARLY_MAX = 200
WRITER_BEAT_S = 60


def attach_log_handlers() -> None:
    """Send WARNING+ records to the system log from the root logger and from uvicorn's own loggers. Uvicorn's
    default logging stops its records at the `uvicorn` logger (propagate off), so an error raised outside the
    app (an outer middleware, start-up, the protocol) reached only the console (#281). Safe to call again."""
    root = logging.getLogger()
    loggers = [root] + [lg for lg in (logging.getLogger("uvicorn"), logging.getLogger("uvicorn.error")) if not lg.propagate]
    for lg in loggers:
        if _handler not in lg.handlers:
            lg.addHandler(_handler)
    # the access log prints each request's path and query string: its console handler is masked as well (#299)
    for lg in loggers + [logging.getLogger("uvicorn.access")]:
        for h in lg.handlers:
            if h is not _handler and not any(isinstance(f, ConsoleRedaction) for f in h.filters):
                h.addFilter(ConsoleRedaction())


_handler = SystemLogHandler()
attach_log_handlers()  # at import, so nothing logged before start() is lost; start() attaches again
_db = None
_tasks: list[asyncio.Task] = []


LOG_BACKLOG_MAX = 2000
WRITER_RETRY_S = 10
_log_backlog: collections.deque = collections.deque()  # system log lines not yet stored, oldest first


async def _store_log_lines() -> Optional[str]:
    """Store the waiting lines, oldest first. Returns None when all are stored, or the error's class name while the
    database is still refusing them. A line leaves the backlog only once its write is confirmed."""
    while _log_backlog:
        entry = _log_backlog[0]
        try:
            await _store(_db, SYSTEM_LOG_COLLECTION, entry)
        except Exception as e:  # silent-ok: counted here; _writer prints it to stderr and reports the job as failing
            HEALTH["system_log_write_failures"] += 1
            HEALTH["last_failure_at"] = now_iso()
            return type(e).__name__
        if _log_backlog and _log_backlog[0] is entry:
            _log_backlog.popleft()
        _note_activity()
    return None


def _hold_log_line(entry: dict, failing: Optional[str]) -> None:
    """Put a line in the backlog. While the database is failing it is also printed (masked), so the console has it
    even if the process dies first; over the cap the oldest line gives way and that loss is counted."""
    if len(_log_backlog) >= LOG_BACKLOG_MAX:
        _log_backlog.popleft()
        HEALTH["system_log_lines_lost"] += 1
    _log_backlog.append(entry)
    if failing:
        stderr_line(f"[system-log] database unavailable ({failing}); held to store later: "
                    f"{entry['level']} {entry['scope']}: {entry['message'][:300]}")


async def _writer() -> None:
    """Store system log lines. A line whose write fails is kept and tried again every WRITER_RETRY_S; while that is
    happening the job reports the error and its backlog to the operations cockpit instead of a healthy beat."""
    from core import ops_jobs
    failing: Optional[str] = None
    while True:
        # alive and waiting (the cockpit sees a stalled writer), or failing with this many lines held
        ops_jobs.finish("system_log_writer", WRITER_BEAT_S, error=failing, backlog=len(_log_backlog) or None)
        entry = None
        try:
            async with asyncio.timeout(WRITER_RETRY_S if _log_backlog else WRITER_BEAT_S):  # wait_for can lose a cancel (#1539)
                entry = await _handler.queue.get()
        except asyncio.TimeoutError:
            if not _log_backlog:
                continue
        ops_jobs.start("system_log_writer", WRITER_BEAT_S)
        try:
            if entry is not None:
                _hold_log_line(entry, failing)
            was_failing, failing = failing, await _store_log_lines()
            if failing and not was_failing:
                head = _log_backlog[0]
                stderr_line(f"[system-log] could not store {head['level']} {head['scope']}: {head['message'][:300]} "
                            f"({failing}); it is held and tried again every {WRITER_RETRY_S} s")
            elif was_failing and not failing:
                logging.getLogger("governance").warning(
                    "System log: the database is taking lines again; %d line(s) were lost while it was not",
                    HEALTH["system_log_lines_lost"])
        finally:
            if entry is not None:
                _handler.queue.task_done()


async def _prune() -> None:
    """Remove system log entries older than the retention window, daily. Audit entries are never pruned."""
    from core import ops_jobs
    while True:
        ops_jobs.start("system_log_prune", 24 * 3600)
        error = None
        try:
            cutoff = (datetime.now(timezone.utc) - timedelta(days=SYSTEM_LOG_RETENTION_DAYS)).isoformat()
            await _db[SYSTEM_LOG_COLLECTION].delete_many({"at": {"$lt": cutoff}})
        except Exception as exc:
            error = type(exc).__name__
            logging.getLogger("governance").exception("System log retention sweep failed")
        wait = economy.interval(24 * 3600)  # the real next run, so the cockpit's next_run and overdue mark hold
        ops_jobs.finish("system_log_prune", wait, error=error)
        await asyncio.sleep(wait)


def _loop_exception_handler(loop, context) -> None:
    """Exceptions in background tasks nobody awaited would otherwise vanish."""
    exc = context.get("exception")
    logging.getLogger("governance.background").error(
        "Background task failed: %s", context.get("message"), exc_info=(type(exc), exc, exc.__traceback__) if exc else None
    )


async def start(db) -> list[asyncio.Task]:
    """Install the audit hook and the system log. Call once at startup, before other startup work."""
    global _db
    _db = db
    await db[AUDIT_COLLECTION].create_index([("id", 1)], unique=True, name="uniq_id",
                                            partialFilterExpression={"id": {"$type": "string"}})
    from core import audit_integrity
    await audit_integrity.install_guard(db)  # append-only at the database (#284); a failure is logged and shown
    docstore.AUDIT_HOOK = change_entries
    _handler.queue, _handler.loop = asyncio.Queue(), asyncio.get_running_loop()
    attach_log_handlers()
    early, _handler.early = _handler.early, []
    for entry in early:  # logged before the system log could store anything
        _handler.queue.put_nowait(entry)
    if HEALTH["early_log_records_dropped"]:
        logging.getLogger("governance").warning("System log: %d record(s) logged before start-up were dropped (more than %d)",
                                                HEALTH["early_log_records_dropped"], EARLY_MAX)
    asyncio.get_running_loop().set_exception_handler(_loop_exception_handler)
    _tasks[:] = [asyncio.create_task(_writer(), name="system-log-writer"), asyncio.create_task(_prune(), name="system-log-prune"),
                 asyncio.create_task(_retry(), name="audit-event-retry")]
    return _tasks


async def run_script(name: str, main):
    """Run a maintenance script's `main()` with its writes on the audit trail (#297): the audit hook installed and
    every entry attributed to `script:<name>` and the operating-system user who ran it. A script run on its own
    never calls start(), so before this its changes left no trace.

        asyncio.run(governance.run_script("seed-test-dealers", main))"""
    import getpass
    try:
        who = getpass.getuser()
    except Exception:  # silent-ok: no user database in a container; the script name still identifies the run
        who = "unknown"
    docstore.AUDIT_HOOK = change_entries
    token = _system_actor.set(f"script:{name} (run by {who})")
    try:
        return await main()
    finally:
        _system_actor.reset(token)
        if _pending:  # a named event whose write failed: one more try before the script's process ends
            await retry_pending()
        if _pending:
            stderr_line(f"[audit] script {name}: {len(_pending)} audit event(s) could not be written")


def use_database(db) -> None:
    """Tell the trail which database a script works on, so its named events (governance.record) are stored there.
    The server sets this in start(); a script calls it once it has opened its database. Change entries don't need
    it: they are written on the connection that makes the change."""
    global _db
    _db = db


async def _log_written() -> None:
    """Every line logged so far has been written. A logger hands its line to the event loop, which queues it on its
    next turn (SystemLogHandler.emit), so a turn goes by before the queue is waited for: an empty queue alone doesn't
    mean that no line is on its way (#1499). The second round is for a line the writer logged with its last one."""
    for _ in range(2):
        await asyncio.sleep(0)
        await _handler.queue.join()


async def flush(timeout: float = 5.0) -> None:
    """Wait until the system log lines logged so far are written, including one being written right now (shutdown,
    tests)."""
    say_anonymous_refusals()  # the current minute's count, before the log queue drains (#311)
    if _handler.queue is None:
        return
    try:
        await asyncio.wait_for(_log_written(), timeout)
    except asyncio.TimeoutError:
        print(f"[system-log] {_handler.queue.qsize()} entries still unwritten at flush", file=sys.stderr)
    if _log_backlog:
        print(f"[system-log] {len(_log_backlog)} line(s) the database refused are still unstored at flush", file=sys.stderr)
    if _pending:  # audit events whose write failed: one last try before the process goes
        try:
            await asyncio.wait_for(retry_pending(), timeout)
        except Exception as e:
            print(f"[audit] retry at flush failed: {type(e).__name__}", file=sys.stderr)
        if _pending:
            print(f"[audit] {len(_pending)} audit event(s) still unwritten at flush", file=sys.stderr)


# ----------------------------------------------------------------------------- request middleware

AUDITED_GET = re.compile(r"\.(pdf|csv|xlsx)$|/export", re.I)
# A response that hands out a document is recorded whatever its path is called (#279): the path rule above missed
# /vin-reports/{id}/pdf and /kredo/cartrust/pdf/{id}. Images are not documents (every photo on a screen is one).
DOCUMENT_TYPES = ("application/pdf", "text/csv", "application/vnd.", "application/zip", "application/octet-stream",
                  "application/msword")


def _hands_out_a_document(headers) -> bool:
    for key, value in headers:
        k = key.lower() if isinstance(key, bytes) else str(key).lower().encode()
        v = (value if isinstance(value, bytes) else str(value).encode()).lower()
        if k == b"content-type" and v.startswith(tuple(t.encode() for t in DOCUMENT_TYPES)):
            return True
        if k == b"content-disposition" and v.startswith(b"attachment"):
            return True
    return False
# Open endpoints built to take volume, which keep their own record: an api.request row for each call would let an
# anonymous caller fill a trail that can't be pruned. The client report endpoint stores each accepted report in the
# system log and counts and says each refusal (routes/client_errors.py). The general case is #311.
NOT_ON_REQUEST_TRAIL = {"/api/client-errors", "/api/operations/client-performance"}  # bounded, non-business telemetry

# A request with no signed-in user that is refused (4xx) gets one row per address, method and status a minute (#311);
# repeats in that minute are counted and said in one system log line. The trail keeps the first path for each recorded
# combination; the Security NOC (core/security_wall.py) shows the area of that first path for 401 and 403 refusals.
# A script hammering sign-in or an open form can't grow the permanent trail without limit.
# ponytail: per process (the API runs one worker); a shared counter if it ever runs several.
SAST = timezone(timedelta(hours=2), "SAST")  # as core.util; times people read are SAST (#671)
ANON_REFUSAL_KEYS = 10_000  # distinct (address, method, status) a minute before every further refusal is only counted
_anon = {"minute": -1, "seen": set(), "repeats": 0, "overflow": 0, "timer": None}


def say_anonymous_refusals() -> None:
    """Log the counted (not recorded) refusals of the minute in hand, once, naming that minute, then zero the counts.
    Called when a new minute starts, by a timer at the end of a minute that counted any (so a burst followed by quiet is
    still said), and at shutdown (flush)."""
    if _anon["timer"] is not None:
        _anon["timer"].cancel()
        _anon["timer"] = None
    if not (_anon["repeats"] or _anon["overflow"]):
        return
    start = datetime.fromtimestamp(_anon["minute"] * 60, SAST).strftime("%d %b %Y %H:%M SAST")
    logging.getLogger("governance.request").warning(
        "Refused requests without sign-in in the minute from %s, counted, not recorded: %d repeat(s) of an address, "
        "method and status already recorded that minute (on any path), %d over the limit of %d distinct address, "
        "method and status combinations", start, _anon["repeats"], _anon["overflow"], ANON_REFUSAL_KEYS)
    _anon.update(repeats=0, overflow=0)


def _first_anonymous_refusal(ip: str, method: str, code: int) -> bool:
    """True when this refusal gets a row; False when it is only counted."""
    now = time.time()
    minute = int(now // 60)
    if minute != _anon["minute"]:
        say_anonymous_refusals()
        _anon.update(minute=minute, seen=set())
    key = (ip, method, code)
    if key in _anon["seen"]:
        _anon["repeats"] += 1
    elif len(_anon["seen"]) >= ANON_REFUSAL_KEYS:
        _anon["overflow"] += 1
    else:
        _anon["seen"].add(key)
        return True
    if _anon["timer"] is None:  # one timer, only for a minute that counted something: idle minutes cost nothing
        try:
            _anon["timer"] = asyncio.get_running_loop().call_later((minute + 1) * 60 - now + 0.5, say_anonymous_refusals)
        except RuntimeError:  # no event loop (a direct call): the next minute or the shutdown flush says it
            pass
    return False


class GovernanceMiddleware:
    """Pure ASGI middleware: gives each request an id (returned as X-Request-ID), carries the actor, records
    the request on the audit trail when it changes, exports or is refused, and turns an unhandled exception
    into a logged 500 that quotes the request id instead of a bare crash."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        ctx = {
            "request_id": headers.get("x-request-id") or uuid.uuid4().hex[:16],
            "method": scope["method"], "path": scope["path"],
            "ip": client_ip(headers, (scope.get("client") or ["?"])[0], scope=scope), "user_agent": headers.get("user-agent", "")[:300],
            "device": headers.get("x-tradeapp-device"),  # the phone apps: "phone" or "tablet" (core.session_family)
            "actor": None,
        }
        token = _request.set(ctx)
        status = {"code": 500, "sent": False, "document": False}
        started = time.monotonic()

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                status["code"], status["sent"] = message["status"], True
                status["document"] = _hands_out_a_document(message.get("headers") or [])
                message.setdefault("headers", []).append((b"x-request-id", ctx["request_id"].encode()))
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            logging.getLogger("governance.unhandled").exception("Unhandled error on %s %s", ctx["method"], ctx["path"])
            if not status["sent"]:
                body = ('{"detail":"Something went wrong. Reference: %s"}' % ctx["request_id"]).encode()
                await send({"type": "http.response.start", "status": 500,
                            "headers": [(b"content-type", b"application/json"), (b"x-request-id", ctx["request_id"].encode()),
                                        (b"x-content-type-options", b"nosniff"), (b"x-frame-options", b"DENY"),
                                        (b"cache-control", b"no-store")]})
                await send({"type": "http.response.body", "body": body})
        finally:
            try:
                code = status["code"]
                write = (scope["method"] not in ("GET", "HEAD", "OPTIONS")
                         and not read_budget.body_read(scope["method"], ctx["path"]))
                if ctx["path"].startswith("/api") and ctx["path"] not in NOT_ON_REQUEST_TRAIL and (
                        write or scope.get("_vehicle_export")
                        or AUDITED_GET.search(ctx["path"]) or status["document"] or code in (401, 403)) and (
                        ctx["actor"] or not 400 <= code < 500
                        or _first_anonymous_refusal(ctx["ip"], scope["method"], code)):
                    query = redact_text(scope.get("query_string", b"").decode("latin-1"))
                    await record("api.request", f"{scope['method']} {ctx['path']} → {code}",
                                 details={"status": code, "query": query, "ms": int((time.monotonic() - started) * 1000),
                                          **({"document": True} if status["document"] else {})})
                if code >= 500 and ctx["path"] != "/api/operations/ready":  # it logs its own reason
                    logging.getLogger("governance.request").error("%s %s returned %s", ctx["method"], ctx["path"], code)
            finally:
                _request.reset(token)
