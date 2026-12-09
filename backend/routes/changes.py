"""GET /api/changes: has anything this caller's lists show changed? (#332; core/live_changes.py)

No database read, so polling it never wakes the database. The token's signature and expiry are checked, and its
session claims against the copy the caller's last ordinary request left (live_changes.remember). Without a current
copy (a restart, a revoked or changed account), the answer is `{"version": null}`: the app then relies on reloading
on focus until its next ordinary request. The version is opaque and covers only the caller's own audiences."""
from __future__ import annotations

import os
import asyncio
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Response, Query, Request

from core import jwt_keys, live_changes, shared_changes
from core.db import db
from core.auth import SESSION_ENDED

router = APIRouter()


def _claims(authorization: Optional[str]) -> dict:
    token = authorization.split(" ", 1)[1] if authorization and authorization.startswith("Bearer ") else ""
    try:
        claims = jwt_keys.decode(token) if token else None  # signature and expiry
    except Exception:  # silent-ok: a token that doesn't decode is answered 401 (the session ended) just below
        claims = None
    if not claims or claims.get("typ") or claims.get("type") or type(claims.get("sv")) is not int:
        raise HTTPException(401, SESSION_ENDED)
    return claims


@router.get("/changes")
async def changes(response: Response, authorization: Optional[str] = Header(None),
                  x_dealership_id: Optional[str] = Header(None)) -> dict:
    claims = _claims(authorization)
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    if shared_changes.enabled():
        token = authorization.split(" ", 1)[1]
        await shared_changes.replica.recover_profile(db, token, x_dealership_id, claims)
        version = await shared_changes.replica.version(db, token, x_dealership_id, claims)
        _claims(authorization)
        return {"version": version}
    return {"version": live_changes.version_for(claims)}



@router.get("/changes/wait")
async def changes_wait(request: Request, response: Response, since: str = Query(..., pattern=r"^[0-9a-f]{8}\.[0-9a-f]{16}$"),
                       authorization: Optional[str] = Header(None), x_dealership_id: Optional[str] = Header(None)) -> dict:
    """Wait briefly for an opaque scoped change hint; ordinary polling remains the fallback."""
    claims = _claims(authorization)
    if os.environ.get("CHANGE_WAIT_ENABLED", "").lower() != "true":
        raise HTTPException(404, "Change wait unavailable")
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    shared = shared_changes.enabled()
    task = asyncio.create_task(shared_changes.replica.wait(db, authorization.split(" ", 1)[1], x_dealership_id, claims, since)
                               if shared else live_changes.wait_for_change(claims, since))
    try:
        # ASGI request cancellation is not automatic for ordinary JSON handlers.
        while not task.done():
            if await request.is_disconnected():
                raise HTTPException(499, "Client disconnected")
            await asyncio.wait({task}, timeout=0.5)
        version = await task
        _claims(authorization)  # signature/expiry rechecked before returning
        # A drop between waking and returning must fail closed.
        if shared:
            # Revalidate in a new bounded batch before returning a non-null result.
            version = await shared_changes.replica.version(db, authorization.split(" ", 1)[1], x_dealership_id, claims) if version is not None else None
            _claims(authorization)
            return {"version": version}
        return {"version": live_changes.version_for(claims) if version is not None else None}
    except live_changes.WaitBusy:
        raise HTTPException(429, "Change wait busy", headers={"Retry-After": "5"}) from None
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
