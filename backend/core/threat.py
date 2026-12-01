"""Threat detection: spots bots and AI agents working through the API, and acts before much is taken.

People using the app make a few requests a minute, are rarely refused, open a handful of records and never touch
paths the app doesn't use. An agent with a login (or a stolen token) asking "clever questions" does the
opposite: it walks lists, guesses ids, gets refused a lot, and follows anything that looks interesting. Signals,
per signed-in user (or per address when signed out):

- honeypot:  a path no screen ever calls (critical: lock the account / block the address for a day)
- probing:   many refused requests (403/404) in a short time (high: sign out everywhere and hold)
- breadth:   far more distinct records opened than a person could read (medium: hold)
- rate:      a sustained request rate no person produces (medium: hold)
- automation: a script or AI-agent user agent on a signed-in request; the apps never send one (medium: hold)

Every finding is a row in `security_events`, shown in the Operations console with the actions to lock, release,
or sign the user out everywhere. Holds and locks live on the user record, so every server enforces them."""
from __future__ import annotations

import re
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone

from core.config import APP_ENV, logger

EVENTS = "security_events"
ENABLED = APP_ENV != "test"  # the test client is a script by definition; tests/test_threat.py switches it on
WINDOW_S = 300
LIMITS = {"probing": 20, "breadth": 150, "rate": 600}  # within WINDOW_S
HOLD = timedelta(minutes=15)
IP_BLOCK = {"critical": 24 * 3600, "high": 900, "medium": 900}
SEVERITY = {"honeypot": "critical", "probing": "high", "breadth": "medium", "rate": "medium", "automation": "medium"}

# Paths nothing in TradeAPP calls. Only something exploring the API finds them (robots.txt lists /api/internal/).
HONEYPOTS = re.compile(r"^/api/(internal|debug|v2|backup|export-all|admin/export|\.env|graphql|wp-)", re.I)
AGENT_UA = re.compile(r"gptbot|chatgpt|openai|claude|anthropic|perplexity|bytespider|ccbot|python-requests|python-urllib|"
                      r"httpx|aiohttp|curl/|wget|go-http-client|okhttp|scrapy|headless|selenium|playwright|puppeteer|"
                      r"phantomjs|java/|libwww", re.I)
RECORD_ID = re.compile(r"/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z]{2}-\d{4,})(?=/|$)", re.I)
# Sign-in has its own limits (login_guard); the partner API is machine-to-machine by design, with per-client limits.
IGNORED = re.compile(r"^/api/(auth/login|auth/passkey|auth/mfa|operations/(ready|live|health)|partner/)")

# ponytail: counters are per process. With several backend instances each sees its share, so thresholds trip
# later; move the windows to Redis or the database if replicas are added (events and holds are already shared).
_seen: dict[str, dict] = {}
_blocked_ips: dict[str, float] = {}
_MAX_KEYS = 20000


def _window(key: str) -> dict:
    w = _seen.get(key)
    if w is None:
        if len(_seen) >= _MAX_KEYS:
            _seen.pop(next(iter(_seen)))
        w = _seen[key] = {"req": deque(), "deny": deque(), "ids": {}, "fired": {}}
    return w


def _trim(q: deque, now: float) -> int:
    while q and q[0] < now - WINDOW_S:
        q.popleft()
    return len(q)


def ip_blocked(ip: str) -> bool:
    until = _blocked_ips.get(ip)
    if until and until > time.time():
        return True
    _blocked_ips.pop(ip, None)
    return False


def signals(ctx: dict, status: int) -> list[str]:
    """What this request adds up to for its actor. Pure apart from the in-memory windows."""
    path, actor = ctx["path"], ctx.get("actor") or {}
    if not path.startswith("/api/") or IGNORED.search(path):
        return []
    now, w = time.time(), _window(actor.get("id") or f"ip:{ctx['ip']}")
    w["req"].append(now)
    if status in (403, 404):
        w["deny"].append(now)
    m = RECORD_ID.search(path)
    if m:
        w["ids"][m.group(1)] = now
        for k in [k for k, t in w["ids"].items() if t < now - WINDOW_S]:
            del w["ids"][k]
    found = []
    if _trim(w["deny"], now) >= LIMITS["probing"]:
        found.append("probing")
    if len(w["ids"]) >= LIMITS["breadth"]:
        found.append("breadth")
    if _trim(w["req"], now) >= LIMITS["rate"]:
        found.append("rate")
    if actor.get("id") and AGENT_UA.search(ctx.get("user_agent") or ""):
        found.append("automation")
    if actor.get("role") == "admin":  # admins legitimately read every dealership; only refusals stand out
        found = [s for s in found if s == "probing"]
    fresh = [s for s in found if w["fired"].get(s, 0) < now - WINDOW_S]  # one finding per signal per window
    for s in fresh:
        w["fired"][s] = now
    return fresh


