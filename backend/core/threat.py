"""Threat detection: spots bots and AI agents working through the API, and slows them down before much is taken.

People using the app make a few requests a minute, are rarely refused, open a handful of records and never touch
paths the app doesn't use. An agent with a login (or a stolen token) asking "clever questions" does the
opposite: it walks lists, guesses ids, gets refused a lot, and follows anything that looks interesting. Signals,
per signed-in user (or per address when signed out):

- honeypot:   a path no screen ever calls (critical: lock the account, or block the address for an hour)
- probing:    many refused requests (403/404) in a short time (high: throttle)
- breadth:    far more distinct records opened than a person could read (medium: throttle)
- rate:       a sustained request rate no person produces (medium: throttle)
- automation: a script or AI-agent user agent on a signed-in request (low: recorded only). A user agent is easy to
  fake and proves nothing alone, so it never restricts anyone by itself. With probing or breadth from the same
  account in the same window it corroborates them: the account is also held for 15 minutes on every server.

A throttle refuses the key (429) for THROTTLE_S before any handler runs. Only the honeypot locks an account, and an
admin is never restricted automatically. An address is only ever restricted for requests nobody is signed in on:
many people can share one address (an office or mobile network), and signed-in requests are keyed by the user.

Scope: the windows, throttles and address blocks are per process, in memory, and bounded (MAX_KEYS each, least
recently used dropped first, expired entries swept every minute). Events, holds and locks are in the database, so
every server sees and enforces those. Every finding is a row in `security_events` (kept RETENTION_DAYS), shown in the
Operations console with the actions to lock, release or sign the user out everywhere."""
from __future__ import annotations

import re
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone

import jwt as pyjwt

from core.config import APP_ENV, JWT_SECRET, logger

EVENTS = "security_events"
ENABLED = APP_ENV != "test"  # the test client is a script by definition; tests/test_threat.py switches it on
WINDOW_S = 300
LIMITS = {"probing": 20, "breadth": 150, "rate": 600}  # within WINDOW_S
THROTTLE_S = 300  # probing, breadth or rate: the key is refused for this long
ADDRESS_BLOCK_S = 3600  # honeypot hit with nobody signed in; short, as an address can be shared
HOLD = timedelta(minutes=15)  # automation corroborated by probing or breadth
SEVERITY = {"honeypot": "critical", "probing": "high", "breadth": "medium", "rate": "medium", "automation": "low"}
RETENTION_DAYS = 90
MAX_KEYS = 20000  # windows, and throttles/blocks, each
MAX_EVENTS_PER_MINUTE = 60  # findings written per process per minute; the rest are counted and logged

# Paths nothing in TradeAPP calls. Only something exploring the API finds them (robots.txt lists /api/internal/).
HONEYPOTS = re.compile(r"^/api/(internal|debug|v2|backup|export-all|admin/export|\.env|graphql|wp-)", re.I)
# Scripts and AI agents only. Never generic HTTP stacks real apps use: okhttp (React Native on Android),
# CFNetwork/Darwin (iOS), Dalvik, Java.
AGENT_UA = re.compile(r"gptbot|chatgpt|openai|claude|anthropic|perplexity|bytespider|ccbot|python-requests|python-urllib|"
                      r"httpx|aiohttp|curl/|wget|go-http-client|scrapy|headless|selenium|playwright|puppeteer|"
                      r"phantomjs|libwww", re.I)
RECORD_ID = re.compile(r"/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z]{2}-\d{4,})(?=/|$)", re.I)
# Sign-in has its own limits (login_guard); the partner API is machine-to-machine by design, with per-client limits.
IGNORED = re.compile(r"^/api/(auth/login|auth/passkey|auth/mfa|operations/(ready|live|health)|partner/)")

# ponytail: counters are per process. With several backend instances each sees its share, so thresholds trip
# later and a throttle holds on one instance only; move the windows to Redis or the database if replicas are added
# (events, holds and locks are already shared).
_seen: dict[str, dict] = {}  # key -> window; least recently used first
_blocked: dict[str, float] = {}  # key ("ip:<address>" or a user id) -> refused until (epoch seconds)
_state = {"swept": 0.0, "minute": 0, "written": 0, "dropped": 0}
_indexed_for = None


