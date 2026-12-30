"""Authentication and account routes.

Extracted from `backend/server.py` on 2026-08-09 as the fifth (and
final) proof-of-concept in the Phase 2 route-splitting effort.

Owns 7 routes:
    * POST  /auth/register             (403 — public registration disabled)
    * POST  /auth/login
    * POST  /auth/forgot-password      (email magic link)
    * POST  /auth/reset-password
    * GET   /auth/me
    * PATCH /auth/me                   (an admin's own name and mobile; 403 for everyone else)

`LoginRequest`, `ForgotPasswordRequest`, `ResetPasswordRequest`, and
`SelfProfileUpdate` Pydantic models are all defined here (moved from
`server.py`).

Because a broken auth module locks EVERY user out, every change here
should be smoke-tested with a live /auth/login round-trip and the
forgot-password rate-limit path before shipping.
"""

from __future__ import annotations
import asyncio

import os
import re
import secrets as _pw_secrets
from contextlib import AsyncExitStack, asynccontextmanager, contextmanager
from time import perf_counter
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt as pyjwt
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field

# Late-import from `server` — safe because by the time this module is
# imported (at the bottom of `server.py`), the parent module has fully
# defined every name we pull in below.
import docstore
from core import business_events
from core import login_guard, mfa, session_family, turnstile
from core.auth import (account_with_home, account_refusal, DOWNLOAD_GRANT_SECONDS, DUMMY_HASH, HELPDESK_ROLES, SESSION_DEALER,
                       current_session, end_sessions, get_current_user,
                       hash_password, is_cover_agent, is_manager, needs_rehash, role_requires_mfa, password_version,
                       sign_download_grant, test_session_ok, TEST_AMR, validate_new_password, verify_password,
                       _session_from_token)
from core import jwt_keys, session_access
from core.config import logger
from routes.devices import router as devices_router
from core.db import db
from core.ops_telemetry import Meter
from core.dealerships import _get_user_dealership_id
from models.registration import RegisterRequest
from services.referral import allocate_unique_code


@asynccontextmanager
async def _verification_pool(_app):
    from core import standby
    if standby.enabled():
        yield
        return
    turnstile.start()
    try:
        yield
    finally:
        await turnstile.close()


router = APIRouter(lifespan=_verification_pool)
router.include_router(devices_router)


# ============ Login request model ============
class LoginRequest(BaseModel):
    email: EmailStr
    password: str


@router.post("/auth/register")
async def register(payload: RegisterRequest):  # noqa: ARG001 - schema kept for client compatibility
    """Public self-registration is disabled.

    All dealer users must be created by a TradeAPP administrator through
    `POST /api/admin/dealerships/{dealership_id}/users` (or by creating a new
    dealership from the admin cockpit). Returning 403 here keeps the client
    contract explicit while making it impossible for the public web form to
    create accounts.
    """
    raise HTTPException(
        status_code=403,
        detail=(
            "Dealer accounts are created by TradeApp administrators. "
            "Please contact your TradeApp admin to be added to your dealership."
        ),
    )


# One answer for an unknown e-mail, a wrong password and a deleted account (owner, 4 December 2026): saying which
# was wrong would let anyone test which addresses have a TradeAPP account.
WRONG_DETAILS = "That email and password don't match. Check both, or reset your password."


# Fixed keys only. These aggregate server phases have no account label or user input.
sign_in_timings = Meter()


@contextmanager
def _phase(key: str):
    start = perf_counter()
    status = 200
    try:
        yield
    except HTTPException as exc:
        status = exc.status_code
        raise
    except asyncio.CancelledError:
        status = 499
        raise
    except Exception:
        status = 500
        raise
    finally:
        sign_in_timings.add(key, status, (perf_counter() - start) * 1000)


@router.post("/auth/login")
async def login(payload: LoginRequest, request: Request, startup: bool = False):
    import governance
    with _phase("turnstile"):
        await turnstile.require_for_web(request, turnstile.ACTION_LOGIN)  # the web app only: the phone app can't make a token
    with _phase("admission"):
        email, ip = payload.email.lower(), governance.request_ip(request) or "unknown"
        attempt = await login_guard.reserve(email, ip)  # admitted before the check, so a burst can't slip under the limit
    with _phase("account_read"):
        user, initial_home = await account_with_home({"email": email})
    with _phase("password_check"):
        try:
            async with login_guard.hashing():
                # An unknown e-mail costs the same bcrypt work as a known one, so timing doesn't reveal who has an account.
                ok = await asyncio.to_thread(verify_password, payload.password, (user or {}).get("password_hash") or DUMMY_HASH)
        except HTTPException:  # too busy to check: no password was tried, so the attempt doesn't count
            await login_guard.done(attempt)
            raise
    if not user or not ok:
        await governance.record("auth.login_failed", "Failed sign-in", entity_type="users",
                                entity_id=(user or {}).get("id"), details={"email": email, "known_account": bool(user)})
        await login_guard.failed(email, ip, user, attempt)
        raise HTTPException(401, WRONG_DETAILS)
    # A direct password sign-in can release its own reservation with the failure
    # cleanup after issuance. MFA and upgrades release before the extra work.
    upgrade = needs_rehash(user["password_hash"])
    needs_factor = mfa.required(user)
    if upgrade or needs_factor:
        with _phase("release_attempt"):
            await login_guard.done(attempt)
        attempt = None
    if upgrade:  # stronger hash for an older account, now that we have the password
        try:
            async with login_guard.hashing():
                stronger = await asyncio.to_thread(hash_password, payload.password)
            # Only if the password hasn't changed meanwhile (a reset racing this sign-in must win).
            upgraded = await db.users.update_one({"id": user["id"], "password_hash": user["password_hash"]},
                                                 {"$set": {"password_hash": stronger}})
            if upgraded.modified_count:
                user["password_hash"] = stronger
        except HTTPException:  # too busy: the upgrade waits for the next sign-in
            pass
    if needs_factor:
        with _phase("account_status"):
            await check_can_sign_in(user)
        return await mfa.second_step(user)
    # The password path enters issue_session directly. It checks status both
    # before issuance and on the locked re-read, without a duplicate lookup.
    # A listed test account whose role needs two-factor (MFA_TEST_OFF): its password-only session is tagged "tst".
    return await issue_session(user, "password_test" if role_requires_mfa(user) else "password",
                               startup=startup, attempt=attempt, initial_home=initial_home if attempt else None)


