"""Data governance: an audit trail of every change and a system log of every warning and error.

Audit trail (`audit_events`)
    Every insert, update and delete made through docstore is recorded by `docstore.AUDIT_HOOK`, which this
    module installs. The entry is written on the same connection and in the same transaction as the change,
    so a change can't be committed without its audit entry. Each entry records who (the signed-in user, a
    partner API client, or the system task), what (collection, document id, the fields that changed with
    their old and new values, or the whole document for an insert or delete), when, and from where (request
    id, method, path, IP, user agent). Secrets are redacted and very long values truncated. Besides data
    changes, every non-GET API request, every data export (PDF/CSV) and every refused request (401/403) is
    recorded as an `api.request` event, so failed logins and access attempts are on the trail too.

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
import contextvars
import logging
import os
import re
import sys
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import docstore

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

# Collections whose writes are not audited: the governance stores themselves, and high-churn housekeeping
# (counters, rate-limit windows, lookup caches). The trash keeps full copies and records its own events.
NOT_AUDITED = {
    AUDIT_COLLECTION, SYSTEM_LOG_COLLECTION, TRASH_COLLECTION, "audit_seals", "audit_findings", "log_scan_known_errors",
    "log_scan_state", "counters",
    "public_valuation_ratelimit", "public_valuation_ocr_ratelimit", "partner_api_rate", "login_failures", "security_events", "tu_lookup_log",
    "auth_challenges",
}
# Fields that change as bookkeeping, not as data: a change touching only these is not recorded.
IGNORED_FIELDS = {"pdf_cache_etag", "pdf_cache_url", "updated_at", "wallet_updated_at", "last_seen_at",
                  "last_active_at", "reward_redeem_lease"}
# ^disc$: a scan link's decoded licence disc (routes/scan_links.py, #238) never reaches the trail.
SENSITIVE_KEY = re.compile(r"(password|secret|token|authorization|cookie|otp|jti|api_key|apikey|private_key|hash|id_number|bank_account_no|^disc$)", re.I)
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


def system_actor(name: str):
    """Attribute work done outside a request, e.g. `with system_actor("trash-retention"): ...`."""
    class _Scope:
        def __enter__(self):
            self._token = _system_actor.set(name)

        def __exit__(self, *exc):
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
    if isinstance(value, str) and len(value) > MAX_VALUE_CHARS:
        return value[:200] + f"… [{len(value)} characters]"
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


_EMAIL = re.compile(r"([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})")
_PHONE = re.compile(r"(?<!\d)(\+?27|0)(\d{2})\d{4}(\d{3})(?!\d)")
_LONG_TOKEN = re.compile(r"\b[A-Za-z0-9_\-]{32,}\b")


def redact_text(text: str, *, tokens: bool = True) -> str:
    """Mask personal data and credentials in free text (log messages, stacks): POPIA-safe logs."""
    text = _EMAIL.sub(lambda m: f"{m.group(1)}***@{m.group(2)}", text)
    text = _PHONE.sub(lambda m: f"{m.group(1)}{m.group(2)}****{m.group(3)}", text)
    return _LONG_TOKEN.sub("[token]", text) if tokens else text


class ConsoleRedaction(logging.Filter):
    """The server console gets the same masking of email addresses and phone numbers as the system log (#299): the
    hosting provider keeps those lines under its own retention. Applied to the message only; a traceback printed
    under it is not rewritten."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
            masked = redact_text(message, tokens=False)  # ids stay readable on the console
            if masked != message:
                record.msg, record.args = masked, None
        except Exception:  # silent-ok: a line that can't be formatted is printed as it is by the handler's own error path
            pass
        return True


# ----------------------------------------------------------------------------- audit trail

def _doc_id(doc: dict) -> Optional[str]:
    v = doc.get("id") or doc.get("reference") or doc.get("_id")
    return None if v is None else str(v)


def _entry(collection: str, op: str, **fields) -> dict:
    actor = _actor()
    return {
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


SCRUBBED = "sec03_scrubbed"


async def scrub_history(db) -> int:
    """SEC-03: users and dealerships entries written before ID and bank numbers were redacted can hold them.
    Re-sanitizes them in place, once each (marked). Returns how many it rewrote."""
    from core import audit_integrity
    done = 0
    query = {"collection": {"$in": ["users", "dealerships"]}, SCRUBBED: {"$exists": False}}
    entries = await db[AUDIT_COLLECTION].find(query, {"_id": 0, "id": 1, "changes": 1, "document": 1}).to_list(None)
    if not entries:
        return 0
    reason = "SEC-03: ID and bank numbers redacted in older entries"
    async with audit_integrity.maintenance(db, reason):  # the trail is append-only: this is the one door (#284)
        for e in entries:
            fixed = {k: sanitize(e[k]) for k in ("changes", "document") if e.get(k) is not None}
            await audit_integrity.rewrite_entry(db, e["id"], {**fixed, SCRUBBED: True}, reason)
            done += any(fixed[k] != e[k] for k in fixed)
    if done:
        logging.getLogger("governance").info("Audit trail: redacted ID/bank values in %d older entries (SEC-03)", done)
    return done


def change_entries(collection: str, op: str, pairs: list) -> list[dict]:
    """docstore.AUDIT_HOOK: the audit entries for one write (pairs of (before, after) documents)."""
    if op == "drop":  # a whole collection removed (#296): always recorded, whatever the collection
        count = (pairs[0][0] or {}).get("count") if pairs else None
        return [_entry(collection, "drop", entity_id=None, count=count,
                       summary=f"Collection {collection} dropped ({count} documents)")]
    if collection in NOT_AUDITED:
        return []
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
            if op == "insert" or collection in BULK_VALUES_EXEMPT or len(pairs) > BULK_VALUES_MAX:
                if op != "insert" and collection not in BULK_VALUES_EXEMPT:
                    summary["values_not_kept"] = f"more than {BULK_VALUES_MAX} records"
                return [summary]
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
          "early_log_records_dropped": 0, "system_log_write_failures": 0, "last_failure_at": None}
PENDING_MAX = 2000
RETRY_EVERY_S = 30
_pending: collections.deque = collections.deque()  # (database, entry) whose write failed: tried again by _retry


def health() -> dict:
    from core import audit_integrity, edge_refusals
    return {**HEALTH, "events_waiting": len(_pending), "refused_before_audit": edge_refusals.snapshot(),
            "integrity": dict(audit_integrity.STATE)}


async def retry_pending() -> int:
    """Write the events whose first write failed. Returns how many were written; the rest wait for the next pass."""
    written = 0
    for _ in range(len(_pending)):
        database, entry = _pending.popleft()
        try:
            await database[AUDIT_COLLECTION].insert_one(dict(entry))
            written += 1
        except Exception as e:  # silent-ok: the first failure was logged by record(); the event stays queued and the count shows in health()
            if type(e).__name__ == "DuplicateKeyError":  # it did reach the trail the first time
                written += 1
                continue
            _pending.appendleft((database, entry))
            break  # the database is still failing: keep the order and try again later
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
                 dealership_id: Optional[str] = None, details: Optional[dict] = None, db=None) -> None:
    """A business event that isn't a single data change (an export, a login, a trash restore). Outside a
    transaction it never raises: a failure is logged as an ERROR (system log and console), counted (HEALTH) and the
    event is kept in memory and written again every RETRY_EVERY_S until it lands (#286). Inside
    docstore.transaction() the event is part of the change, so a failure raises and rolls the change back."""
    db = db if db is not None else _db
    if db is None:  # before start(): there is no trail to write to yet. Said and counted, not dropped quietly.
        HEALTH["events_lost"] += 1
        logging.getLogger("governance").warning("Audit event %s was recorded before the audit trail started and is lost", event)
        return
    entry = _entry(entity_type or "app", "event", event=event, summary=summary, entity_id=entity_id,
                   dealership_id=dealership_id, details=sanitize(details or {}))
    if docstore._TX_CONN.get() is not None and not db[AUDIT_COLLECTION]._ready:
        # Inside a transaction, and this process has not opened the audit table yet (start() does; a process that
        # never called it has not). Opening it here would take a second connection the transaction may be holding
        # the last of (#37 RR-22). The event is kept and written after the transaction, not lost and not a deadlock.
        _pending.append((db, entry))
        return
    try:
        await db[AUDIT_COLLECTION].insert_one(entry)
    except Exception:
        if docstore._TX_CONN.get() is not None:  # inside a transaction the event is part of the change: all or nothing
            raise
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
        for h in lg.handlers:
            if h is not _handler and not any(isinstance(f, ConsoleRedaction) for f in h.filters):
                h.addFilter(ConsoleRedaction())


