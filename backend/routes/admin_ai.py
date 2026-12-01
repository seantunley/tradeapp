"""Admin API for the app's AI layer: which provider and model power the text AI, and the ChatGPT sign-in (a
test-only mode that serves only the admin who connected it, see services/ai_settings.py).

    GET  /api/admin/ai                        provider, models, revision, ChatGPT connection status
    POST /api/admin/ai/chatgpt/start          start a sign-in: a code to enter at OpenAI
    POST /api/admin/ai/chatgpt/complete       {user_code}: poll it: pending | connected | expired | superseded
    POST /api/admin/ai/chatgpt/cancel         cancel a sign-in in progress
    POST /api/admin/ai/chatgpt/disconnect     forget it here, revoke it at OpenAI, back to the API key
    POST /api/admin/ai/chatgpt/retry-revoke   revoke replaced sign-ins OpenAI hasn't yet confirmed revoked
    GET  /api/admin/ai/models?provider=       the models the picker offers, and the current choice
    PUT  /api/admin/ai/settings               {provider?, model?, revision}: choose provider/model

Admin only, never cached, tokens never in a response. Every change (and every poll) is held to the one operator
model (routes/security_operators, #85): a security operator whose passkey or authenticator-code sign-in is within
10 minutes, no password fallback; otherwise 428 and the cockpit asks for the passkey or code (POST
/api/auth/step-up), then retries. The same predicate is checked again on the actor's locked row inside every
write (chatgpt_auth._actor_ok). A sign-in's code is shown only to the session that started it. A provider/model
change names the revision it was made from: 409 if it moved. Every change is on the audit trail (`ai.*`).
"""
from __future__ import annotations

import os
import time
from typing import Literal, Optional

import jwt as pyjwt
from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

import governance
from core.auth import recent_strong_auth, require_admin
from core.config import JWT_SECRET
from services import ai_settings, chatgpt_auth
from services.ai_settings import AiConfigError
from services.chatgpt_auth import ChatGptError, NotYours

STEP_UP = "Confirm with your passkey or authenticator code first, then try again."


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/admin/ai", dependencies=[Depends(require_admin), Depends(_no_store)])

Provider = Literal["openai_api", "chatgpt"]


async def admin_session(current: dict = Depends(require_admin),
                        authorization: Optional[str] = Header(None)) -> dict:
    """The admin, their session's claims and token, and a fingerprint of the token: what a sign-in is bound to."""
    token = (authorization or "").split(" ", 1)[-1]
    try:
        claims = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.PyJWTError:
        claims = {}
    # The session a sign-in is bound to: this admin's session generation, which stays the same across a step-up
    # (a renewed token) and ends with a sign-out everywhere. (Not the token's hash: that changes on every renewal.)
    return {"user": current, "claims": claims, "token": token, "session": f"{current['id']}:{claims.get('sv')}"}


async def operator_any_age(who: dict = Depends(admin_session)) -> dict:
    """For polling a sign-in: a security operator; the second factor's age is checked inside, against when that
    sign-in was started (it can outlast the 10 minutes), so the poll doesn't stop on a 428."""
    if not who["user"].get("security_operator"):
        raise HTTPException(403, "Security operator permission is needed to change the AI. Ask another admin to grant it.")
    return who


async def operator(who: dict = Depends(admin_session)) -> dict:
    """At the door: a security operator with a recent passkey or authenticator code (428 asks for one). Checked
    again on the locked row inside the write."""
    if not who["user"].get("security_operator"):
        raise HTTPException(403, "Security operator permission is needed to change the AI. Ask another admin to grant it.")
    if not recent_strong_auth(who["token"]):
        raise HTTPException(428, STEP_UP)
    return who


def _state(conn: dict) -> str:
    if conn.get("state") == "expired":
        return "expired"
    if conn.get("state") != "connected":
        return "disconnected"
    if not ai_settings.decrypt(conn.get("token_enc")):
        return "unreadable"
    # Past its stated expiry: not usable as it stands. It renews on the next request (or reports why it can't).
    return "connected" if float(conn.get("expires_ts") or 0) > time.time() else "renewal_due"


