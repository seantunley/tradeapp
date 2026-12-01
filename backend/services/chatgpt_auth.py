"""Signing the app into a ChatGPT subscription (a test-only mode: see services/ai_settings.py), and revoking it.

The flow is OpenAI's device-code sign-in, as used by the Codex CLI and OpenClaw (ported from the owner's CRM,
src/lib/codex.ts):

    start     POST auth.openai.com/api/accounts/deviceauth/usercode   -> a user code the admin types at
              auth.openai.com/codex/device, signed in with their ChatGPT account
    complete  POST .../deviceauth/token (polled by the cockpit)        -> 403/404 until approved, then an
              authorization code + PKCE verifier, exchanged at /oauth/token for access + refresh tokens
    revoke    POST /oauth/revoke                                        -> the login dies at OpenAI too
    (renewal is services/chatgpt_tokens.py)

HOW CONCURRENCY IS HANDLED. The lock (`locked`) is only ever held for short reads and writes of the settings
document, never while talking to OpenAI. Instead:
  - a sign-in in progress belongs to the admin AND session that started it: only that session sees its code and
    may complete it; any admin may cancel it (with their password).
  - each poll first CLAIMS the sign-in (a short lease) under the lock, so one poll at a time talks to OpenAI and
    the single-use authorization code is exchanged once. A claim left by a crash lapses after CLAIM_SEC.
  - polls are paced server-side (MIN_POLL_SEC); a faster poll is answered "pending" without calling OpenAI.
  - every start, connect, cancel and disconnect moves `generation` on. A completion that finds the sign-in gone or
    the generation moved, or its admin no longer an admin, is stale: the tokens it got are revoked, never saved.
  - tokens replaced by a reconnect, or removed by a disconnect, go to an encrypted revoke backlog and are revoked
    after the change commits; a revoke OpenAI doesn't confirm stays in the backlog (shown, and retried).
Nothing here is atomic across OpenAI and the database, and nothing claims to be: an outcome lost to a crash is
recovered by the claim/lease lapsing and, at worst, by signing in again.
"""
from __future__ import annotations

import contextlib
import os
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

import httpx

import docstore
import governance
from core.config import logger
from core.db import db
from services import ai_settings
from services import chatgpt_protocol as proto
from services.ai_settings import AiConfigError

AUTH_BASE = "https://auth.openai.com"
VERIFICATION_URL = f"{AUTH_BASE}/codex/device"
DEVICE_CALLBACK = f"{AUTH_BASE}/deviceauth/callback"
ORIGINATOR = "tradeapp"
LOGIN_TTL_SEC = 15 * 60
CLAIM_SEC = 45  # longer than one device poll plus one code exchange (timeouts below)
MIN_POLL_SEC = 3
CALL_TIMEOUT = 15
BACKLOG_MAX = 10
LOCK_KEY = "ai:chatgpt-signin"
# OpenAI's public Codex sign-in client, as the CRM uses: not a secret, and not a registered TradeAPP integration
# (one more reason this mode is for testing only). CHATGPT_OAUTH_CLIENT_ID overrides it.
CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
_transport: Optional[httpx.AsyncBaseTransport] = None  # tests put an httpx.MockTransport here


class ChatGptError(RuntimeError):
    """OpenAI refused or could not be reached (our wording only). `revoked`: the login itself is dead."""

    def __init__(self, message: str, revoked: bool = False):
        super().__init__(message)
        self.revoked = revoked


class NotYours(RuntimeError):
    """A sign-in started by another admin or session."""


def _client_id() -> str:
    return os.environ.get("CHATGPT_OAUTH_CLIENT_ID", "").strip() or CODEX_CLIENT_ID


def http(timeout: float = CALL_TIMEOUT) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=_transport, timeout=timeout,
                             headers={"originator": ORIGINATOR, "User-Agent": ORIGINATOR})


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


@contextlib.asynccontextmanager
async def locked():
    await docstore.prepare(db, [ai_settings.COLLECTION, governance.AUDIT_COLLECTION, "users"])
    async with docstore.transaction(db):
        await docstore.lock(LOCK_KEY)
        yield


