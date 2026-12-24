"""Threat detection: spots bots and AI agents working through the API, and slows them down before much is taken.

People using the app make a few requests a minute, are rarely refused, open a handful of records and never touch
paths the app doesn't use. An agent with a login (or a stolen token) asking "clever questions" does the
opposite: it walks lists, guesses ids, gets refused a lot, and follows anything that looks interesting. Signals,
per signed-in user (or per address when signed out):

- honeypot:   a path no screen ever calls (critical: lock the account, or block the address for an hour)
- probing:    many refused requests (403/404) in a short time (high: throttle)
- breadth:    far more distinct records opened than a person could read (medium: throttle)
- rate:       a sustained request rate no person produces (medium: throttle)
- budget:     an hour's reads of one kind (lists, details, photos, reports) used up (medium: 429 until the hour ends;
              core/read_budget.py, #896, with its own mode READ_BUDGETS_MODE)
- automation: a script or AI-agent user agent on a signed-in request (low: recorded only). A user agent is easy to
  fake and proves nothing alone, so it never restricts anyone by itself. With probing or breadth from the same
  account in the same window it corroborates them: the account is also held for 15 minutes on every server.

Mode (THREAT_DETECTION_MODE): "observe", the default, records every finding and restricts nobody; it is the kill
switch, and where a deployment stays until the findings have been checked against real traffic. "enforce" also acts:
a throttle refuses the key (429) for THROTTLE_S before any handler runs, and only the honeypot locks an account. An
admin is never restricted automatically, in either mode.

Evidence before action: the finding is written first and any lock or hold in the same transaction, so a restriction
never exists without its record; if the finding can't be written, nobody is restricted. Writes are bounded per process
a minute: MAX_URGENT_PER_MINUTE critical and high findings, MAX_EVENTS_PER_MINUTE low and medium ones, so a flood of
distinct keys can't write unbounded rows. A dropped finding is not acted on either. The first drop of each signal in a
minute is logged as an error at once; when the minute rolls over (on the next API request) one "dropped" finding
(high) is written with the count per signal. An address is only ever restricted for requests nobody is signed in on:
many people can share one address (an office or mobile network), and signed-in requests are keyed by the user. That
includes a photo or PDF link, which carries a signed grant instead of a session: it counts for the person it was made
for once the route has checked it, and for the address when it is forged or refused (M42 of #1499).

Shared mode coordinates the windows, throttles, address blocks and write cap: the shared list alone decides who is
refused, so a release on one server counts on all of them. A block it didn't take is enforced by the server that made
it and handed over once the list answers, unless it was released since. Local mode keeps them in memory,
and bounded (MAX_KEYS each, least
recently used dropped first, expired entries swept every minute). Events, holds and locks are in the database, so
every server sees and enforces those. An address an operator blocks by hand is in the database too (one small
`operations_settings` row, BLOCKS) and is loaded again at start-up, so a release of the server doesn't end it. Every
finding is a row in `security_events` (kept RETENTION_DAYS), shown in the
Operations console with the actions to lock, release or sign the user out everywhere."""
from __future__ import annotations

import base64
import itertools
import json
import re
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs

import docstore
from fastapi import HTTPException
from core import jwt_keys, kill_switches, read_budget, scale_store, shared_limits
from core.config import APP_ENV, THREAT_DETECTION_MODE, logger

EVENTS = "security_events"
ENABLED = APP_ENV != "test"  # the test client is a script by definition; tests/test_threat.py switches it on
MODE = THREAT_DETECTION_MODE  # "observe" (record only) or "enforce"; mode() says which is in force
WINDOW_S = 300
LIMITS = {"probing": 20, "breadth": 150, "rate": 600}  # within WINDOW_S
THROTTLE_S = 300  # probing, breadth or rate: the key is refused for this long
ADDRESS_BLOCK_S = 3600  # honeypot hit with nobody signed in; short, as an address can be shared
HOLD = timedelta(minutes=15)  # automation corroborated by probing or breadth
SEVERITY = {"honeypot": "critical", "probing": "high", "breadth": "medium", "rate": "medium", "automation": "low",
            "budget": "medium"}  # budget: an hour's reads of one kind used up (core/read_budget.py, #896)
