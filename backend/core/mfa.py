"""Second factors: authenticator-app codes (TOTP, RFC 6238), single-use recovery codes, and the short-lived
server-side challenges sign-in uses (passkey challenges and "second step needed" tickets).

Who needs one: admins and managers (`required`). A password alone never gives them a session: with an authenticator
app the password step returns a ticket the code step exchanges; with neither an app nor a passkey it returns an
enrolment ticket that only sets one up. Factors live in `user_mfa` (one row per user), never on the user document,
so /auth/me and the admin user lists can't leak them. Recovery codes are kept as SHA-256 hashes (80 random bits
each, so a hash can't be reversed by guessing).

Changing factors (adding a passkey, removing one, replacing or confirming the app, an admin's reset) happens in one
transaction holding the user's row locked (hold), with the audit entry written in it; under that lock the session
(or ticket) asking must still be the one checked: same session generation and password, the account still usable,
a second factor in it if the role needs one now. Every revocation writes that row, so it either lands first and the
change is refused, or waits and then ends the change's sessions too. Removing or replacing a factor ends the user's
sessions (core.auth.end_sessions); tickets carry the session generation and the verified password's fingerprint, so
they end too. Every session token (sign-in, step-up, renewal) is signed by issue_token under the same row lock,
bound to the generation and password it was checked under. A set-up is confirmed only by the session (its random
sid) or ticket that started it, within 10 minutes, with the generation unchanged."""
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
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.twofactor.totp import TOTP
from fastapi import HTTPException

from core.auth import (SECOND_FACTORS, STEP_UP, STEP_UP_SECONDS, WITHOUT_PHOTOS, _epoch, account_refusal, end_sessions, home_dealership,
                       password_version, role_requires_mfa, sign_token)
from core.auth import second_factor_required as required  # noqa: F401  (used by routes)
from core.config import ADMIN_SESSION_SECONDS, JWT_SECRET, MFA_ENCRYPTION_KEY, PHONE_SESSION_SECONDS, SESSION_IDLE_SECONDS, logger
from core import jwt_keys, session_family
from core.keyrings import FactorKeys, Unreadable, write_v2
from core.db import db

ISSUER = "TradeApp"
STEP = 30  # seconds per code
RECOVERY_CODES = 10
TICKET_TTL = 300  # the code step must follow the password within 5 minutes
ENROL_TTL = 900  # forced set-up: 15 minutes to install an app and scan
SETUP_TTL = 600  # a started authenticator-app set-up must be confirmed within 10 minutes, by whoever started it
COLLECTIONS = ("users", "user_mfa", "passkeys", "auth_challenges", "audit_events", "session_families")
EXPIRED = "Your sign-in has expired. Enter your e-mail and password again."
LAST = "You need at least one passkey or an authenticator app. Add another before removing this one."
STALE_SETUP = "This set-up has expired or was started somewhere else. Start the authenticator app set-up again."
SIGNED_OUT = "You were signed out. Please sign in again."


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

async def new_challenge(kind: str, ttl: int, *, join_transaction: bool = False, **data) -> str:
    """A random single-use token. Only its hash is stored, so a database read can't replay it. A user has at most
    one open challenge of each kind: a new one replaces the last."""
    await _ready()
    if data.get("user_id"):
        await db.auth_challenges.delete_many({"kind": kind, "user_id": data["user_id"]})
    token = secrets.token_urlsafe(32)
    await db.auth_challenges.insert_one({"id": _hash(token), "kind": kind,
                                         "expires_at": _now() + timedelta(seconds=ttl), **data},
                                        join_transaction=join_transaction)
    return token


def _live(token: str, kind: str) -> dict:
    return {"id": _hash(token or ""), "kind": kind, "expires_at": {"$gt": _now()}}


async def peek_challenge(token: str, kind: str) -> Optional[dict]:
    return await db.auth_challenges.find_one(_live(token, kind), {"_id": 0})


async def take_challenge(token: str, kind: str) -> Optional[dict]:
    """Used up as it is read (one atomic delete), so two requests can't both use it."""
    return await db.auth_challenges.find_one_and_delete(_live(token, kind), {"_id": 0})


