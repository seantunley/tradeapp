"""Signing the app into an admin's ChatGPT subscription, and keeping that sign-in usable.

The flow is OpenAI's device-code sign-in, as used by the Codex CLI and OpenClaw (ported from the owner's CRM,
src/lib/codex.ts):

    start     POST auth.openai.com/api/accounts/deviceauth/usercode   -> a user code the admin types at
              auth.openai.com/codex/device, signed in with their ChatGPT account
    complete  POST .../deviceauth/token (polled by the cockpit)        -> 403/404 until approved, then an
              authorization code + PKCE verifier, exchanged at /oauth/token for access + refresh tokens
    refresh   POST /oauth/token grant_type=refresh_token               -> a new pair (the refresh token is SINGLE-USE)
    revoke    POST /oauth/revoke on disconnect                          -> the login dies at OpenAI too

Nothing waits on the server: the cockpit polls `complete` every few seconds.

ONE LOCK FOR EVERY WRITE OF THE SIGN-IN. Start, complete, refresh and disconnect each talk to OpenAI between
reading the state and writing it, and any two can overlap (two workers renewing at once would present the same
single-use refresh token, which OpenAI treats as theft and revokes the login; a renewal finishing after a
Disconnect would quietly reconnect). Each runs in a docstore transaction holding one advisory lock and re-reads
the state after taking it.
"""
from __future__ import annotations

import contextlib
import os
import time
from datetime import datetime, timezone
from typing import Optional

import httpx

import docstore
import governance
from core.config import logger
from core.db import db
from services import ai_settings
from services import chatgpt_protocol as proto
from services.ai_settings import AiConfigError, AiUnavailable

AUTH_BASE = "https://auth.openai.com"
VERIFICATION_URL = f"{AUTH_BASE}/codex/device"
DEVICE_CALLBACK = f"{AUTH_BASE}/deviceauth/callback"
ORIGINATOR = "tradeapp"
LOGIN_TTL_SEC = 15 * 60
LOCK_KEY = "ai:chatgpt-signin"
_transport: Optional[httpx.AsyncBaseTransport] = None  # tests put an httpx.MockTransport here


class ChatGptError(RuntimeError):
    """OpenAI refused or could not be reached. `revoked`: the login itself is dead; only a new sign-in fixes it."""

    def __init__(self, message: str, revoked: bool = False):
        super().__init__(message)
        self.revoked = revoked


def _client_id() -> str:
    value = os.environ.get("CHATGPT_OAUTH_CLIENT_ID", "").strip()
    if not value:
        raise AiConfigError("ChatGPT sign-in is not configured: CHATGPT_OAUTH_CLIENT_ID is not set.")
    return value


def http(timeout: float = 30) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=_transport, timeout=timeout,
                             headers={"originator": ORIGINATOR, "User-Agent": ORIGINATOR})


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


@contextlib.asynccontextmanager
async def locked():
    await docstore.prepare(db, [ai_settings.COLLECTION, governance.AUDIT_COLLECTION])
    async with docstore.transaction(db):
        await docstore.lock(LOCK_KEY)
        yield


def pending_login(doc: dict) -> Optional[dict]:
    """The sign-in in progress ({device_auth_id, user_code, started_ts}), or None if there is none or it expired."""
    login = doc.get("chatgpt_login") or {}
    secret = ai_settings.decrypt(login.get("login_token_enc"))
    if not secret or time.time() - float(login.get("started_ts") or 0) > LOGIN_TTL_SEC:
        return None
    return {**secret, "started_ts": float(login["started_ts"])}


async def start_login() -> dict:
    client_id = _client_id()
    ai_settings.encrypt({})  # refuses before talking to OpenAI if tokens could not be stored
    async with locked():
        try:
            async with http() as h:
                res = await h.post(f"{AUTH_BASE}/api/accounts/deviceauth/usercode", json={"client_id": client_id})
        except httpx.HTTPError:
            logger.warning("ChatGPT sign-in: device code request failed", exc_info=True)
            raise ChatGptError("Could not reach OpenAI to start the sign-in.")
        if res.status_code >= 400:
            logger.warning("ChatGPT sign-in: device code refused (%s)", res.status_code)
            raise ChatGptError(f"OpenAI refused to start the sign-in ({res.status_code}).")
        body = _json(res)
        device_auth_id, user_code = body.get("device_auth_id"), body.get("user_code") or body.get("usercode")
        if not isinstance(device_auth_id, str) or not isinstance(user_code, str):
            raise ChatGptError("OpenAI's sign-in response was not in the expected shape.")
        started = time.time()
        await ai_settings.save({"chatgpt_login": {
            "started_ts": started, "started_at": _iso(started),
            "login_token_enc": ai_settings.encrypt({"device_auth_id": device_auth_id, "user_code": user_code}),
        }})
        await governance.record("ai.chatgpt_signin_started", "Started a ChatGPT sign-in for the AI layer",
                                entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID)
    try:
        interval_ms = max(1000, int(float(body.get("interval")) * 1000))
    except (TypeError, ValueError):
        interval_ms = 5000
    return {"user_code": user_code, "verification_url": VERIFICATION_URL, "expires_at": _iso(started + LOGIN_TTL_SEC),
            "interval_ms": interval_ms}


