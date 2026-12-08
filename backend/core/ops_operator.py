"""Who may change the operations console's alerting (threshold changes, retiring servers): the security operator
policy of PR #85 (routes/security_operators.py), so there is one operator model. An admin granted
`security_operator` by another admin, signed in with a passkey or an authenticator code (#80) within the last 10
minutes; no password fallback. Until #80 is merged no session carries those claims, so these actions are
unavailable (403, step_up: mfa) rather than weakly protected.

operator() checks at the start of the request; confirm() checks again inside the action's transaction, on the
actor's locked row: still an admin and operator, not locked, held, deleted, archived or suspended, this session
current (strict: integer session generation and password version), not expired, and the strong sign-in still within
10 minutes. On the combined stack these become #85's shared helpers."""
from __future__ import annotations

import hashlib
import time
from datetime import datetime, timezone
from typing import Optional

from fastapi import Depends, Header, HTTPException

from core.auth import require_admin, test_session_ok
from core import jwt_keys

STRONG_AUTH_SECONDS = 600
STEP_UP = {"step_up": "mfa", "message": "Sign in with your passkey or authenticator code (within 10 minutes) "
                                        "to change alerting."}


def claims_of(authorization: Optional[str]) -> dict:
    try:
        return jwt_keys.decode((authorization or "").removeprefix("Bearer "))
    except Exception:  # silent-ok: a token that won't decode means not signed in (no claims): the caller is treated as anonymous
        return {}


def strong(claims: dict) -> bool:
    """A passkey ("hwk") or authenticator code ("otp") sign-in within 10 minutes (#80's claims; as #85)."""
    fresh = time.time() - float(claims.get("auth_time") or 0) <= STRONG_AUTH_SECONDS
    return fresh and (test_session_ok(claims) or bool({"otp", "hwk"} & set(claims.get("amr") or [])))


def usable(user: Optional[dict]) -> bool:
    """An admin and operator account that can act right now (as #85's security_operators._usable)."""
    return bool(user and user.get("role") == "admin" and user.get("security_operator")
                and not (user.get("security_locked_at") or user.get("deleted_at") or user.get("archived_at"))
                and user.get("active") is not False
                and (user.get("security_hold_until") or "") <= datetime.now(timezone.utc).isoformat())


def password_version(password_hash: Optional[str]) -> str:
    """As core.auth.password_version on the security stack (#74): a short fingerprint of the password."""
    return hashlib.sha256((password_hash or "").encode()).hexdigest()[:16]


def session_current(user: dict, claims: dict) -> bool:
    """Strict, as #85's _session_current: not ended since it began, an integer session generation (sv, #83) equal to
    the user's now, and a password version (pwv, #74) equal to the current password. A token without them is
    refused, never accepted as current."""
    ended = user.get("sessions_valid_from") or 0
    return (type(claims.get("sv")) is int and claims["sv"] == int(user.get("session_gen") or 0)
            and isinstance(claims.get("pwv"), str) and claims["pwv"] == password_version(user.get("password_hash"))
            and not (ended and float(claims.get("iat") or 0) <= ended))


async def operator(current: dict = Depends(require_admin), authorization: Optional[str] = Header(None)) -> dict:
    if not current.get("security_operator"):
        raise HTTPException(403, "This needs a security operator (granted by another admin).")
    claims = claims_of(authorization)
    if not strong(claims):
        raise HTTPException(403, STEP_UP)
    return {**current, "_claims": claims}


async def confirm(db, current: dict) -> dict:
    """Inside the action's transaction: the actor's row, locked until it commits, checked again."""
    me = (await db.users.find_locked({"id": current.get("id")}) or [None])[0]
    if not usable(me):
        raise HTTPException(403, "Your operator access has changed. Reload and try again.")
    claims = current["_claims"]
    if not session_current(me, claims):
        raise HTTPException(401, "You were signed out. Please sign in again.")
    if float(claims.get("exp") or 0) <= time.time():
        raise HTTPException(401, "Your sign-in has expired. Please sign in again.")
    if not strong(claims):
        raise HTTPException(403, STEP_UP)
    return me