def epoch(user: dict) -> int:
    """The session generation. Tickets record it when issued and are refused once it changes."""
    return _epoch(user)


def _still(user: Optional[dict], dealership: Optional[dict], claims: dict, refused: str) -> dict:
    """`user` (and its home `dealership`), read under their row locks, if the session or ticket `claims` describe is
    still the one checked, else an error:
      * the account may act now (core.auth.account_refusal: not deleted, archived, suspended, in a suspended
        dealership, security-locked or on a security hold), with that rule's own status and message;
      * the same session generation (sv) and password (pwv; None: a token that carried none), else 401 `refused`;
      * when `amr` is given, a second factor in it if the user's role needs one now (promoted since), else 401;
      * a session token (exp, auth_time present): not expired (401), and its password or factor checked within
        STEP_UP_SECONDS (428: confirm it's you), so a step-up that lapsed while the request waited doesn't count."""
    if not user:
        raise HTTPException(401, refused)
    problem = account_refusal(user, dealership)
    if problem:
        raise problem
    if (claims.get("sv") != epoch(user)
            or (claims.get("pwv") is not None and claims["pwv"] != password_version(user.get("password_hash")))
            or ("amr" in claims and required(user) and not SECOND_FACTORS & set(claims["amr"] or ()))):
        raise HTTPException(401, refused)
    now = time.time()
    if "exp" in claims and float(claims["exp"]) <= now:
        raise HTTPException(401, EXPIRED)
    if "auth_time" in claims and now - float(claims["auth_time"] or 0) > STEP_UP_SECONDS:
        raise HTTPException(428, STEP_UP)
    return user


async def hold(user_id: str, claims: dict, refused: str = SIGNED_OUT, *, seen: Optional[dict] = None,
               omit_pictures: bool = False) -> dict:
    """Inside a transaction: the user's row and their home dealership's, locked (SELECT ... FOR UPDATE) until it
    commits, and checked (_still). A sign-out, reset, suspension (of the account or the dealership), security lock
    or promotion writes one of those rows, so it either committed before and is seen here, or waits until this
    change has committed. The dealership is locked first, the order a dealership suspension takes them in."""
    # A previous read only chooses which dealership to lock. Never trust it for authorisation.
    if seen is None:
        seen = await db.users.find_one({"id": user_id}, {"_id": 0, "role": 1, "dealership_id": 1}) or {}
    dealership = await home_dealership(seen, locked=True)
    # Preserve the lock and every authorisation field. Only the pictures are unnecessary for compact sign-in.
    user = (await db.users.find_locked({"id": user_id}, WITHOUT_PHOTOS if omit_pictures else None) or [None])[0]
    if user and (user.get("role"), user.get("dealership_id")) != (seen.get("role"), seen.get("dealership_id")):
        raise HTTPException(409, "Your account changed while this was being saved. Try again.")
    if claims.get("fid"):
        # The sign-in's family, under ITS row lock too: a sign-out or a replay either committed before and is seen here, or
        # waits until this change has committed (a factor, password or passkey change must not complete for a revoked sign-in).
        family = (await db.session_families.find_locked({"id": claims["fid"], "user_id": user_id}) or [None])[0]
        if not session_family.is_live(family):
            raise HTTPException(401, refused)
    return _still(user, dealership, claims, refused)


async def _end_all(user_id: str, *, challenges: bool = True) -> int:
    """Inside a transaction: every session of the user ends (and every open ticket, which records the generation);
    `challenges` also deletes them. Returns the new generation."""
    after_end = await db.users.find_one_and_update({"id": user_id}, end_sessions(), return_document=True)
    if challenges:
        await db.auth_challenges.delete_many({"user_id": user_id})
    return epoch(after_end)


async def after(mark: float) -> None:
    """Wait (a second at most) for the clock to pass `mark`: a token issued in the same tick as end_sessions counts
    as ended (sessions_valid_from). After that the token is signed anyway and that cut-off refuses it."""
    for _ in range(500):
        if _now().timestamp() > mark:
            return
        await asyncio.sleep(0.002)