async def complete_login(shown_code: str) -> str:
    """One poll: "pending" until the admin approves at OpenAI, then "connected". "expired" when there is no sign-in
    in progress; "superseded" when another sign-in replaced the one this screen shows."""
    pending = pending_login(await ai_settings.load())
    if not pending:
        return "expired"
    if pending["user_code"] != shown_code:
        return "superseded"
    try:
        async with http() as h:
            res = await h.post(f"{AUTH_BASE}/api/accounts/deviceauth/token",
                               json={"device_auth_id": pending["device_auth_id"], "user_code": pending["user_code"]})
    except httpx.HTTPError:
        return "pending"  # a network blip is just "try again"
    if res.status_code in (403, 404):
        return "pending"  # not approved yet
    if res.status_code >= 400:
        logger.warning("ChatGPT sign-in: device authorization refused (%s)", res.status_code)
        async with locked():
            still = pending_login(await ai_settings.load())
            if still and still["device_auth_id"] == pending["device_auth_id"]:
                await ai_settings.save({"chatgpt_login": None})
        raise ChatGptError(f"OpenAI rejected the sign-in ({res.status_code}). Start again.")
    body = _json(res)
    if not body.get("authorization_code") or not body.get("code_verifier"):
        raise ChatGptError("OpenAI's approval was not in the expected shape.")
    tokens = await _token_request({"grant_type": "authorization_code", "client_id": _client_id(),
                                   "code": body["authorization_code"], "code_verifier": body["code_verifier"],
                                   "redirect_uri": DEVICE_CALLBACK})
    async with locked():
        # The exchange took time. If the admin disconnected or started another sign-in meanwhile, this one is
        # no longer wanted: revoke it rather than reconnect behind their back.
        still = pending_login(await ai_settings.load())
        if not still or still["device_auth_id"] != pending["device_auth_id"]:
            stale = True
        else:
            stale = False
            info = proto.account_info(tokens.pop("id_token", None), tokens["access"])
            now = time.time()
            await ai_settings.save({"chatgpt_login": None, "chatgpt": {
                **info, "state": "connected", "connected_at": _iso(now), "refreshed_at": _iso(now),
                "expires_ts": tokens["expires_ts"], "expires_at": _iso(tokens["expires_ts"]),
                "token_enc": ai_settings.encrypt({"access": tokens["access"], "refresh": tokens["refresh"]}),
            }})
            await governance.record("ai.chatgpt_connected", f"Connected ChatGPT ({info.get('plan') or 'plan unknown'}) "
                                    "for the AI layer", entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                                    details={"email": info.get("email"), "plan": info.get("plan")})
    if stale:
        await _revoke(tokens)
        return "expired"
    return "connected"


async def disconnect() -> bool:
    """Revoke the sign-in AT OPENAI (best effort), then forget it here. The provider returns to the API key.
    Returns whether OpenAI confirmed the revoke."""
    async with locked():
        doc = await ai_settings.load()
        tokens = ai_settings.decrypt((doc.get("chatgpt") or {}).get("token_enc"))
        revoked = await _revoke(tokens) if tokens else True
        await ai_settings.save({"chatgpt": None, "chatgpt_login": None, "provider": "openai_api"})
        await governance.record(
            "ai.chatgpt_disconnected",
            "Disconnected ChatGPT from the AI layer" + ("" if revoked else " (OpenAI could not be reached to revoke "
                                                         "the sign-in; it was only cleared here)")
            + (". AI provider is now the OpenAI API key" if doc["provider"] == "chatgpt" else ""),
            entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
            details={"revoked_at_openai": revoked, "provider_before": doc["provider"], "provider_after": "openai_api"})
    return revoked


