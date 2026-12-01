"""Admin API for the app's AI layer: which provider and model power the text AI, and the ChatGPT sign-in.

    GET  /api/admin/ai                       provider, models, OpenAI key present?, ChatGPT connection status
    POST /api/admin/ai/chatgpt/start         start a ChatGPT sign-in: a code to enter at OpenAI
    POST /api/admin/ai/chatgpt/complete      poll the sign-in {user_code}: pending | connected | expired | superseded
    POST /api/admin/ai/chatgpt/disconnect    revoke at OpenAI, forget here, provider back to the API key
    GET  /api/admin/ai/models?provider=      the models the picker offers, and the current choice
    PUT  /api/admin/ai/settings              {provider?, model?}: choose the provider and/or its model

Admin only, never cached. Tokens never leave the server: no response carries them. Every change of provider or
model and every connect/disconnect is on the audit trail (governance.record, `ai.*` events).
"""
from __future__ import annotations

import os
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

import governance
from core.auth import require_admin
from services import ai_settings, chatgpt_auth
from services.ai_settings import AiConfigError
from services.chatgpt_auth import ChatGptError


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/admin/ai", dependencies=[Depends(require_admin), Depends(_no_store)])

Provider = Literal["openai_api", "chatgpt"]


def _status(doc: dict) -> dict:
    conn = doc.get("chatgpt") or {}
    if conn.get("state") == "connected" and conn.get("token_enc"):
        state = "connected"
    elif conn.get("state") == "expired":
        state = "expired"
    else:
        state = "disconnected"
    pending = chatgpt_auth.pending_login(doc)
    account = conn.get("account_id") or ""
    provider = doc["provider"]
    return {
        "provider": provider,
        "model": doc["models"][provider],
        "models": doc["models"],
        "openai_api": {"configured": bool(os.environ.get("OPENAI_API_KEY"))},
        "chatgpt": {
            "state": state,
            "email": conn.get("email"), "plan": conn.get("plan"),
            "account": f"…{account[-6:]}" if account else None,
            "connected_at": conn.get("connected_at"), "refreshed_at": conn.get("refreshed_at"),
            "expires_at": conn.get("expires_at"), "expired_at": conn.get("expired_at"),
            "login": {"user_code": pending["user_code"], "verification_url": chatgpt_auth.VERIFICATION_URL,
                      "expires_at": chatgpt_auth._iso(pending["started_ts"] + chatgpt_auth.LOGIN_TTL_SEC)} if pending else None,
        },
        "config": {"can_store_tokens": ai_settings.encryption_ready(),
                   "sign_in_configured": bool(os.environ.get("CHATGPT_OAUTH_CLIENT_ID", "").strip())},
    }


async def _current() -> dict:
    return _status(await ai_settings.load())


@router.get("")
async def ai_status():
    return await _current()


@router.post("/chatgpt/start")
async def chatgpt_start():
    try:
        return await chatgpt_auth.start_login()
    except AiConfigError as e:
        raise HTTPException(503, str(e))
    except ChatGptError as e:
        raise HTTPException(502, str(e))


class CompleteBody(BaseModel):
    user_code: str = Field(min_length=1, max_length=64)


@router.post("/chatgpt/complete")
async def chatgpt_complete(body: CompleteBody):
    try:
        state = await chatgpt_auth.complete_login(body.user_code.strip())
    except AiConfigError as e:
        raise HTTPException(503, str(e))
    except ChatGptError as e:
        raise HTTPException(502, str(e))
    return {"state": state, "status": await _current()}


@router.post("/chatgpt/disconnect")
async def chatgpt_disconnect():
    revoked = await chatgpt_auth.disconnect()
    return {"revoked": revoked, "status": await _current()}


@router.get("/models")
async def ai_models(provider: Optional[Provider] = None):
    doc = await ai_settings.load()
    p = provider or doc["provider"]
    return {"provider": p, "current": doc["models"][p], "models": ai_settings.model_options(p)}


class SettingsBody(BaseModel):
    provider: Optional[Provider] = None
    model: Optional[str] = Field(None, min_length=1, max_length=64)


@router.put("/settings")
async def ai_update(body: SettingsBody):
    async with chatgpt_auth.locked():
        doc = await ai_settings.load()
        provider = body.provider or doc["provider"]
        if provider == "chatgpt" and _status(doc)["chatgpt"]["state"] != "connected":
            raise HTTPException(409, "Sign in with ChatGPT before choosing it as the AI provider.")
        if body.model is not None and body.model not in ai_settings.model_ids(provider):
            raise HTTPException(400, f"Unknown model for this provider: {body.model}")
        target = {"id": ai_settings.DOC_ID, **doc, "provider": provider}
        if body.model is not None:
            target["models"] = {**doc["models"], provider: body.model}
        if provider != doc["provider"]:
            await governance.record("ai.provider_changed", f"AI provider changed from {doc['provider']} to {provider}",
                                    entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                                    details={"from": doc["provider"], "to": provider})
        if target["models"][provider] != doc["models"][provider]:
            await governance.record("ai.model_changed", f"AI model for {provider} changed from "
                                    f"{doc['models'][provider]} to {target['models'][provider]}",
                                    entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                                    details={"provider": provider, "from": doc["models"][provider],
                                             "to": target["models"][provider]})
        await ai_settings.save({"provider": provider, "models": target["models"]})
    return await _current()
