"""Second factors: authenticator-app codes (TOTP, RFC 6238), single-use recovery codes, and the short-lived
server-side challenges sign-in uses (passkey challenges and "second step needed" tickets).

Who needs one: admins and managers (`required`). A password alone never gives them a session: with an authenticator
app the password step returns a ticket the code step exchanges; with neither an app nor a passkey it returns an
enrolment ticket that only sets one up. Factors live in `user_mfa` (one row per user), never on the user document,
so /auth/me and the admin user lists can't leak them. Recovery codes are kept as SHA-256 hashes (80 random bits
each, so a hash can't be reversed by guessing).

Changing factors (removing one, replacing or confirming the app, an admin's reset) happens in one transaction under
a per-user lock and ends the user's sessions (core.auth.end_sessions); tickets carry the user's session epoch and
the verified password's fingerprint, so they end too. Every session token (sign-in, step-up, renewal) is signed by
issue_token, under that same lock, bound to the epoch and password it was checked under. An app set-up is confirmed
only by the session or ticket that started it, within 10 minutes, with the epoch unchanged."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

import docstore
import governance
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.twofactor.totp import TOTP
from fastapi import HTTPException

from core.auth import end_sessions, password_version, sign_token
from core.auth import second_factor_required as required  # noqa: F401  (used by routes)
from core.config import JWT_SECRET, MFA_ENCRYPTION_KEY, logger
from core.db import db

ISSUER = "TradeAPP"
STEP = 30  # seconds per code
RECOVERY_CODES = 10
TICKET_TTL = 300  # the code step must follow the password within 5 minutes
ENROL_TTL = 900  # forced set-up: 15 minutes to install an app and scan
SETUP_TTL = 600  # a started authenticator-app set-up must be confirmed within 10 minutes, by whoever started it
COLLECTIONS = ("users", "user_mfa", "passkeys", "auth_challenges", "audit_events")
EXPIRED = "Your sign-in has expired. Enter your e-mail and password again."
LAST = "You need at least one passkey or an authenticator app. Add another before removing this one."
STALE_SETUP = "This set-up has expired or was started somewhere else. Start the authenticator app set-up again."


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


# ----------------------------------------------------------------------------- indexes (once per database)

_indexed_for = None
_ready_lock: dict = {}


async def _ready() -> None:
    """The challenges' time-to-live and the unique passkey id, created once per process and database (one request
    creates them while others arriving at the same moment wait), not on every request."""
    global _indexed_for
    if _indexed_for is db:
        return
    loop = asyncio.get_running_loop()
    if loop not in _ready_lock:
        _ready_lock.clear()
        _ready_lock[loop] = asyncio.Lock()
    async with _ready_lock[loop]:
        if _indexed_for is not db:
            await db.auth_challenges.create_index("expires_at", expireAfterSeconds=0)
            await db.passkeys.create_index("credential_id", unique=True)
            _indexed_for = db


# ----------------------------------------------------------------------------- challenges and tickets

async def new_challenge(kind: str, ttl: int, **data) -> str:
    """A random single-use token. Only its hash is stored, so a database read can't replay it. A user has at most
    one open challenge of each kind: a new one replaces the last."""
    await _ready()
    if data.get("user_id"):
        await db.auth_challenges.delete_many({"kind": kind, "user_id": data["user_id"]})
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


def epoch(user: dict) -> float:
    """Tickets record this when issued and are refused once it changes (sessions ended, factors reset)."""
    return user.get("sessions_valid_from") or 0


async def _end_all(user_id: str, *, challenges: bool = True) -> float:
    """Inside a transaction: every session of the user ends (and every open ticket, which records the epoch);
    `challenges` also deletes them. Returns the new epoch."""
    mark = end_sessions()
    await db.users.update_one({"id": user_id}, {"$set": mark})
    if challenges:
        await db.auth_challenges.delete_many({"user_id": user_id})
    return mark["sessions_valid_from"]


async def after(mark: float) -> None:
    """Wait for the clock to pass `mark`: a session issued in the same tick as end_sessions counts as ended."""
    while _now().timestamp() <= mark:
        await asyncio.sleep(0.002)


async def lock(user_id: str) -> None:
    """Inside a transaction: the per-user lock every factor change and session issue takes."""
    await docstore.lock(f"mfa:{user_id}")


async def issue_token(user_id: str, *, epoch_was: float, pwv: Optional[str], amr, auth_time: Optional[float] = None,
                      totp: bool = False, passkey_id: Optional[str] = None,
                      refused: str = EXPIRED) -> tuple[str, dict]:
    """The last step of every sign-in and renewal: (token, the user re-read). Under the per-user lock factor changes
    take, the account must still have the session epoch the sign-in was checked under (`epoch_was`), the password
    that was verified (`pwv`; None only for an older session that carried none: then the current one) and the
    factor just used, else 401. The token is bound to both (sv, pwv), so ending sessions or changing the password
    at any moment after the check ends it too, however the clocks fall."""
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        await lock(user_id)
        user = await db.users.find_one({"id": user_id}, {"_id": 0})
        current = password_version((user or {}).get("password_hash"))
        if not user or epoch(user) != epoch_was or (pwv is not None and pwv != current):
            raise HTTPException(401, refused)
        if totp and not (await get(user_id)).get("totp_secret"):
            raise HTTPException(401, refused)
        if passkey_id and not await db.passkeys.find_one({"id": passkey_id, "user_id": user_id}, {"_id": 0, "id": 1}):
            raise HTTPException(401, refused)
        token = sign_token(user_id, user["email"], user["role"], amr=amr, auth_time=auth_time,
                           pwv=current, epoch=epoch_was)
    return token, user


# ----------------------------------------------------------------------------- TOTP secrets at rest

KEY_VERSION = 1  # stored with each secret ("1:<token>"), so the key can be rotated later


def _key() -> Fernet:
    if MFA_ENCRYPTION_KEY:  # a Fernet key; standard base64 (+ and /) is accepted too
        return Fernet(MFA_ENCRYPTION_KEY.replace("+", "-").replace("/", "_"))
    # Local runs only (production refuses to start without MFA_ENCRYPTION_KEY).
    return Fernet(base64.urlsafe_b64encode(
        HKDF(hashes.SHA256(), 32, salt=None, info=b"tradeapp totp secret v1").derive(JWT_SECRET.encode())))


_KEYS = {KEY_VERSION: _key()}


def _seal(raw: bytes) -> str:
    return f"{KEY_VERSION}:{_KEYS[KEY_VERSION].encrypt(raw).decode()}"


def _open(sealed: str) -> Optional[bytes]:
    version, _, token = (sealed or "").partition(":")
    try:
        return _KEYS[int(version)].decrypt(token.encode())
    except (KeyError, ValueError, InvalidToken):
        logger.error("mfa: an authenticator secret can't be decrypted (was MFA_ENCRYPTION_KEY changed?)")
        return None


def _totp(key: bytes) -> TOTP:
    return TOTP(key, 6, hashes.SHA1(), STEP)  # SHA-1, 6 digits, 30 s: what every authenticator app implements


def _matching_step(key: Optional[bytes], code: str) -> Optional[int]:
    """The 30-second step the code belongs to (one step of clock drift either way), or None."""
    if not key or not (len(code) == 6 and code.isdigit()):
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


async def start_totp(user: dict, owner: str) -> dict:
    """A new secret, held as pending until a code from it is confirmed (an existing app keeps working until then).
    Only `owner` (the session or sign-in ticket that started it) can confirm it, within SETUP_TTL, and only while
    the user's session epoch is unchanged."""
    raw = secrets.token_bytes(20)
    await db.user_mfa.update_one({"user_id": user["id"]}, {"$set": {
        "user_id": user["id"], "pending_totp_secret": _seal(raw),
        "pending_totp": {"owner": owner, "at": _now().timestamp(), "epoch": epoch(user)}}}, upsert=True)
    return {"secret": base64.b32encode(raw).decode().rstrip("="),
            "otpauth_uri": _totp(raw).get_provisioning_uri(user["email"], ISSUER)}