async def still_admin(user_id: str) -> bool:
    """The account as it is now (inside a transaction: as of this commit), not as it was when the request began."""
    u = await db.users.find_one({"id": user_id}, {"_id": 0, "role": 1, "active": 1, "deleted_at": 1, "archived_at": 1})
    return bool(u) and u.get("role") == "admin" and u.get("active") is not False and not u.get("deleted_at") \
        and not u.get("archived_at")


def pending_login(doc: dict) -> Optional[dict]:
    """The sign-in in progress, decrypted, or None if there is none or it expired."""
    login = doc.get("chatgpt_login") or {}
    secret = ai_settings.decrypt(login.get("login_token_enc"))
    if not secret or time.time() - float(login.get("started_ts") or 0) > LOGIN_TTL_SEC:
        return None
    return {**{k: v for k, v in login.items() if k != "login_token_enc"}, **secret}


def _record(event: str, summary: str, **details):
    return governance.record(event, summary, entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                             details=details or None)


async def start_login(actor: dict, session: str) -> dict:
    if not ai_settings.subscription_enabled():
        raise AiConfigError("ChatGPT subscription mode is switched off on this server (production uses the OpenAI "
                            "API key).")
    ai_settings.encrypt({})  # refuses before talking to OpenAI if tokens could not be stored
    try:
        async with http() as h:
            res = await h.post(f"{AUTH_BASE}/api/accounts/deviceauth/usercode", json={"client_id": _client_id()})
    except httpx.HTTPError:
        logger.warning("ChatGPT sign-in: device code request failed (network)")
        raise ChatGptError("Could not reach OpenAI to start the sign-in.")
    if res.status_code >= 400:
        logger.warning("ChatGPT sign-in: device code refused (%s)", res.status_code)
        raise ChatGptError(f"OpenAI refused to start the sign-in ({res.status_code}).")
    body = _json(res)
    device_auth_id, user_code = body.get("device_auth_id"), body.get("user_code") or body.get("usercode")
    if not isinstance(device_auth_id, str) or not isinstance(user_code, str) or len(user_code) > 64:
        raise ChatGptError("OpenAI's sign-in response was not in the expected shape.")
    started = time.time()
    async with locked():
        if not await still_admin(actor["id"]):
            raise NotYours("Your account can no longer change the AI settings.")
        generation = (await ai_settings.load())["generation"] + 1
        await ai_settings.save({"chatgpt_login": {
            "started_ts": started, "started_at": _iso(started), "started_by": actor["id"],
            "started_by_email": actor.get("email"), "session": session, "generation": generation,
            "last_poll_ts": 0, "claim": None,
            "login_token_enc": ai_settings.encrypt({"device_auth_id": device_auth_id, "user_code": user_code}),
        }}, bump="generation")
        await _record("ai.chatgpt_signin_started", "Started a ChatGPT sign-in for the AI layer")
    try:
        interval_ms = min(30_000, max(MIN_POLL_SEC * 1000, int(float(body.get("interval")) * 1000)))
    except (TypeError, ValueError):
        interval_ms = 5000
    return {"user_code": user_code, "verification_url": VERIFICATION_URL, "expires_at": _iso(started + LOGIN_TTL_SEC),
            "interval_ms": interval_ms}


async def _claim(actor: dict, session: str, shown_code: str) -> tuple[str, Optional[dict]]:
    """Under the lock: ("claimed", login) if this poll may talk to OpenAI, else (state, None)."""
    async with locked():
        pending = pending_login(await ai_settings.load())
        if not pending:
            return "expired", None
        if pending["started_by"] != actor["id"] or pending["session"] != session:
            raise NotYours("This sign-in was started by another admin or session.")
        if pending["user_code"] != shown_code:
            return "superseded", None
        now = time.time()
        claim = pending.get("claim") or {}
        if now - float(pending.get("last_poll_ts") or 0) < MIN_POLL_SEC or float(claim.get("until") or 0) > now:
            return "pending", None
        claim = {"id": uuid.uuid4().hex, "until": now + CLAIM_SEC}
        await ai_settings.save({"chatgpt_login.claim": claim, "chatgpt_login.last_poll_ts": now})
        return "claimed", {**pending, "claim": claim}