async def check_can_sign_in(user: dict, *, for_session: bool = False, initial_home: Optional[dict] = None,
                            reader=None) -> Optional[dict]:
    """Every way of signing in: deleted, archived and suspended accounts (and suspended dealerships) are refused."""
    # Soft-deleted accounts fail ambiguously so we never leak whether the email exists in the tombstone table.
    if user.get("deleted_at"):
        raise HTTPException(401, WRONG_DETAILS)
    if user.get("role") in HELPDESK_ROLES and (refused := account_refusal(user, None)):
        raise refused  # don't offer an enrolment ticket while access is disabled
    # Suspended or archived dealers cannot log in. Admins are always allowed.
    if user.get("role") == "dealer":
        if user.get("archived_at"):
            raise HTTPException(
                403,
                "This dealer account has been archived. Please contact TradeApp.",
            )
        dship = initial_home
        if dship is None or for_session:
            dship = await db.dealerships.find_one({"id": user.get("dealership_id")},
                                                  SESSION_DEALER if for_session else {"_id": 0, "active": 1},
                                                  _reader=reader) or {}
        if user.get("active") is False or dship.get("active") is False:  # the dealership's state counts too
            raise HTTPException(
                403,
                "Your account has been suspended. Please contact TradeApp to settle any outstanding balance.",
            )
        return dship
    return None


AMR = {"password": ("pwd",), "password_test": ("pwd", "tst"), "passkey": ("hwk",)}  # otherwise a password and then a code (RFC 8176 names)


async def issue_session(user: dict, method: str = "password", *, epoch_was: Optional[int] = None,
                        pwv: Optional[str] = None, passkey_id: Optional[str] = None,
                        startup: bool = False, attempt: Optional[str] = None,
                        initial_home: Optional[dict] = None, passkey_ip: Optional[str] = None) -> dict:
    """The session token and user payload, once every step of signing in has passed. `epoch_was` and `pwv` are the
    session epoch and password the sign-in was checked under (a ticket's); by default, those of `user`, the record
    read before the password or passkey was checked. mfa.issue_token re-checks them, and the factor used, under the
    per-user lock and binds the token to them."""
    import governance

    async def record_login(locked):
        governance.set_actor(locked)
        with _phase("audit"):
            await governance.record("auth.login", "Signed in", entity_type="users", entity_id=locked["id"],
                                    dealership_id=locked.get("dealership_id"), details={"method": method},
                                    db=db, must_commit_with_change=True)

    try:
        with _phase("account_status"):
            # An earlier suspension can refuse this attempt. Only the locked rows
            # and the fresh post-issuance check below can allow the session.
            await check_can_sign_in(user, initial_home=initial_home)
        async with AsyncExitStack() as stack:
            with _phase("issue"):
                token, user = await mfa.issue_token(
                    user["id"], epoch_was=mfa.epoch(user) if epoch_was is None else epoch_was,
                    pwv=password_version(user.get("password_hash")) if pwv is None else pwv,
                    amr=AMR.get(method, ("pwd", "otp")), totp=method in ("totp", "recovery", "totp_enrolment"),
                    passkey_id=passkey_id, password_read=user if attempt is not None or passkey_id else None,
                    compact_dealer=startup, on_begin=record_login)
                # Share a checkout, never a snapshot with issuance. A refusal still
                # skips clearance and only releases this attempt in the exception path.
                tables = ("dealerships", "login_failures") if user.get("role") == "dealer" else ("login_failures",)
                conn = await stack.enter_async_context(docstore.read_connection(db, tables))
                dealership = await check_can_sign_in(user, for_session=True, reader=conn)
            with _phase("release_attempt"):
                await login_guard.clear_sign_in(user["email"], user["id"], attempt, connection=conn,
                                                passkey_ip=passkey_ip if passkey_id else None)
    except BaseException:
        # A correct password followed by e.g. a suspension must leave neither
        # a pending attempt nor a clearance of any prior failed attempts.
        if attempt is not None:
            with _phase("release_attempt"):
                await login_guard.done(attempt)
        raise
    with _phase("profile"):
        if user.get("dealer_group_id") and user["role"] == "dealer":
            from core.tenancy import attach_group
            await attach_group(user, None)
        view = await _session_user(user, startup, dealership=dealership, full_record=True)
        start = await _start(user) if startup else None
    if not startup or user["role"] != "dealer":
        view.setdefault("profile_pic", None)  # legacy sign-in returns nulls for missing pictures
        view.setdefault("cover_photo", None)
    # The app may offer a passkey only after the account's full sign-in (#1308): a dealer's password, or a password and
    # code. Never after a test account skipped its code (password_test) or a passkey sign-in. Adding one still needs
    # the recent-sign-in check on registration.
    answer = {"token": token, "user": view, "passkey_offer": method not in ("password_test", "passkey")}
    if startup:
        claims = jwt_keys.decode(token)
        answer["session_info"] = _session_view(user, claims["exp"], family=claims["fid"])
    if start:
        answer["start"] = start
    return answer


# ==================================================================
# Password reset via email magic link
# ------------------------------------------------------------------
# Flow:
#   1. Dealer taps "Forgot password?" on the sign-in screen.
#   2. Frontend calls POST /api/auth/forgot-password with their email.
#   3. Backend generates a short-lived, signed reset token (JWT with
#      `type: pwreset`, 30-min TTL), stores its jti in the
#      `password_resets` collection so we can enforce single-use, then
#      emails a magic link:
#          {APP_BASE_URL}/reset-password?token=<jwt>
#   4. Dealer clicks the link -> ResetPassword screen -> POST
#      /api/auth/reset-password with token + new password.
#   5. Backend validates the token + jti (not consumed, not expired),
#      bcrypt-hashes the new password, marks the jti as consumed so it
#      cannot be replayed.
#
# The forgot-password endpoint intentionally returns the same generic
# payload whether or not the email exists — this prevents attackers
# from enumerating registered dealers, and does everything about the
# account after answering. Requests are limited per visitor (5 in 15
# minutes, like sign-in) and links per email (max 3 per hour).
# ==================================================================


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str


PASSWORD_RESET_TTL_SECONDS = 30 * 60          # 30 minutes
PASSWORD_RESET_MAX_PER_HOUR = 3               # per email
PASSWORD_RESET_TOKEN_TYPE = "pwreset"
TOO_MANY_RESETS = "Too many reset requests from this connection. Try again in 15 minutes."