_handler = SystemLogHandler()
attach_log_handlers()  # at import, so nothing logged before start() is lost; start() attaches again
_db = None
_tasks: list[asyncio.Task] = []


async def _writer() -> None:
    from core import ops_jobs
    log = logging.getLogger("governance.writer")
    while True:
        ops_jobs.finish("system_log_writer", WRITER_BEAT_S)  # alive and waiting: the cockpit sees a stalled writer
        try:
            entry = await asyncio.wait_for(_handler.queue.get(), WRITER_BEAT_S)
        except asyncio.TimeoutError:
            continue
        ops_jobs.start("system_log_writer", WRITER_BEAT_S)
        try:
            await _db[SYSTEM_LOG_COLLECTION].insert_one(entry)
        except Exception as e:  # the database itself is failing: the console is the last place left
            HEALTH["system_log_write_failures"] += 1
            HEALTH["last_failure_at"] = now_iso()
            print(f"[system-log] could not store {entry['level']} {entry['scope']}: {entry['message'][:300]} ({e})", file=sys.stderr)
            log.debug("system log write failed")
        finally:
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
        ops_jobs.finish("system_log_prune", 24 * 3600, error=error)
        await asyncio.sleep(24 * 3600)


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

        asyncio.run(governance.run_script("purge-test-dealers", main))"""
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


async def flush(timeout: float = 5.0) -> None:
    """Wait until queued system log entries are written, including one being written right now (shutdown, tests)."""
    if _handler.queue is None:
        return
    try:
        await asyncio.wait_for(_handler.queue.join(), timeout)
    except asyncio.TimeoutError:
        print(f"[system-log] {_handler.queue.qsize()} entries still unwritten at flush", file=sys.stderr)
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
                if ctx["path"].startswith("/api") and (scope["method"] not in ("GET", "HEAD", "OPTIONS")
                                                      or AUDITED_GET.search(ctx["path"]) or status["document"]
                                                      or code in (401, 403)):
                    query = redact_text(scope.get("query_string", b"").decode("latin-1"))
                    await record("api.request", f"{scope['method']} {ctx['path']} → {code}",
                                 details={"status": code, "query": query, "ms": int((time.monotonic() - started) * 1000),
                                          **({"document": True} if status["document"] else {})})
                if code >= 500:
                    logging.getLogger("governance.request").error("%s %s returned %s", ctx["method"], ctx["path"], code)
            finally:
                _request.reset(token)
