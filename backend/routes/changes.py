"""GET /api/changes: has anything this caller's lists show changed? (#332; core/live_changes.py)

In single-instance mode, no database read, so polling it never wakes the database. The token's signature and expiry are checked, and its
session claims against the copy the caller's last ordinary request left (live_changes.remember). Without a current
copy (a restart, a revoked or changed account), the answer is `{"version": null}`: the app then relies on reloading
on focus until its next ordinary request. The version is opaque and covers only the caller's own audiences."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Response

from core import jwt_keys, live_changes, scale_store
from core.auth import SESSION_ENDED

router = APIRouter()


@router.get("/changes")
async def changes(response: Response, authorization: Optional[str] = Header(None)) -> dict:
    token = authorization.split(" ", 1)[1] if authorization and authorization.startswith("Bearer ") else ""
    try:
        claims = jwt_keys.decode(token) if token else None  # signature and expiry
    except Exception:  # silent-ok: a token that doesn't decode is answered 401 (the session ended) just below
        claims = None
    if not claims or claims.get("typ") or claims.get("type") or type(claims.get("sv")) is not int:
        raise HTTPException(401, SESSION_ENDED)
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    if scale_store.enabled():
        from core.auth import _user_for_claims
        # A different instance may have revoked this family or changed the caller's reach.
        try:
            current = await _user_for_claims(claims, None, False)
        except HTTPException:
            return {"version": None}
        if current.get("role") == "regional_manager":
            return {"version": None}
        return await live_changes.read_poll(current)
    version = live_changes.version_for(claims)
    if version is None:
        return {"version": None}
    return {"version": version, "activity_version": live_changes.activity_version(),
            "dealer_version": live_changes.version_for(claims, dealer_only=True)}
