"""Passkey routes: sign in with a passkey alone, and list / add (named) / remove your own passkeys (core.passkeys)."""
from __future__ import annotations

from typing import Any

import governance
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core import mfa, passkeys
from core.auth import get_current_user
from core.db import db
from routes.auth import issue_session

router = APIRouter()


class PasskeyResponse(BaseModel):
    challenge_id: str = Field(max_length=100)
    credential: dict[str, Any]


class NewPasskey(PasskeyResponse):
    name: str = Field("", max_length=60)


@router.post("/auth/passkey/options")
async def passkey_sign_in_options():
    return await passkeys.authentication_options()


@router.post("/auth/passkey/verify")
async def passkey_sign_in(payload: PasskeyResponse):
    user = await passkeys.authenticate(payload.challenge_id, payload.credential)
    return await issue_session(user, "passkey")


@router.get("/auth/passkeys")
async def my_passkeys(current: dict = Depends(get_current_user)):
    rows = await db.passkeys.find({"user_id": current["id"]}, {"_id": 0}).sort("created_at", 1).to_list(passkeys.MAX_PER_USER)
    return {"passkeys": [passkeys.public(p) for p in rows]}


@router.post("/auth/passkeys/register/options")
async def passkey_register_options(current: dict = Depends(get_current_user)):
    return await passkeys.registration_options(current)


@router.post("/auth/passkeys/register/verify")
async def passkey_register(payload: NewPasskey, current: dict = Depends(get_current_user)):
    added = await passkeys.register(current, payload.challenge_id, payload.credential, payload.name)
    await governance.record("auth.passkey_added", f"Passkey added: {added['name']}", entity_type="users",
                            entity_id=current["id"], details={"passkey_id": added["id"]})
    return {"passkey": added}


@router.delete("/auth/passkeys/{passkey_id}")
async def remove_passkey(passkey_id: str, current: dict = Depends(get_current_user)):
    pk = await db.passkeys.find_one({"id": passkey_id, "user_id": current["id"]}, {"_id": 0})
    if not pk:
        raise HTTPException(404, "Passkey not found")
    await mfa.refuse_if_last(current, removing="passkey")
    await db.passkeys.delete_one({"id": passkey_id, "user_id": current["id"]})
    await governance.record("auth.passkey_removed", f"Passkey removed: {pk.get('name')}", entity_type="users",
                            entity_id=current["id"], details={"passkey_id": passkey_id})
    return {"ok": True}
