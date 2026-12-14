"""Which AI provider and model power the app's text AI, what that AI may be used for, and the encryption of the
ChatGPT sign-in at rest.

One document, `ai_settings` / id "ai":

    provider        "openai_api" (OPENAI_API_KEY, pay per token, the default), "anthropic_api" (Claude, pay per
                    token, see services/anthropic_client.py) or "chatgpt" (an admin's ChatGPT subscription, see
                    services/chatgpt_auth.py)
    models          {"openai_api": "...", "chatgpt": "...", "anthropic_api": "..."}: the model chosen for each
    anthropic       the Anthropic API key loaded in the cockpit: `api_key_enc` (encrypted, never returned), last4,
                    set_at, set_by_email
    revision        bumped by every change of provider or model: a change must name the revision it was made
                    from, so two admins can't silently overwrite each other (409 instead)
    generation      bumped by every sign-in started, connected, cancelled or disconnected: a sign-in or renewal
                    finishing after any of those is stale and is revoked, never saved
    chatgpt         the connection: account_id, email, plan, connected_at, expires_at, state, generation and
                    `token_enc` (the access/refresh pair, encrypted). Never returned by any API.
    chatgpt_login   a sign-in in progress, bound to the admin and session that started it
    revoke_backlog  sign-ins replaced or disconnected but not yet confirmed revoked at OpenAI (encrypted)

THE SUBSCRIPTION IS FOR TESTING. Where it is allowed (local runs and the hosted development server, APP_STAGE=
development, unless AI_CHATGPT_SUBSCRIPTION is set off), provider "chatgpt" answers every user's AI requests on the
connecting admin's plan, so the owner can test every screen (owner's decision, 5 December 2026; personal-use terms
are the owner's call). The commercial service runs on the API key: the mode is refused there (APP_ENV=production and
APP_STAGE=production) whatever the setting says. Switched off, the connecting admin's requests are refused plainly,
never moved to another provider, and everyone else's use the API key.

Tokens are encrypted with AI_TOKEN_ENCRYPTION_KEY: one Fernet key, or several separated by commas to rotate (the
first encrypts, any decrypts). Production refuses to store a sign-in without it; development and tests fall back
to a key derived from JWT_SECRET, so a local run works and still never writes a raw token.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from core import config
from core.db import db
from services import chatgpt_protocol as proto

COLLECTION = "ai_settings"
DOC_ID = "ai"
PROVIDERS = ("openai_api", "chatgpt", "anthropic_api")
DEFAULT_MODELS = {"openai_api": "gpt-5.2", "chatgpt": proto.DEFAULT_MODEL, "anthropic_api": "claude-opus-5-5"}
# The API key path's picker: the model the app has always used. Add API models here when the app should offer
# them (and rebuild the AI Layer PDF).
API_MODELS: list[tuple[str, str]] = [("gpt-5.2", "GPT-5.2 (current default)")]
# Claude's picker (services/anthropic_client.py).
CLAUDE_MODELS: list[tuple[str, str]] = [
    ("claude-opus-5-5", "Claude Opus 5.5 (most capable)"),
    ("claude-sonnet-5-5", "Claude Sonnet 5.5 (faster, lower cost)"),
    ("claude-haiku-5-5", "Claude Haiku 5.5 (fastest, lowest cost)"),
]
# Licence-disc photo reading runs on Gemini (GEMINI_API_KEY), outside the text-AI providers above. Its model is
# `models.gemini` in this document when set, else GEMINI_MODEL, else this. Google retired gemini-2.5-flash
# (shutdown 1 December 2026); 3.8 Flash is its current stable Flash model.
VISION_DEFAULT_MODEL = "gemini-3.8-flash"

# What the text AI may be used for, and the data each sends. Only these run on the subscription provider; a call
# without one of them is refused there (llm_compat). Each sends vehicle data only: make, model, year, mileage,
# condition, specs, VIN and market values, never a seller's name, contact details or ID (test_ai_provider checks).
PURPOSES = {
    "market_analysis": "vehicle data and market values",
    "tyre_estimate": "vehicle data",
    "vehicle_insights": "vehicle data and specs",
    "ad_blurb": "vehicle data",
    "photo_view": "one photo of the car, at 640 px, with no name or reference (services/photo_view.py)",
}
# The only purposes whose pictures may go to the subscription provider (owner's decision, 14 December 2026, #1036: the
# photo view check, where the subscription is allowed at all).
SUBSCRIPTION_IMAGES = {"photo_view"}


class AiConfigError(RuntimeError):
    """The server is not configured to hold a ChatGPT sign-in (no or bad encryption key, mode switched off)."""


class AiUnavailable(RuntimeError):
    """An AI call can't be made right now, and why, worded for the person who sees it ("AI unavailable: ...").
    The reason is always our own wording: never text from the provider, which may echo the input."""

    def __init__(self, reason: str):
        super().__init__(f"AI unavailable: {reason}")


def subscription_enabled() -> bool:
    """Never on the commercial service, whatever the setting says (it is personal testing; production uses the
    API key). Elsewhere, including the hosted development server, on unless AI_CHATGPT_SUBSCRIPTION is set off."""
    if config.IS_PRODUCTION and config.APP_STAGE == "production":
        return False
    return os.environ.get("AI_CHATGPT_SUBSCRIPTION", "").strip().lower() not in ("off", "0", "false", "no")


def credential_keys() -> list[Fernet]:
    """Keep the order visible to maintenance so each old key can be counted separately."""
    keys = [k.strip() for k in os.environ.get("AI_TOKEN_ENCRYPTION_KEY", "").split(",") if k.strip()]
    if keys:
        try:
            return [Fernet(k) for k in keys]
        except (ValueError, TypeError):
            raise AiConfigError("AI_TOKEN_ENCRYPTION_KEY is not a valid Fernet key (generate one with "
                                "`python -c \"from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())\"`).")
    if config.IS_PRODUCTION:
        raise AiConfigError("Refusing to store a ChatGPT sign-in: AI_TOKEN_ENCRYPTION_KEY is not set.")
    # ponytail: dev/test only. Production never reaches this line.
    return [Fernet(base64.urlsafe_b64encode(
        hashlib.sha256(b"tradeapp-ai-tokens:" + config.JWT_SECRET.encode()).digest()))]


def _fernet() -> MultiFernet:
    return MultiFernet(credential_keys())


def encryption_ready() -> bool:
    try:
        _fernet()
        return True
    except AiConfigError:
        return False


def encrypt(value) -> str:
    return _fernet().encrypt(json.dumps(value).encode()).decode()


def decrypt(blob: Optional[str]):
    """Missing means unconfigured. Corruption cannot silently drop an outstanding revocation or login."""
    if blob is None:
        return None
    try:
        return json.loads(_fernet().decrypt(blob.encode()))
    except (InvalidToken, ValueError, AttributeError, TypeError, AiConfigError):
        config.logger.error("Stored credential failed verification")
        raise AiConfigError("A stored credential could not be verified.") from None


async def load() -> dict:
    doc = await db[COLLECTION].find_one({"id": DOC_ID}, {"_id": 0}) or {"id": DOC_ID}
    doc.setdefault("provider", "openai_api")
    doc.setdefault("revision", 0)
    doc.setdefault("generation", 0)
    doc["models"] = {**DEFAULT_MODELS, **(doc.get("models") or {})}
    return doc


async def vision_model() -> str:
    """The Gemini model that reads licence-disc photos (see VISION_DEFAULT_MODEL)."""
    stored = (((await db[COLLECTION].find_one({"id": DOC_ID}, {"_id": 0})) or {}).get("models") or {}).get("gemini")
    return stored or os.environ.get("GEMINI_MODEL", "").strip() or VISION_DEFAULT_MODEL


async def save(fields: dict, *, bump=None) -> None:
    """Write `fields`; `bump` ("revision", "generation" or both as a tuple) also moves those counters on."""
    update: dict = {"$set": fields}
    if bump:
        update["$inc"] = {b: 1 for b in ((bump,) if isinstance(bump, str) else bump)}
    await db[COLLECTION].update_one({"id": DOC_ID}, update, upsert=True)


def model_options(provider: str) -> list[dict]:
    table = {"chatgpt": proto.MODELS, "anthropic_api": CLAUDE_MODELS}.get(provider, API_MODELS)
    return [{"id": m, "label": label, "default": m == DEFAULT_MODELS[provider]} for m, label in table]


def model_ids(provider: str) -> list[str]:
    return [m["id"] for m in model_options(provider)]


async def check_deployment() -> Optional[str]:
    """At startup: on the commercial service the provider must be the API key. A settings document carried over
    from a test database with "chatgpt" chosen would refuse its owner's requests, so say so loudly (cockpit > AI fixes
    it). The hosted development server (APP_STAGE=development) may use the subscription: it is allowed there
    (subscription_enabled) and serves every user, so it is no fault."""
    if not config.IS_PRODUCTION:
        return None
    doc = await load()
    if doc["provider"] == "chatgpt":
        # Allowed here, it serves every user (llm_compat): nothing missing. Refused here: say so.
        return None if subscription_enabled() else (
            "AI provider is set to the ChatGPT subscription, which production refuses: choose the OpenAI API key "
            "in cockpit > AI.")
    if doc["provider"] == "anthropic_api":
        if not ((doc.get("anthropic") or {}).get("api_key_enc") or os.environ.get("ANTHROPIC_API_KEY")):
            return "AI provider is Claude but no Anthropic API key is loaded: load one in cockpit > AI."
        return None
    if not os.environ.get("OPENAI_API_KEY"):
        return "OPENAI_API_KEY is not set: the AI features report unavailable until it is."
    return None