def _own_setup(rec: dict, owner: str, current_epoch: float) -> str:
    """The pending secret, if `owner` started it, in time, and nothing ended the user's sessions since."""
    sealed, p = rec.get("pending_totp_secret"), rec.get("pending_totp") or {}
    if not sealed:
        raise HTTPException(400, "Start the authenticator app set-up first.")
    if p.get("owner") != owner or p.get("epoch") != current_epoch or _now().timestamp() - p.get("at", 0) > SETUP_TTL:
        raise HTTPException(409, STALE_SETUP)
    return sealed


async def confirm_totp(user: dict, code: str, owner: str) -> tuple[list[str], float]:
    """Switch to the pending secret once a code from it checks out, ending every session (the app replaced or set
    up). The set-up must be `owner`'s (_own_setup), checked again under the lock. Returns new recovery codes (shown
    once) and the new session epoch."""
    sealed = _own_setup(await get(user["id"]), owner, epoch(user))
    step = _matching_step(_open(sealed), _clean(code))
    if step is None:
        await governance.record("auth.mfa_code_failed", "Wrong code while setting up an authenticator app",
                                entity_type="users", entity_id=user["id"])
        raise HTTPException(400, "That code isn't right. Check the time on your phone is set automatically and try again.")
    codes = [base64.b32encode(secrets.token_bytes(10)).decode().lower() for _ in range(RECOVERY_CODES)]
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        await lock(user["id"])
        fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0, "sessions_valid_from": 1}) or {}
        if _own_setup(await get(user["id"]), owner, epoch(fresh)) != sealed:
            raise HTTPException(409, STALE_SETUP)
        done = await db.user_mfa.update_one({"user_id": user["id"], "pending_totp_secret": sealed}, {
            "$set": {"totp_secret": sealed, "totp_last_step": step, "totp_enrolled_at": _now().isoformat(),
                     "recovery_code_hashes": [_hash(c) for c in codes]},
            "$unset": {"pending_totp_secret": "", "pending_totp": ""}})
        if done.modified_count != 1:
            raise HTTPException(409, "The set-up changed in the meantime. Start again.")
        mark = await _end_all(user["id"], challenges=False)  # the enrolment ticket is still to be exchanged
        await governance.record("auth.totp_enrolled", "Authenticator app set up; every session ended",
                                entity_type="users", entity_id=user["id"])
    return ["-".join(c[i:i + 4] for i in range(0, 16, 4)) for c in codes], mark


