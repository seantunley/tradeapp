"""Signing the app into a ChatGPT subscription (a test-only mode that serves only the admin who connected it: see
services/ai_settings.py), and revoking it.

The flow is OpenAI's device-code sign-in, as used by the Codex CLI and OpenClaw (ported from the owner's CRM,
src/lib/codex.ts):

    start     POST auth.openai.com/api/accounts/deviceauth/usercode   -> a user code the admin types at
              auth.openai.com/codex/device, signed in with their ChatGPT account
    complete  POST .../deviceauth/token (polled by the cockpit)        -> 403/404 until approved, then an
              authorization code + PKCE verifier, exchanged at /oauth/token for access + refresh tokens
    revoke    POST /oauth/revoke                                        -> the login dies at OpenAI too
    (renewal is services/chatgpt_tokens.py)

WHO MAY ACT: one operator model (routes/security_operators, #85): a security operator whose session is current
and whose passkey or authenticator-code sign-in is within 10 minutes; no password fallback. Checked when the
request arrives (routes/admin_ai) and again, on the actor's LOCKED row, inside every write here (`_actor_ok`).

HOW CONCURRENCY IS HANDLED. The lock (`locked`) is only ever held for short reads and writes of the settings
document, never while talking to OpenAI. Instead:
  - a sign-in in progress belongs to the admin AND session that started it: only that session sees its code and
    may complete it; any operator may cancel it.
  - each poll CLAIMS the sign-in (a CLAIM_SEC lease) under the lock, and its OpenAI calls are cut off at
    NETWORK_SEC, well inside the lease, so a claim can't lapse while its single-use code is being exchanged.
  - polls are paced server-side (MIN_POLL_SEC).
  - every start, connect, cancel and disconnect moves `generation` on. A completion that finds the sign-in gone,
    the generation moved or its admin no longer allowed is stale: its tokens go to the revoke backlog, never saved.
  - tokens replaced, removed or stale go to the encrypted revoke backlog IN THE SAME WRITE, then are revoked; a
    revoke OpenAI doesn't confirm stays (shown, retried, at most REVOKE_TRIES times, then left for the admin to
    remove in the ChatGPT account's settings).
Nothing here is atomic across OpenAI and the database, and nothing claims to be: an outcome that is unknown (a
timeout after the request was sent) is never replayed; it ends in "sign in again".
"""
from __future__ import annotations

import asyncio
import contextlib
import os
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

import httpx

import docstore
import governance
from core.auth import recent_strong_auth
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
CLAIM_SEC = 45
NETWORK_SEC = 30  # a poll's OpenAI calls, all together: well inside CLAIM_SEC, leaving time to commit
MIN_POLL_SEC = 3
CALL_TIMEOUT = 15
BACKLOG_MAX = 10
REVOKE_TRIES = 20
DRAIN_SEC = 30  # one drain of the revoke backlog, all of it
STRONG_SEC = 600  # a passkey or authenticator code within this long (the shared operator rule)
LOCK_KEY = "ai:chatgpt-signin"
# OpenAI's public Codex sign-in client, as the CRM uses: not a secret, and not a registered TradeAPP integration
# (one more reason this mode is for testing only). CHATGPT_OAUTH_CLIENT_ID overrides it.
CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
_transport: Optional[httpx.AsyncBaseTransport] = None  # tests put an httpx.MockTransport here


class ChatGptError(RuntimeError):
    """OpenAI refused or could not be reached (our wording only). `revoked`: the login itself is dead. `unknown`:
    the request may have been processed (a timeout after it was sent): never replay it."""

    def __init__(self, message: str, revoked: bool = False, unknown: bool = False):
        super().__init__(message)
        self.revoked, self.unknown = revoked, unknown


class NotYours(RuntimeError):
    """The actor may not do this (another session's sign-in, or no longer a current operator)."""


def _client_id() -> str:
    return os.environ.get("CHATGPT_OAUTH_CLIENT_ID", "").strip() or CODEX_CLIENT_ID


def http(timeout: float = CALL_TIMEOUT) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=_transport, timeout=timeout, trust_env=False,
                             headers={"originator": ORIGINATOR, "User-Agent": ORIGINATOR})


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


@contextlib.asynccontextmanager
async def locked():
    await docstore.prepare(db, [ai_settings.COLLECTION, governance.AUDIT_COLLECTION, "users"])
    async with docstore.transaction(db):
        await docstore.lock(LOCK_KEY)
        yield


