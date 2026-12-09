"""Renewable session families (#714; the reviews of PR #717).

A session token lasts the idle window (30 minutes for admin, manager and group manager, an hour for a dealer) and is renewed
while the person works (POST /auth/renew). A renewal must not be a way to keep any old token alive for ever, so every
sign-in starts a FAMILY, a row here, and the tokens of that sign-in belong to it (`fid`):

- EVERY request is checked against the family (`check_live`, from core.auth): a family that was revoked (a sign-out, a replay)
  authorizes nothing, not an ordinary call, not a sensitive action, not a download grant, even though its token has not
  expired. The check is cached for LIVE_CACHE_S seconds per server, and a revoke clears the cache of the server that handled
  it, so a sign-out is immediate there and takes at most LIVE_CACHE_S seconds on another instance.
- A renewal must present the family's current token, or its predecessor for a short grace (a second tab, a request in flight):
  the predecessor gets the SAME current token again (re-signed, nothing rotates, no throttle), so two tabs never fight over
  tokens. Any older token is a replay of one that was already renewed past: the whole family is revoked. A renewal after the
  family's own deadline (the idle window from its last renewal) is refused.
- A sign-out revokes the family. It must reach the database: if it does not, the sign-out answers with an error and the app
  keeps the token to try again (a copied token could renew until then).
- The account-wide checks stay where they were (the session generation, the password, the second factor, suspension): a
  renewal goes through the same `mfa.issue_token`, and the token keeps its methods and its original step-up time.
- There is no absolute limit while someone is active (the owner's decision); idle ends it, because nothing renews.

A token issued before this has no `fid`. It may be exchanged ONCE for a family (`legacy_family_id` is derived from its own
`sid`, so a second exchange of the same token, even after the first family was revoked, finds the id taken and is refused):
after that it is as dead as any old token, and the person signs in again.
"""
from __future__ import annotations

import secrets
import time
from typing import Optional

from fastapi import HTTPException

from core.db import db

GRACE_S = 120          # the token before the current one may still renew this long after a rotation
MIN_GAP_S = 2          # a family rotates at most this often: faster is a loop or a script (429)
KEEP_S = 86_400        # a family's row is removed a day after its idle deadline
LIVE_CACHE_S = 5       # how long a server trusts "this family is live" before asking the database again

_now = time.time       # the clock; a test replaces it instead of sleeping
_live: dict[str, tuple[float, str, float]] = {}   # family id -> (when it was last read live, whose, its idle deadline)


def new_id() -> str:
    return secrets.token_urlsafe(12)


def legacy_family_id(sid: str) -> str:
    """The family a pre-renewal token may start: one per token, ever (the id can be inserted once)."""
    return f"lg-{sid}"


async def begin(fid: str, user_id: str, sid: str, ttl: int, refused: str) -> None:
    """Inside the sign-in's transaction: the family, with its first token. An id that already exists (a legacy token
    exchanged before) is refused."""
    now = _now()
    await db.session_families.delete_many({"user_id": user_id, "deadline": {"$lt": now - KEEP_S}})  # this person's old ones
    try:
        await db.session_families.insert_one({"id": fid, "user_id": user_id, "created_at": now, "last_renewed_at": 0,
                                              "deadline": now + ttl, "current_sid": sid, "prev_sid": None,
                                              "rotated_at": None, "revoked_at": None, "revoked_reason": None})
    except Exception as e:  # noqa: BLE001  only a taken id means "already exchanged"; anything else is the database
        if type(e).__name__ != "DuplicateKeyError":
            raise
        raise HTTPException(401, refused)


