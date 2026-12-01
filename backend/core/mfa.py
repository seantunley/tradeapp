"""Second factors: authenticator-app codes (TOTP, RFC 6238), single-use recovery codes, and the short-lived
server-side challenges sign-in uses (passkey challenges and "second step needed" tickets).

Who needs one: admins and managers (`required`). A password alone never gives them a session: with an authenticator
app the password step returns a ticket the code step exchanges; with neither an app nor a passkey it returns an
enrolment ticket that only sets one up. Factors live in `user_mfa` (one row per user), never on the user document,
so /auth/me and the admin user lists can't leak them. Recovery codes are kept as SHA-256 hashes (80 random bits
each, so a hash can't be reversed by guessing)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

import governance
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.twofactor.totp import TOTP
from fastapi import HTTPException

from core.auth import is_manager
from core.config import JWT_SECRET, logger
from core.db import db

ISSUER = "TradeAPP"
STEP = 30  # seconds per code
RECOVERY_CODES = 10
TICKET_TTL = 300  # the code step must follow the password within 5 minutes
ENROL_TTL = 900  # forced set-up: 15 minutes to install an app and scan


def required(user: dict) -> bool:
    return user.get("role") == "admin" or is_manager(user)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


# ----------------------------------------------------------------------------- challenges and tickets

async def new_challenge(kind: str, ttl: int, **data) -> str:
    """A random single-use token. Only its hash is stored, so a database read can't replay it."""
    await db.auth_challenges.create_index("expires_at", expireAfterSeconds=0)
    token = secrets.token_urlsafe(32)
    await db.auth_challenges.insert_one({"id": _hash(token), "kind": kind,
                                         "expires_at": _now() + timedelta(seconds=ttl), **data})
    return token


def _live(token: str, kind: str) -> dict:
    return {"id": _hash(token or ""), "kind": kind, "expires_at": {"$gt": _now()}}


async def peek_challenge(token: str, kind: str) -> Optional[dict]:
    return await db.auth_challenges.find_one(_live(token, kind), {"_id": 0})


async def take_challenge(token: str, kind: str) -> Optional[dict]:
    """Used up as it is read (one atomic delete), so two requests can't both use it."""
    return await db.auth_challenges.find_one_and_delete(_live(token, kind), {"_id": 0})


# ----------------------------------------------------------------------------- TOTP

# ponytail: the key is derived from JWT_SECRET, so rotating JWT_SECRET makes every enrolled authenticator app fail
# (an admin then resets them). Phase 4 (field encryption) should move this to its own key with rotation.
_FERNET = Fernet(base64.urlsafe_b64encode(
    HKDF(hashes.SHA256(), 32, salt=None, info=b"tradeapp totp secret v1").derive(JWT_SECRET.encode())))


def _totp(key: bytes) -> TOTP:
    return TOTP(key, 6, hashes.SHA1(), STEP)  # SHA-1, 6 digits, 30 s: what every authenticator app implements


def _matching_step(key: bytes, code: str) -> Optional[int]:
    """The 30-second step the code belongs to (one step of clock drift either way), or None."""
    if not (len(code) == 6 and code.isdigit()):
        return None
    t, step = _totp(key), int(time.time()) // STEP
    for s in (step - 1, step, step + 1):
        if hmac.compare_digest(t.generate(s * STEP), code.encode()):
            return s
    return None


def _clean(code: str) -> str:
    return "".join(ch for ch in (code or "").lower() if ch.isalnum())


async def get(user_id: str) -> dict:
    return await db.user_mfa.find_one({"user_id": user_id}, {"_id": 0}) or {}


async def factors(user_id: str) -> tuple[bool, int]:
    """(authenticator app set up, number of passkeys)."""
    return bool((await get(user_id)).get("totp_secret")), await db.passkeys.count_documents({"user_id": user_id})


async def start_totp(user: dict) -> dict:
    """A new secret, held as pending until a code from it is confirmed (an existing app keeps working until then)."""
    raw = secrets.token_bytes(20)
    await db.user_mfa.update_one({"user_id": user["id"]}, {"$set": {
        "user_id": user["id"], "pending_totp_secret": _FERNET.encrypt(raw).decode()}}, upsert=True)
    return {"secret": base64.b32encode(raw).decode().rstrip("="),
            "otpauth_uri": _totp(raw).get_provisioning_uri(user["email"], ISSUER)}


