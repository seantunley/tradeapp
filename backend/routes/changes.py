"""GET /api/changes: has anything this caller's lists show changed? (#332; core/live_changes.py)

In single-instance mode, commits invalidate the local poll profile. The token's signature and expiry are checked, and its
session claims against the copy the caller's last ordinary request left (live_changes.remember). Without a current
copy (a restart, a revoked or changed account), the answer is `{"version": null}`: the app then relies on reloading
on focus until its next ordinary request. The version is opaque and covers only the caller's own audiences."""
from __future__ import annotations

import asyncio
import contextvars
import hashlib
import json
import random
import time
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Response
from fastapi.responses import StreamingResponse

from core import jwt_keys, live_changes, scale_store, session_family
import docstore
import governance
from core.auth import HELPDESK_ROLES, SESSION_ENDED, check_continuation

router = APIRouter()


def _claims(authorization):
    token = authorization.split(" ", 1)[1] if authorization and authorization.startswith("Bearer ") else ""
    try:
        claims = jwt_keys.decode(token) if token else None  # signature and expiry
    except Exception:  # silent-ok: a token that doesn't decode is answered 401 (the session ended) just below
        claims = None
    if not claims or claims.get("typ") or claims.get("type") or type(claims.get("sv")) is not int:
        raise HTTPException(401, SESSION_ENDED)
    return claims


async def _audience(claims, *, stream=False):
    if claims.get("role") in HELPDESK_ROLES:
        return None, None
    if scale_store.enabled():
        from core.auth import _user_for_claims
        # A different instance may have revoked this family or changed the caller's reach.
        try:
            current = await _user_for_claims(claims, None, False)
        except HTTPException:
            return None, None
        if current.get("role") in ("regional_manager", *HELPDESK_ROLES):
            return None, None
        return live_changes.scopes_of_user(current), current
    scopes = live_changes.session_scopes(claims)
    if scopes is not None and claims.get("fid"):
        deadline = live_changes.remembered_deadline(claims)
        # Only the opaque single-process poll can use the post-commit fence.
        # Streams, missing invalidation hooks and legacy rows use a live read.
        if not stream and docstore.AUDIT_HOOK is governance.change_entries and type(deadline) in (int, float):
            return (scopes, None) if session_family._now() < deadline else (None, None)
        try:
            await session_family.check_live(claims["fid"], claims["sub"], SESSION_ENDED)
        except HTTPException:
            return None, None
        # A profile may have been invalidated while the database read was in flight.
        scopes = live_changes.session_scopes(claims)
    return scopes, None


async def _snapshot(claims, current):
    if current is not None:
        return await live_changes.read_poll(current)
    version = live_changes.version_for(claims)
    if version is None:
        return {"version": None}
    return {"version": version, "activity_version": live_changes.activity_version(),
            "dealer_version": live_changes.version_for(claims, dealer_only=True)}


async def _read_change(claims):
    scopes, user = await _audience(claims, stream=True)
    return scopes, await _snapshot(claims, user) if scopes is not None else {"version": None}


async def _recheck(hub, authorization, claims):
    """Join only overlapping reads for the same verified token and notification.
    A later notification always requires a new snapshot, even during an existing read."""
    if not scale_store.enabled():
        return await _read_change(claims)
    key = (hub.revision, hashlib.sha256(authorization.encode()).digest())
    pending = hub.checks.get(key)
    if pending is None or pending.done():
        pending = asyncio.create_task(_read_change(claims), context=contextvars.Context())
        hub.checks[key] = pending

        def release(task):
            if hub.checks.get(key) is task:
                del hub.checks[key]
            if not task.cancelled():
                task.exception()  # observe failures even if all waiting tabs have closed

        pending.add_done_callback(release)
    return await asyncio.shield(pending)


CROWD_WAIT_S, CROWD_MAX_S = 0.1, 20  # per open stream, and at most


async def _changed(dirty, crowd):
    """Wait for a change, or 25 s. The caller's own dealership and covers are told at once. A change to another
    dealer's car concerns everyone online: the more there are, the wider their list reloads are spread, and changes
    that follow meanwhile are told once (#1444). The app gives a silent stream up after 35 s, so 30 s is the most."""
    started = time.monotonic()
    try:
        await asyncio.wait_for(dirty.wait(), timeout=25)
        await asyncio.sleep(0.025)  # coalesce after-commit notifications for the same transaction
        if not dirty.own.is_set():
            spread = random.uniform(0, min(CROWD_MAX_S, crowd * CROWD_WAIT_S))
            await asyncio.wait_for(dirty.own.wait(), timeout=min(spread, 30 - (time.monotonic() - started)))
    except asyncio.TimeoutError:
        pass  # heartbeat also reconciles a lost notification


async def _events(authorization, claims, scopes, current, topics):
    # Subscribe before reading. A commit during the read leaves the event set for the next pass.
    with live_changes.subscribe(topics) as (dirty, hub):
        await hub.ready.wait()
        if hub.failed:
            return
        dirty.clear()
        snapshot = await _snapshot(claims, current)
        while not hub.failed:
            try:
                check_continuation(claims)
            except HTTPException:
                return
            yield "data: " + json.dumps(snapshot) + "\n\n"
            if not snapshot["version"]:
                return
            await _changed(dirty, len(hub.listeners))
            try:
                # Only the original, already admitted stream can continue.
                # Recheck its signature (including key withdrawal) and the
                # signed session cutoff. All new connections use _claims.
                verified = jwt_keys.decode(authorization.split(" ", 1)[1], verify_exp=False)
                if verified != claims:
                    return
                check_continuation(verified)
            except Exception:  # silent-ok: invalid, expired or withdrawn proof ends the stream
                return
            if hub.failed:
                return
            dirty.clear()
            latest, snapshot = await _recheck(hub, authorization, claims)
            if latest != scopes:
                yield 'data: {"version":null}\n\n'
                return


@router.get("/changes")
async def changes(response: Response, authorization: Optional[str] = Header(None),
                  accept: Optional[str] = Header(None), activity: bool = False, dealer_only: bool = False):
    claims = _claims(authorization)
    scopes, current = await _audience(claims, stream=accept == "text/event-stream")
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    if scopes is None:
        return {"version": None}
    if accept == "text/event-stream":
        topics = {s for s in scopes if s == "all" or s.startswith("d:")} if dealer_only else set(scopes)
        if activity:
            topics.add("activity")
        return StreamingResponse(_events(authorization, claims, scopes, current, topics),
                                 media_type="text/event-stream",
                                 headers={"Cache-Control": "private, no-store", "X-Accel-Buffering": "no"})
    return await _snapshot(claims, current)