async def access_token(force_refresh: bool = False) -> tuple[str, Optional[str]]:
    """A current (access token, account id), renewing it before it expires. Raises AiUnavailable with the reason
    when ChatGPT can't be used (not connected, sign-in expired, OpenAI unreachable)."""
    conn = (await ai_settings.load()).get("chatgpt") or {}
    if conn.get("state") == "expired":
        raise AiUnavailable("ChatGPT sign-in expired. An admin must sign in again (cockpit > AI).")
    tokens = ai_settings.decrypt(conn.get("token_enc"))
    if not tokens:
        raise AiUnavailable("ChatGPT is not connected (or its sign-in can't be read). An admin must sign in "
                            "again (cockpit > AI).")
    if not force_refresh and not proto.needs_refresh(conn.get("expires_ts")):
        return tokens["access"], conn.get("account_id")

    failure: Optional[AiUnavailable] = None
    async with locked():
        conn = (await ai_settings.load()).get("chatgpt") or {}
        latest = ai_settings.decrypt(conn.get("token_enc"))
        if not latest:
            raise AiUnavailable("ChatGPT was disconnected.")
        if latest["access"] != tokens["access"] and not proto.needs_refresh(conn.get("expires_ts")):
            return latest["access"], conn.get("account_id")  # another request renewed while this one waited
        try:
            renewed = await _token_request({"grant_type": "refresh_token", "refresh_token": latest["refresh"],
                                            "client_id": _client_id()}, previous=latest)
        except (ChatGptError, AiConfigError) as e:
            if getattr(e, "revoked", False):
                # A dead login is marked expired so the cockpit says so and every call reports it clearly,
                # instead of each one failing on a token that can never work again.
                await ai_settings.save({"chatgpt": {**{k: v for k, v in conn.items() if k != "token_enc"},
                                                    "state": "expired", "expired_at": _iso(time.time())}})
                await governance.record("ai.chatgpt_signin_expired", "The ChatGPT sign-in expired and could not "
                                        "be renewed; AI is unavailable until an admin signs in again",
                                        entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID)
                failure = AiUnavailable("ChatGPT sign-in expired. An admin must sign in again (cockpit > AI).")
            elif not force_refresh and float(conn.get("expires_ts") or 0) > time.time():
                return latest["access"], conn.get("account_id")  # renewal failed, but the token still works
            else:
                failure = AiUnavailable(f"could not renew the ChatGPT sign-in ({e}).")
        else:
            info = proto.account_info(renewed.pop("id_token", None), renewed["access"])
            await ai_settings.save({"chatgpt": {
                **conn, "account_id": info["account_id"] or conn.get("account_id"),
                "expires_ts": renewed["expires_ts"], "expires_at": _iso(renewed["expires_ts"]),
                "refreshed_at": _iso(time.time()),
                "token_enc": ai_settings.encrypt({"access": renewed["access"], "refresh": renewed["refresh"]}),
            }})
            return renewed["access"], info["account_id"] or conn.get("account_id")
    raise failure  # raised outside the transaction, so the "expired" mark above is committed


async def _token_request(form: dict, previous: Optional[dict] = None) -> dict:
    try:
        async with http() as h:
            res = await h.post(f"{AUTH_BASE}/oauth/token", data=form)
    except httpx.HTTPError:
        logger.warning("ChatGPT sign-in: token request failed", exc_info=True)
        raise ChatGptError("could not reach OpenAI")
    if res.status_code >= 400:
        logger.warning("ChatGPT sign-in: token request refused (%s)", res.status_code)
        dead = any(s in res.text for s in ("invalid_grant", "refresh_token_reused", "refresh_token_expired",
                                           "refresh_token_invalidated", "invalid_refresh_token"))
        raise ChatGptError(f"OpenAI refused the ChatGPT sign-in ({res.status_code})", revoked=dead)
    body = _json(res)
    access, refresh = body.get("access_token"), body.get("refresh_token") or (previous or {}).get("refresh")
    if not isinstance(access, str) or not isinstance(refresh, str):
        raise ChatGptError("OpenAI's token response was not in the expected shape")
    expires_in = body.get("expires_in")
    ttl = float(expires_in) if isinstance(expires_in, (int, float)) and expires_in > 0 else 3600.0
    return {"access": access, "refresh": refresh, "expires_ts": time.time() + ttl, "id_token": body.get("id_token")}


async def _revoke(tokens: dict) -> bool:
    refresh = tokens.get("refresh")
    payload = ({"token": refresh, "token_type_hint": "refresh_token", "client_id": os.environ.get("CHATGPT_OAUTH_CLIENT_ID", "")}
               if refresh else {"token": tokens.get("access"), "token_type_hint": "access_token"})
    try:
        async with http(timeout=10) as h:
            res = await h.post(f"{AUTH_BASE}/oauth/revoke", json=payload)
        if res.status_code < 400:
            return True
        logger.warning("ChatGPT sign-in: revoke refused (%s); cleared locally anyway", res.status_code)
    except httpx.HTTPError:
        logger.warning("ChatGPT sign-in: revoke failed; cleared locally anyway", exc_info=True)
    return False


def _json(res: httpx.Response) -> dict:
    try:
        body = res.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}