async def _release(login: dict, *, drop: bool = False) -> None:
    async with locked():
        still = pending_login(await ai_settings.load())
        if still and (still.get("claim") or {}).get("id") == login["claim"]["id"]:
            await ai_settings.save({"chatgpt_login": None} if drop else {"chatgpt_login.claim": None},
                                   bump="generation" if drop else None)


async def complete_login(actor: dict, session: str, shown_code: str) -> str:
    """One poll: "pending" until the admin approves at OpenAI, then "connected". "expired" when there is no sign-in
    in progress (or it went stale); "superseded" when another sign-in replaced the one this screen shows."""
    state, login = await _claim(actor, session, shown_code)
    if not login:
        return state
    try:
        async with http() as h:
            res = await h.post(f"{AUTH_BASE}/api/accounts/deviceauth/token",
                               json={"device_auth_id": login["device_auth_id"], "user_code": login["user_code"]})
    except httpx.HTTPError:
        await _release(login)
        return "pending"  # a network blip is just "try again"
    if res.status_code in (403, 404):
        await _release(login)
        return "pending"  # not approved yet
    if res.status_code >= 400:
        logger.warning("ChatGPT sign-in: device authorization refused (%s)", res.status_code)
        await _release(login, drop=True)
        raise ChatGptError(f"OpenAI rejected the sign-in ({res.status_code}). Start again.")
    body = _json(res)
    if not body.get("authorization_code") or not body.get("code_verifier"):
        await _release(login, drop=True)
        raise ChatGptError("OpenAI's approval was not in the expected shape. Start again.")
    try:  # the code is single-use: whatever happens next, this sign-in can't be polled again
        tokens = await _token_request({"grant_type": "authorization_code", "client_id": _client_id(),
                                       "code": body["authorization_code"], "code_verifier": body["code_verifier"],
                                       "redirect_uri": DEVICE_CALLBACK})
    except ChatGptError:
        await _release(login, drop=True)
        raise ChatGptError("OpenAI did not complete the sign-in. Start again.")
    async with locked():
        doc = await ai_settings.load()
        still = pending_login(doc)
        fresh = (still and (still.get("claim") or {}).get("id") == login["claim"]["id"]
                 and doc["generation"] == login["generation"] and await still_admin(actor["id"]))
        if fresh:
            info = proto.account_info(tokens.pop("id_token", None), tokens["access"])
            now = time.time()
            old = ai_settings.decrypt((doc.get("chatgpt") or {}).get("token_enc"))
            await ai_settings.save({"chatgpt_login": None, "chatgpt": {
                **info, "state": "connected", "connected_at": _iso(now), "refreshed_at": _iso(now),
                "connected_by": actor["id"], "generation": doc["generation"] + 1,
                "expires_ts": tokens["expires_ts"], "expires_at": _iso(tokens["expires_ts"]),
                "token_enc": ai_settings.encrypt({"access": tokens["access"], "refresh": tokens["refresh"]}),
            }, **_backlog_with(doc, [old] if old else [])}, bump="generation")
            await _record("ai.chatgpt_connected", f"Connected ChatGPT ({info.get('plan') or 'plan unknown'}) for "
                          "the AI layer" + (" (the previous sign-in is being revoked)" if old else ""),
                          plan=info.get("plan"), replaced=bool(old))
    if not fresh:  # cancelled, disconnected, restarted or demoted meanwhile: this login is not wanted
        await _revoke(tokens)
        return "expired"
    await drain_backlog()
    return "connected"