async def issue_token(user_id: str, *, epoch_was: int, pwv: Optional[str], amr, auth_time: Optional[float] = None,
                      totp: bool = False, passkey_id: Optional[str] = None,
                      refused: str = EXPIRED, fid: Optional[str] = None, from_sid: Optional[str] = None,
                      renewal: bool = False, password_read: Optional[dict] = None,
                      compact_dealer: bool = False, on_begin=None) -> tuple[str, dict]:
    """The last step of every sign-in and renewal: (token, the user re-read). Under the user's row lock (hold), the
    account must still have the session generation the sign-in was checked under (`epoch_was`), the password that
    was verified (`pwv`; None only for an older session that carried none: then the current one), a second factor
    in `amr` if its role needs one, and the factor just used, else 401. The token is bound to both (sv, pwv), so
    ending sessions or changing the password at any moment after the check ends it too, however the clocks fall.
    Every token belongs to a session family (core.session_family): a sign-in starts one (`fid` None); a renewal or a
    step-up continues the one it came from (`fid`, and `from_sid`, the token it came from), which must still be live and
    whose token must be its current one or, for a short grace, its predecessor (then the current token is signed again);
    `renewal` (the quiet renewal, not a step-up): a family rotates only so often, and the predecessor within the grace is
    answered with the current token again (a step-up needs the current one)."""
    # Past the last sign-out's tick first (its time cut-off); that time only moves with the generation checked below.
    # Password login already read these fields. A concurrent sign-out increments the
    # epoch and hold() rejects it under lock. Other flows still read the cut-off here.
    clock = password_read
    if clock is None:
        # One read supplies the clock and chooses the dealership row to lock. hold() still checks both
        # locked rows and rejects a change of role or dealership between the two reads.
        clock = await db.users.find_one({"id": user_id}, {"_id": 0, "sessions_valid_from": 1,
                                                         "role": 1, "dealership_id": 1}) or {}
    await after(clock.get("sessions_valid_from") or 0)
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        user = await hold(user_id, {"sv": epoch_was, "pwv": pwv, "amr": amr}, refused, seen=clock,
                          omit_pictures=renewal or (compact_dealer and clock.get("role") == "dealer"))
        if totp and not (await get(user_id)).get("totp_secret"):
            raise HTTPException(401, refused)
        if passkey_id and not await db.passkeys.find_one({"id": passkey_id, "user_id": user_id}, {"_id": 0, "id": 1}):
            raise HTTPException(401, refused)
        ttl = session_seconds(user)  # the idle window: shorter for admins (SEC-05, test switch too), longer on a phone
        family = fid or session_family.new_id()
        same = {"mode": "rotate"}
        if fid:  # a renewal: the family decides under its lock whether this is a rotation or the same token again
            same = await session_family.decide(fid, user_id, from_sid, refused, renewal=renewal)
        reissue = same["mode"] == "reissue"
        # Grace is only for a quiet rotation with identical authentication assurance. Never
        # transfer a more recent step-up or stronger methods to a previously issued token.
        if reissue and (set(same["amr"]) != set(amr or ()) or same["auth_time"] != auth_time):
            raise HTTPException(409, "Your session was confirmed in another request. Please reload.")
        # The current token signed again is built from the family's OWN record of how it signed in, never from the older
        # token that asked: an older step-up cannot overwrite a newer one.
        token = sign_token(user_id, user["email"], user["role"], amr=same["amr"] if reissue else amr,
                           auth_time=same["auth_time"] if reissue else auth_time,
                           pwv=password_version(user.get("password_hash")), epoch=epoch_was,
                           ttl=same["ttl"] if reissue else ttl, fid=family, sid=same.get("sid"))
        claims = jwt_keys.decode(token)
        if not fid:
            await session_family.begin(family, user_id, claims["sid"], ttl, claims["amr"], claims["auth_time"],
                                       generation=claims["sv"])
            if on_begin is not None:
                # A login and its named audit event share the same commit.
                await on_begin(user)
        elif not reissue:
            await session_family.rotate(fid, same["current_sid"], claims["sid"], ttl, claims["amr"], claims["auth_time"],
                                        renewal=renewal, generation=claims["sv"])
    return token, user


