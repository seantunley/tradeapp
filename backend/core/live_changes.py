"""What the lists poll to see new cars and covers (#332), without touching the database.

Scoped: a write bumps the audiences it concerns, never one business-wide count.
- `d:<dealership>` for the dealership's own cars and covers: the car's owner, and the cover's agent;
- `queue` for cars open for cover, which every cover agent may see;
- admins see `all`.

A caller's version covers only its own audiences, and is opaque: a digest of their counts under a per-process salt,
so it can't be read as a count of anyone's activity.

Who the caller is, without a database read: every request that authenticates normally (core.auth) leaves the user's
audiences and session generation here (remember). `GET /api/changes` checks the token's signature and claims against
that copy, and answers `null` when there isn't one: the list then reloads on focus, as before, until the next
ordinary request. Any write to a user record (suspension, sign-out everywhere, password change) drops the copy
(forget, from governance.change_entries), so a revoked session gets nothing more here.

The version is "<epoch>.<digest>". The epoch is random per process: a restart, or another server, is a new epoch, and
the app reloads once when it sees one. Multi-server: each server's signal covers only its own writes. Not production-
ready for several replicas (#110); development runs one.
"""
from __future__ import annotations

import hashlib
import secrets

WATCHED = frozenset({"submissions", "cover_offers", "cover_declines"})

_EPOCH = secrets.token_hex(4)
_SALT = secrets.token_bytes(16)
_counts: dict[str, int] = {}
_profiles: dict[str, dict] = {}  # user id -> {"scopes": frozenset, "iat_min": float, "sv": int}


def scopes_of_write(collection: str, doc: dict) -> set[str]:
    """The audiences a write to a watched collection concerns."""
    out = {"all"}
    # A cover holds its agent's dealership; the car owner's is signalled by the cover route itself (routes/cover.py),
    # never stored on the cover, which its agent reads (covers are blind).
    for field in ("dealership_id", "agent_dealership_id"):
        if doc.get(field):
            out.add(f"d:{doc[field]}")
    if collection == "submissions":
        out.add("queue")  # a car open for cover (or no longer) changes what cover agents see
    return out


def bump(scopes) -> None:
    for s in scopes:
        _counts[s] = _counts.get(s, 0) + 1


def scopes_of_user(user: dict) -> frozenset:
    if user.get("role") == "admin":
        return frozenset({"all"})
    ids = set(user.get("dealership_ids") or []) | {user.get("home_dealership_id"), user.get("dealership_id")}
    out = {f"d:{d}" for d in ids if d}
    if user.get("is_cover_agent", user.get("is_pricing_agent")):
        out.add("queue")
    return frozenset(out)


def remember(user: dict, epoch: int) -> None:
    """A normal request authenticated this user (core.auth): keep what /api/changes needs to answer them."""
    if user.get("id"):
        _profiles[user["id"]] = {"scopes": scopes_of_user(user), "valid_from": user.get("sessions_valid_from") or 0,
                                 "sv": epoch}


def forget(user_ids) -> None:
    for uid in user_ids:
        _profiles.pop(uid, None)


def version_for(claims: dict) -> str | None:
    """The caller's opaque version, or None when there is no current copy of their session (or it no longer
    matches the token: signed out, sessions ended)."""
    p = _profiles.get(str(claims.get("sub") or ""))
    if not p or claims.get("sv") != p["sv"] or (p["valid_from"] and claims.get("iat", 0) <= p["valid_from"]):
        return None
    state = ",".join(f"{s}={_counts.get(s, 0)}" for s in sorted(p["scopes"]))
    return f"{_EPOCH}.{hashlib.sha256(_SALT + state.encode()).hexdigest()[:16]}"
