"""What the lists poll to see new cars and covers (#332), without touching the database.

Scoped: a write bumps the audiences it concerns, never one business-wide count. `d:<dealership>` for the dealership's
own cars and covers (the car's owner, the cover's agent; before and after the write), `queue` for cars that are or
were open for cover (every cover agent may see those), `u:<user>` for private view history, and admins see `all`. A caller's version covers only its own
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

import hashlib
import logging
import secrets
import time
from collections import OrderedDict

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
    if collection == "submissions" and (_open(before or {}) or _open(after or {})):
        out.add("queue")  # only cars that are, or were, open for cover change what cover agents see
    return out


def bump(scopes) -> None:
    for s in scopes:
        _counts[s] = _counts.get(s, 0) + 1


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
    if not user.get("id") or fenced_at != _fence["n"]:
        return  # something was dropped since this request read the user: no copy from it
    # The sign-ins (families) this copy answers for: those that made an ordinary request since the copy was last dropped. A
    # revoke drops the copy (core.session_family.revoke), so another live sign-in of the same person can never keep
    # answering for a revoked one (version_for needs the caller's own family in the set).
    fids = set((_profiles.pop(user["id"], None) or {}).get("fids", ()))
    if fid:
        fids.add(fid)
    _profiles[user["id"]] = {"scopes": scopes_of_user(user), "valid_from": user.get("sessions_valid_from") or 0,
                             "sv": epoch, "at": time.monotonic(), "fids": set(list(fids)[-20:])}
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


def version_for(claims: dict, *, dealer_only: bool = False) -> str | None:
    """The caller's opaque version, or None when there is no current copy of their session (none yet, dropped,
    expired, or it no longer matches the token: signed out, sessions ended)."""
    uid = str(claims.get("sub") or "")
    p = _profiles.get(uid)
    if p and time.monotonic() - p["at"] > PROFILE_TTL_S:
        _profiles.pop(uid, None)
        p = None
    if not p or claims.get("sv") != p["sv"] or (p["valid_from"] and claims.get("iat", 0) <= p["valid_from"]):
        return None
    if claims.get("fid") and claims["fid"] not in p.get("fids", ()):  # not a sign-in this copy has seen live (revoked, or new)
        return None
    state = ",".join(f"{s}={_counts.get(s, 0)}" for s in sorted(p["scopes"])
                     if not dealer_only or s.startswith("d:") or s == "all")
    return f"{_EPOCH}.{hashlib.sha256(_SALT + state.encode()).hexdigest()[:16]}"
