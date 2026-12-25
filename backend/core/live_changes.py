"""What the lists poll to see new cars and covers (#332).

Scoped: a write bumps the audiences it concerns, never one business-wide count. `d:<dealership>` for the dealership's
own cars and covers (the car's owner, the cover's agent; before and after the write), `queue` for cars that are or
were open for cover (every cover agent may see those), `u:<user>` for private view history, and admins see `all`. A caller's version covers only its own
audiences and is opaque: a digest of their counts under a per-process salt, never a readable count.

In local mode, every request that authenticates normally (core.auth) leaves the user's
audiences and session generation here (remember), and GET /api/changes checks the token's signature and claims
against that copy, answering `null` without a current one. The copy fails closed:
- any write to a user, dealership or dealer group drops it (forget / forget_all, from governance.change_entries):
  a suspension, a membership or group change, a sign-out everywhere;
- a request that authenticated before such a drop can't put its older copy back (the fence);
- it lasts PROFILE_TTL_S at most, and at most PROFILE_MAX copies are kept.
After a `null` the app reloads its list once, an ordinary request that leaves a fresh copy, so the signal resumes.

Shared mode checks the session in the database and reads scoped, opaque revisions on every poll.
Local mode uses the profile above, with one random epoch per process.
"""
from __future__ import annotations

import asyncio
import contextvars
import hashlib
import json
import logging
import secrets
import time
from collections import OrderedDict
from contextlib import contextmanager
from functools import lru_cache

from anyio.lowlevel import RunVar

from core import scale_store

WATCHED = frozenset({"submissions", "cover_offers", "cover_declines", "cover_preferences", "cover_vehicle_views",
                     "public_submissions"})
PROFILE_TTL_S = 15 * 60
PROFILE_MAX = 5000

_EPOCH = secrets.token_hex(4)
_SALT = secrets.token_bytes(16)
_counts: dict[str, int] = {}
_profiles: "OrderedDict[str, dict]" = OrderedDict()  # user id -> scopes, valid_from, sv, at
_fence = {"n": 0}  # bumped at every drop: a copy made from an older read is refused


def _open(doc: dict) -> bool:
    from core.deals import open_for_cover
    try:
        return bool(doc) and open_for_cover(doc)
    except Exception as e:  # can't tell: tell the cover agents (a spare reload, never a missed car), and say so hourly
        from core.util import warn_once
        warn_once(logging.getLogger(__name__), f"live_changes.open:{(doc or {}).get('id')}",
                  "Could not tell whether submission %s is open for cover (%s); told the cover agents anyway",
                  (doc or {}).get("id"), type(e).__name__)
        return True


@lru_cache(maxsize=1)
def _shown() -> tuple:
    """Every car field a covering dealer's list or detail reads (test_live_changes compares it with those reads)."""
    from core import car_fields, cover_view
    from services.kredo_support import PLATE_INPUT_FIELDS
    return tuple({*car_fields.ACCESS, *car_fields.DEAL, *car_fields.TITLE, *PLATE_INPUT_FIELDS, *cover_view.COVER_INPUTS,
                  "thumbnail", "thumbnail_rev", "cover_revision", "province"} - {"deal"})


def _shown_changed(before: dict, after: dict) -> bool:
    """My Offer, private notes and bookkeeping are the dealership's own: no other dealer's list reloads for them (#1444).
    Of the deal, others only see whether it is done."""
    done = [(d.get("deal") or {}).get("done") for d in (before, after)]
    return done[0] != done[1] or any(before.get(k) != after.get(k) for k in _shown())