async def act(db, ctx: dict, signal: str) -> dict:
    """Record the finding and respond: lock, sign out and hold, or hold; by address when nobody is signed in."""
    from core.auth import end_sessions
    sev, actor, now = SEVERITY[signal], ctx.get("actor") or {}, datetime.now(timezone.utc)
    action = "recorded"
    if actor.get("id") and actor.get("role") != "admin":
        hold = {"security_hold_until": (now + HOLD).isoformat()}
        if sev == "critical":
            update, action = {"security_locked_at": now.isoformat(), **end_sessions()}, "locked"
        elif sev == "high":
            update, action = {**hold, **end_sessions()}, "signed out and held 15 minutes"
        else:
            update, action = hold, "held 15 minutes"
        await db.users.update_one({"id": actor["id"]}, {"$set": update})
    elif not actor.get("id"):
        _blocked_ips[ctx["ip"]] = time.time() + IP_BLOCK[sev]
        action = f"address blocked {IP_BLOCK[sev] // 60} minutes"
    else:
        action = "recorded (admins are never held automatically)"
    event = {"id": uuid.uuid4().hex, "at": now, "signal": signal, "severity": sev, "action": action,
             "path": ctx["path"], "method": ctx.get("method"), "ip": ctx["ip"], "user_agent": ctx.get("user_agent"),
             "user_id": actor.get("id"), "email": actor.get("email"), "role": actor.get("role"),
             "dealership_id": actor.get("dealership_id"), "request_id": ctx.get("request_id"), "status": "open"}
    await db[EVENTS].create_index("at", expireAfterSeconds=180 * 24 * 3600)
    await db[EVENTS].insert_one(dict(event))
    logger.warning("security: %s (%s) by %s from %s on %s -> %s", signal, sev, actor.get("email") or "anonymous",
                   ctx["ip"], ctx["path"], action)
    return event


class ThreatMiddleware:
    """Inside GovernanceMiddleware, so the request context (address, user agent, signed-in actor) is known."""

    def __init__(self, app, db_getter):
        self.app, self.db = app, db_getter

    async def __call__(self, scope, receive, send):
        import governance
        ctx = governance._request.get()
        if scope["type"] != "http" or ctx is None or not ENABLED:
            return await self.app(scope, receive, send)
        if ip_blocked(ctx["ip"]) and not ctx["path"].startswith("/api/operations/"):
            return await _respond(send, 429, b'{"detail":"Too many requests. Please try again later."}')
        if HONEYPOTS.search(ctx["path"]):
            await _identify(scope)  # no route runs, so attribute the hit to the signed-in account, if any
            await _safe_act(self.db(), ctx, "honeypot")
            return await _respond(send, 404, b'{"detail":"Not Found"}')
        status = {"code": 0}

        async def capture(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
            await send(message)

        await self.app(scope, receive, capture)
        for signal in signals(ctx, status["code"]):
            await _safe_act(self.db(), ctx, signal)


async def _identify(scope) -> None:
    from core.auth import _user_from_token
    auth = dict(scope.get("headers", [])).get(b"authorization", b"").decode("latin-1")
    if auth.startswith("Bearer "):
        try:
            await _user_from_token(auth[7:])  # sets the governance actor
        except Exception:
            pass  # an invalid or refused token: treat the caller as anonymous


async def _safe_act(db, ctx, signal):
    try:
        await act(db, ctx, signal)
    except Exception:  # detection must never break a request
        logger.exception("security: could not record %s", signal)


async def _respond(send, code: int, body: bytes):
    await send({"type": "http.response.start", "status": code, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": body})