def _app_base_url_from_request(request: Optional[Request]) -> str:
    """Resolve the customer-facing origin for building the reset link.
    Priority:
      1. `APP_BASE_URL` env var (explicit override, wins in production)
      2. `Origin` / `Referer` request header (works both in dev and preview)
           in development and test only: in production the request never decides where a reset link points
      3. Empty string — the caller MUST handle this case (we deliberately
         don't fall back to a `localhost` URL because a mobile user
         receiving a reset email can't hit localhost).
    """
    env_url = (os.environ.get("APP_BASE_URL") or "").strip().rstrip("/")
    if env_url:
        return env_url
    from core.config import IS_PRODUCTION
    if IS_PRODUCTION:
        # Never from the request in production (#158): whoever sends the request chooses its Origin, and the link
        # carries the reset token. Without APP_BASE_URL no e-mail is sent (logged as an error by the caller).
        return ""
    if request is not None:
        origin = request.headers.get("origin") or request.headers.get("referer")
        if origin:
            # Strip everything after the host if it's a full URL.
            m = re.match(r"^(https?://[^/]+)", origin)
            if m:
                return m.group(1)
    return ""


async def _send_password_reset_email(
    to_email: str, reset_link: str, display_name: Optional[str] = None
) -> None:
    """Fire-and-forget dispatch of the reset email through the email provider
    chosen in the cockpit. Failures are logged but do not raise — the
    caller's response must be identical regardless (to avoid email
    enumeration)."""
    from core.util import send_email

    import html as _html
    greeting = f"Hi {_html.escape(display_name)}," if display_name else "Hi,"
    reset_link = _html.escape(reset_link, quote=True)
    html = (f"<p>{greeting}</p><p>We received a request to reset your TradeApp password. "
            "Use this link once within the next 30 minutes to choose a new password.</p>"
            f'<p><a href="{reset_link}">Reset password</a></p>'
            "<p>If you didn’t ask for a reset, ignore this email. Your current password will keep working.</p>"
            f'<p>If the button doesn’t work, copy this link into your browser.<br>'
            f'<span style="word-break:break-all;">{reset_link}</span></p>')
    if not await send_email(to=to_email, subject="Reset your TradeApp password", html=html):
        logger.error("Password-reset email was not sent")


_RESET_MAILS: set = set()  # resets under way: held so the tasks aren't garbage-collected half way


PASSWORD_SETUP_TOKEN_TYPE = "pwsetup"  # a new dealer's first password (#1130); never a general reset
SETUP_PURPOSE = "dealer_setup"


def setup_origin() -> str:
    """The configured app address for links in emails (APP_BASE_URL), never one taken from a request: a set-up link
    is made by the sender, long after any request. Only a plain https origin counts ("https://host[:port]", an
    optional path, no user name, password, query or fragment); anything else gives "", so no link is made."""
    from urllib.parse import urlsplit
    raw = (os.environ.get("APP_BASE_URL") or "").strip().rstrip("/")
    try:
        parts = urlsplit(raw)
        port = parts.port  # raises on a malformed port
    except ValueError:
        return ""
    if (parts.scheme != "https" or not parts.hostname or parts.username is not None or parts.password is not None
            or parts.query or parts.fragment or "@" in parts.netloc or any(c.isspace() for c in raw)
            or (port is not None and not 0 < port < 65536)):
        return ""
    return raw


def credential_fp(password_hash: Optional[str]) -> str:
    """Names the account's current password without revealing it. A set-up grant records it when issued and works
    only while it is unchanged, so setting, changing or an admin resetting the password ends every set-up grant."""
    import hashlib
    return hashlib.sha256((password_hash or "").encode()).hexdigest()


async def issue_setup_link(user_id: str, email: str, ttl_s: int) -> Optional[str]:
    """A single-use set-password grant for a dealer whose account was made from an accepted application (#1130).
    Issued under the account's row lock, only while the account is live, still has that email and still has the
    password nobody knows (the `password_setup` marker set on acceptance, with the same credential). Issuing one
    revokes every earlier unused set-up grant for the account, so only the newest link can work. None when the
    account no longer qualifies: the caller sends nothing."""
    jti = _pw_secrets.token_urlsafe(24)
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(seconds=ttl_s)
    await docstore.prepare(db, ["users", "password_resets"])
    async with docstore.transaction(db):
        rows = await db.users.find_locked({"id": user_id}, {"_id": 0, "id": 1, "email": 1, "password_hash": 1,
                                                             "active": 1, "archived_at": 1, "deleted_at": 1,
                                                             "password_setup": 1})
        user = rows[0] if rows else None
        setup = (user or {}).get("password_setup") or {}
        if (not user or user.get("email") != email or user.get("active") is False or user.get("archived_at")
                or user.get("deleted_at") or not setup.get("pending")
                or setup.get("credential_fp") != credential_fp(user.get("password_hash"))):
            return None
        await db.password_resets.update_many(
            {"user_id": user_id, "purpose": SETUP_PURPOSE, "consumed_at": None},
            {"$set": {"consumed_at": now.isoformat(), "revoked": "replaced"}})
        await db.password_resets.insert_one({
            "jti": jti, "user_id": user_id, "email": email, "purpose": SETUP_PURPOSE,
            "credential_fp": setup["credential_fp"], "created_at": now.isoformat(),
            "expires_at": expires_at.isoformat(), "consumed_at": None, "invitation": False, "request_ip": None})
    return jwt_keys.encode({"sub": user_id, "email": email, "type": PASSWORD_SETUP_TOKEN_TYPE, "jti": jti,
                            "iat": int(now.timestamp()), "exp": int(expires_at.timestamp())})


async def _complete_setup(record: dict, user_id: str, new_password: str) -> None:
    """Use a set-up grant: everything under the account's row lock in one transaction. The grant must be unused, for
    the account's current email, and the account must still have the password it had when the grant was issued and
    still be waiting for set-up. Then the password is set, this grant and every other set-up grant are used up, the
    marker is cleared and every session ends. A second use, or a race between two links, finds the password changed."""
    new_hash = await asyncio.to_thread(hash_password, new_password)
    now = datetime.now(timezone.utc).isoformat()
    refused = HTTPException(400, "This set-up link is no longer valid. Use Forgot password on the sign-in page.")
    await docstore.prepare(db, ["users", "password_resets"])
    async with business_events.change():
        rows = await db.users.find_locked({"id": user_id}, {"_id": 0, "id": 1, "email": 1, "password_hash": 1,
                                                             "active": 1, "archived_at": 1, "deleted_at": 1,
                                                             "password_setup": 1})
        user = rows[0] if rows else None
        setup = (user or {}).get("password_setup") or {}
        if (not user or user.get("email") != record.get("email") or user.get("active") is False
                or user.get("archived_at") or user.get("deleted_at") or not setup.get("pending")
                or credential_fp(user.get("password_hash")) != record.get("credential_fp")):
            raise refused
        used = await db.password_resets.update_one({"jti": record["jti"], "consumed_at": None},
                                                   {"$set": {"consumed_at": now}})
        if used.modified_count != 1:
            raise HTTPException(400, "This set-up link has already been used. Use Forgot password on the sign-in page.")
        await db.password_resets.update_many({"user_id": user_id, "purpose": SETUP_PURPOSE, "consumed_at": None},
                                             {"$set": {"consumed_at": now, "revoked": "setup_done"}})
        await db.users.update_one({"id": user_id}, end_sessions({
            "$set": {"password_hash": new_hash, "failed_login_count": 0, "account_locked_until": None,
                     "password_updated_at": now},
            "$unset": {"password_setup": ""}}))
        await business_events.emit("auth.password_setup", "First password set with the welcome email's link; sessions ended",
                                   "users", user_id)