async def check_code(user: dict, code: str) -> Optional[str]:
    """'totp' or 'recovery' when the code is good (and now used up), else None. Compare-and-set: the code counts
    only if the secret it was checked against is still the one stored (not replaced or removed meanwhile), and a
    TOTP step must be later than the last one accepted, in the same atomic update, so it can't be replayed."""
    rec, code = await get(user["id"]), _clean(code)
    sealed = rec.get("totp_secret")
    if not sealed:
        return None
    if len(code) == 6:
        step = _matching_step(_open(sealed), code)
        if step is None:
            return None
        used = await db.user_mfa.update_one(
            {"user_id": user["id"], "totp_secret": sealed, "totp_last_step": {"$lt": step}},
            {"$set": {"totp_last_step": step}})
        return "totp" if used.modified_count == 1 else None
    h = _hash(code)
    used = await db.user_mfa.update_one({"user_id": user["id"], "totp_secret": sealed, "recovery_code_hashes": h},
                                        {"$pull": {"recovery_code_hashes": h}})
    return "recovery" if used.modified_count == 1 else None


_NO_TOTP = {"$unset": {"totp_secret": "", "totp_last_step": "", "totp_enrolled_at": "", "recovery_code_hashes": "",
                       "pending_totp_secret": "", "pending_totp": ""}}


async def remove_factor(user: dict, passkey_id: Optional[str] = None) -> tuple[dict, float]:
    """Remove one passkey (`passkey_id`) or else the authenticator app, ending every session. Admins and managers
    keep at least one factor: the check and the removal are one transaction under a per-user lock, so two removals
    at the same time can't both see "another one is left". Returns what was removed and the new epoch."""
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        await lock(user["id"])
        has_totp, passkeys = await factors(user["id"])
        if passkey_id:
            removed = await db.passkeys.find_one({"id": passkey_id, "user_id": user["id"]}, {"_id": 0})
        else:
            removed = {"id": "totp", "name": "Authenticator app"} if has_totp else None
        if not removed:
            raise HTTPException(404, "Passkey not found" if passkey_id else "No authenticator app is set up.")
        if required(user) and passkeys + has_totp <= 1:
            raise HTTPException(409, LAST)
        if passkey_id:
            await db.passkeys.delete_one({"id": passkey_id, "user_id": user["id"]})
        else:
            await db.user_mfa.update_one({"user_id": user["id"]}, _NO_TOTP)
        mark = await _end_all(user["id"])
        await governance.record("auth.passkey_removed" if passkey_id else "auth.totp_removed",
                                f"{removed.get('name') or 'Passkey'} removed; every session ended",
                                entity_type="users", entity_id=user["id"], details={"factor_id": removed["id"]})
    return removed, mark


async def reset(user_id: str) -> int:
    """An admin's reset: every passkey and the app go, and every session, ticket and challenge ends, together."""
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        await lock(user_id)
        removed = (await db.passkeys.delete_many({"user_id": user_id})).deleted_count
        await db.user_mfa.update_one({"user_id": user_id}, _NO_TOTP)
        await _end_all(user_id)
    return removed


async def second_step(user: dict) -> dict:
    """What an admin or manager gets for a correct password: never a session."""
    has_totp, passkeys = await factors(user["id"])
    if has_totp:
        return {"mfa_required": True, "method": "totp",
                "ticket": await new_challenge("mfa_code", TICKET_TTL, user_id=user["id"], epoch=epoch(user),
                                              pwv=password_version(user.get("password_hash")))}
    if passkeys:
        raise HTTPException(403, "Sign in with your passkey. If you've lost it, ask a TradeAPP admin to reset your sign-in.")
    return {"mfa_required": True, "method": "enrol",
            "ticket": await new_challenge("mfa_enrol", ENROL_TTL, user_id=user["id"], epoch=epoch(user),
                                          pwv=password_version(user.get("password_hash")))}