RETENTION_DAYS = 90
MAX_KEYS = 20000  # windows, and throttles/blocks, each
MAX_EVENTS_PER_MINUTE = 60  # low and medium findings written per process a minute
MAX_URGENT_PER_MINUTE = 600  # critical and high: far higher, but still bounded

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

# In shared mode only local operational summaries use these counters and block details.
_seen: dict[str, dict] = {}  # key -> window; least recently used first
_blocked: dict[str, float] = {}  # key ("ip:<address>" or a user id) -> refused until (epoch seconds)
# Shared mode: blocks the shared list didn't take -> when each was made (monotonic). This server enforces them itself
# until it can hand them over (_hand_over).
_unshared: dict[str, float] = {}
HAND_OVER = 500  # at a time
BLOCKS = "address-blocks"  # operations_settings: {"blocks": [{"ip", "until"}]}, the addresses blocked by hand
_state = {"swept": 0.0, "minute": 0, "written": 0, "urgent": 0, "dropped": {}}  # dropped: signal -> count
_indexed_for = None


def mode() -> str:
    """The mode in force: the setting, unless an operator pulled the enforcement kill switch (core/kill_switches)."""
    return "observe" if kill_switches.engaged("threat_enforce") else MODE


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
    for k in [k for k in _unshared if k not in _blocked]:
        del _unshared[k]
    for k in [k for k, w in _seen.items() if not w["req"] or w["req"][-1] < now - WINDOW_S]:
        del _seen[k]


def block(key: str, seconds: float, now: float) -> None:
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


async def refused(now: float, *keys: str) -> list[bool]:
    """Whether each of these users or addresses is refused now. In shared mode the shared list decides, for every server
    alike, in one call. A second one hands over what this server blocked while the list didn't answer."""
    if not scale_store.enabled():
        return [blocked(k, now) for k in keys]
    held = [k for k in keys if k in _unshared]  # now: another request may hand them over while this one asks
    left = await shared_limits.blocks_left(keys)
    if _unshared:
        left |= await _hand_over(now, keys)
    return [bool(left[k]) or ((k in held or k in _unshared) and blocked(k, now)) for k in keys]


async def _hand_over(now: float, first: tuple = ()) -> dict[str, int]:
    """Give the shared list the blocks it didn't take when they were made, now that it answers again. It keeps each for
    the time it has left, unless the address or person was released since, on any server; from then on it alone
    decides, here too. HAND_OVER at a time, with `first` (whom the request is about) before the rest, so nobody is
    refused for a block that was released, however many wait. Returns the seconds each is still refused for; {} while
    it doesn't take them, and this server goes on enforcing them."""
    for k in [k for k in _unshared if not blocked(k, now)]:
        del _unshared[k]  # its time is over
    turn = dict.fromkeys([*(k for k in first if k in _unshared), *itertools.islice(_unshared, HAND_OVER)])
    made, at = {k: _unshared[k] for k in itertools.islice(turn, HAND_OVER)}, time.monotonic()
    if not made:
        return {}
    try:
        left = await shared_limits.take_over({k: (_blocked[k] - now, at - since) for k, since in made.items()})
    except HTTPException:  # silent-ok: still enforced here, and handed over with a later request
        return {}
    for k, since in made.items():
        if _unshared.get(k) == since:  # not one made again meanwhile
            del _unshared[k]
            if not left[k]:
                _blocked.pop(k, None)
    return left


async def refuse(key: str, seconds: int, now: float) -> None:
    """Refuse this user or address for `seconds`, on every server."""
    block(key, seconds, now)
    if scale_store.enabled():
        made = time.monotonic()
        try:
            await shared_limits.block(key, seconds)
            _unshared.pop(key, None)
        except HTTPException:
            _unshared[key] = made  # never lost because the shared list didn't answer
            raise