async def too_many_links(email: str) -> bool:
    """PASSWORD_RESET_MAX_PER_HOUR links, of any kind, have been made for this address in the last hour."""
    cutoff = datetime.now(timezone.utc) - timedelta(hours=1)
    return await db.password_resets.count_documents({
        "email": email, "created_at": {"$gte": cutoff.isoformat()}}) >= PASSWORD_RESET_MAX_PER_HOUR


async def cancel_password_links(user_id: str) -> None:
    """Inside a transaction holding the account's row: every unused password link of the account stops working (#1611).
    The rows stay, so the hourly limit still counts them."""
    await db.password_resets.update_many({"user_id": user_id, "consumed_at": None}, {"$set": {
        "consumed_at": datetime.now(timezone.utc).isoformat(), "revoked": "cancelled"}})


async def issue_password_link(user: dict, request: Request, *, invitation: bool = False):
    """Create one expiring, single-use password setup or recovery grant."""
    import governance
    email = user["email"]
    jti = _pw_secrets.token_urlsafe(24)
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(seconds=PASSWORD_RESET_TTL_SECONDS)
    token_body = {
        "sub": user["id"],
        "email": user["email"],
        "type": PASSWORD_RESET_TOKEN_TYPE,
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    token = jwt_keys.encode(token_body)
    await db.password_resets.insert_one({
        "jti": jti,
        "user_id": user["id"],
        "email": email,
        "created_at": now.isoformat(),
        "expires_at": expires_at.isoformat(),
        "consumed_at": None,
        "invitation": invitation,
        "request_ip": governance.request_ip(request) if request else None,
    })
    return jti, token


@router.post("/auth/forgot-password")
async def forgot_password(payload: ForgotPasswordRequest, request: Request):
    """Kick off a password-reset flow. Always returns the same generic
    payload so callers can't enumerate which emails are registered."""
    import governance
    await turnstile.require_for_web(request, turnstile.ACTION_FORGOT_PASSWORD)
    generic = {
        "status": "ok",
        "message": "If that email is registered, a reset link has been sent.",
    }
    email = payload.email.lower().strip()
    if not email:
        return generic

    # Counted per visitor before anything else, whatever address was typed, so a refusal says nothing about it (#1459).
    ip = governance.request_limit_ip(request)
    try:
        await login_guard.reserve("forgot:" + ip, ip)
    except HTTPException as refused:
        raise HTTPException(429, TOO_MANY_RESETS if refused.detail == login_guard.LOCKED else refused.detail) from None
    task = asyncio.create_task(_reset_link(email, request))
    _RESET_MAILS.add(task)
    task.add_done_callback(_RESET_MAILS.discard)
    return generic


async def _reset_link(email: str, request: Request) -> None:
    """The rest of a reset request, after its answer has gone (#158, #1459): the hourly limit per account, the account
    itself, the link and its e-mail. Neither the answer nor the time it takes says whether an address has an account."""
    try:
        # At most PASSWORD_RESET_MAX_PER_HOUR links an hour for one account, whoever asks.
        if await too_many_links(email):
            logger.info("Password-reset rate-limited")
            return
        user = await db.users.find_one(
            {"email": email},
            {"_id": 0, "id": 1, "email": 1, "dealer_info.first_name": 1, "archived_at": 1},
        )
        if not user or user.get("archived_at"):
            logger.info("Password reset requested for an address with no account")
            return
        # Suspended dealers can still reset: resetting itself doesn't bypass any suspension check, and support may ask
        # them to reset before a suspension is lifted.
        async with business_events.change():  # the link and its named event commit together (#326)
            jti, token = await issue_password_link(user, request)
            await business_events.emit("auth.password_reset_requested", "Password reset link requested", "users", user["id"])
        base = _app_base_url_from_request(request)
        if not base:  # no safe origin: no e-mail, rather than a link that can't work or points somewhere else
            logger.error("Password reset e-mail not sent: APP_BASE_URL is not set (required in production).")
            return
        # Never logged: the token is the key to the account.
        await _send_password_reset_email(user["email"], f"{base}/reset-password?token={token}",
                                         display_name=((user.get("dealer_info") or {}).get("first_name") or "").strip() or None)
        logger.info("Password reset email sent (jti=%s)", jti)
    except Exception as e:
        logger.error("Password reset could not be completed (%s)", type(e).__name__)  # no traceback: it could carry the link


@router.post("/auth/reset-password")
async def reset_password(payload: ResetPasswordRequest, request: Request):
    """Consume a reset token and set the new password. Enforces:
      • a per-address attempt limit (login_guard), before any work
      • JWT signature + type + expiry, and the token not yet used, before the password is checked remotely
      • the password rules (validate_new_password), then single use (jti consumed atomically)
    """
    import governance
    ip = governance.request_limit_ip(request)
    attempt_key = "reset:" + ip
    attempt = await login_guard.reserve(attempt_key, ip)
    new_password = payload.new_password or ""  # stored exactly as typed: sign-in compares exactly what is typed
    try:
        decoded = jwt_keys.decode(payload.token)
    except pyjwt.ExpiredSignatureError:
        raise HTTPException(400, "This reset link has expired. Please request a new one.")
    except pyjwt.InvalidTokenError:
        raise HTTPException(400, "This reset link is invalid. Please request a new one.")

    setup = decoded.get("type") == PASSWORD_SETUP_TOKEN_TYPE
    if decoded.get("type") != PASSWORD_RESET_TOKEN_TYPE and not setup:
        raise HTTPException(400, "This reset link is invalid.")

    jti = decoded.get("jti")
    user_id = decoded.get("sub")
    if not jti or not user_id:
        raise HTTPException(400, "This reset link is invalid.")

    record = await db.password_resets.find_one({"jti": jti})
    if not record or record.get("user_id") != user_id:
        raise HTTPException(400, "This reset link is invalid.")
    # A set-up grant is only ever used as one, and a reset grant never as a set-up one.
    if setup != (record.get("purpose") == SETUP_PURPOSE):
        raise HTTPException(400, "This reset link is invalid.")
    if record.get("consumed_at"):
        raise HTTPException(400, "This reset link has already been used. Please request a new one.")
    await validate_new_password(new_password)  # only now: the breached-password check is a remote call
    if setup:
        await _complete_setup(record, user_id, new_password)
        await login_guard.clear(record["email"])
        await login_guard.clear(attempt_key, attempt)
        return {"status": "ok", "message": "Password set. You can now sign in."}

    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "email": 1, "role": 1})
    if not user:
        raise HTTPException(400, "Account no longer exists.")
    await login_guard.clear(user["email"])
    await login_guard.clear(attempt_key, attempt)

    new_hash = await asyncio.to_thread(hash_password, new_password)
    # The link is used up with the new password, or neither is: a failure to save leaves the link working. Two clicks
    # at once can't set two passwords: the second waits for the first, then finds the link used.
    async with business_events.change("users", "password_resets"):
        # The account first, then the link: the order every other change of the two takes them in.
        locked = (await db.users.find_locked({"id": user_id}, {"_id": 0, "email": 1, "role": 1, "active": 1,
                                                               "invitation_pending": 1}) or [{}])[0]
        consumed = await db.password_resets.update_one(
            {"jti": jti, "consumed_at": None},
            {"$set": {"consumed_at": datetime.now(timezone.utc).isoformat()}},
        )
        if consumed.modified_count != 1:
            raise HTTPException(400, "This reset link has already been used. Please request a new one.")
        # A link sent to an address the account no longer uses can't set its password, even one made while the address
        # was being changed (#1611).
        same_address = bool(record.get("email")) and locked.get("email") == record["email"]
        if record.get("invitation") and not (same_address and locked.get("role") == "regional_manager"
                                             and locked.get("active") is True and locked.get("invitation_pending") is True):
            raise HTTPException(400, "Invitation no longer active. Request a password reset.")
        if not same_address:
            raise HTTPException(400, "This reset link is no longer valid. Please request a new one.")
        await db.users.update_one(
            {"id": user_id},
            # A reset signs the account out everywhere (a stolen session stops working).
            end_sessions({"$set": {
                "password_hash": new_hash,
                **({"invitation_pending": False} if user.get("role") == "regional_manager" else {}),
                # Reset lockout state so a locked account can log in again
                # immediately after a successful reset.
                "failed_login_count": 0,
                "account_locked_until": None,
                "password_updated_at": datetime.now(timezone.utc).isoformat(),
            }, "$unset": {"password_setup": ""}}),  # a reset also ends a pending first-password set-up (#1130)
        )
        await business_events.emit("auth.password_reset", "Password reset with an e-mailed link; sessions ended", "users", user["id"])
    return {"status": "ok", "message": "Password updated. You can now sign in."}


