"""Passkey routes: sign in with a passkey alone, and list / add (named) / remove your own passkeys (core.passkeys).
Unfinished passkey sign-ins are limited per address (login_guard: 5 in 15 minutes); each verify uses up one of
those challenges, so verifying is limited by the same count. Adding or removing a passkey needs a recent password
or factor (step-up)."""
from __future__ import annotations

from typing import Any

import governance
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from core import login_guard, mfa, passkeys
from core.auth import get_current_user, recent_session
from core.db import db
from routes.auth import issue_session
from routes.mfa import renewed

router = APIRouter()


class PasskeyResponse(BaseModel):
    challenge_id: str = Field(max_length=100)
    credential: dict[str, Any]


class NewPasskey(PasskeyResponse):
    name: str = Field("", max_length=60)


def _key(request: Request) -> tuple[str, str]:
    ip = governance.request_ip(request) or "unknown"
    return f"passkey:{ip}", ip


@router.post("/auth/passkey/options")
async def passkey_sign_in_options(request: Request):
    key, ip = _key(request)
    attempt = await login_guard.reserve(key, ip)
    await login_guard.failed(key, ip, None, attempt)  # stays counted until a passkey sign-in from here succeeds
    return await passkeys.authentication_options()


@router.post("/auth/passkey/verify")
async def passkey_sign_in(payload: PasskeyResponse, request: Request):
    user, passkey_id = await passkeys.authenticate(payload.challenge_id, payload.credential)
    session = await issue_session(user, "passkey", passkey_id=passkey_id)
    await login_guard.clear(_key(request)[0])
    return session


@router.get("/auth/passkeys")
async def my_passkeys(current: dict = Depends(get_current_user)):
    rows = await db.passkeys.find({"user_id": current["id"]}, {"_id": 0}).sort("created_at", 1).to_list(passkeys.MAX_PER_USER)
    return {"passkeys": [passkeys.public(p) for p in rows]}


@router.post("/auth/passkeys/register/options")
async def passkey_register_options(session: tuple = Depends(recent_session)):
    return await passkeys.registration_options(session[0])  # the challenge (3 minutes) carries the step-up on


@router.post("/auth/passkeys/register/verify")
async def passkey_register(payload: NewPasskey, current: dict = Depends(get_current_user)):
    added = await passkeys.register(current, payload.challenge_id, payload.credential, payload.name)
    await governance.record("auth.passkey_added", f"Passkey added: {added['name']}", entity_type="users",
                            entity_id=current["id"], details={"passkey_id": added["id"]})
    return {"passkey": added}


@router.delete("/auth/passkeys/{passkey_id}")
async def remove_passkey(passkey_id: str, session: tuple = Depends(recent_session)):
    """Ends every session of the account; this device gets a new one (`token`)."""
    _, mark = await mfa.remove_factor(session[0], passkey_id)
    return {"ok": True, "token": await renewed(session, mark)}
