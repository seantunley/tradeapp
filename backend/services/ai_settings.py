"""Which AI provider and model power the app's text AI, and the encryption of the ChatGPT sign-in at rest.

One document, `ai_settings` / id "ai":

    provider        "openai_api" (OPENAI_API_KEY, pay per token, the default) or "chatgpt" (an admin's ChatGPT
                    subscription, see services/chatgpt_auth.py)
    models          {"openai_api": "...", "chatgpt": "..."}: the model chosen for each provider
    chatgpt         the connection: account_id, email, plan, connected_at, expires_at, state, and `token_enc`
                    (the access/refresh pair, Fernet-encrypted). Never returned by any API.
    chatgpt_login   a sign-in in progress: started_at and `login_token_enc` (device id + user code, encrypted:
                    whoever holds both can finish the sign-in and receive the tokens)

Tokens are encrypted with AI_TOKEN_ENCRYPTION_KEY (a Fernet key). Production refuses to store a sign-in without
it; development and tests fall back to a key derived from JWT_SECRET so a local run works and still never writes
a raw token. Field names containing "token" are also redacted from the audit trail by governance.sanitize.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

from core import config
from core.db import db
from services import chatgpt_protocol as proto

COLLECTION = "ai_settings"
DOC_ID = "ai"
PROVIDERS = ("openai_api", "chatgpt")
DEFAULT_MODELS = {"openai_api": "gpt-5.2", "chatgpt": proto.DEFAULT_MODEL}
# The API key path's picker: the model the app has always used. Add API models here when the app should offer
# them (and rebuild the AI Layer PDF).
API_MODELS: list[tuple[str, str]] = [("gpt-5.2", "GPT-5.2 (current default)")]


class AiConfigError(RuntimeError):
    """The server is not configured to hold a ChatGPT sign-in (no or bad encryption key, no client id)."""


class AiUnavailable(RuntimeError):
    """An AI call can't be made right now, and why, worded for the person who sees it ("AI unavailable: ...")."""

    def __init__(self, reason: str):
        super().__init__(f"AI unavailable: {reason}")


def _fernet() -> Fernet:
    key = os.environ.get("AI_TOKEN_ENCRYPTION_KEY", "").strip()
    if key:
        try:
            return Fernet(key)
        except (ValueError, TypeError):
            raise AiConfigError("AI_TOKEN_ENCRYPTION_KEY is not a valid Fernet key (generate one with "
                                "`python -c \"from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())\"`).")
    if config.IS_PRODUCTION:
        raise AiConfigError("Refusing to store a ChatGPT sign-in: AI_TOKEN_ENCRYPTION_KEY is not set.")
    # ponytail: dev/test only. Production never reaches this line.
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"tradeapp-ai-tokens:" + config.JWT_SECRET.encode()).digest()))


def encryption_ready() -> bool:
    try:
        _fernet()
        return True
    except AiConfigError:
        return False


def encrypt(value: dict) -> str:
    return _fernet().encrypt(json.dumps(value).encode()).decode()


def decrypt(blob: Optional[str]) -> Optional[dict]:
    """The decrypted value, or None when there is none or it can't be read (key changed: sign in again)."""
    if not blob:
        return None
    try:
        return json.loads(_fernet().decrypt(blob.encode()))
    except (InvalidToken, ValueError, AiConfigError):
        return None


async def load() -> dict:
    doc = await db[COLLECTION].find_one({"id": DOC_ID}, {"_id": 0}) or {"id": DOC_ID}
    doc.setdefault("provider", "openai_api")
    doc["models"] = {**DEFAULT_MODELS, **(doc.get("models") or {})}
    return doc


async def save(fields: dict) -> None:
    await db[COLLECTION].update_one({"id": DOC_ID}, {"$set": fields}, upsert=True)


def model_options(provider: str) -> list[dict]:
    table = proto.MODELS if provider == "chatgpt" else API_MODELS
    return [{"id": m, "label": label, "default": m == DEFAULT_MODELS[provider]} for m, label in table]


def model_ids(provider: str) -> list[str]:
    return [m["id"] for m in model_options(provider)]