def session_seconds(user: dict) -> int:
    """How long a session token lasts, which is how long its owner may sit idle: the app renews it while they work
    (routes/auth.py POST /auth/renew). Admin, manager and group-manager (the roles that need a second factor): shorter.
    On a phone dealers and their managers have longer (#1553); admins, helpdesk staff and regional managers, who can
    reach many dealerships, do not. Read from each request, so a renewal from a computer is back to its limit."""
    if user.get("role") == "dealer" and session_family.on_phone():
        return PHONE_SESSION_SECONDS
    return ADMIN_SESSION_SECONDS if role_requires_mfa(user) else SESSION_IDLE_SECONDS


# ----------------------------------------------------------------------------- TOTP secrets at rest

_KEYS = FactorKeys(MFA_ENCRYPTION_KEY, JWT_SECRET)


def _seal(raw: bytes) -> str:
    return _KEYS.seal(raw)


def _open(sealed: str) -> bytes:
    try:
        return _KEYS.read(sealed)[0]
    except Unreadable:
        logger.error("mfa: stored authenticator secret failed verification")
        raise HTTPException(503, "Authenticator verification is temporarily unavailable.") from None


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
    the user's session generation is unchanged."""
    raw = secrets.token_bytes(20)
    query = {"user_id": user["id"]}
    # Order even two first-time setups before a row exists. A compatibility writer preserves a previous v2
    # enrolment or pending setup. Holding the row also orders this choice with a maintenance rewrap.
    await docstore.prepare(db, ("user_mfa", "audit_events"))
    async with docstore.transaction(db, lock="totp-setup:" + user["id"]):
        existing = [] if write_v2() else await db.user_mfa.find_locked(
            query, {"_id": 0, "totp_secret": 1, "pending_totp_secret": 1})
        prior = existing[0] if existing else {}
        await db.user_mfa.update_one(query, {"$set": {
            "user_id": user["id"],
            "pending_totp_secret": _KEYS.seal(raw, prior.get("totp_secret"), prior.get("pending_totp_secret")),
            "pending_totp": {"owner": owner, "at": _now().timestamp(), "epoch": epoch(user)}}}, upsert=True)
    uri = _totp(raw).get_provisioning_uri(user["email"], ISSUER)
    return {"secret": base64.b32encode(raw).decode().rstrip("="), "otpauth_uri": uri, "qr_svg": _qr_svg(uri)}


def _qr_svg(uri: str) -> str:
    """The set-up link as a QR code (a scalable SVG) for the authenticator app to scan. Built here, so no QR code
    leaves the server through anyone else's service; it carries the same secret the screen already shows."""
    import io

    import segno
    out = io.BytesIO()
    segno.make(uri, error="m").save(out, kind="svg", border=2, xmldecl=False, svgns=True, omitsize=True,
                                    svgclass=None, lineclass=None, dark="#000", light="#fff")  # no class: not a DOM prop
    return out.getvalue().decode()


def _own_setup(rec: dict, owner: str, current_epoch: int) -> str:
    """The pending secret, if `owner` started it, in time, and nothing ended the user's sessions since."""
    sealed, p = rec.get("pending_totp_secret"), rec.get("pending_totp") or {}
    if not sealed:
        raise HTTPException(400, "Start the authenticator app set-up first.")
    if p.get("owner") != owner or p.get("epoch") != current_epoch or _now().timestamp() - p.get("at", 0) > SETUP_TTL:
        raise HTTPException(409, STALE_SETUP)
    return sealed