async def confirm_totp(user: dict, code: str) -> list[str]:
    """Switch to the pending secret once a code from it checks out; returns new recovery codes (shown once)."""
    sealed = (await get(user["id"])).get("pending_totp_secret")
    if not sealed:
        raise HTTPException(400, "Start the authenticator app set-up first.")
    step = _matching_step(_FERNET.decrypt(sealed.encode()), _clean(code))
    if step is None:
        await governance.record("auth.mfa_code_failed", "Wrong code while setting up an authenticator app",
                                entity_type="users", entity_id=user["id"])
        raise HTTPException(400, "That code isn't right. Check the time on your phone is set automatically and try again.")
    codes = [base64.b32encode(secrets.token_bytes(10)).decode().lower() for _ in range(RECOVERY_CODES)]
    done = await db.user_mfa.update_one({"user_id": user["id"], "pending_totp_secret": sealed}, {
        "$set": {"totp_secret": sealed, "totp_last_step": step, "totp_enrolled_at": _now().isoformat(),
                 "recovery_code_hashes": [_hash(c) for c in codes]},
        "$unset": {"pending_totp_secret": ""}})
    if done.modified_count != 1:
        raise HTTPException(409, "The set-up changed in the meantime. Start again.")
    await governance.record("auth.totp_enrolled", "Authenticator app set up", entity_type="users", entity_id=user["id"])
    return ["-".join(c[i:i + 4] for i in range(0, 16, 4)) for c in codes]


async def check_code(user: dict, code: str) -> Optional[str]:
    """'totp' or 'recovery' when the code is good (and now used up), else None. A TOTP code can't be replayed:
    its step must be later than the last one accepted, set in the same atomic update."""
    rec, code = await get(user["id"]), _clean(code)
    if not rec.get("totp_secret"):
        return None
    if len(code) == 6:
        try:
            key = _FERNET.decrypt(rec["totp_secret"].encode())
        except InvalidToken:
            logger.error("mfa: an authenticator secret can't be decrypted (was JWT_SECRET changed?)")
            return None
        step = _matching_step(key, code)
        if step is None:
            return None
        used = await db.user_mfa.update_one({"user_id": user["id"], "totp_last_step": {"$lt": step}},
                                            {"$set": {"totp_last_step": step}})
        return "totp" if used.modified_count == 1 else None
    h = _hash(code)
    used = await db.user_mfa.update_one({"user_id": user["id"], "recovery_code_hashes": h},
                                        {"$pull": {"recovery_code_hashes": h}})
    return "recovery" if used.modified_count == 1 else None


async def remove_totp(user_id: str) -> None:
    await db.user_mfa.update_one({"user_id": user_id}, {"$unset": {
        "totp_secret": "", "totp_last_step": "", "totp_enrolled_at": "", "recovery_code_hashes": "", "pending_totp_secret": ""}})


async def refuse_if_last(user: dict, *, removing: str) -> None:
    """Admins and managers must keep a second factor: the last passkey or the app can't be removed."""
    has_totp, passkeys = await factors(user["id"])
    left = (passkeys - (removing == "passkey")) + (has_totp and removing != "totp")
    if required(user) and left < 1:
        raise HTTPException(409, "You need at least one passkey or an authenticator app. Add another before removing this one.")


async def second_step(user: dict) -> dict:
    """What an admin or manager gets for a correct password: never a session."""
    has_totp, passkeys = await factors(user["id"])
    if has_totp:
        return {"mfa_required": True, "method": "totp",
                "ticket": await new_challenge("mfa_code", TICKET_TTL, user_id=user["id"])}
    if passkeys:
        raise HTTPException(403, "Sign in with your passkey. If you've lost it, ask a TradeAPP admin to reset your sign-in.")
    return {"mfa_required": True, "method": "enrol",
            "ticket": await new_challenge("mfa_enrol", ENROL_TTL, user_id=user["id"])}