async def _actor_ok(who: dict, started: Optional[float] = None) -> None:
    """Inside locked(): the actor's row FOR UPDATE, checked with the shared operator predicate (#85): an admin and
    security operator, usable (not locked, held, deleted, archived or suspended), this session still current, and
    the strong sign-in within 10 minutes: of now, or (`started`, for finishing a sign-in that takes longer) of when
    that sign-in was started."""
    from routes.security_operators import _session_current, _usable
    me = (await db.users.find_locked({"id": who["user"]["id"]}) or [None])[0] or {}
    claims = who["claims"]
    strong = (recent_strong_auth(who["token"]) if started is None else
              bool({"otp", "hwk"} & set(claims.get("amr") or [])) and float(claims.get("auth_time") or 0) >= started - STRONG_SEC)
    if not _usable(me) or not _session_current(me, claims) or not strong:
        raise NotYours("Your account or session can no longer change the AI settings. Confirm with your passkey or "
                       "authenticator code and try again.")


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


async def start_login(who: dict) -> dict:
    if not ai_settings.subscription_enabled():
        raise AiConfigError("ChatGPT subscription mode is switched off on this server (production uses the OpenAI "
                            "API key).")
    ai_settings.encrypt({})  # refuses before talking to OpenAI if tokens could not be stored
    if len(backlog(await ai_settings.load())) >= BACKLOG_MAX:
        raise ChatGptError("Too many old ChatGPT sign-ins are still waiting to be revoked at OpenAI. Retry revoking "
                           "them (or remove them in the ChatGPT account's security settings) before signing in again.")
    try:
        async with http() as h:
            res = await asyncio.wait_for(h.post(f"{AUTH_BASE}/api/accounts/deviceauth/usercode",
                                                json={"client_id": _client_id()}), NETWORK_SEC)
    except (httpx.HTTPError, asyncio.TimeoutError):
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
        await _actor_ok(who)
        doc = await ai_settings.load()
        if len(backlog(doc)) >= BACKLOG_MAX:  # again under the lock: another disconnect may have filled it
            raise ChatGptError("Too many old ChatGPT sign-ins are still waiting to be revoked at OpenAI. Retry "
                               "revoking them before signing in again.")
        generation = doc["generation"] + 1
        await ai_settings.save({"chatgpt_login": {
            "started_ts": started, "started_at": _iso(started), "started_by": who["user"]["id"],
            "started_by_email": who["user"].get("email"), "session": who["session"], "generation": generation,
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


async def _claim(who: dict, shown_code: str) -> tuple[str, Optional[dict]]:
    """Under the lock: ("claimed", login) if this poll may talk to OpenAI, else (state, None)."""
    async with locked():
        pending = pending_login(await ai_settings.load())
        if not pending:
            return "expired", None
        if pending["started_by"] != who["user"]["id"] or pending["session"] != who["session"]:
            raise NotYours("This sign-in was started by another admin or session.")
        if pending["user_code"] != shown_code:
            return "superseded", None
        await _actor_ok(who, started=float(pending["started_ts"]))
        now = time.time()
        claim = pending.get("claim") or {}
        if claim and float(claim.get("until") or 0) <= now:
            # A poll claimed it and never finished (a crash or a cancel): it may have spent the single-use code.
            # Never replayed: this sign-in is over; start again.
            await ai_settings.save({"chatgpt_login": None}, bump="generation")
            await _record("ai.chatgpt_signin_interrupted", "A ChatGPT sign-in was interrupted mid-exchange; it must "
                          "be started again")
            return "expired", None
        if now - float(pending.get("last_poll_ts") or 0) < MIN_POLL_SEC or claim:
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


async def _approve_and_exchange(login: dict) -> Optional[dict]:
    """Outside the lock: None while not approved yet, else the tokens. Raises ChatGptError."""
    async with http() as h:
        res = await h.post(f"{AUTH_BASE}/api/accounts/deviceauth/token",
                           json={"device_auth_id": login["device_auth_id"], "user_code": login["user_code"]})
    if res.status_code in (403, 404):
        return None  # not approved yet
    if res.status_code >= 400:
        logger.warning("ChatGPT sign-in: device authorization refused (%s)", res.status_code)
        raise ChatGptError(f"OpenAI rejected the sign-in ({res.status_code}). Start again.", revoked=True)
    body = _json(res)
    if not body.get("authorization_code") or not body.get("code_verifier"):
        raise ChatGptError("OpenAI's approval was not in the expected shape. Start again.", revoked=True)
    return await _token_request({"grant_type": "authorization_code", "client_id": _client_id(),
                                 "code": body["authorization_code"], "code_verifier": body["code_verifier"],
                                 "redirect_uri": DEVICE_CALLBACK})


async def complete_login(who: dict, shown_code: str) -> str:
    """One poll: "pending" until the admin approves at OpenAI, then "connected". "expired" when there is no sign-in
    in progress (or it went stale); "superseded" when another sign-in replaced the one this screen shows."""
    state, login = await _claim(who, shown_code)
    if not login:
        return state
    try:
        tokens = await asyncio.wait_for(_approve_and_exchange(login), NETWORK_SEC)
    except (httpx.ConnectError, httpx.ConnectTimeout):
        await _release(login)
        return "pending"  # nothing was sent: just try again
    except (httpx.HTTPError, asyncio.TimeoutError, ChatGptError) as e:
        # Refused, or the outcome is unknown (the single-use code may have been spent): never replayed.
        await _release(login, drop=True)
        raise e if isinstance(e, ChatGptError) else ChatGptError("OpenAI did not answer in time. Start again.")
    if tokens is None:
        await _release(login)
        return "pending"
    async with locked():
        doc = await ai_settings.load()
        still = pending_login(doc)
        fresh = bool(still and (still.get("claim") or {}).get("id") == login["claim"]["id"]
                     and doc["generation"] == login["generation"])
        if fresh:
            try:
                await _actor_ok(who, started=float(login["started_ts"]))
            except NotYours:
                fresh = False
        if fresh:
            info = proto.account_info(tokens.pop("id_token", None), tokens["access"])
            now = time.time()
            old = ai_settings.decrypt((doc.get("chatgpt") or {}).get("token_enc"))
            await ai_settings.save({"chatgpt_login": None, "chatgpt": {
                **info, "state": "connected", "connected_at": _iso(now), "refreshed_at": _iso(now),
                "connected_by": who["user"]["id"], "connected_by_email": who["user"].get("email"),
                "generation": doc["generation"] + 1,
                "expires_ts": tokens["expires_ts"], "expires_at": _iso(tokens["expires_ts"]),
                "token_enc": ai_settings.encrypt({"access": tokens["access"], "refresh": tokens["refresh"]}),
            }, **_backlog_with(doc, [old] if old else [])}, bump="generation")
            await _record("ai.chatgpt_connected", f"Connected ChatGPT ({info.get('plan') or 'plan unknown'}) for "
                          "the connecting admin's own AI requests" + (" (the previous sign-in is being revoked)" if old else ""),
                          plan=info.get("plan"), replaced=bool(old))
        else:  # cancelled, disconnected, restarted or no longer allowed meanwhile: not wanted, revoked durably
            ours = bool(still and (still.get("claim") or {}).get("id") == login["claim"]["id"])
            # Only this sign-in is ended: a newer one started meanwhile is left alone.
            await ai_settings.save({**({"chatgpt_login": None} if ours else {}), **_backlog_with(doc, [tokens])},
                                   bump="generation" if ours else None)
            await _record("ai.chatgpt_signin_discarded", "A ChatGPT sign-in finished after it was no longer wanted; "
                          "it is being revoked")
    await drain_backlog()
    return "connected" if fresh else "expired"


async def cancel_login(who: dict) -> bool:
    async with locked():
        await _actor_ok(who)
        if not pending_login(await ai_settings.load()):
            return False
        await ai_settings.save({"chatgpt_login": None}, bump="generation")
        await _record("ai.chatgpt_signin_cancelled", "Cancelled a ChatGPT sign-in in progress")
    return True


async def disconnect(who: dict) -> dict:
    """Forget the sign-in here and revoke it at OpenAI. The tokens go to the revoke backlog in the same write, so a
    revoke OpenAI doesn't confirm is kept and retried, never forgotten. The provider returns to the API key."""
    async with locked():
        await _actor_ok(who)
        doc = await ai_settings.load()
        tokens = ai_settings.decrypt((doc.get("chatgpt") or {}).get("token_enc"))
        changes = {"chatgpt": None, "chatgpt_login": None, **_backlog_with(doc, [tokens] if tokens else [])}
        if doc["provider"] == "chatgpt":
            changes["provider"] = "openai_api"
        await ai_settings.save(changes, bump=("generation", "revision") if doc["provider"] == "chatgpt" else "generation")
        await _record("ai.chatgpt_disconnected", "Disconnected ChatGPT from the AI layer"
                      + (". AI provider is now the OpenAI API key" if doc["provider"] == "chatgpt" else ""),
                      provider_before=doc["provider"], provider_after="openai_api")
    return await backlog_state(await drain_backlog())


def _backlog_with(doc: dict, more: list[dict]) -> dict:
    # Nothing is ever dropped: a new sign-in is refused instead while the backlog is full (start_login).
    items = (ai_settings.decrypt(doc.get("revoke_backlog_enc")) or []) + [{**t, "tries": 0} for t in more if t]
    return {"revoke_backlog_enc": ai_settings.encrypt(items) if items else None}


def backlog(doc: dict) -> list[dict]:
    return ai_settings.decrypt(doc.get("revoke_backlog_enc")) or []


async def backlog_state(left: int) -> dict:
    stuck = sum(1 for t in backlog(await ai_settings.load()) if t.get("tries", 0) >= REVOKE_TRIES)
    return {"revoked": left == 0, "revoke_pending": left, "revoke_given_up": stuck}


async def drain_backlog(who: Optional[dict] = None) -> int:
    """Revoke the sign-ins waiting in the backlog (outside the lock), at most REVOKE_TRIES tries each and DRAIN_SEC
    in all, then record the outcome under the lock (checking `who`, when an operator asked for it). How many are
    left."""
    if who is not None:
        async with locked():
            await _actor_ok(who)
    pending = backlog(await ai_settings.load())
    deadline, results = time.monotonic() + DRAIN_SEC, []
    for t in pending:
        left_s = deadline - time.monotonic()
        if t.get("tries", 0) < REVOKE_TRIES and left_s > 0:
            try:
                results.append((t, await asyncio.wait_for(_revoke(t), left_s)))
            except asyncio.TimeoutError:
                results.append((t, False))  # out of time: counted as a try, kept
                break
    if not results:
        return len(pending)
    done = [t for t, ok in results if ok]
    tried = {id(t) for t, _ in results}
    async with locked():
        if who is not None:
            await _actor_ok(who)
        current = backlog(await ai_settings.load())
        left = []
        for t in current:
            match = next((p for p in pending if p.get("refresh") == t.get("refresh") and p.get("access") == t.get("access")), None)
            if match is not None and match in done:
                continue
            left.append({**t, "tries": t.get("tries", 0) + (1 if match is not None and id(match) in tried else 0)})
        await ai_settings.save({"revoke_backlog_enc": ai_settings.encrypt(left) if left else None})
        await _record("ai.chatgpt_revoked", f"Revoked {len(done)} replaced ChatGPT sign-in(s) at OpenAI; "
                      f"{len(left)} still to revoke", revoked=len(done), still_pending=len(left))
    return len(left)


async def _token_request(form: dict, previous: Optional[dict] = None) -> dict:
    try:
        async with http() as h:
            res = await h.post(f"{AUTH_BASE}/oauth/token", data=form)
    except (httpx.ConnectError, httpx.ConnectTimeout):
        logger.warning("ChatGPT sign-in: token request not sent (could not connect)")
        raise ChatGptError("could not reach OpenAI")
    except httpx.HTTPError:  # sent, but no answer: OpenAI may have used the single-use token
        logger.warning("ChatGPT sign-in: token request outcome unknown")
        raise ChatGptError("OpenAI's answer was lost", unknown=True)
    if res.status_code >= 400:
        logger.warning("ChatGPT sign-in: token request refused (%s)", res.status_code)  # status only: never the body
        dead = any(s in res.text for s in ("invalid_grant", "refresh_token_reused", "refresh_token_expired",
                                           "refresh_token_invalidated", "invalid_refresh_token"))
        raise ChatGptError(f"OpenAI refused the ChatGPT sign-in ({res.status_code})", revoked=dead)
    body = _json(res)
    access, refresh = body.get("access_token"), body.get("refresh_token") or (previous or {}).get("refresh")
    if not isinstance(access, str) or not isinstance(refresh, str):
        raise ChatGptError("OpenAI's token response was not in the expected shape", unknown=True)
    expires_in = body.get("expires_in")
    ttl = float(expires_in) if isinstance(expires_in, (int, float)) and expires_in > 0 else 3600.0
    return {"access": access, "refresh": refresh, "expires_ts": time.time() + ttl, "id_token": body.get("id_token")}


async def _revoke(tokens: dict) -> bool:
    refresh = tokens.get("refresh")
    payload = ({"token": refresh, "token_type_hint": "refresh_token", "client_id": _client_id()}
               if refresh else {"token": tokens.get("access"), "token_type_hint": "access_token"})
    try:
        async with http(timeout=10) as h:
            res = await asyncio.wait_for(h.post(f"{AUTH_BASE}/oauth/revoke", json=payload), 15)
        if res.status_code < 400:
            return True
        logger.warning("ChatGPT sign-in: revoke refused (%s); kept for retry", res.status_code)
    except (httpx.HTTPError, asyncio.TimeoutError):
        logger.warning("ChatGPT sign-in: revoke failed (network); kept for retry")
    return False


def _json(res: httpx.Response) -> dict:
    try:
        body = res.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}
