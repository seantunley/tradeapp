"""What the lists poll to see new cars and covers (#332), without touching the database.

Scoped: a write bumps the audiences it concerns, never one business-wide count. `d:<dealership>` for the dealership's
own cars and covers (the car's owner, the cover's agent; before and after the write), `queue` for cars that are or
were open for cover (every cover agent may see those), and admins see `all`. A caller's version covers only its own
audiences and is opaque: a digest of their counts under a per-process salt, never a readable count.

Who the caller is, without a database read: every request that authenticates normally (core.auth) leaves the user's
audiences and session generation here (remember), and GET /api/changes checks the token's signature and claims
against that copy, answering `null` without a current one. The copy fails closed:
- any write to a user, dealership or dealer group drops it (forget / forget_all, from governance.change_entries):
  a suspension, a membership or group change, a sign-out everywhere;
- a request that authenticated before such a drop can't put its older copy back (the fence);
- it lasts PROFILE_TTL_S at most, and at most PROFILE_MAX copies are kept.
After a `null` the app reloads its list once, an ordinary request that leaves a fresh copy, so the signal resumes.

The version is "<epoch>.<digest>"; the epoch is random per process. Multi-server: each server's signal covers only
its own writes (the app keeps a baseline per epoch). Not production-ready for several replicas (#110).
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import time
from collections import OrderedDict

WATCHED = frozenset({"submissions", "cover_offers", "cover_declines"})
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


def scopes_of_write(collection: str, before: dict | None, after: dict | None) -> set[str]:
    """The audiences a write to a watched collection concerns, before and after it."""
    out = {"all"}
    # A cover holds its agent's dealership; the car owner's is signalled by the cover route itself (routes/cover.py).
    for doc in (before or {}, after or {}):
        for field in ("dealership_id", "agent_dealership_id"):
            if doc.get(field):
                out.add(f"d:{doc[field]}")
    if collection == "submissions" and (_open(before or {}) or _open(after or {})):
        out.add("queue")  # only cars that are, or were, open for cover change what cover agents see
    return out


# The optional long-poll transport uses existing committed-write signals, never record data.
# Only one wait per user per process; overload falls back to normal five-second polling.
WAIT_MAX = 100
WAIT_SECONDS = 15.0
_waiters: dict[str, tuple[frozenset, asyncio.Event]] = {}


def _wake(scopes=None, users=None):
    for uid, (audiences, event) in tuple(_waiters.items()):
        if (scopes is None and users is None) or (users is not None and uid in users) or (
            scopes is not None and audiences.intersection(scopes)
        ):
            event.set()


def bump(scopes) -> None:
    scopes = frozenset(scopes)
    for s in scopes:
        _counts[s] = _counts.get(s, 0) + 1
    _wake(scopes=scopes)


def scopes_of_user(user: dict) -> frozenset:
    if user.get("role") == "admin":
        return frozenset({"all"})
    ids = set(user.get("dealership_ids") or []) | {user.get("home_dealership_id"), user.get("dealership_id")}
    out = {f"d:{d}" for d in ids if d}
    if user.get("is_cover_agent", user.get("is_pricing_agent")):
        out.add("queue")
    return frozenset(out)


def fence() -> int:
    """Taken before an authentication reads the user: remember() refuses a copy older than any drop since."""
    return _fence["n"]


def remember(user: dict, epoch: int, fenced_at: int) -> None:
    """A normal request authenticated this user (core.auth): keep what /api/changes needs to answer them."""
    if not user.get("id") or fenced_at != _fence["n"]:
        return  # something was dropped since this request read the user: no copy from it
    _profiles.pop(user["id"], None)
    _profiles[user["id"]] = {"scopes": scopes_of_user(user), "valid_from": user.get("sessions_valid_from") or 0,
                             "sv": epoch, "at": time.monotonic()}
    while len(_profiles) > PROFILE_MAX:
        _profiles.popitem(last=False)


def forget(user_ids) -> None:
    _fence["n"] += 1
    user_ids = set(user_ids)
    for uid in user_ids:
        _profiles.pop(uid, None)
    _wake(users=user_ids)


def forget_all() -> None:
    """A dealership or dealer group changed: its members' reach may have, so every copy goes (fail closed)."""
    _fence["n"] += 1
    _profiles.clear()
    _wake()


def version_for(claims: dict) -> str | None:
    """The caller's opaque version, or None when there is no current copy of their session (none yet, dropped,
    expired, or it no longer matches the token: signed out, sessions ended)."""
    uid = str(claims.get("sub") or "")
    p = _profiles.get(uid)
    if p and time.monotonic() - p["at"] > PROFILE_TTL_S:
        _profiles.pop(uid, None)
        p = None
    if not p or claims.get("sv") != p["sv"] or (p["valid_from"] and claims.get("iat", 0) <= p["valid_from"]):
        return None
    state = ",".join(f"{s}={_counts.get(s, 0)}" for s in sorted(p["scopes"]))
    return f"{_EPOCH}.{hashlib.sha256(_SALT + state.encode()).hexdigest()[:16]}"



class WaitBusy(Exception):
    """The existing poll route remains available when wait capacity is exhausted."""


async def wait_for_change(claims: dict, since: str, timeout: float = WAIT_SECONDS) -> str | None:
    """Wait only for a relevant process-local signal. Recheck version before and after waiting.
    Never opens a database connection; a lost/expired profile returns null, not a new audience.
    """
    uid = str(claims.get("sub") or "")
    current = version_for(claims)
    if current is None or current != since:
        return current
    if uid in _waiters or len(_waiters) >= WAIT_MAX:
        raise WaitBusy()
    profile = _profiles.get(uid)
    if not profile:
        return None
    event = asyncio.Event()
    entry = (profile["scopes"], event)
    _waiters[uid] = entry
    try:
        # No await between version check and registration: a committed in-loop bump cannot be lost.
        if version_for(claims) == since:
            try:
                await asyncio.wait_for(event.wait(), timeout=timeout)
            except TimeoutError:
                pass
        return version_for(claims)
    finally:
        if _waiters.get(uid) is entry:
            _waiters.pop(uid, None)
