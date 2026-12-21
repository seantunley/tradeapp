"""Renewable session families (#714; the reviews of PR #717).

A session token lasts the idle window (30 minutes for admin, manager and group manager, an hour for a dealer) and is renewed
while the person works (POST /auth/renew). A renewal must not be a way to keep any old token alive for ever, so every
sign-in starts a FAMILY, a row here, and the tokens of that sign-in belong to it (`fid`):

- EVERY request is checked against the family (`check_live`, from core.auth): a family that was revoked (a sign-out, a replay)
  or that ran past its idle deadline authorizes nothing, not an ordinary call, not a sensitive action, not a download grant,
  even though its token has not expired. A request that WRITES asks the database every time; a read trusts a "live" answer
  for LIVE_CACHE_S seconds per server (a revoke clears the cache of the server that handled it, so a sign-out is immediate
  there). Shared mode bypasses that cache on every read, including grants and change polls.
- A renewal must present the family's current token, or its predecessor for a short grace (a second tab, a request in flight):
  the predecessor gets the current token again, signed again from the family's own record of how it signed in (nothing
  rotates, no throttle), so two tabs never fight over tokens and an older step-up never overwrites a newer one. Any older token
  is a replay of one that was already renewed past: the whole family is revoked. A renewal after the family's own deadline (the
  idle window from its last renewal) is refused. A step-up (not a quiet renewal) needs the CURRENT token.
- A sign-out revokes the family. It must reach the database: if it does not, the sign-out answers with an error and the app
  keeps the token to send again (a copied token could renew until then). A revoke also drops the person's cached live-changes
  profile, so nothing answers for the family from memory.
- The account-wide checks stay where they were (the session generation, the password, the second factor, suspension): a
  renewal goes through the same `mfa.issue_token`, and the token keeps its methods and its original step-up time.
- There is no absolute limit while someone is active (the owner's decision); idle ends it, because nothing renews.

A session token with no family (issued before this) is not renewed and, where APP_ENV is production (REQUIRE_FAMILY), not accepted at all: the
person signs in again once (the owner's decision, 9 Dec 2026). No old token can start a family.
"""
from __future__ import annotations

import asyncio
import secrets
import time
from typing import Optional
from weakref import WeakValueDictionary

import docstore

from fastapi import HTTPException

from core import scale_store
from core.config import IS_PRODUCTION
from core.db import db

GRACE_S = 120          # the token before the current one may still renew this long after a rotation
MIN_GAP_S = 2          # a family rotates at most this often: faster is a loop or a script (429)
KEEP_S = 86_400        # a family's row is removed a day after its idle deadline
LIVE_CACHE_S = 5       # how long a server trusts "this family is live" for a READ before asking the database again
# A session token with no family is refused wherever APP_ENV is production (the commercial service AND the hosted development
# server, which runs production mode): every family-less token there was signed before families existed, whatever day. Local runs
# and tests (APP_ENV development or test) still accept them, for fixtures and old local tokens. A test may switch it.
REQUIRE_FAMILY = IS_PRODUCTION

_now = time.time       # the clock; a test replaces it instead of sleeping
_live: dict[str, tuple[float, str, float]] = {}   # family id -> (when it was last read live, whose, its idle deadline)


def new_id() -> str:
    return secrets.token_urlsafe(12)


async def begin(fid: str, user_id: str, sid: str, ttl: int, amr, auth_time: float) -> None:
    """Inside the sign-in's transaction: the family, with its first token and how it was signed in."""
    now = _now()
    # Both writes and their audit entries roll back with issue_token on any error.
    await db.session_families.delete_many({"user_id": user_id, "deadline": {"$lt": now - KEEP_S}},
                                         join_transaction=True)
    await db.session_families.insert_one({"id": fid, "user_id": user_id, "created_at": now, "last_renewed_at": 0,
                                          "deadline": now + ttl, "current_sid": sid, "prev_sid": None, "rotated_at": None,
                                          "amr": sorted(set(amr)), "auth_time": auth_time,
                                          "revoked_at": None, "revoked_reason": None}, join_transaction=True)


# A screen can start many independent GETs as the same five-second live answer expires. Serialize
# only those misses, per family and event loop. No tasks outlive a request and idle locks disappear.
_readers: WeakValueDictionary = WeakValueDictionary()
_cache_epoch = object()


def _forget(fid: str) -> None:
    global _cache_epoch
    _live.pop(fid, None)
    # A DB read started before a local revocation must not refill the cache after it. Unrelated reads
    # already in flight can still answer their caller but will simply skip filling that time.
    _cache_epoch = object()


def _recent(fid: str, user_id: str) -> bool:
    hit = _live.get(fid)
    now = _now()
    return bool(hit and hit[1] == user_id and 0 <= now - hit[0] < LIVE_CACHE_S and now <= hit[2])


async def check_live(fid: str, user_id: str, refused: str, *, fresh: bool = False) -> None:
    """Every authenticated request: the family exists, is the person's, has not been revoked and has not run past its idle
    deadline. Raises 401. Writes and transaction-bound rechecks always use their own database connection."""
    if fresh or scale_store.enabled() or docstore._TX_CONN.get() is not None:
        # Never wait behind a reader that might need the connection or a row lock this transaction holds.
        await _check_row(fid, user_id, refused)
        return
    if _recent(fid, user_id):
        return
    key = (asyncio.get_running_loop(), fid)
    gate = _readers.setdefault(key, asyncio.Lock())
    async with gate:
        if not _recent(fid, user_id):
            await _check_row(fid, user_id, refused)