async def check_live(fid: str, user_id: str, refused: str, *, grant: bool = False) -> None:
    """Every authenticated request: the family exists, is the person's, and has not been revoked. Raises 401. `grant`: a
    download or photo link, which can outlive the token it came from: it also ends at the family's idle deadline."""
    now = _now()
    hit = _live.get(fid)
    if hit and hit[1] == user_id and now - hit[0] < LIVE_CACHE_S and (not grant or now <= hit[2]):
        return
    row = await db.session_families.find_one({"id": fid}, {"_id": 0, "user_id": 1, "revoked_at": 1, "deadline": 1})
    if (not row or row.get("revoked_at") or row.get("user_id") != user_id
            or (grant and now > float(row.get("deadline") or 0))):
        _live.pop(fid, None)
        raise HTTPException(401, refused)
    if len(_live) > 5000:  # a bound, not a policy: the busiest servers hold a few hundred
        _live.clear()
    _live[fid] = (now, user_id, float(row.get("deadline") or 0))


def _live_enough(row: Optional[dict], now: float) -> bool:
    return bool(row) and not row.get("revoked_at") and now <= float(row.get("deadline") or 0)


def _may_renew(row: Optional[dict], from_sid: Optional[str], now: float) -> bool:
    if not from_sid or not _live_enough(row, now):
        return False
    return from_sid == row.get("current_sid") or (
        from_sid == row.get("prev_sid") and now - float(row.get("rotated_at") or 0) <= GRACE_S)


async def guard(fid: str, user_id: str, from_sid: Optional[str], refused: str) -> None:
    """Before a renewal, outside any transaction: a token that is neither the family's current one nor its recent
    predecessor is a replay, and revokes the family (it must commit even though the request is then refused). A missing,
    revoked or run-out family is simply refused."""
    row = await db.session_families.find_one({"id": fid, "user_id": user_id}, {"_id": 0})
    now = _now()
    if not _live_enough(row, now):
        raise HTTPException(401, refused)
    if not _may_renew(row, from_sid, now):
        await revoke(fid, "replay", strict=True)
        raise HTTPException(401, refused)


async def decide(fid: str, user_id: str, from_sid: Optional[str], refused: str, *, throttle: bool = False) -> dict:
    """Inside the token's transaction, under the family's row lock (a second tab may have rotated since the guard): what
    to do with this renewal. {"mode": "rotate"} (the presented token is the current one: a new token replaces it) or
    {"mode": "reissue", "sid", "ttl"} (it is the predecessor within the grace: the current token is signed again, so
    nothing changes and two tabs agree)."""
    rows = await db.session_families.find_locked({"id": fid, "user_id": user_id})
    row = rows[0] if rows else None
    now = _now()
    if not _may_renew(row, from_sid, now):
        raise HTTPException(401, refused)
    if from_sid == row.get("current_sid"):
        if throttle and now - float(row.get("last_renewed_at") or 0) < MIN_GAP_S:
            raise HTTPException(429, "Renewing too often. Try again in a moment.")
        return {"mode": "rotate", "current_sid": row["current_sid"]}
    return {"mode": "reissue", "sid": row["current_sid"], "ttl": max(1, int(float(row["deadline"]) - now))}


async def rotate(fid: str, current_sid: str, new_sid: str, ttl: int) -> None:
    """After `decide` said "rotate": the new token becomes the current, the presented one the grace predecessor."""
    now = _now()
    await db.session_families.update_one({"id": fid}, {"$set": {
        "prev_sid": current_sid, "current_sid": new_sid, "rotated_at": now, "last_renewed_at": now, "deadline": now + ttl}})


async def revoke(fid: Optional[str], reason: str, *, strict: bool = False) -> None:
    """Ends the family: nothing of it authorizes or renews again. Not strict (a replay, a clean-up): a database failure is
    logged and the family still ends at its own deadline. Strict (a sign-out, a replay): the failure is raised, so the
    caller can say it did not happen."""
    if not fid:
        return
    _live.pop(fid, None)
    try:
        await db.session_families.update_one({"id": fid, "revoked_at": None},
                                             {"$set": {"revoked_at": _now(), "revoked_reason": reason}})
    except Exception:  # noqa: BLE001
        if strict:
            raise
        from core.config import logger
        logger.warning("Could not revoke a session family (%s)", reason, exc_info=True)
