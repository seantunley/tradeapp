"""Admin API for the app's AI layer: which provider and model power the text AI, and the ChatGPT sign-in (a
test-only mode, see services/ai_settings.py).

    GET  /api/admin/ai                        provider, models, revision, ChatGPT connection status
    POST /api/admin/ai/chatgpt/start          {password}: start a sign-in, a code to enter at OpenAI
    POST /api/admin/ai/chatgpt/complete       {user_code}: poll it: pending | connected | expired | superseded
    POST /api/admin/ai/chatgpt/cancel         {password}: cancel a sign-in in progress
    POST /api/admin/ai/chatgpt/disconnect     {password}: forget it here, revoke it at OpenAI, back to the API key
    POST /api/admin/ai/chatgpt/retry-revoke   revoke replaced sign-ins OpenAI hasn't yet confirmed revoked
    GET  /api/admin/ai/models?provider=       the models the picker offers, and the current choice
    PUT  /api/admin/ai/settings               {provider?, model?, revision, password}: choose provider/model

Admin only, never cached, tokens never in a response. Every change:
  - re-checks the admin's PASSWORD, and, for a session signed in with a second factor (passkeys/MFA, #80), that
    it was checked in the last 10 minutes (`_confirm`); 5 wrong passwords in 10 minutes and it waits;
  - re-reads the account under the settings lock: demoted, suspended or deleted meanwhile and it is refused;
  - is on the audit trail (`ai.*` events).
A sign-in's code is shown only to the admin and session that started it (others see who and until when), and only
that session can complete it. A provider/model change names the revision it was made from: 409 if it moved.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import time
from typing import Literal, Optional

import jwt as pyjwt
from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

import governance
from core.auth import require_admin, verify_password
from core.config import JWT_SECRET
from core.db import db
from services import ai_settings, chatgpt_auth
from services.ai_settings import AiConfigError
from services.chatgpt_auth import ChatGptError, NotYours

STRONG_SECONDS = 600
WRONG_LIMIT, WRONG_WINDOW = 5, 600
_wrong: dict[str, list[float]] = {}  # ponytail: per server; a shared counter once more than one server runs


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/admin/ai", dependencies=[Depends(require_admin), Depends(_no_store)])

Provider = Literal["openai_api", "chatgpt"]


async def admin_session(current: dict = Depends(require_admin),
                        authorization: Optional[str] = Header(None)) -> tuple[dict, str, dict]:
    """(the admin, a fingerprint of this session's token, its claims): what a sign-in in progress is bound to."""
    token = (authorization or "").split(" ", 1)[-1]
    try:
        claims = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.PyJWTError:
        claims = {}
    return current, hashlib.sha256(token.encode()).hexdigest()[:32], claims


async def _confirm(session: tuple[dict, str, dict], password: str) -> dict:
    current, _, claims = session
    if "amr" in claims:  # signed in with passkeys/MFA (#80): the second factor must be recent too
        recent = time.time() - float(claims.get("auth_time") or 0) <= STRONG_SECONDS
        if not (recent and {"otp", "hwk"} & set(claims.get("amr") or [])):
            raise HTTPException(403, "Confirm with your passkey or authenticator code first, then try again.")
    now = time.time()
    attempts = [t for t in _wrong.get(current["id"], []) if now - t < WRONG_WINDOW]
    if len(attempts) >= WRONG_LIMIT:
        raise HTTPException(429, "Too many wrong passwords. Wait 10 minutes and try again.")
    user = await db.users.find_one({"id": current["id"]}, {"_id": 0, "password_hash": 1}) or {}
    if not await asyncio.to_thread(verify_password, password, user.get("password_hash")):
        _wrong[current["id"]] = attempts + [now]
        raise HTTPException(403, "That password is not correct.")
    _wrong.pop(current["id"], None)
    return current


async def _still_admin(current: dict) -> None:
    """Under the settings lock: the account as it is now."""
    if not await chatgpt_auth.still_admin(current["id"]):
        raise HTTPException(403, "Your account can no longer change the AI settings.")


def _state(conn: dict) -> str:
    if conn.get("state") == "expired":
        return "expired"
    if conn.get("state") != "connected":
        return "disconnected"
    return "connected" if ai_settings.decrypt(conn.get("token_enc")) else "unreadable"


def _status(doc: dict, me: Optional[tuple[dict, str, dict]] = None) -> dict:
    conn = doc.get("chatgpt") or {}
    pending = chatgpt_auth.pending_login(doc)
    account = conn.get("account_id") or ""
    provider = doc["provider"]
    login = None
    if pending:
        mine = bool(me) and pending["started_by"] == me[0]["id"] and pending["session"] == me[1]
        login = {"mine": mine, "started_by": pending.get("started_by_email"), "started_at": pending.get("started_at"),
                 "expires_at": chatgpt_auth._iso(pending["started_ts"] + chatgpt_auth.LOGIN_TTL_SEC),
                 **({"user_code": pending["user_code"], "verification_url": chatgpt_auth.VERIFICATION_URL} if mine else {})}
    return {
        "provider": provider,
        "model": doc["models"][provider],
        "models": doc["models"],
        "revision": doc["revision"],
        "openai_api": {"configured": bool(os.environ.get("OPENAI_API_KEY"))},
        "chatgpt": {
            "state": _state(conn),
            "email": conn.get("email"), "plan": conn.get("plan"),
            "account": f"…{account[-6:]}" if account else None,
            "connected_at": conn.get("connected_at"), "refreshed_at": conn.get("refreshed_at"),
            "expires_at": conn.get("expires_at"), "expired_at": conn.get("expired_at"),
            "login": login,
            "revoke_pending": chatgpt_auth.backlog_size(doc),
        },
        "config": {"can_store_tokens": ai_settings.encryption_ready(),
                   "subscription_enabled": ai_settings.subscription_enabled()},
    }


async def _current(me=None) -> dict:
    return _status(await ai_settings.load(), me)


class PasswordBody(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class CompleteBody(BaseModel):
    user_code: str = Field(min_length=1, max_length=64)


class SettingsBody(PasswordBody):
    provider: Optional[Provider] = None
    model: Optional[str] = Field(None, min_length=1, max_length=64)
    revision: int


@router.get("")
async def ai_status(me=Depends(admin_session)):
    return await _current(me)


@router.post("/chatgpt/start")
async def chatgpt_start(body: PasswordBody, me=Depends(admin_session)):
    current = await _confirm(me, body.password)
    try:
        return await chatgpt_auth.start_login(current, me[1])
    except NotYours as e:
        raise HTTPException(403, str(e))
    except AiConfigError as e:
        raise HTTPException(503, str(e))
    except ChatGptError as e:
        raise HTTPException(502, str(e))


@router.post("/chatgpt/complete")
async def chatgpt_complete(body: CompleteBody, me=Depends(admin_session)):
    try:
        state = await chatgpt_auth.complete_login(me[0], me[1], body.user_code.strip())
    except NotYours as e:
        raise HTTPException(403, str(e))
    except AiConfigError as e:
        raise HTTPException(503, str(e))
    except ChatGptError as e:
        raise HTTPException(502, str(e))
    return {"state": state, "retry_after_ms": chatgpt_auth.MIN_POLL_SEC * 1000, "status": await _current(me)}


@router.post("/chatgpt/cancel")
async def chatgpt_cancel(body: PasswordBody, me=Depends(admin_session)):
    current = await _confirm(me, body.password)
    try:
        cancelled = await chatgpt_auth.cancel_login(current)
    except NotYours as e:
        raise HTTPException(403, str(e))
    return {"cancelled": cancelled, "status": await _current(me)}


@router.post("/chatgpt/disconnect")
async def chatgpt_disconnect(body: PasswordBody, me=Depends(admin_session)):
    current = await _confirm(me, body.password)
    try:
        out = await chatgpt_auth.disconnect(current)
    except NotYours as e:
        raise HTTPException(403, str(e))
    return {**out, "status": await _current(me)}


@router.post("/chatgpt/retry-revoke")
async def chatgpt_retry_revoke(me=Depends(admin_session)):
    left = await chatgpt_auth.drain_backlog()
    return {"revoke_pending": left, "status": await _current(me)}


@router.get("/models")
async def ai_models(provider: Optional[Provider] = None):
    doc = await ai_settings.load()
    p = provider or doc["provider"]
    return {"provider": p, "current": doc["models"][p], "models": ai_settings.model_options(p)}


@router.put("/settings")
async def ai_update(body: SettingsBody, me=Depends(admin_session)):
    current = await _confirm(me, body.password)
    async with chatgpt_auth.locked():
        await _still_admin(current)
        doc = await ai_settings.load()
        if body.revision != doc["revision"]:
            raise HTTPException(409, "Someone else changed the AI settings meanwhile. They have been reloaded: check "
                                     "them and save again.")
        provider = body.provider or doc["provider"]
        if provider == "chatgpt" and not ai_settings.subscription_enabled():
            raise HTTPException(409, "ChatGPT subscription mode is switched off on this server.")
        if provider == "chatgpt" and _state(doc.get("chatgpt") or {}) != "connected":
            raise HTTPException(409, "Sign in with ChatGPT before choosing it as the AI provider.")
        if body.model is not None and body.model not in ai_settings.model_ids(provider):
            raise HTTPException(400, f"Unknown model for this provider: {body.model}")
        models = {**doc["models"], **({provider: body.model} if body.model is not None else {})}
        if provider != doc["provider"]:
            await governance.record("ai.provider_changed", f"AI provider changed from {doc['provider']} to {provider}",
                                    entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                                    details={"from": doc["provider"], "to": provider})
        if models[provider] != doc["models"][provider]:
            await governance.record("ai.model_changed", f"AI model for {provider} changed from "
                                    f"{doc['models'][provider]} to {models[provider]}",
                                    entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                                    details={"provider": provider, "from": doc["models"][provider],
                                             "to": models[provider]})
        await ai_settings.save({"provider": provider, "models": models}, bump="revision")
    return await _current(me)
