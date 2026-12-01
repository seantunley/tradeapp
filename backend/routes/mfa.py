"""Authenticator-app (TOTP) routes: the sign-in code step, forced set-up for admins and managers who have no second
factor yet, set-up and removal from the security settings, and an admin's reset of someone else's factors."""
from __future__ import annotations

import governance
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core import login_guard, mfa
from core.auth import get_current_user, require_admin
from core.db import db
from routes.auth import issue_session

router = APIRouter()


class Ticket(BaseModel):
    ticket: str = Field(max_length=100)


class TicketCode(Ticket):
    code: str = Field(max_length=40)


class Code(BaseModel):
    code: str = Field(max_length=40)


async def _ticket_user(ticket: str, kind: str) -> dict:
    t = await mfa.peek_challenge(ticket, kind)
    user = t and await db.users.find_one({"id": t["user_id"]})
    # An enrolment ticket only sets up a FIRST factor: once one exists, it can't be used to replace it.
    if not user or (kind == "mfa_enrol" and any(await mfa.factors(user["id"]))):
        raise HTTPException(401, "Your sign-in has expired. Enter your e-mail and password again.")
    return user


@router.post("/auth/mfa/verify")
async def verify_code(payload: TicketCode, request: Request):
    """Step two for an admin or manager: a code from their authenticator app, or a recovery code. Codes
    are limited like passwords, on their own key per account (5 in 15 minutes; 20 per address across all keys)."""
    user = await _ticket_user(payload.ticket, "mfa_code")
    ip, key = governance.request_ip(request) or "unknown", f"mfa:{user['id']}"
    await login_guard.reserve(key, ip)
    kind = await mfa.check_code(user, payload.code)
    if not kind:
        await governance.record("auth.mfa_code_failed", "Wrong sign-in code", entity_type="users", entity_id=user["id"])
        await login_guard.failed(key, ip, user)
        raise HTTPException(401, "That code isn't right. Try the current code from your authenticator app.")
    if not await mfa.take_challenge(payload.ticket, "mfa_code"):  # used once, even by two requests at the same time
        raise HTTPException(401, "Your sign-in has expired. Enter your e-mail and password again.")
    if kind == "recovery":
        await governance.record("auth.recovery_code_used", "Signed in with a recovery code", entity_type="users",
                                entity_id=user["id"])
    return await issue_session(user, kind)


@router.post("/auth/mfa/enrol/start")
async def forced_enrol_start(payload: Ticket):
    """An admin or manager with no second factor, straight after their password: set up an authenticator app."""
    user = await _ticket_user(payload.ticket, "mfa_enrol")
    return await mfa.start_totp(user)


@router.post("/auth/mfa/enrol/confirm")
async def forced_enrol_confirm(payload: TicketCode):
    user = await _ticket_user(payload.ticket, "mfa_enrol")
    codes = await mfa.confirm_totp(user, payload.code)
    if not await mfa.take_challenge(payload.ticket, "mfa_enrol"):
        raise HTTPException(401, "Your sign-in has expired. Enter your e-mail and password again.")
    return {**await issue_session(user, "totp_enrolment"), "recovery_codes": codes}


@router.get("/auth/mfa")
async def my_factors(current: dict = Depends(get_current_user)):
    rec = await mfa.get(current["id"])
    return {"required": mfa.required(current), "totp": bool(rec.get("totp_secret")),
            "recovery_codes_left": len(rec.get("recovery_code_hashes") or []),
            "passkeys": await db.passkeys.count_documents({"user_id": current["id"]})}


@router.post("/auth/mfa/totp/setup")
async def totp_setup(current: dict = Depends(get_current_user)):
    return await mfa.start_totp(current)


@router.post("/auth/mfa/totp/confirm")
async def totp_confirm(payload: Code, current: dict = Depends(get_current_user)):
    return {"recovery_codes": await mfa.confirm_totp(current, payload.code)}


@router.delete("/auth/mfa/totp")
async def totp_remove(current: dict = Depends(get_current_user)):
    await mfa.refuse_if_last(current, removing="totp")
    await mfa.remove_totp(current["id"])
    await governance.record("auth.totp_removed", "Authenticator app removed", entity_type="users", entity_id=current["id"])
    return {"ok": True}


@router.delete("/admin/users/{user_id}/mfa")
async def admin_reset_factors(user_id: str, admin: dict = Depends(require_admin)):
    """For someone who lost their phone or passkeys: removes all their passkeys and their authenticator app. An
    admin or manager then sets one up again straight after their next password sign-in."""
    if user_id == admin["id"]:
        raise HTTPException(403, "Another admin has to reset your own sign-in factors.")
    target = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "email": 1, "dealership_id": 1})
    if not target:
        raise HTTPException(404, "User not found")
    removed = (await db.passkeys.delete_many({"user_id": user_id})).deleted_count
    await mfa.remove_totp(user_id)
    await governance.record("auth.mfa_reset", f"Sign-in factors reset for {target['email']}", entity_type="users",
                            entity_id=user_id, dealership_id=target.get("dealership_id"),
                            details={"passkeys_removed": removed})
    return {"ok": True, "passkeys_removed": removed}