async def confirm_totp(user: dict, code: str, owner: str, claims: dict) -> tuple[list[str], int]:
    """Switch to the pending secret once a code from it checks out, ending every session (the app replaced or set
    up). The set-up must be `owner`'s (_own_setup) and the session or ticket (`claims`) still the one checked, both
    again under the user's row lock. Returns new recovery codes (shown once) and the new session generation."""
    sealed = _own_setup(await get(user["id"]), owner, epoch(user))
    raw = _open(sealed)
    step = _matching_step(raw, _clean(code))
    if step is None:
        await governance.record("auth.mfa_code_failed", "Wrong code while setting up an authenticator app",
                                entity_type="users", entity_id=user["id"])
        raise HTTPException(400, "That code isn't right. Check the time on your phone is set automatically and try again.")
    codes = [base64.b32encode(secrets.token_bytes(10)).decode().lower() for _ in range(RECOVERY_CODES)]
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        fresh = await hold(user["id"], claims)
        current = await get(user["id"])
        if _own_setup(current, owner, epoch(fresh)) != sealed:
            raise HTTPException(409, STALE_SETUP)
        prior = current.get("totp_secret")
        done = await db.user_mfa.update_one({"user_id": user["id"], "pending_totp_secret": sealed, "totp_secret": prior}, {
            "$set": {"totp_secret": _KEYS.seal(raw, prior, sealed), "totp_last_step": step, "totp_enrolled_at": _now().isoformat(),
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


async def remove_factor(user: dict, claims: dict, passkey_id: Optional[str] = None) -> tuple[dict, int]:
    """Remove one passkey (`passkey_id`) or else the authenticator app, ending every session. Admins and managers
    (as they are now, under the lock) keep at least one factor: the check and the removal are one transaction
    holding the user's row, so two removals at the same time can't both see "another one is left", and the session
    asking (`claims`) must still be live (hold). Returns what was removed and the new session generation."""
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        user = await hold(user["id"], claims)
        has_totp, passkeys = await factors(user["id"])
        if passkey_id:
            removed = await db.passkeys.find_one({"id": passkey_id, "user_id": user["id"]}, {"_id": 0})
        else:
            removed = {"id": "totp", "name": "Authenticator app"} if has_totp else None
        if not removed:
            raise HTTPException(404, "Passkey not found" if passkey_id else "No authenticator app is set up.")
        if role_requires_mfa(user) and passkeys + has_totp <= 1:  # the role keeps its factor, switch or not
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


async def reset(user_id: str, admin_id: str, claims: dict) -> int:
    """An admin's reset: every passkey and the app go, and every session, ticket and challenge ends, together with
    the audit entry. Both rows are locked in one statement (a fixed order: no deadlock between two admins), and the
    admin's session (`claims`) must still be live and an admin's under that lock. Never for another admin's account:
    that takes two security operators (routes/security_ops.py, reset-factors)."""
    await docstore.prepare(db, COLLECTIONS)
    async with docstore.transaction(db):
        rows = {u["id"]: u for u in await db.users.find_locked({"id": {"$in": [admin_id, user_id]}})}
        if _still(rows.get(admin_id), None, claims, SIGNED_OUT).get("role") != "admin":  # admins have no dealership
            raise HTTPException(403, "Admin access required")
        target = rows.get(user_id)
        if not target:
            raise HTTPException(404, "User not found")
        if target.get("role") == "admin":
            raise HTTPException(409, "That is an admin account, so it takes two security operators. Use Reset two-factor in "
                                     "Accounts, under Admins and platform users.")
        return await clear_factors(target)


async def clear_factors(target: dict) -> int:
    """Inside a transaction that holds the person's row: every passkey and the app go, everything they are signed in
    to ends, and it is recorded. Returns how many passkeys went."""
    user_id = target["id"]
    removed = (await db.passkeys.delete_many({"user_id": user_id})).deleted_count
    await db.user_mfa.update_one({"user_id": user_id}, _NO_TOTP)
    await _end_all(user_id)
    await governance.record("auth.mfa_reset", f"Sign-in factors reset for {target['email']}; every session ended",
                            entity_type="users", entity_id=user_id, dealership_id=target.get("dealership_id"),
                            details={"passkeys_removed": removed})
    return removed


async def second_step(user: dict) -> dict:
    """What an admin or manager gets for a correct password: never a session."""
    has_totp, passkeys = await factors(user["id"])
    if has_totp:
        return {"mfa_required": True, "method": "totp",
                "ticket": await new_challenge("mfa_code", TICKET_TTL, user_id=user["id"], epoch=epoch(user),
                                              pwv=password_version(user.get("password_hash")))}
    if passkeys:
        raise HTTPException(403, "Sign in with your passkey. If you've lost it, ask a TradeApp admin to reset your sign-in.")
    return {"mfa_required": True, "method": "enrol",
            "ticket": await new_challenge("mfa_enrol", ENROL_TTL, user_id=user["id"], epoch=epoch(user),
                                          pwv=password_version(user.get("password_hash")))}