async def cancel_login(actor: dict) -> bool:
    async with locked():
        if not await still_admin(actor["id"]):
            raise NotYours("Your account can no longer change the AI settings.")
        if not pending_login(await ai_settings.load()):
            return False
        await ai_settings.save({"chatgpt_login": None}, bump="generation")
        await _record("ai.chatgpt_signin_cancelled", "Cancelled a ChatGPT sign-in in progress")
    return True


async def disconnect(actor: dict) -> dict:
    """Forget the sign-in here and revoke it at OpenAI. The tokens go to the revoke backlog first, so a revoke
    OpenAI doesn't confirm is kept and retried, never silently forgotten. The provider returns to the API key."""
    async with locked():
        if not await still_admin(actor["id"]):
            raise NotYours("Your account can no longer change the AI settings.")
        doc = await ai_settings.load()
        tokens = ai_settings.decrypt((doc.get("chatgpt") or {}).get("token_enc"))
        changes = {"chatgpt": None, "chatgpt_login": None, **_backlog_with(doc, [tokens] if tokens else [])}
        if doc["provider"] == "chatgpt":
            changes["provider"] = "openai_api"
        await ai_settings.save(changes, bump=("generation", "revision") if doc["provider"] == "chatgpt" else "generation")
        await _record("ai.chatgpt_disconnected", "Disconnected ChatGPT from the AI layer"
                      + (". AI provider is now the OpenAI API key" if doc["provider"] == "chatgpt" else ""),
                      provider_before=doc["provider"], provider_after="openai_api")
    left = await drain_backlog()
    return {"revoked": left == 0, "revoke_pending": left}


def _backlog_with(doc: dict, more: list[dict]) -> dict:
    items = (ai_settings.decrypt(doc.get("revoke_backlog_enc")) or []) + [t for t in more if t]
    return {"revoke_backlog_enc": ai_settings.encrypt(items[-BACKLOG_MAX:]) if items else None}


def backlog_size(doc: dict) -> int:
    return len(ai_settings.decrypt(doc.get("revoke_backlog_enc")) or [])


async def drain_backlog() -> int:
    """Revoke every sign-in waiting in the backlog (outside the lock), then drop the confirmed ones. How many are
    left (OpenAI unreachable or refusing)."""
    pending = ai_settings.decrypt((await ai_settings.load()).get("revoke_backlog_enc")) or []
    done = [t for t in pending if await _revoke(t)]
    if not done:
        return len(pending)
    async with locked():
        current = ai_settings.decrypt((await ai_settings.load()).get("revoke_backlog_enc")) or []
        left = [t for t in current if t not in done]
        await ai_settings.save({"revoke_backlog_enc": ai_settings.encrypt(left) if left else None})
        await _record("ai.chatgpt_revoked", f"Revoked {len(done)} replaced ChatGPT sign-in(s) at OpenAI",
                      revoked=len(done), still_pending=len(left))
    return len(left)


async def _token_request(form: dict, previous: Optional[dict] = None) -> dict:
    try:
        async with http() as h:
            res = await h.post(f"{AUTH_BASE}/oauth/token", data=form)
    except httpx.HTTPError:
        logger.warning("ChatGPT sign-in: token request failed (network)")
        raise ChatGptError("could not reach OpenAI")
    if res.status_code >= 400:
        code = _json(res).get("error")
        logger.warning("ChatGPT sign-in: token request refused (%s, %s)", res.status_code,
                       code if isinstance(code, str) and len(code) < 60 else "-")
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
    payload = ({"token": refresh, "token_type_hint": "refresh_token", "client_id": _client_id()}
               if refresh else {"token": tokens.get("access"), "token_type_hint": "access_token"})
    try:
        async with http(timeout=10) as h:
            res = await h.post(f"{AUTH_BASE}/oauth/revoke", json=payload)
        if res.status_code < 400:
            return True
        logger.warning("ChatGPT sign-in: revoke refused (%s); kept for retry", res.status_code)
    except httpx.HTTPError:
        logger.warning("ChatGPT sign-in: revoke failed (network); kept for retry")
    return False


def _json(res: httpx.Response) -> dict:
    try:
        body = res.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}