LIVE_FIELDS = {"_id": 0, "user_id": 1, "revoked_at": 1, "deadline": 1}


def require_live_row(fid: str, user_id: str, refused: str, row: Optional[dict]) -> None:
    if not _live_enough(row, _now()) or row.get("user_id") != user_id:
        _forget(fid)
        raise HTTPException(401, refused)


async def _check_row(fid: str, user_id: str, refused: str) -> None:
    started, marker = _now(), _cache_epoch
    row = await db.session_families.find_one({"id": fid}, LIVE_FIELDS)
    require_live_row(fid, user_id, refused, row)
    if not scale_store.enabled() and marker is _cache_epoch and docstore._TX_CONN.get() is None:
        if len(_live) > 5000:
            _live.clear()
        _live[fid] = (started, user_id, float(row.get("deadline") or 0))


def _live_enough(row: Optional[dict], now: float) -> bool:
    return bool(row) and not row.get("revoked_at") and now <= float(row.get("deadline") or 0)


def is_live(row: Optional[dict]) -> bool:
    """A family row that exists, has not been revoked and has not run past its idle deadline."""
    return _live_enough(row, _now())


def _may_renew(row: Optional[dict], from_sid: Optional[str], now: float) -> bool:
    if not from_sid or not _live_enough(row, now):
        return False
    return from_sid == row.get("current_sid") or (
        row.get("prev_renewable") is True and from_sid == row.get("prev_sid")
        and now - float(row.get("rotated_at") or 0) <= GRACE_S)


async def guard(fid: str, user_id: str, from_sid: Optional[str], refused: str) -> None:
    """Before a renewal, outside any transaction: a token that is neither the family's current one nor its recent
    predecessor is a replay, and revokes the family (it must commit even though the request is then refused). A missing,
    revoked or run-out family is simply refused."""
    row = await db.session_families.find_one({"id": fid, "user_id": user_id}, {"_id": 0})
    now = _now()
    if not _live_enough(row, now):
        raise HTTPException(401, refused)
    if from_sid and from_sid == row.get("prev_sid") and row.get("prev_renewable") is not True:
        # A token from before a step-up cannot inherit its assurance. A benign in-flight request
        # should retry with the current credential, not revoke the newly confirmed session.
        raise HTTPException(409, "Your session was confirmed in another request. Please reload.")
    if not _may_renew(row, from_sid, now):
        await revoke(fid, "replay", strict=True)
        raise HTTPException(401, refused)


async def decide(fid: str, user_id: str, from_sid: Optional[str], refused: str, *, renewal: bool = False) -> dict:
    """Inside the token's transaction, under the family's row lock (a second tab may have rotated since the guard): what
    to do with this request. {"mode": "rotate", "current_sid"} (the presented token is the current one: a new token replaces
    it) or {"mode": "reissue", "sid", "ttl", "amr", "auth_time"} (a QUIET RENEWAL with the predecessor within the grace: the
    current token is signed again from the family's own record, so nothing changes and two tabs agree). A step-up
    (`renewal` False) with the predecessor is refused 409: it must not be answered with an older step-up time."""
    rows = await db.session_families.find_locked({"id": fid, "user_id": user_id})
    row = rows[0] if rows else None
    now = _now()
    if not _may_renew(row, from_sid, now):
        raise HTTPException(401, refused)
    if from_sid == row.get("current_sid"):
        if renewal and now - float(row.get("last_renewed_at") or 0) < MIN_GAP_S:
            raise HTTPException(429, "Renewing too often. Try again in a moment.")
        return {"mode": "rotate", "current_sid": row["current_sid"]}
    if not renewal:
        raise HTTPException(409, "Your session was renewed in another window. Please try again.")
    return {"mode": "reissue", "sid": row["current_sid"], "ttl": max(1, int(float(row["deadline"]) - now)),
            "amr": row.get("amr") or ["pwd"], "auth_time": row.get("auth_time")}


async def rotate(fid: str, current_sid: str, new_sid: str, ttl: int, amr, auth_time: float, *, renewal: bool) -> None:
    """After `decide` said "rotate": the new token becomes the current, the presented one the grace predecessor, and the
    family records how the new token was signed in (a step-up moves it forward; a renewal keeps it)."""
    now = _now()
    await db.session_families.update_one({"id": fid}, {"$set": {
        "prev_sid": current_sid, "current_sid": new_sid, "rotated_at": now, "last_renewed_at": now, "deadline": now + ttl,
        "amr": sorted(set(amr)), "auth_time": auth_time, "prev_renewable": renewal}})


async def revoke(fid: Optional[str], reason: str, *, strict: bool = False, user_id: Optional[str] = None) -> None:
    """Ends the family: nothing of it authorizes or renews again. Not strict (a clean-up): a database failure is logged
    and the family still ends at its own deadline. Strict (a sign-out, a replay): the failure is raised, so the caller can
    say it did not happen."""
    if not fid:
        return
    _forget(fid)
    try:
        where = {"id": fid, **({"user_id": user_id} if user_id else {})}
        row = await db.session_families.find_one(where, {"_id": 0, "user_id": 1})
        await db.session_families.update_one({**where, "revoked_at": None},
                                             {"$set": {"revoked_at": _now(), "revoked_reason": reason}})
        if row and row.get("user_id"):
            from core import live_changes  # the fast /api/changes answer must not outlive the sign-in either
            live_changes.forget([row["user_id"]])
    except Exception:  # noqa: BLE001
        if strict:
            raise
        from core.config import logger
        logger.warning("Could not revoke a session family (%s)", reason, exc_info=True)
    finally:
        _forget(fid)