def _status(doc: dict, me: Optional[dict] = None) -> dict:
    conn = doc.get("chatgpt") or {}
    pending = chatgpt_auth.pending_login(doc)
    account = conn.get("account_id") or ""
    provider = doc["provider"]
    login = None
    if pending:
        mine = bool(me) and pending["started_by"] == me["user"]["id"] and pending["session"] == me["session"]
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
            "serves": conn.get("connected_by_email"),  # the only account whose own AI requests use the subscription
            "revoke_pending": len(chatgpt_auth.backlog(doc)),
        },
        "config": {"can_store_tokens": ai_settings.encryption_ready(),
                   "subscription_enabled": ai_settings.subscription_enabled()},
    }


async def _current(me=None) -> dict:
    return _status(await ai_settings.load(), me)


class CompleteBody(BaseModel):
    user_code: str = Field(min_length=1, max_length=64)


class SettingsBody(BaseModel):
    provider: Optional[Provider] = None
    model: Optional[str] = Field(None, min_length=1, max_length=64)
    revision: int


def _refused(e: Exception) -> HTTPException:
    if isinstance(e, NotYours):
        return HTTPException(403, str(e))
    if isinstance(e, AiConfigError):
        return HTTPException(503, str(e))
    return HTTPException(502, str(e))


@router.get("")
async def ai_status(me=Depends(admin_session)):
    return await _current(me)


@router.post("/chatgpt/start")
async def chatgpt_start(who=Depends(operator)):
    try:
        return await chatgpt_auth.start_login(who)
    except (NotYours, AiConfigError, ChatGptError) as e:
        raise _refused(e)


@router.post("/chatgpt/complete")
async def chatgpt_complete(body: CompleteBody, who=Depends(operator_any_age)):
    try:
        state = await chatgpt_auth.complete_login(who, body.user_code.strip())
    except (NotYours, AiConfigError, ChatGptError) as e:
        raise _refused(e)
    return {"state": state, "retry_after_ms": chatgpt_auth.MIN_POLL_SEC * 1000, "status": await _current(who)}


@router.post("/chatgpt/cancel")
async def chatgpt_cancel(who=Depends(operator)):
    try:
        cancelled = await chatgpt_auth.cancel_login(who)
    except NotYours as e:
        raise _refused(e)
    return {"cancelled": cancelled, "status": await _current(who)}


@router.post("/chatgpt/disconnect")
async def chatgpt_disconnect(who=Depends(operator)):
    try:
        out = await chatgpt_auth.disconnect(who)
    except NotYours as e:
        raise _refused(e)
    return {**out, "status": await _current(who)}


@router.post("/chatgpt/retry-revoke")
async def chatgpt_retry_revoke(who=Depends(operator)):
    try:
        left = await chatgpt_auth.drain_backlog(who)
    except NotYours as e:
        raise _refused(e)
    await governance.record("ai.chatgpt_revoke_retried", "Retried revoking replaced ChatGPT sign-ins",
                            entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID, details={"left": left})
    return {**await chatgpt_auth.backlog_state(left), "status": await _current(who)}


@router.get("/models")
async def ai_models(provider: Optional[Provider] = None):
    doc = await ai_settings.load()
    p = provider or doc["provider"]
    return {"provider": p, "current": doc["models"][p], "models": ai_settings.model_options(p)}


@router.put("/settings")
async def ai_update(body: SettingsBody, who=Depends(operator)):
    async with chatgpt_auth.locked():
        try:
            await chatgpt_auth._actor_ok(who)
        except NotYours as e:
            raise _refused(e)
        doc = await ai_settings.load()
        if body.revision != doc["revision"]:
            raise HTTPException(409, "Someone else changed the AI settings meanwhile. They have been reloaded: check "
                                     "them and save again.")
        provider = body.provider or doc["provider"]
        if provider == "chatgpt" and not ai_settings.subscription_enabled():
            raise HTTPException(409, "ChatGPT subscription mode is switched off on this server.")
        if provider == "chatgpt" and _state(doc.get("chatgpt") or {}) not in ("connected", "renewal_due"):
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
    return await _current(who)
