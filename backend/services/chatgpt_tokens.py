"""A current access token for the connected ChatGPT subscription, renewed before it expires.

OpenAI's refresh tokens are SINGLE-USE: presenting one twice is treated as theft and kills the login. So one
renewal at a time, across every worker, through a LEASE in the settings document:
  1. under the lock (a short transaction): if no live lease, take one (id, until now + LEASE_SEC);
  2. outside the lock: present the refresh token to OpenAI (bounded by CALL_TIMEOUT);
  3. under the lock: save the new pair only if the lease is still ours and the connection is the same one
     (generation); otherwise the new login is stale (disconnected or replaced meanwhile) and is revoked.
A request that finds another worker's lease uses the current token while it still works, else waits briefly.

Not atomic across OpenAI and the database, and it doesn't pretend to be. The call is cut off at RENEW_SEC, inside
the lease. If its outcome is unknown (a timeout or a lost answer after it was sent), OpenAI may have spent the
single-use refresh token, so it is never presented again: the connection is marked expired and an admin signs in
again. The same happens if the process dies after OpenAI rotated the pair but before step 3 commits (the next
renewal is refused as reused). That is the recovery.
"""
from __future__ import annotations

import asyncio
import time
import uuid
from typing import Optional

import governance
from services import ai_settings, chatgpt_auth
from services import chatgpt_protocol as proto
from services.ai_settings import AiConfigError, AiUnavailable
from services.chatgpt_auth import ChatGptError

LEASE_SEC = 30
RENEW_SEC = 20  # the renewal call, all of it: well inside LEASE_SEC, leaving time to commit
WAIT_STEPS = 5  # one-second waits for another worker's renewal before giving up on this request
SIGN_IN_AGAIN = "ChatGPT sign-in expired. An admin must sign in again (cockpit > AI)."


def _check_owner(conn: dict, expect: Optional[tuple]) -> None:
    """The connection must still be the one the request was routed on (owner and generation): otherwise another
    operator reconnected in between, and this request must not run on their subscription."""
    if expect is not None and (not expect[0] or expect[1] is None
                               or (conn.get("connected_by"), conn.get("generation")) != expect):
        raise AiUnavailable("the ChatGPT connection changed while this request was starting. Try again.")


async def access_token(force_refresh: bool = False, expect: Optional[tuple] = None) -> tuple[str, Optional[str]]:
    """(access token, account id), renewing first when it is near expiry or `force_refresh`. `expect`: the (owner,
    generation) the request was routed on; a different connection is refused. Raises AiUnavailable with the
    reason when ChatGPT can't be used."""
    if not ai_settings.subscription_enabled():
        raise AiUnavailable("ChatGPT subscription mode is switched off on this server.")
    conn = (await ai_settings.load()).get("chatgpt") or {}
    _check_owner(conn, expect)
    if conn.get("state") == "expired":
        raise AiUnavailable(SIGN_IN_AGAIN)
    tokens = ai_settings.decrypt(conn.get("token_enc"))
    if not tokens:
        raise AiUnavailable("ChatGPT is not connected (or its sign-in can't be read). An admin must sign in "
                            "again (cockpit > AI).")
    if not force_refresh and not proto.needs_refresh(conn.get("expires_ts")):
        return tokens["access"], conn.get("account_id")

    for _ in range(WAIT_STEPS):
        lease, conn, latest = await _take_lease(tokens["access"], expect)
        if lease == "interrupted":
            raise AiUnavailable(SIGN_IN_AGAIN)
        if latest["access"] != tokens["access"] and not proto.needs_refresh(conn.get("expires_ts")):
            return latest["access"], conn.get("account_id")  # another worker renewed it meanwhile
        if lease:
            return await _renew(lease, conn, latest, force_refresh)
        if not force_refresh and float(conn.get("expires_ts") or 0) > time.time():
            return latest["access"], conn.get("account_id")  # being renewed elsewhere; this one still works
        await asyncio.sleep(1)
    raise AiUnavailable("the ChatGPT sign-in is being renewed. Try again in a moment.")