class DownloadGrantRequest(BaseModel):
    path: str = Field(min_length=6, max_length=300)


@router.post("/auth/download-grant")
async def download_grant(payload: DownloadGrantRequest, session: tuple = Depends(current_session)):
    """A five-minute link token for one document path, for opening it outside the app (in-app browser, file
    download). It ends with the session that asked for it. The endpoint itself still checks the user may see that
    document."""
    if not payload.path.startswith("/api/") or "?" in payload.path or ".." in payload.path:
        raise HTTPException(400, "Invalid path")
    user, claims = session
    # A download a held dealership can't make is refused here already (402 with its message), so the app shows the
    # message instead of opening a link that answers with a bare refusal (#887). Nothing while billing is off.
    from billing import suspension
    await suspension.guard(user, "GET", payload.path)
    return {"token": sign_download_grant(user["id"], payload.path, claims, user), "expires_in": DOWNLOAD_GRANT_SECONDS}


@router.post("/auth/logout")
async def logout(authorization: Optional[str] = Header(None)):
    """Signing out. The web app's session cookie (SEC-11) is expired on the way out (core.session_cookie); an app
    holding a bearer token simply forgets it. No session needed: signing out must work with an expired one too."""
    who, session = None, "none"
    # The web app's cookie session arrives here as the same header: core.session_cookie turns the cookie into one
    # before the request reaches a route, so a cookie-only sign-out is named like any other.
    if authorization and authorization.startswith("Bearer "):
        try:  # names who signed out on the audit trail, when the session can still say: BEFORE it is revoked
            who, _ = await _session_from_token(authorization[7:], request_method="POST", request_path="/api/auth/logout")
            session = "valid"
        except HTTPException:  # expired, revoked or not a session: signing out is still allowed; recorded unnamed
            session = "expired or invalid"
        except Exception as e:
            # Not the session's fault (the database, say). The person is still signed out, and the event says the
            # name could not be read instead of passing them off as anonymous.
            session = f"could not be read ({type(e).__name__})"
            logger.warning("Sign-out: the session could not be read (%s); recorded without a name", type(e).__name__)
        # Ends this sign-in's family: a copy of the token authorizes and renews nothing from now on. The token's signature
        # is checked but not its expiry (an app sending an old sign-out again, or one that went idle first, still revokes
        # the family it belongs to; only that person's own family is touched). If it cannot be written the sign-out says so
        # (500) and the app keeps the token to send again: never a quiet "signed out".
        try:
            proof = jwt_keys.decode(authorization[7:], verify_exp=False)
        except Exception:  # noqa: BLE001  silent-ok: not our token: there is nothing it could ever authorize or renew
            proof = {}
        if proof.get("typ") in (None, "refresh") and not proof.get("type") and proof.get("sub") and proof.get("fid"):
            await session_family.revoke(proof["fid"], "logout", strict=True, user_id=proof["sub"])
    await business_events.emit("auth.logout", "Signed out" if who or session == "none" else f"Signed out; session {session}",
                               "users", (who or {}).get("id"), dealership_id=(who or {}).get("dealership_id"), session=session)
    return {"ok": True}


async def _own_pictures(user: dict, *, full_record: bool = False) -> dict:
    """The user's profile picture and cover photo as uploaded, for the Profile screen: from the photo store (#585), or
    still on their record if not moved yet (that wins). Read only here, never on every request's check."""
    from core import user_photos
    if full_record:  # issue_token just returned the locked row, including any legacy pictures
        on_record = {k: user[k] for k in user_photos.FIELDS if k in user}
    else:
        on_record = await db.users.find_one({"id": user["id"]}, {"_id": 0, "profile_pic": 1, "cover_photo": 1}) or {}
    pics = await user_photos.with_originals({"id": user["id"], **on_record})
    return {f: pics[f] for f in user_photos.FIELDS if pics.get(f)}  # only those set: no keys, not nulls (#548)


