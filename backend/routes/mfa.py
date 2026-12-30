"""Authenticator-app (TOTP) routes: the sign-in code step, forced set-up for admins and managers who have no second
factor yet, step-up, set-up and removal from the security settings, and an admin's reset of someone else's factors.

Every code (and step-up password) counts towards a per-account limit, "mfa:<user id>" (login_guard: 5 in 15
minutes; 20 per address across all keys). Changing factors needs a recent password or factor (core.auth
recent_session; POST /auth/step-up renews it) and ends every other session: this device gets a new token."""
from __future__ import annotations

import asyncio
from typing import Optional

import governance
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core import login_guard, mfa
from core.auth import (current_session, password_version, recent_session, recent_strong_auth, session_key,
                       verify_password)
from core.db import db
from core.read_pair import read_pair
from routes.auth import check_can_sign_in, issue_session

router = APIRouter()


class Ticket(BaseModel):
    ticket: str = Field(max_length=100)


class TicketCode(Ticket):
    code: str = Field(max_length=40)


class Code(BaseModel):
    code: str = Field(max_length=40)


class StepUp(BaseModel):
    code: Optional[str] = Field(None, max_length=40)
    password: Optional[str] = Field(None, max_length=200)


async def _limit(user: dict, request: Request) -> tuple[str, str, str]:
    """(rate-limit key, address, attempt id). The key is "mfa:<user id>", never an address to write to."""
    key, ip = f"mfa:{user['id']}", governance.request_ip(request) or "unknown"
    return key, ip, await login_guard.reserve(key, ip)


async def _failed(user: dict, limit: tuple[str, str, str]) -> None:
    """A wrong code or password: counted against the key; a lock notice goes to the account's own e-mail."""
    key, ip, attempt = limit
    await login_guard.failed(key, ip, user, attempt, notify_email=user["email"])


async def _factor_check(user: dict, limit: tuple[str, str, str], operation):
    """A server-side verification failure must not charge a failed attempt or consume a challenge."""
    try:
        return await operation
    except HTTPException as exc:
        if exc.status_code >= 500:
            await login_guard.done(limit[2])
        else:
            await _failed(user, limit)
        raise


async def renewed(session: tuple[dict, dict], mark: int) -> str:
    """A new token for this device after its own factor change moved the session generation to `mark` (the change
    checked, under the row lock, that this session was still live): same methods, same step-up time, and the same
    password the session was signed in with (its pwv, never simply the latest), refused (401) if the password
    changed, the role now needs a factor it lacks, or the sessions were ended again since."""
    user, claims = session
    token, _ = await mfa.issue_token(user["id"], epoch_was=mark, pwv=claims.get("pwv"), fid=claims.get("fid"), from_sid=claims.get("sid"),
                                     amr=claims.get("amr") or ("pwd",), auth_time=claims.get("auth_time"),
                                     refused=SIGNED_OUT)
    return token


SIGNED_OUT = mfa.SIGNED_OUT


def _setup_owner(session_claims: Optional[dict] = None, ticket: Optional[str] = None) -> str:
    """Who started an authenticator-app set-up: this session (its random sid) or this sign-in ticket."""
    return f"session:{session_key(session_claims)}" if session_claims else f"ticket:{mfa._hash(ticket or '')}"


def _ticket_claims(ticket: dict) -> dict:
    """What a sign-in ticket was checked under: the session generation and the password (none: never matches)."""
    return {"sv": ticket.get("epoch"), "pwv": ticket.get("pwv", "")}


async def _ticket_user(ticket: str, kind: str) -> tuple[dict, dict]:
    """The ticket's user, re-read now (still allowed to sign in, and nothing reset or ended since it was issued),
    and the ticket."""
    t = await mfa.peek_challenge(ticket, kind)
    user = t and await db.users.find_one({"id": t["user_id"]})
    # An enrolment ticket only sets up a FIRST factor: once one exists, it can't be used to replace it.
    if (not user or t.get("epoch", 0) != mfa.epoch(user)
            or (kind == "mfa_enrol" and any(await mfa.factors(user["id"])))):
        raise HTTPException(401, mfa.EXPIRED)
    await check_can_sign_in(user)
    return user, t


@router.post("/auth/mfa/verify")
async def verify_code(payload: TicketCode, request: Request, startup: bool = False):
    """Step two for an admin or manager: a code from their authenticator app, or a recovery code."""
    user, ticket = await _ticket_user(payload.ticket, "mfa_code")
    limit = await _limit(user, request)
    kind = await _factor_check(user, limit, mfa.check_code(user, payload.code))
    if not kind:
        await governance.record("auth.mfa_code_failed", "Wrong sign-in code", entity_type="users", entity_id=user["id"])
        await _failed(user, limit)
        raise HTTPException(401, "That code isn't right. Try the current code from your authenticator app.")
    if not await mfa.take_challenge(payload.ticket, "mfa_code"):  # used once, even by two requests at the same time
        raise HTTPException(401, mfa.EXPIRED)
    await login_guard.done(limit[2])
    if kind == "recovery":
        await governance.record("auth.recovery_code_used", "Signed in with a recovery code", entity_type="users",
                                entity_id=user["id"])
    # As checked when the ticket was issued: the epoch, and the password verified then (a ticket without one: never).
    return await issue_session(user, kind, startup=startup, epoch_was=ticket["epoch"], pwv=ticket.get("pwv", ""))


@router.post("/auth/mfa/enrol/start")
async def forced_enrol_start(payload: Ticket, request: Request):
    """An admin or manager with no second factor, straight after their password: set up an authenticator app."""
    user, _ = await _ticket_user(payload.ticket, "mfa_enrol")
    key, ip, attempt = await _limit(user, request)
    await login_guard.failed(key, ip, None, attempt)  # counts until the set-up succeeds (issue_session clears it)
    return await mfa.start_totp(user, _setup_owner(ticket=payload.ticket))