async def _take_lease(seen_access: str, expect: Optional[tuple] = None) -> tuple[Optional[dict], dict, dict]:
    async with chatgpt_auth.locked():
        conn = (await ai_settings.load()).get("chatgpt") or {}
        _check_owner(conn, expect)  # first: a request routed on another connection reads and writes nothing here
        latest = ai_settings.decrypt(conn.get("token_enc"))
        if not latest:
            raise AiUnavailable("ChatGPT was disconnected.")
        if latest["access"] != seen_access and not proto.needs_refresh(conn.get("expires_ts")):
            return None, conn, latest
        now = time.time()
        held = conn.get("refresh_lease") or {}
        if held and float(held.get("until") or 0) > now:
            return None, conn, latest
        if held:  # a renewal took the lease and never finished: it may have spent the refresh token. Not replayed.
            await ai_settings.save({"chatgpt": {**{k: v for k, v in conn.items() if k not in ("token_enc", "refresh_lease")},
                                                "state": "expired", "expired_at": chatgpt_auth._iso(now)}})
            await governance.record("ai.chatgpt_signin_expired", "A ChatGPT renewal was interrupted; its outcome is "
                                    "unknown, so an admin must sign in again", entity_type=ai_settings.COLLECTION,
                                    entity_id=ai_settings.DOC_ID)
            return "interrupted", conn, latest
        lease = {"id": uuid.uuid4().hex, "until": now + LEASE_SEC}
        await ai_settings.save({"chatgpt.refresh_lease": lease})
        return lease, conn, latest


async def _renew(lease: dict, conn: dict, latest: dict, force_refresh: bool) -> tuple[str, Optional[str]]:
    try:  # cut off well inside the lease, so another worker can't take over while this one may still succeed
        renewed = await asyncio.wait_for(chatgpt_auth._token_request(
            {"grant_type": "refresh_token", "refresh_token": latest["refresh"],
             "client_id": chatgpt_auth._client_id()}, previous=latest), RENEW_SEC)
    except asyncio.TimeoutError:
        renewed, error = None, ChatGptError("OpenAI did not answer in time", unknown=True)
    except (ChatGptError, AiConfigError) as e:
        renewed, error = None, e
    if renewed is None:
        e = error
        # Refused for good, or the outcome is unknown (OpenAI may have spent the single-use refresh token): never
        # replayed. Either way the stored pair can't be trusted again: an admin signs in again.
        dead = getattr(e, "revoked", False) or getattr(e, "unknown", False)
        async with chatgpt_auth.locked():
            now_conn = (await ai_settings.load()).get("chatgpt") or {}
            if (now_conn.get("refresh_lease") or {}).get("id") == lease["id"]:
                if dead:  # a dead login is marked expired so every call and the cockpit say so plainly
                    await ai_settings.save({"chatgpt": {**{k: v for k, v in now_conn.items()
                                                           if k not in ("token_enc", "refresh_lease")},
                                                        "state": "expired", "expired_at": chatgpt_auth._iso(time.time())}})
                    await governance.record("ai.chatgpt_signin_expired", "The ChatGPT sign-in expired and could not "
                                            "be renewed; AI is unavailable until an admin signs in again",
                                            entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID)
                else:
                    await ai_settings.save({"chatgpt.refresh_lease": None})
        if dead:
            raise AiUnavailable(SIGN_IN_AGAIN)
        if not force_refresh and float(conn.get("expires_ts") or 0) > time.time():
            return latest["access"], conn.get("account_id")  # renewal failed, but the token still works
        raise AiUnavailable("could not renew the ChatGPT sign-in (OpenAI unreachable or refusing).")

    info = proto.account_info(renewed.pop("id_token", None), renewed["access"])
    async with chatgpt_auth.locked():
        doc = await ai_settings.load()
        now_conn = doc.get("chatgpt") or {}
        ours = ((now_conn.get("refresh_lease") or {}).get("id") == lease["id"]
                and now_conn.get("generation") == conn.get("generation"))
        if ours:
            await ai_settings.save({"chatgpt": {
                **now_conn, "refresh_lease": None, "account_id": info["account_id"] or now_conn.get("account_id"),
                "expires_ts": renewed["expires_ts"], "expires_at": chatgpt_auth._iso(renewed["expires_ts"]),
                "refreshed_at": chatgpt_auth._iso(time.time()),
                "token_enc": ai_settings.encrypt({"access": renewed["access"], "refresh": renewed["refresh"]}),
            }})
        else:  # disconnected or replaced while renewing: not wanted; queued for revoking in the same write
            await ai_settings.save(chatgpt_auth._backlog_with(doc, [renewed]))
    if not ours:
        await chatgpt_auth.drain_backlog()
        raise AiUnavailable("ChatGPT was disconnected while its sign-in was being renewed.")
    return renewed["access"], info["account_id"] or conn.get("account_id")