def _window(key: str) -> dict:
    w = _seen.pop(key, None)
    if w is None:
        if len(_seen) >= MAX_KEYS:
            _seen.pop(next(iter(_seen)))
        w = {"req": deque(maxlen=LIMITS["rate"]), "deny": deque(maxlen=LIMITS["probing"]), "ids": {}, "fired": {},
             "agent": 0.0}
    _seen[key] = w
    return w


def _trim(q: deque, now: float) -> int:
    while q and q[0] < now - WINDOW_S:
        q.popleft()
    return len(q)


def sweep(now: float, force: bool = False) -> None:
    """Drop expired blocks and idle windows; at most once a minute unless forced."""
    if not force and now - _state["swept"] < 60:
        return
    _state["swept"] = now
    for k in [k for k, t in _blocked.items() if t <= now]:
        del _blocked[k]
    for k in [k for k, w in _seen.items() if not w["req"] or w["req"][-1] < now - WINDOW_S]:
        del _seen[k]


def block(key: str, seconds: int, now: float) -> None:
    _blocked.pop(key, None)
    if len(_blocked) >= MAX_KEYS:
        sweep(now, force=True)
        if len(_blocked) >= MAX_KEYS:
            _blocked.pop(next(iter(_blocked)))  # the oldest block goes first
    _blocked[key] = now + seconds


def blocked(key: str, now: float) -> bool:
    until = _blocked.get(key)
    if until is None:
        return False
    if until > now:
        return True
    del _blocked[key]
    return False


def blocked_addresses(now: float) -> list[tuple[str, float]]:
    return [(k[3:], t) for k, t in _blocked.items() if k.startswith("ip:") and t > now]


def mask_ip(ip: str) -> str:
    """For logs: the last part of the address hidden."""
    if "." in ip:
        return ip.rsplit(".", 1)[0] + ".x"
    return ":".join(ip.split(":")[:3]) + ":x" if ":" in ip else ip


def signals(ctx: dict, key: str, status: int, now: float) -> tuple[list[str], bool]:
    """What this request adds up to for its key, and whether a script or AI agent corroborates it."""
    actor = ctx.get("actor") or {}
    w = _window(key)
    w["req"].append(now)
    if status in (403, 404):
        w["deny"].append(now)
    m = RECORD_ID.search(ctx["path"])
    if m:
        ids = w["ids"]
        ids.pop(m.group(1), None)
        ids[m.group(1)] = now  # newest last, so the oldest is trimmed from the front
        while ids and (len(ids) > LIMITS["breadth"] or next(iter(ids.values())) < now - WINDOW_S):
            ids.pop(next(iter(ids)))
    found = []
    if _trim(w["deny"], now) >= LIMITS["probing"]:
        found.append("probing")
    if len(w["ids"]) >= LIMITS["breadth"]:
        found.append("breadth")
    if _trim(w["req"], now) >= LIMITS["rate"]:
        found.append("rate")
    if actor.get("id") and AGENT_UA.search(ctx.get("user_agent") or ""):
        w["agent"] = now
        found.append("automation")
    if actor.get("role") == "admin":  # admins legitimately read every dealership; only refusals stand out
        found = [s for s in found if s == "probing"]
    fresh = [s for s in found if w["fired"].get(s, 0) < now - WINDOW_S]  # one finding per signal per window
    for s in fresh:
        w["fired"][s] = now
    return fresh, w["agent"] >= now - WINDOW_S


async def act(db, ctx: dict, key: str, signal: str, corroborated: bool = False) -> dict:
    """Respond to a finding, then record it: lock (honeypot only), throttle, hold when corroborated, or observe."""
    from core.auth import end_sessions
    actor, now = ctx.get("actor") or {}, time.time()
    sev, uid, at = SEVERITY[signal], actor.get("id"), datetime.now(timezone.utc)
    if actor.get("role") == "admin":
        action = "recorded (admins are never restricted automatically)"
    elif signal == "automation":
        action = "recorded (a user agent alone is not acted on)"
    elif signal == "honeypot" and uid:
        await db.users.update_one({"id": uid}, {"$set": {"security_locked_at": at.isoformat(), **end_sessions()}})
        action = "locked"
    elif signal == "honeypot":
        block(key, ADDRESS_BLOCK_S, now)
        action = f"address blocked {ADDRESS_BLOCK_S // 60} minutes (signed-in users unaffected)"
    else:
        block(key, THROTTLE_S, now)
        action = f"throttled {THROTTLE_S // 60} minutes"
        if corroborated and uid and signal in ("probing", "breadth"):
            await db.users.update_one({"id": uid}, {"$set": {"security_hold_until": (at + HOLD).isoformat()}})
            sev, action = "high", f"{action}; account held 15 minutes (script or AI agent)"
    event = {"id": uuid.uuid4().hex, "at": at, "signal": signal, "severity": sev, "action": action,
             "path": ctx["path"][:300], "method": ctx.get("method"), "ip": ctx["ip"],
             "user_agent": (ctx.get("user_agent") or "")[:200], "user_id": uid, "role": actor.get("role"),
             "dealership_id": actor.get("dealership_id"), "request_id": ctx.get("request_id"), "status": "open"}
    if _may_write(now):
        await _ready(db)
        await db[EVENTS].insert_one(dict(event))
    logger.warning("security: %s (%s) by %s from %s on %s -> %s", signal, sev, uid or "anonymous", mask_ip(ctx["ip"]),
                   ctx["path"][:120], action)
    return event