def _idle_window(user: dict) -> dict:
    """How long this person may sit idle and how long before the end to ask. Sent with the user at sign-in and at launch,
    so an open screen has a deadline from its first moment, even if GET /auth/session never answers (review of PR #717)."""
    from core.config import SESSION_WARN_SECONDS
    return {"idle_seconds": mfa.session_seconds(user), "warn_seconds": SESSION_WARN_SECONDS}


def _session_view(user: dict, exp, *, family: Optional[str]) -> dict:
    """What the app needs to keep a session alive for someone who is working: when it ends, the server's clock (so a
    wrong clock on the device doesn't matter), how long it is idle-valid, and how long before the end to ask. A token
    from before renewals existed (`family` False) may carry days; its real deadline is the idle window from now."""
    import time
    now, window = time.time(), _idle_window(user)
    return {"expires_at": exp if family else min(float(exp or 0), now + window["idle_seconds"]), "server_time": now, **window,
            "family": family, "user_id": user["id"]}


NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}  # a session answer is never kept by a browser or a proxy


@router.get("/auth/session")
async def session_info(response: Response, session: tuple = Depends(current_session)):
    """When this session ends (it slides: the app renews it while the person is working)."""
    response.headers.update(NO_STORE)
    user, claims = session
    return _session_view(user, claims.get("idle_exp") or claims.get("exp"), family=claims.get("fid"))


@router.post("/auth/renew")
async def renew_session(request: Request, response: Response, session: tuple = Depends(current_session)):
    """A new token for this session, for someone who is still working (owner, 9 Dec 2026: a busy person must never
    be signed out; an idle one is). It continues the session's family (core.session_family): the presented token must be
    the family's current one (or its recent predecessor, for a second tab); an older one is a replay and revokes the
    family; a signed-out family doesn't renew. The same methods, the same step-up time (a renewal doesn't make a session
    look freshly confirmed), the same password and session generation: a sign-out everywhere, a password change or a
    suspension since ends it like any other token (401). A token with no family (signed in before families) is NOT
    renewed: the person signs in again (owner's decision). The browser uses this same rotation. SessionCookieMiddleware
    gives the answer its own cookie name so a late response cannot replace a newer credential."""
    response.headers.update(NO_STORE)
    user, claims = session
    fid, sid = claims.get("fid"), claims.get("sid")
    if claims.get("access_only") or not fid or not sid:
        raise HTTPException(401, mfa.SIGNED_OUT)
    await session_family.guard(fid, user["id"], sid, mfa.SIGNED_OUT)
    token, user = await mfa.issue_token(user["id"], epoch_was=claims["sv"], pwv=claims.get("pwv"),
                                        amr=claims.get("amr") or ("pwd",), auth_time=claims.get("auth_time"),
                                        refused=mfa.SIGNED_OUT, fid=fid, from_sid=sid, renewal=True)
    decoded = jwt_keys.decode(token)
    credentials = session_access.split_session(token) if claims.get("typ") == "refresh" else {"token": token}
    return {**credentials, **_session_view(user, decoded.get("exp"), family=decoded["fid"])}


@router.post("/auth/access")
async def exchange_access(response: Response, session: tuple = Depends(current_session), startup: bool = False):
    """Non-sliding access exchange. Neither a reload nor a poll is evidence of user activity."""
    response.headers.update(NO_STORE)
    user, claims = session
    # current_session checks identity, generation, ownership and rotation before any profile read.
    access = session_access.access_from_refresh(claims)
    if startup:
        access.update(await me(user, startup=True))
    return access


@router.get("/auth/me")
async def me(current: dict = Depends(get_current_user), startup: bool = False):
    """Restore the session. With startup=1, omit dealer pictures unused by the dealer screens."""
    from core.tenancy import capabilities, is_regional
    clock = {}
    claims = current.get("_session") or {}
    if startup and claims.get("fid"):
        clock["session_info"] = _session_view(current, claims.get("idle_exp") or claims["exp"], family=claims["fid"])
    if is_regional(current):
        from core.regional import scope_size
        return {**clock, "user": {"id": current["id"], "email": current["email"], "role": current["role"],
                         "active": True, "capabilities": capabilities(current), "dealer_info": current.get("dealer_info"),
                         "session_window": _idle_window(current), "dealership_count": await scope_size(db, current)}}
    view = _session_user(current, startup, dealership=current.get("_session_dealership"))
    if not startup:
        return {**clock, "user": await view}
    user, start = await asyncio.gather(view, _start(current))
    return {**clock, "user": user, **({"start": start} if start else {})}


async def _start(user: dict) -> dict:
    """What every screen asks for before it can show anything, answered with the session (#1444): the modules switched
    on, and for a dealer the trading desk they may open and their unread alerts. Each has its own request too, which
    decides the same way; the app uses that one when this is missing, so a failure here never stops a sign-in."""
    from core import alerts
    from core.tenancy import dealership_scope
    from routes.app_info import features
    from routes.trading_desk import desk_access
    if user.get("role") != "dealer":
        return {"features": features()}
    reader = {**user, "_writing": False}  # restoring is a POST, but these are reads: "all dealerships" is allowed
    try:
        return {"features": features(), "desk": await desk_access(reader),
                "unread": await alerts.unread(user["id"], await dealership_scope(reader))}
    except Exception:
        logger.warning("Start-up details not read; the app asks for them itself", exc_info=True)
        return {}