def scopes_of_write(collection: str, before: dict | None, after: dict | None) -> set[str]:
    """The audiences a write to a watched collection concerns, before and after it."""
    if collection == "public_submissions":
        return {"activity"} if any((before or {}).get(k) != (after or {}).get(k)
                                   for k in ("created_at", "deleted_at", "vehicle")) else set()
    if collection == "cover_vehicle_views":
        return {f"u:{d['user_id']}" for d in (before, after) if d and d.get("user_id")}
    if collection == "cover_preferences":
        return {f"u:{d['_id']}" for d in (before, after) if d and d.get("_id")}
    out = {"all"}
    if collection == "submissions":
        fields = ("id", "dealership_id", "retracted", "created_at", "submitted_at", "year", "year_registered",
                  "make_name", "model_name", "seeking_cover", "company_name", "dealer_first_name")
        def facts(row):
            if row and not row.get("retracted") and row.get("status") != "draft":
                return tuple(row.get(k) for k in fields)
            return None
        if facts(before) != facts(after):
            out.add("activity")
    if collection == "cover_offers":
        out.update(f"u:{d['agent_user_id']}" for d in (before, after) if d and d.get("agent_user_id"))
        if (before or {}).get("created_at") != (after or {}).get("created_at"):
            out.add("activity")
    # A cover holds its agent's dealership; the car owner's is signalled by the cover route itself (routes/cover.py).
    for doc in (before or {}, after or {}):
        for field in ("dealership_id", "agent_dealership_id"):
            if doc.get(field):
                out.add(f"d:{doc[field]}")
    if collection == "submissions" and _shown_changed(before or {}, after or {}) and (_open(before or {}) or _open(after or {})):
        out.add("queue")  # only cars that are, or were, open for cover change what cover agents see
    return out


def bump(scopes):
    # docstore.after_commit awaits the shared publish only after the database commit.
    if scale_store.enabled():
        return _publish(frozenset(scopes))
    for s in scopes:
        _counts[s] = _counts.get(s, 0) + 1
    try:
        hub = _streams.get()
    except RuntimeError:  # synchronous scripts have no event loop or subscribers
        return
    if hub:
        hub.notify(scopes)


def _key(scope):
    return scale_store.key("change:" + hashlib.sha256(scope.encode()).hexdigest())


_RECOVERY = "missed-publications"
_RETRY_LIMIT = 5000
_retries = RunVar("list-publication-retries", default=None)
_streams = RunVar("live-change-streams", default=None)


_CROWD = {"queue", "activity"}  # everyone follows these: one car changing concerns every dealer online


class _Listener(asyncio.Event):
    """Set when anything it follows changed. `own` is set only when that was not just one of the _CROWD."""
    def __init__(self, near):
        super().__init__()
        self.near, self.own = near, asyncio.Event()

    def clear(self):
        super().clear()
        self.own.clear()


class _Streams:
    """One Redis subscription per serving loop. Slow tabs hold two dirty bits each."""
    def __init__(self):
        self.listeners = {}
        self.checks = {}
        self.revision = 0
        self.task = None
        self.failed = False
        self.ready = asyncio.Event()

    def notify(self, topics=None):
        self.revision += 1
        for event, interests in self.listeners.items():
            if topics is None or not interests.isdisjoint(topics):
                event.set()
                if topics is None or not event.near.isdisjoint(topics):
                    event.own.set()

    async def listen(self):
        try:
            async with scale_store.wake_client().pubsub() as bus:
                await bus.subscribe(scale_store.key("change-events"))
                ping_pending = False
                while True:
                    message = await bus.get_message(timeout=10)
                    if message is None:
                        if ping_pending:
                            raise TimeoutError("Change listener did not answer")
                        await bus.ping()
                        ping_pending = True
                    elif message["type"] == "pong":
                        ping_pending = False
                    elif message["type"] == "subscribe":
                        if self.ready.is_set():
                            self.notify()  # reconcile after a reconnect
                        self.ready.set()
                    elif message["type"] == "message":
                        self.notify(json.loads(message["data"]))
        except Exception:
            logging.getLogger(__name__).warning("Live changes disconnected, resuming polling")
            self.failed = True
            self.ready.set()
            self.notify()


@contextmanager
def subscribe(scopes):
    hub = _streams.get()
    if hub is None or hub.failed:
        hub = _Streams()
        _streams.set(hub)
    topics = set(scopes)
    event = _Listener(topics - _CROWD)
    if scale_store.enabled():
        event.near = {_key(s) for s in event.near}
        topics = {_key(s) for s in topics | {_RECOVERY}}
        if hub.task is None:
            hub.task = asyncio.create_task(hub.listen(), context=contextvars.Context())
    else:
        hub.ready.set()
    hub.listeners[event] = topics
    try:
        yield event, hub
    finally:
        del hub.listeners[event]
        if not hub.listeners:
            if hub.task:
                hub.task.cancel()
            if _streams.get() is hub:
                _streams.set(None)


