"""Renewable session families (#714; the review of PR #717).

A session token lasts the idle window (30 minutes for admin, manager and group manager, an hour for a dealer) and is renewed
while the person works (POST /auth/renew). A renewal must not be a way to keep any old token alive for ever, so every
sign-in starts a FAMILY, a row here, and the tokens of that sign-in belong to it (`fid`):

- A renewal is checked against the family: it must exist, not be revoked, and the presented token must be the family's
  current one (or the one before it, for a short grace: a second tab, a request in flight). Any older token is a replay of a
  token that was already renewed past: the whole family is revoked, which signs that sign-in out everywhere.
- A sign-out revokes the family, so a copied token can no longer renew after it (it lasts out its own idle window and no
  longer; before this a sign-out revoked nothing and a copied token lived to its fixed end).
- The account-wide checks stay where they were (the session generation, the password, the second factor, suspension): a
  renewal goes through the same `mfa.issue_token`, and the token keeps its methods and its original step-up time.
- There is no absolute limit while someone is active (the owner's decision); idle ends it, because nothing renews.

A token issued before this has no `fid`: its first renewal starts a family (it was already valid; it is no more valid than
it was, and from then on it is checked like the rest).
"""
from __future__ import annotations

import secrets
import time
from typing import Optional

from fastapi import HTTPException

from core.db import db

GRACE_S = 120          # the token before the current one may still renew this long after a rotation
MIN_GAP_S = 2          # a family renews at most this often: faster is a loop or a script (429)
KEEP_S = 86_400        # a family's row is removed a day after its idle deadline


def new_id() -> str:
    return secrets.token_urlsafe(12)


async def begin(fid: str, user_id: str, sid: str, ttl: int) -> None:
    """Inside the sign-in's transaction: the family, with its first token."""
    now = time.time()
    await db.session_families.delete_many({"user_id": user_id, "deadline": {"$lt": now - KEEP_S}})  # this person's old ones
    await db.session_families.insert_one({"id": fid, "user_id": user_id, "created_at": now, "last_renewed_at": now,
                                          "deadline": now + ttl, "current_sid": sid, "prev_sid": None, "rotated_at": None,
                                          "revoked_at": None, "revoked_reason": None})


def _may_renew(row: dict, from_sid: Optional[str], now: float) -> bool:
    if not row or row.get("revoked_at") or not from_sid:
        return False
    if from_sid == row.get("current_sid"):
        return True
    return from_sid == row.get("prev_sid") and now - float(row.get("rotated_at") or 0) <= GRACE_S


async def guard(fid: str, user_id: str, from_sid: Optional[str], refused: str) -> None:
    """Before a renewal, outside any transaction: a token that is neither the family's current one nor its recent
    predecessor is a replay, and revokes the family (it must commit even though the request is then refused). A missing
    or already revoked family is simply refused."""
    row = await db.session_families.find_one({"id": fid, "user_id": user_id}, {"_id": 0})
    if not row or row.get("revoked_at"):
        raise HTTPException(401, refused)
    if not _may_renew(row, from_sid, time.time()):
        await revoke(fid, "replay")
        raise HTTPException(401, refused)


async def rotate(fid: str, user_id: str, from_sid: Optional[str], new_sid: str, ttl: int, refused: str, *,
                 throttle: bool = False) -> None:
    """Inside the token's transaction, under the family's row lock: the presented token is checked again (a second tab may
    have rotated since the guard), and the new one becomes the current, the presented one the grace predecessor."""
    rows = await db.session_families.find_locked({"id": fid, "user_id": user_id})
    row = rows[0] if rows else None
    now = time.time()
    if not _may_renew(row, from_sid, now):
        raise HTTPException(401, refused)
    if throttle and now - float(row.get("last_renewed_at") or 0) < MIN_GAP_S:
        raise HTTPException(429, "Renewing too often. Try again in a moment.")
    await db.session_families.update_one({"id": fid}, {"$set": {
        "prev_sid": row.get("current_sid"), "current_sid": new_sid, "rotated_at": now, "last_renewed_at": now,
        "deadline": now + ttl}})


async def revoke(fid: Optional[str], reason: str) -> None:
    """Ends the family: nothing of it renews again. Never raises (a sign-out must always succeed)."""
    if not fid:
        return
    try:
        await db.session_families.update_one({"id": fid},
                                             {"$set": {"revoked_at": time.time(), "revoked_reason": reason}})
    except Exception:  # noqa: BLE001  silent-ok: the token still ends at its own idle deadline
        from core.config import logger
        logger.warning("Could not revoke a session family (%s)", reason, exc_info=True)