async def _session_user(source: dict, startup: bool, *, dealership: Optional[dict] = None,
                        full_record: bool = False) -> dict:
    """One public view for sign-in and restore. The issuer sees a locked account including its credentials.
    Only explicit account fields and the live group context from attach_group may cross this boundary."""
    from core.tenancy import capabilities
    current = {k: source.get(k) for k in ("id", "role", "email", "archived_at", "dealer_info", "company_info",
                                         "dealership_id", "referral_code")}
    current["active"] = source.get("active", True)
    current["capabilities"] = capabilities(source)
    current["referred_by"] = None
    if source.get("role") == "dealer" and source.get("dealer_group_id") and source.get("dealership_ids"):
        current.update({k: source[k] for k in ("dealer_group_id", "dealer_group_name", "dealership_ids",
                                              "home_dealership_id", "view_all") if k in source})
    if not startup or current.get("role") != "dealer":
        current.update(await _own_pictures(source, full_record=full_record))
    # Lazily assign a lifetime referral code to any dealer that doesn't
    # already have one (covers users created before referral codes were
    # introduced). Admins do NOT get a code — referrals are dealer-only.
    if current.get("role") == "dealer" and not current.get("referral_code"):
        async def _code_exists(c: str) -> bool:
            return (await db.users.count_documents({"referral_code": c})) > 0
        code = await allocate_unique_code(_code_exists)
        await db.users.update_one({"id": current["id"]}, {"$set": {"referral_code": code}})
        current["referral_code"] = code
    # Enrich with dealership info so the client can render "Submitted by
    # …" chips and a "Team" screen without a second round-trip.
    if current.get("role") == "dealer":
        dealership_id = await _get_user_dealership_id(current)
        if dealership_id:
            current["dealership_id"] = dealership_id
            dship = dealership
            if dship is None or dship.get("id") != dealership_id:
                dship = await db.dealerships.find_one({"id": dealership_id}, SESSION_DEALER)
            if dship:
                current["dealership"] = {k: dship[k] for k, show in SESSION_DEALER.items() if show and k in dship}
        # Attach a friendly "referred_by" payload so the Profile screen can
        # render a "Referred by …" line without a second round-trip. We only
        # expose safe fields (name + dealership) — never id/email/phone.
        rb_id = source.get("referred_by_user_id")
        if rb_id:
            referrer = await db.users.find_one(
                {"id": rb_id},
                {"_id": 0, "dealer_info": 1, "dealership_id": 1, "referral_code": 1},
            )
            if referrer:
                info = referrer.get("dealer_info") or {}
                first = (info.get("first_name") or "").strip()
                last = (info.get("last_name") or "").strip()
                name = (first + " " + last).strip() or "a TradeApp dealer"
                rb_dship_name = None
                if referrer.get("dealership_id"):
                    rdship = await db.dealerships.find_one(
                        {"id": referrer["dealership_id"]}, {"_id": 0, "name": 1}
                    )
                    rb_dship_name = (rdship or {}).get("name")
                current["referred_by"] = {
                    "name": name,
                    "dealership": rb_dship_name,
                    "code": source.get("referred_by_code") or referrer.get("referral_code"),
                }
    if current.get("dealership_ids"):  # a group manager: the dealerships the app lets them switch between
        rows = {current.get("home_dealership_id"): current.get("dealership") or {}, **source["_group_dealerships"]}
        # province: Submit shows the province of the dealership the car is for, not the home one (#239).
        current["dealer_group"] = {"id": current["dealer_group_id"], "name": current.get("dealer_group_name"),
                                   "dealerships": [{"id": i, "name": (rows.get(i) or {}).get("name") or i,
                                                    "province": (rows.get(i) or {}).get("province")}
                                                   for i in current["dealership_ids"]]}
    current["is_manager"] = is_manager(source)
    current["is_cover_agent"] = is_cover_agent(source)
    current["is_pricing_agent"] = current["is_manager"] or current["is_cover_agent"]  # older app builds
    current["session_window"] = _idle_window(source)
    # The photos the request's user is read without (core.auth.WITHOUT_PHOTOS, #548) were added above, from the photo
    # store or the record (_own_pictures, #585), for the profile.
    return current


class SelfProfileUpdate(BaseModel):
    first_name: Optional[str] = Field(default=None, max_length=80)
    last_name: Optional[str] = Field(default=None, max_length=80)
    phone: Optional[str] = Field(default=None, max_length=30)
    job_title: Optional[str] = None  # sent by older apps; never changed here


def admin_details(payload: SelfProfileUpdate) -> dict:
    """The name and mobile number an admin's account may be given, as the fields to set (#1610). 422 when a name is
    empty or the number can't be dialled, 400 when nothing was sent."""
    from notifications.channels.sms.bulksms import e164
    updates = {}
    for key in ("first_name", "last_name"):
        if (value := getattr(payload, key)) is not None:
            if not value.strip():
                raise HTTPException(422, "Enter a first and last name.")
            updates[f"dealer_info.{key}"] = value.strip()
    if payload.phone is not None:
        phone = payload.phone.strip()
        if phone and not e164(phone):
            raise HTTPException(422, "Enter a mobile number like 082 555 0142, or with the country code, like +27 82 555 0142.")
        updates["dealer_info.phone"] = phone
    if not updates:
        raise HTTPException(400, "No fields provided to update")
    return updates


@router.patch("/auth/me")
async def update_me(payload: SelfProfileUpdate, current: dict = Depends(get_current_user)):
    """An admin changes their own name and mobile number (#1610); the cockpit's test SMS goes to that number. Everyone
    else's details are kept by a TradeApp admin, so role, job title and contact details stay auditable: they get 403."""
    if current.get("role") != "admin":
        raise HTTPException(403, "Profile edits are managed by TradeApp administrators. "
                                 "Please contact your TradeApp admin to update your details.")
    updates = admin_details(payload)
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        await db.users.update_one({"id": current["id"]}, {"$set": updates})
        await business_events.emit("user.changed", "An admin changed their own details: " + ", ".join(sorted(updates)),
                                   "users", current["id"], fields=sorted(updates))
    return {"ok": True}


# ---------------------------------------------------------------------------
# Delete My Account (Aug 2026 — Apple / Google Play requirement).
# ---------------------------------------------------------------------------
class DeleteMyAccountBody(BaseModel):
    password: str
    reason: Optional[str] = None