@router.post("/auth/mfa/enrol/confirm")
async def forced_enrol_confirm(payload: TicketCode, request: Request, startup: bool = False):
    user, ticket = await _ticket_user(payload.ticket, "mfa_enrol")
    limit = await _limit(user, request)
    codes, mark = await _factor_check(user, limit, mfa.confirm_totp(
        user, payload.code, _setup_owner(ticket=payload.ticket), _ticket_claims(ticket)))
    if not await mfa.take_challenge(payload.ticket, "mfa_enrol"):
        raise HTTPException(401, mfa.EXPIRED)
    await login_guard.done(limit[2])
    # The generation the set-up itself just set (anything ending sessions after it wins) and the ticket's password.
    return {**await issue_session(user, "totp_enrolment", startup=startup, epoch_was=mark, pwv=ticket.get("pwv", "")),
            "recovery_codes": codes}


@router.post("/auth/step-up")
async def step_up(payload: StepUp, request: Request, session: tuple = Depends(current_session)):
    """Confirm it's you before changing sign-in factors: a code if you have an authenticator app, otherwise your
    password. Passkey-only accounts sign in with the passkey again instead. Returns a renewed token."""
    user, claims = session
    has_totp, passkeys = await mfa.factors(user["id"])
    if not has_totp and passkeys:
        raise HTTPException(400, "Sign in again with your passkey to change these settings.")
    limit = await _limit(user, request)
    rec = await db.users.find_one({"id": user["id"]}, {"_id": 0, "password_hash": 1}) or {}
    if has_totp:
        ok, method = bool(payload.code) and bool(await _factor_check(user, limit, mfa.check_code(user, payload.code))), "otp"
    else:
        try:
            async with login_guard.hashing():
                ok = bool(payload.password) and await asyncio.to_thread(verify_password, payload.password, rec.get("password_hash"))
        except HTTPException:  # too busy to check: no password was tried, so the attempt doesn't count (as at sign-in)
            await login_guard.done(limit[2])
            raise
        method = "pwd"
    if not ok:  # 400, not 401: a wrong answer here mustn't sign the app out
        await governance.record("auth.step_up_failed", "Wrong code or password confirming a settings change",
                                entity_type="users", entity_id=user["id"])
        await _failed(user, limit)
        raise HTTPException(400, "That code isn't right." if has_totp else "That password isn't right.")
    await login_guard.clear(limit[0], limit[2])
    # Bound to the session's own generation (sv), and to the password just verified (or, with a code, the
    # session's own): a sign-out or password change racing this step-up ends the new token too.
    token, _ = await mfa.issue_token(
        user["id"], epoch_was=claims["sv"], refused=SIGNED_OUT, amr=[*(claims.get("amr") or ()), method],
        fid=claims.get("fid"), from_sid=claims.get("sid"),
        pwv=claims.get("pwv") if has_totp else password_version(rec.get("password_hash")))
    return {"token": token}


@router.get("/auth/mfa")
async def my_factors(request: Request, session: tuple = Depends(current_session)):
    """The signed-in user's second factors. `recent`: one was used in the last 10 minutes, so an admin change that
    asks for it (security_operators.step_up) goes straight through. The app asks first where a form follows."""
    user = session[0]
    rec, passkeys = await read_pair(db, lambda: mfa.get(user["id"]),
                                    lambda: db.passkeys.count_documents({"user_id": user["id"]}))
    return {"required": mfa.required(user), "totp": bool(rec.get("totp_secret")),
            "recent": recent_strong_auth((request.headers.get("authorization") or "")[7:]),
            "recovery_codes_left": len(rec.get("recovery_code_hashes") or []),
            "passkeys": passkeys}


@router.post("/auth/mfa/totp/setup")
async def totp_setup(session: tuple = Depends(recent_session)):
    return await mfa.start_totp(session[0], _setup_owner(session[1]))  # only this session can confirm it


@router.post("/auth/mfa/totp/confirm")
async def totp_confirm(payload: Code, request: Request, session: tuple = Depends(recent_session)):
    """Sets up or replaces the app, from the session that started the set-up, after a recent step-up; every other
    session ends and this device gets a new token."""
    limit = await _limit(session[0], request)
    codes, mark = await _factor_check(session[0], limit, mfa.confirm_totp(
        session[0], payload.code, _setup_owner(session[1]), session[1]))
    await login_guard.clear(limit[0], limit[2])
    return {"recovery_codes": codes, "token": await renewed(session, mark)}


@router.delete("/auth/mfa/totp")
async def totp_remove(session: tuple = Depends(recent_session)):
    _, mark = await mfa.remove_factor(*session)
    return {"ok": True, "token": await renewed(session, mark)}


@router.delete("/admin/users/{user_id}/mfa")
async def admin_reset_factors(user_id: str, session: tuple = Depends(recent_session)):
    """For someone who lost their phone or passkeys: removes all their passkeys and their authenticator app, and
    ends their sessions, sign-in tickets and challenges, together. An admin or manager then sets one up again
    straight after their next password sign-in. The admin needs a recent step-up too, and is checked again (still
    an admin, session still live) under the lock the reset takes (mfa.reset). Another admin's account is refused
    (409): that takes two security operators (routes/security_ops.py, reset-factors)."""
    admin, claims = session
    if admin.get("role") != "admin":
        raise HTTPException(403, "Admin access required")
    if user_id == admin["id"]:
        raise HTTPException(403, "Another admin has to reset your own sign-in factors.")
    return {"ok": True, "passkeys_removed": await mfa.reset(user_id, admin["id"], claims)}