async def _write_scopes(scopes):
    # A retry always generates NEW tokens. A timed-out commit may have landed and
    # another writer may have published in between. Never restore an old baseline.
    async with scale_store.redis_client().pipeline(transaction=True) as pipe:
        for scope in scopes:
            pipe.set(_key(scope), secrets.token_hex(16), ex=86400)
        pipe.publish(scale_store.key("change-events"), json.dumps([_key(s) for s in scopes]))
        await pipe.execute()


class _Retries:
    """One bounded set per event loop, and no timer while the store is healthy."""
    def __init__(self):
        self.pending = {}
        self.task = None

    def add(self, scopes):
        marker = object()
        for scope in scopes:
            if _RECOVERY in self.pending or (scope not in self.pending and len(self.pending) >= _RETRY_LIMIT):
                # A prolonged outage with too many distinct scopes needs one broad
                # refresh on recovery, never an unbounded queue or dropped scopes.
                self.pending = {_RECOVERY: marker}
                break
            self.pending[scope] = marker
        if not self.task or self.task.done():
            # No request, authentication or transaction context in the retry task.
            self.task = asyncio.create_task(self.run(), context=contextvars.Context())

    async def run(self):
        delay = 1
        while self.pending:
            await asyncio.sleep(delay)
            batch = self.pending.copy()
            try:
                await _write_scopes(batch)
            except Exception:  # silent-ok: initial failure logged, retain and retry every unresolved scope
                delay = min(30, delay * 2)
                continue
            for scope, marker in batch.items():
                if self.pending.get(scope) is marker:  # preserve failures during this await
                    del self.pending[scope]
            delay = 1


async def _publish(scopes):
    if not scopes:
        return
    try:
        await _write_scopes(scopes)
    except (Exception, asyncio.CancelledError) as exc:  # silent-ok: log once per outage and retry all pending scopes
        retries = _retries.get()
        if retries is None:
            retries = _Retries()
            _retries.set(retries)
        if not retries.pending:
            logging.getLogger(__name__).warning("List change publication delayed, retrying")
        retries.add(scopes)
        if isinstance(exc, asyncio.CancelledError):
            raise


async def _versions(*groups):
    """One snapshot per poll. Unchanged scopes keep their version across polls.
    Missing or expired tokens get fresh randomness to avoid reusing old baselines."""
    scopes = sorted(set().union(*groups))
    retries = _retries.get()
    if retries and retries.pending and (_RECOVERY in retries.pending or not retries.pending.keys().isdisjoint(scopes)):
        return [None] * len(groups)  # this instance knows the affected signal is stale
    try:
        keys = [_key(s) for s in scopes] + [_key(_RECOVERY)]
        client = scale_store.redis_client()
        snapshot = await client.mget(keys)
        values = dict(zip(scopes, snapshot))
        if None in values.values():
            # Only on first use, expiry or eviction. NX protects a simultaneous publish.
            async with client.pipeline(transaction=True) as pipe:
                for scope, value in values.items():
                    if value is None:
                        pipe.set(_key(scope), secrets.token_hex(16), nx=True, ex=86400)
                pipe.mget(keys)
                snapshot = (await pipe.execute())[-1]
                values = dict(zip(scopes, snapshot))
            if None in values.values():
                return [None] * len(groups)
        versions = []
        for group in groups:
            state = json.dumps([snapshot[-1], [(s, values[s]) for s in sorted(group)]]).encode()
            versions.append("00000000." + hashlib.sha256(state).hexdigest()[:16])
        return versions
    except Exception:
        logging.getLogger(__name__).warning("Could not read list changes")
        return [None] * len(groups)


def _dealer(scopes):
    return {s for s in scopes if s.startswith("d:") or s == "all"}


async def read_poll(current):
    scopes = scopes_of_user(current)
    version, dealer, activity = await _versions(scopes, _dealer(scopes), {"activity"})
    if version is None:
        return {"version": None}
    return {"version": version, "dealer_version": dealer, "activity_version": activity}


async def read_version(current, *, dealer_only=False):
    if not scale_store.enabled():
        return list_version(current, dealer_only=dealer_only)
    if current.get("role") == "regional_manager":
        return None
    scopes = scopes_of_user(current)
    return (await _versions(_dealer(scopes) if dealer_only else scopes))[0]


async def read_history(user_id):
    if not scale_store.enabled():
        return cover_history_version(user_id)
    return (await _versions({f"u:{user_id}"}))[0]


async def read_activity():
    if not scale_store.enabled():
        return activity_version()
    return (await _versions({"activity"}))[0]