@router.delete("/auth/me")
async def delete_my_account(
    payload: DeleteMyAccountBody,
    request: Request,
    current: dict = Depends(get_current_user),
):
    """Self-service soft-delete of the caller's own user account.

    Sets `deleted_at` (now) + `purge_after` (+30 days) on the user
    document. The account is immediately unusable — login and every
    Bearer-auth'd request return 401 from here on — but the row stays
    in Mongo for 30 days so TradeAPP support can recover it on request.

    Guards:
      • Requires the caller's current password (defense against a
        stolen-token deletion), with guesses limited like a sign-in.
      • Blocks the LAST active admin of a dealership from deleting so
        the dealership doesn't end up ownerless (the caller is asked
        to contact TradeAPP support to close the dealership instead).
        Counted with the teammates' rows locked, so two people who
        delete at the same moment can't both go.
      • Admins with `role == 'admin'` cannot self-delete via this
        endpoint — TradeAPP staff accounts are managed off-platform.
    """
    # Re-verify the password so a stolen token can't nuke the account.
    await _confirm_password(current, payload.password, request, "account.delete_refused",
                            "Wrong password when deleting their own account")
    fresh = await db.users.find_one({"id": current["id"]}, {"_id": 0, "id": 1, "email": 1, "role": 1, "dealership_id": 1})
    if not fresh:
        raise HTTPException(404, "User not found")
    if fresh.get("role") == "admin":
        raise HTTPException(
            403,
            "Admin accounts cannot self-delete from the app. Please contact TradeApp support.",
        )
    # The account moves to the trash: it stops working at once (it no longer exists for sign-in or
    # tokens) and TradeAPP can restore it from Data Governance → Trash.
    import trash
    from core import notify_outbox
    from routes.submission_edits import close_covers_of
    reason = (payload.reason or "").strip()
    await docstore.prepare(db, ("users", "trash", "cover_offers", "submissions", notify_outbox.COLL))
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        # Last-active-user-of-dealership guard.
        dealership_id = fresh.get("dealership_id")
        if dealership_id:
            # All active, non-deleted, non-archived users in the same dealership, this one too, locked in one order:
            # of two people deleting at once, the second waits here and then counts without the first. If nobody
            # else is left, we refuse — closing the dealership needs an admin's hand.
            # NOTE: use `None` (matches both missing AND explicitly null) rather
            # than `$exists: False` — the admin-invite endpoint sets
            # `archived_at: None` on every fresh user, so `$exists: False` was
            # excluding perfectly-active teammates and mis-firing the last-user
            # guard for two-person dealerships. Same rationale for `deleted_at`.
            team = await db.users.find_locked({
                "dealership_id": dealership_id,
                "deleted_at": None,
                "archived_at": None,
                "active": {"$ne": False},
            }, {"_id": 0, "id": 1})
            if not any(person["id"] != fresh["id"] for person in team):
                raise HTTPException(
                    409,
                    "You are the last remaining user on this dealership. "
                    "Please contact TradeApp support to close the dealership account.",
                )
        await trash.move_to_trash(db, "users", {"id": fresh["id"]}, label=f"User account {fresh.get('email')}",
                                  reason="Deleted by the user" + (f": {reason}" if reason else ""))
        await close_covers_of(fresh["id"])  # their open covers close and the cars' owners are told (#1499)
        await business_events.emit("account.deleted", "User deleted their own account (moved to the trash)", "users",
                                   fresh.get("id"), dealership_id=fresh.get("dealership_id"), reason_given=bool(reason))
    logger.info("User %s deleted their account (moved to trash)", fresh.get("id"))
    return {
        "deleted": True,
        "purge_after": None,
        "message": (
            "Your account has been deactivated. "
            "TradeApp retains your dealership records for legal and auditing purposes."
        ),
    }


async def _confirm_password(user: dict, password: str, request: Request, event: str, summary: str) -> dict:
    """The signed-in account's password, typed again before a change to the account. Guesses are counted and locked
    like a sign-in, per account and per address, and shared between every place that asks (#1459). A wrong one is a
    400, never a 401: that would sign the app out. Returns the row it was checked against."""
    import governance
    ip, key = governance.request_ip(request) or "unknown", f"pwchange:{user['id']}"
    attempt = await login_guard.reserve(key, ip)
    held = await db.users.find_one({"id": user["id"]}, {"_id": 0, "password_hash": 1}) or {}
    try:
        async with login_guard.hashing():
            ok = await asyncio.to_thread(verify_password, password, held.get("password_hash") or DUMMY_HASH)
    except HTTPException:  # too busy to check: not counted
        await login_guard.done(attempt)
        raise
    if not ok:
        await login_guard.failed(key, ip, user, attempt, notify_email=user["email"])
        await governance.record(event, summary, entity_type="users", entity_id=user["id"])
        raise HTTPException(400, "Your current password is wrong.")
    await login_guard.done(attempt)
    return held


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(max_length=256)
    new_password: str = Field(max_length=256)
    expected_user_id: Optional[str] = Field(default=None, max_length=100)  # the account the app asked for


@router.post("/auth/change-password")
async def change_password(payload: ChangePasswordRequest, request: Request, session=Depends(current_session)):
    """Change your password: the current password first (limited like sign-in), then the password rules. Every
    session ends, this one too: sign in again with the new password.

    The owner's decision: in the app, not by an emailed link. Wrong current passwords are counted and locked like a
    sign-in (per account and address)."""
    import governance
    user, claims = session
    if payload.expected_user_id and payload.expected_user_id != user["id"]:  # sent for another account: nothing done
        raise HTTPException(409, "This change was made for another account, so nothing was changed.")
    held = await _confirm_password(user, payload.current_password, request, "auth.password_change_failed",
                                   "Wrong current password when changing it")
    new_password = payload.new_password or ""  # stored exactly as typed: sign-in compares exactly what is typed
    if new_password.strip() == payload.current_password.strip():
        raise HTTPException(400, "Choose a new password, different from your current one.")
    await validate_new_password(new_password)
    async with login_guard.hashing():
        new_hash = await asyncio.to_thread(hash_password, new_password)
    import docstore
    await docstore.prepare(db, mfa.COLLECTIONS)
    async with docstore.transaction(db):
        # Under the account's row lock, the session must still be the one that asked: same generation, password
        # and factors, the account still allowed to act. A sign-out, reset, lock or promotion since then wins.
        live = await mfa.hold(user["id"], {"sv": claims.get("sv"), "pwv": claims.get("pwv"), "amr": claims.get("amr") or (), "fid": claims.get("fid"),
                                           "exp": claims.get("exp") or 0})
        if TEST_AMR in (claims.get("amr") or ()) and not test_session_ok(claims, live.get("email")):  # #249 switch
            raise HTTPException(401, "Sign in again with your passkey or authenticator code.")
        if live.get("password_hash") != held.get("password_hash"):  # changed elsewhere since it was checked
            raise HTTPException(409, "Your password was changed somewhere else a moment ago. Sign in again.")
        await db.users.update_one({"id": user["id"]}, {"$set": {"password_hash": new_hash}})
        await mfa._end_all(user["id"])  # every session ends, this one too: one generation up from the locked one
        await governance.record("auth.password_changed", "Changed password in the app; other sessions ended",
                                entity_type="users", entity_id=user["id"], db=db)  # with the change, or neither
    await login_guard.clear(f"pwchange:{user['id']}")
    # Every session ends, this one too: the app signs out and asks for the new password. No new session or cookie
    # is issued here, so a late answer can't install one for whoever is signed in by then.
    return {"changed": True, "sign_in_again": True}


__all__ = ["router"]
