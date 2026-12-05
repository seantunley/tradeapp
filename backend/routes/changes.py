"""GET /api/changes: has anything the lists show changed? (#332; core/live_changes.py)

Signed-in callers only, checked by the session token's signature alone: no database read, so polling it never wakes
the database. It names no record, only a version that changes."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Response

from core import jwt_keys, live_changes

router = APIRouter()


@router.get("/changes")
async def changes(response: Response, authorization: Optional[str] = Header(None)) -> dict:
    token = authorization.split(" ", 1)[1] if authorization and authorization.startswith("Bearer ") else ""
    try:
        claims = jwt_keys.decode(token) if token else None
    except Exception:
        claims = None
    if not claims or claims.get("typ") or claims.get("type"):  # a session token, not a download or reset link
        raise HTTPException(401, "Missing or invalid Authorization header")
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    return {"version": live_changes.version()}