async def release(key: str) -> None:
    """Stop refusing this user or address, on every server."""
    _blocked.pop(key, None)
    _unshared.pop(key, None)
    if scale_store.enabled():
        await shared_limits.unblock(key)


async def _kept_blocks(db, now: float, *, locked: bool = False) -> list:
    rows = db.operations_settings
    row = ((await rows.find_locked({"id": BLOCKS}) or [None])[0] if locked
           else await rows.find_one({"id": BLOCKS}, {"_id": 0, "blocks": 1}))
    return [b for b in (row or {}).get("blocks") or [] if b["until"] > now]


async def keep_block(db, ip: str, until: float | None, now: float) -> None:
    """In the operator's transaction: record (or, with no `until`, forget) an address blocked by hand."""
    kept = [b for b in await _kept_blocks(db, now, locked=True) if b["ip"] != ip]
    if until:
        kept.append({"ip": ip, "until": until})
    await db.operations_settings.update_one({"id": BLOCKS}, {"$set": {"id": BLOCKS, "blocks": kept}}, upsert=True)


async def load_blocks(db) -> None:
    """At start-up: the addresses blocked by hand, for the time each has left. One released on another server while this
    one starts stays released (_hand_over)."""
    now, made = time.time(), time.monotonic()
    try:
        kept = await _kept_blocks(db, now)
    except Exception:  # silent-ok: logged as an error; the server still starts, and an operator can block again
        return logger.exception("security: the addresses blocked by hand could not be loaded")
    for b in kept:
        block(f"ip:{b['ip']}", b["until"] - now, now)
        if scale_store.enabled():
            _unshared[f"ip:{b['ip']}"] = made
    if _unshared and not await _hand_over(now):
        logger.warning("security: the blocks made by hand are enforced on this server only, until the shared list answers")


async def blocked_addresses(db, now: float) -> list[tuple[str, float]]:
    """(address, refused until) for the console. In shared mode the shared list answers for every address this server
    knows of: its own blocks, those made by hand, and those in the last hour's findings (an automatic block may have
    been made by another server, or before a restart)."""
    if not scale_store.enabled():
        return [(k[3:], t) for k, t in _blocked.items() if k.startswith("ip:") and t > now]
    import governance
    while _unshared and await _hand_over(now):  # all of them, so the list below knows every block this server enforces
        pass
    since = datetime.fromtimestamp(now - ADDRESS_BLOCK_S, timezone.utc)
    found = await db[EVENTS].find({"at": {"$gte": since}, "user_id": None}, {"_id": 0, "ip": 1}).limit(1000).to_list(1000)
    keys = {k for k in _blocked if k.startswith("ip:")} | {f"ip:{b['ip']}" for b in await _kept_blocks(db, now)}
    keys |= {f"ip:{governance.limit_ip(e['ip'])}" for e in found if e.get("ip")}
    return [(k[3:], now + left) for k, left in (await shared_limits.blocks_left(sorted(keys))).items() if left]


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