def _may_write(now: float) -> bool:
    """At most MAX_EVENTS_PER_MINUTE findings written a minute (a flood from many addresses can't flood the table)."""
    minute = int(now // 60)
    if minute != _state["minute"]:
        if _state["dropped"]:
            logger.warning("security: %d findings not recorded (over %d a minute)", _state["dropped"],
                           MAX_EVENTS_PER_MINUTE)
        _state.update(minute=minute, written=0, dropped=0)
    if _state["written"] >= MAX_EVENTS_PER_MINUTE:
        _state["dropped"] += 1
        return False
    _state["written"] += 1
    return True


async def _ready(db) -> None:
    """The events' time-to-live, registered once per database. (docstore keeps it in memory, with no DDL, so two
    requests racing here only register it twice, which it ignores.)"""
    global _indexed_for
    if _indexed_for is not db:
        await db[EVENTS].create_index("at", expireAfterSeconds=RETENTION_DAYS * 24 * 3600)
        _indexed_for = db


def _token_sub(scope) -> str | None:
    """The user a session token names, signature checked but no database look-up (keys the pre-request check)."""
    auth = dict(scope.get("headers", [])).get(b"authorization", b"").decode("latin-1")
    if not auth.startswith("Bearer "):
        return None
    try:
        claims = pyjwt.decode(auth[7:], JWT_SECRET, algorithms=["HS256"])
    except Exception:
        return None
    return None if claims.get("typ") == "download" else claims.get("sub")


class ThreatMiddleware:
    """Inside GovernanceMiddleware, so the request context (address, user agent, signed-in actor) is known."""

    def __init__(self, app, db_getter):
        self.app, self.db = app, db_getter

    async def __call__(self, scope, receive, send):
        import governance
        ctx = governance._request.get()
        if scope["type"] != "http" or ctx is None or not ENABLED:
            return await self.app(scope, receive, send)
        path, now = ctx["path"], time.time()
        if not path.startswith("/api/") or IGNORED.search(path):
            return await self.app(scope, receive, send)
        sweep(now)
        key = _token_sub(scope) or f"ip:{ctx['ip']}"  # signed in: never the address, which others may share
        if blocked(key, now):
            return await _respond(send, 429, b'{"detail":"Too many requests. Please try again in a few minutes."}')
        if HONEYPOTS.search(path):
            await _identify(scope)  # no route runs, so attribute the hit to the signed-in account, if any
            await _safe_act(self.db(), ctx, key, "honeypot")
            return await _respond(send, 404, b'{"detail":"Not Found"}')
        status = {"code": 0}

        async def capture(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
            await send(message)

        await self.app(scope, receive, capture)
        found, corroborated = signals(ctx, key, status["code"], now)
        for signal in found:
            await _safe_act(self.db(), ctx, key, signal, corroborated)


async def _identify(scope) -> None:
    from core.auth import _user_from_token
    auth = dict(scope.get("headers", [])).get(b"authorization", b"").decode("latin-1")
    if auth.startswith("Bearer "):
        try:
            await _user_from_token(auth[7:])  # sets the governance actor
        except Exception:
            pass  # an invalid or refused token: treat the caller as anonymous


async def _safe_act(db, ctx, key, signal, corroborated=False):
    try:
        await act(db, ctx, key, signal, corroborated)
    except Exception:  # detection must never break a request
        logger.exception("security: could not record %s", signal)


async def _respond(send, code: int, body: bytes):
    await send({"type": "http.response.start", "status": code, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": body})