async def rollup_version():
    import docstore
    if docstore.AUDIT_HOOK is None:
        return None
    if not scale_store.enabled():
        return f"{_EPOCH}.{_counts.get('all', 0)}"
    return (await _versions({"all"}))[0]


def cover_history_version(user_id: str) -> int:
    return _counts.get(f"u:{user_id}", 0)


def scopes_of_user(user: dict) -> frozenset:
    if user.get("role") == "admin":
        return frozenset({"all"})
    ids = set(user.get("dealership_ids") or []) | {user.get("home_dealership_id"), user.get("dealership_id")}
    out = {f"d:{d}" for d in ids if d}
    if user.get("is_cover_agent", user.get("is_pricing_agent")):
        out.update(("queue", f"u:{user['id']}"))
    return frozenset(out)


def fence() -> int:
    """Taken before an authentication reads the user: remember() refuses a copy older than any drop since."""
    return _fence["n"]


def remember(user: dict, epoch: int, fenced_at: int, fid: str | None = None) -> None:
    """A normal request authenticated this user (core.auth): keep what /api/changes needs to answer them."""
    if scale_store.enabled() or not user.get("id") or fenced_at != _fence["n"]:
        return  # something was dropped since this request read the user: no copy from it
    # The sign-ins (families) this copy answers for: those that made an ordinary request since the copy was last dropped. A
    # revoke drops the copy (core.session_family.revoke), so another live sign-in of the same person can never keep
    # answering for a revoked one (version_for needs the caller's own family in the set).
    fids = dict((_profiles.pop(user["id"], None) or {}).get("fids", {}))
    if fid:
        fids.pop(fid, None)
        fids[fid] = (user.get("_session") or {}).get("family_deadline")
    _profiles[user["id"]] = {"scopes": scopes_of_user(user), "valid_from": user.get("sessions_valid_from") or 0,
                             "sv": epoch, "at": time.monotonic(), "fids": dict(list(fids.items())[-20:])}
    while len(_profiles) > PROFILE_MAX:
        _profiles.popitem(last=False)


def forget(user_ids) -> None:
    _fence["n"] += 1
    for uid in user_ids:
        _profiles.pop(uid, None)


def forget_all() -> None:
    """A dealership or dealer group changed: its members' reach may have, so every copy goes (fail closed)."""
    _fence["n"] += 1
    _profiles.clear()


def list_version(current: dict, *, dealer_only: bool = False) -> str | None:
    """Capture the poll version before a list starts reading, so a mid-read write still triggers a refresh."""
    session = current.get("_session") or {}
    return version_for({"sub": current.get("id"), "sv": session.get("sv"), "iat": session.get("iat", 0)},
                       dealer_only=dealer_only)


def activity_version() -> str:
    """Opaque invalidation for the signed-in platform strip. Never part of the regular list version."""
    state = f"activity={_counts.get('activity', 0)}"
    return f"{_EPOCH}.{hashlib.sha256(_SALT + state.encode()).hexdigest()[:16]}"


def remembered_deadline(claims: dict):
    """Only for the local opaque poll, after session_scopes matched this family."""
    profile = _profiles.get(str(claims.get("sub") or "")) or {}
    return profile.get("fids", {}).get(claims.get("fid"))


def session_scopes(claims: dict) -> frozenset | None:
    """Fail closed without a current profile matching this session."""
    if scale_store.enabled():
        return None  # a local profile cannot prove the caller is still authorised across instances
    uid = str(claims.get("sub") or "")
    p = _profiles.get(uid)
    if p and time.monotonic() - p["at"] > PROFILE_TTL_S:
        _profiles.pop(uid, None)
        p = None
    if not p or claims.get("sv") != p["sv"] or (p["valid_from"] and claims.get("iat", 0) <= p["valid_from"]):
        return None
    if claims.get("fid") and claims["fid"] not in p.get("fids", ()):  # not a sign-in this copy has seen live (revoked, or new)
        return None
    return p["scopes"]


def version_for(claims: dict, *, dealer_only: bool = False) -> str | None:
    scopes = session_scopes(claims)
    if scopes is None:
        return None
    state = ",".join(f"{s}={_counts.get(s, 0)}" for s in sorted(scopes)
                     if not dealer_only or s.startswith("d:") or s == "all")
    return f"{_EPOCH}.{hashlib.sha256(_SALT + state.encode()).hexdigest()[:16]}"