async def act(db, ctx: dict, key: str, signal: str, corroborated: bool = False, detail: dict | None = None) -> dict:
    """Record a finding and, in enforce mode, respond: lock (honeypot only), throttle, or hold when corroborated. The
    finding is written first and a lock or hold commits with it: nothing is restricted without its record. `detail`
    is extra fields for the finding."""
    from core.auth import end_sessions
    actor, now = ctx.get("actor") or {}, time.time()
    sev, uid, at = SEVERITY[signal], actor.get("id"), datetime.now(timezone.utc)
    restrict, block_s = None, 0
    if actor.get("role") == "admin":
        action = "recorded (admins are never restricted automatically)"
    elif signal == "budget":  # refused request by request by the middleware itself, not by a throttle on the key
        action = ("refused with 429 until the hour's window ends" if read_budget.MODE == "enforce"
                  else "observed only (enforce mode would refuse with 429 until the hour's window ends)")
    elif signal == "automation":
        action = "recorded (a user agent alone is not acted on)"
    elif signal == "honeypot" and uid:
        restrict, action = end_sessions({"$set": {"security_locked_at": at.isoformat()}}), "locked"
    elif signal == "honeypot":
        block_s, action = ADDRESS_BLOCK_S, f"address blocked {ADDRESS_BLOCK_S // 60} minutes (signed-in users unaffected)"
    else:
        block_s, action = THROTTLE_S, f"throttled {THROTTLE_S // 60} minutes"
        if corroborated and uid and signal in ("probing", "breadth"):
            restrict = {"$set": {"security_hold_until": (at + HOLD).isoformat()}}
            sev, action = "high", f"{action}; account held 15 minutes (script or AI agent)"
    if mode() != "enforce" and (restrict or block_s):
        restrict, block_s, action = None, 0, f"observed only (enforce mode would have: {action})"
    event = {"id": uuid.uuid4().hex, "at": at, "signal": signal, "severity": sev, "action": action,
             "path": ctx["path"][:300], "method": ctx.get("method"), "ip": ctx["ip"],
             "user_agent": (ctx.get("user_agent") or "")[:200], "user_id": uid, "role": actor.get("role"),
             "dealership_id": actor.get("dealership_id"), "request_id": ctx.get("request_id"), "status": "open",
             **(detail or {})}
    if not await _may_write(db, sev, signal, now):
        return event  # not recorded, so not acted on either; counted in the next "dropped" finding
    await _ready(db)
    async with docstore.transaction(db):
        await db[EVENTS].insert_one(dict(event))
        if restrict:
            await db.users.update_one({"id": uid}, restrict)  # a whole update (end_sessions wraps one)
    if block_s:
        await refuse(key, block_s, now)
    logger.warning("security: %s (%s) by %s from %s on %s -> %s", signal, sev, uid or "anonymous", mask_ip(ctx["ip"]),
                   ctx["path"][:120], action)
    return event


async def _may_write(db, severity: str, signal: str, now: float) -> bool:
    """At most MAX_URGENT_PER_MINUTE critical and high and MAX_EVENTS_PER_MINUTE low and medium findings a minute
    (a flood of distinct keys can't flood the table); the rest are counted per signal for the "dropped" finding."""
    await roll_minute(db, now)
    urgent = severity in ("critical", "high")
    bucket, cap = ("urgent", MAX_URGENT_PER_MINUTE) if urgent else ("written", MAX_EVENTS_PER_MINUTE)
    allowed = await shared_limits.allow_event(bucket, cap) if scale_store.enabled() else _state[bucket] < cap
    if not allowed:
        if signal not in _state["dropped"]:  # once per signal a minute
            logger.error("security: over %d %s findings this minute; dropping %s (counted, recorded next minute)",
                         cap, "critical/high" if urgent else "low/medium", signal)
        _state["dropped"][signal] = _state["dropped"].get(signal, 0) + 1
        return False
    _state[bucket] += 1
    return True


async def roll_minute(db, now: float) -> None:
    """On the first finding or request of a new minute: write the last minute's dropped counts, once."""
    minute = int(now // 60)
    if minute != _state["minute"]:
        dropped = _state["dropped"]
        _state.update(minute=minute, written=0, urgent=0, dropped={})
        if dropped:
            await _record_dropped(db, dropped)


async def _record_dropped(db, dropped: dict) -> None:
    total = sum(dropped.values())
    logger.error("security: %d findings not recorded last minute (over the per-minute cap): %s", total, dropped)
    try:
        await _ready(db)
        await db[EVENTS].insert_one({
            "id": uuid.uuid4().hex, "at": datetime.now(timezone.utc), "signal": "dropped", "severity": "high",
            "action": f"{total} findings not recorded (over the per-minute cap): {dropped}",
            "path": "", "ip": "", "status": "open", "dropped": dropped, "dropped_total": total})
    except Exception:
        logger.exception("security: could not record that %d findings were dropped", total)


async def _ready(db) -> None:
    """The events' time-to-live, registered once per database, and both tables created before a transaction needs
    them. (docstore keeps the TTL in memory, with no DDL, so two requests racing here only register it twice.)"""
    global _indexed_for
    if _indexed_for is not db:
        await db[EVENTS].create_index("at", expireAfterSeconds=RETENTION_DAYS * 24 * 3600)
        await docstore.prepare(db, [EVENTS, "users"])
        _indexed_for = db


def _token_sub(scope) -> str | None:
    """The user a session token names, signature checked but no database look-up (keys the pre-request check)."""
    auth = dict(scope.get("headers", [])).get(b"authorization", b"").decode("latin-1")
    if not auth.startswith("Bearer "):
        return None
    try:
        claims = jwt_keys.decode(auth[7:])
    except Exception:  # silent-ok: a token that won't decode means not signed in (no claims): the caller is treated as anonymous
        return None
    return None if claims.get("typ") == "download" else claims.get("sub")


class ThreatMiddleware:
    """Inside GovernanceMiddleware, so the request context (address, user agent, signed-in actor) is known."""

    def __init__(self, app, db_getter, backup_routes=frozenset()):
        self.app, self.db = app, db_getter
        self.backup_routes = backup_routes

    async def __call__(self, scope, receive, send):
        import governance
        ctx = governance._request.get()
        if scope["type"] != "http" or ctx is None or not ENABLED:
            return await self.app(scope, receive, send)
        path, now = ctx["path"], time.time()
        if not path.startswith("/api/") or IGNORED.search(path):
            return await self.app(scope, receive, send)
        sweep(now)
        await roll_minute(self.db(), now)  # a flood that stops still gets its "dropped" record (never raises)
        sub = _token_sub(scope)
        # Signed in: never the address, which others may share. Not signed in: the address, IPv6 by its network.
        key = sub or f"ip:{governance.limit_ip(ctx['ip'])}"
        named = None if sub else _grant_sub(scope, path)  # a photo or PDF link carries its grant, not a header
        shared = scale_store.enabled()
        try:
            denied, *person = await refused(now, *filter(None, (key, named)))
            if named:  # a blocked address never refuses a signed-in person: only then is the grant's signature read here
                denied = person[0] or (denied and not _grant_holds(scope, path, named))
        except HTTPException:
            if path == "/api/auth/logout" and scope["method"] == "POST":
                return await self.app(scope, receive, send)  # keep database revocation available
            return await _respond(send, 503, b'{"detail":"Temporarily unavailable. Please try again."}',
                                  [(b"retry-after", b"5")])
        if denied:
            return await _respond(send, 429, b'{"detail":"Too many requests. Please try again in a few minutes."}')
        # Only registered Backup NOC requests overlap the backup decoy. Keep all other checks active.
        if HONEYPOTS.search(path) and (scope["method"], path) not in self.backup_routes:
            if shared:
                try:
                    first = await shared_limits.first_decoy(key, WINDOW_S)
                except HTTPException:
                    return await _respond(send, 503, b'{"detail":"Temporarily unavailable."}')
            else:
                w = _window(key)
                w["req"].append(now)
                first = w["fired"].get("honeypot", 0) < now - WINDOW_S
                if first:
                    w["fired"]["honeypot"] = now
            if first:
                await _identify(scope)  # no route runs, so attribute the hit to the signed-in account, if any
                await _safe_act(self.db(), ctx, key, "honeypot")
            return await _respond(send, 404, b'{"detail":"Not Found"}')
        kind = who = None
        if not shared and read_budget.MODE != "off":  # per account (#896), never per address
            kind = read_budget.classify(path, scope["method"])
            who = kind and (sub or named)
            over = who and read_budget.refused(who, kind, now)
            if over:
                wait, first = over
                if first:  # one finding per account and kind a window
                    await _identify(scope)
                    if (ctx.get("actor") or {}).get("id") == who:
                        await _safe_act(self.db(), ctx, who, "budget", detail={
                            "kind": kind, "budget": read_budget.BUDGETS[kind], "window_s": read_budget.WINDOW_S})
                    else:  # a forged name: nothing to record, and the real account's finding is still to come
                        read_budget.unflag(who, kind)
                if read_budget.MODE == "enforce":
                    return await _respond(send, 429, json.dumps({"detail": read_budget.message(wait)}).encode(),
                                          [(b"retry-after", str(wait).encode())])
        status = {"code": 0}

        async def capture(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
            await send(message)

        await self.app(scope, receive, capture)
        actor = ctx.get("actor") or {}  # known now (checked by the route); admins are not counted
        if who and actor.get("id") == who and actor.get("role") != "admin":
            read_budget.count(who, kind, now)
            read_budget.sweep(now)
        if named and actor.get("id") == named:
            key = named  # the route checked the grant: this is that person's request, not the address's
        if shared:
            record = RECORD_ID.search(path)
            try:
                found, corroborated = await shared_limits.signals(
                    key, status["code"] in (403, 404), record.group(1) if record else None,
                    bool(actor.get("id") and AGENT_UA.search(ctx.get("user_agent") or "")),
                    actor.get("role") == "admin", LIMITS, WINDOW_S)
            except HTTPException:
                logger.error("security: shared observation failed after response")
                return
        else:
            found, corroborated = signals(ctx, key, status["code"], now)
        for signal in found:
            await _safe_act(self.db(), ctx, key, signal, corroborated)


def _grant(scope) -> str | None:
    """The download grant a photo or PDF link carries (`?access_token=`), as get_user_flexible reads it."""
    return (parse_qs(scope.get("query_string", b"").decode("latin-1")).get("access_token") or [None])[0]


def _grant_sub(scope, path: str) -> str | None:
    """The user a download grant for exactly this path claims to be, read WITHOUT checking the signature (that costs
    ~0.3 ms a photo and the route checks it anyway). Nothing is counted for the name unless the route then signs
    that same user in (see __call__), so a forged name only earns its sender a refusal."""
    token = _grant(scope)
    try:
        claims = json.loads(base64.urlsafe_b64decode(token.split(".")[1] + "=="))
    except Exception:  # silent-ok: not a token; the route refuses it
        return None
    if not isinstance(claims, dict) or claims.get("typ") != "download" or claims.get("path") != path:
        return None
    sub = claims.get("sub")
    # Unchecked input: only a short string is a name to count under (a list, a number or a huge value is just refused).
    return sub if isinstance(sub, str) and 0 < len(sub) <= 128 else None


def _grant_holds(scope, path: str, sub: str) -> bool:
    """Whether the grant is one this server signed, for this person and exactly this path, and still valid."""
    try:
        claims = jwt_keys.decode(_grant(scope))
    except Exception:  # silent-ok: not a valid grant: the caller is treated as signed out
        return False
    return claims.get("typ") == "download" and claims.get("path") == path and claims.get("sub") == sub


async def _identify(scope) -> None:
    from core.auth import _user_from_token
    auth = dict(scope.get("headers", [])).get(b"authorization", b"").decode("latin-1")
    grant = None if auth.startswith("Bearer ") else _grant(scope)
    if auth.startswith("Bearer ") or grant:
        try:
            if grant:
                await _user_from_token(grant, url_path=scope["path"])
            else:
                await _user_from_token(auth[7:])  # sets the governance actor
        except Exception:  # silent-ok: a token that won't decode means not signed in (no claims): the caller is treated as anonymous
            pass  # an invalid or refused token: treat the caller as anonymous


async def _safe_act(db, ctx, key, signal, corroborated=False, detail=None):
    try:
        await act(db, ctx, key, signal, corroborated, detail)
    except Exception:  # detection must never break a request
        logger.exception("security: could not record %s", signal)


async def _respond(send, code: int, body: bytes, headers: list | None = None):
    await send({"type": "http.response.start", "status": code,
                "headers": [(b"content-type", b"application/json"), *(headers or [])]})
    await send({"type": "http.response.body", "body": body})
