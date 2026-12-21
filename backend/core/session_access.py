"""Two credentials per selected sign-in. Only activity-based renewal slides the family."""
from __future__ import annotations

import time

from fastapi import HTTPException

from core import jwt_keys
from core.auth import SESSION_ENDED


def access_from_refresh(claims: dict) -> dict:
    """Keep the original issue time, methods, scope and authentication age. Never extend idle time."""
    if claims.get("typ") != "refresh" or not claims.get("fid") or not claims.get("sid"):
        raise HTTPException(401, SESSION_ENDED)
    payload = dict(claims)
    del payload["typ"]
    now = int(time.time())
    # All privileged sessions require a second factor (or the explicit test marker).
    # Give every passkey session the same short window, including ordinary dealers.
    limit = 300 if claims.get("role") == "dealer" and claims.get("amr") == ["pwd"] else 120
    deadline = int(payload["exp"])
    remaining = min(limit, deadline - now)
    if remaining <= 0:
        raise HTTPException(401, SESSION_ENDED)
    payload.update(exp=now + remaining, access_only=True, idle_exp=deadline)
    return {"access_token": jwt_keys.encode(payload), "access_seconds": remaining}


def split_session(token: str) -> dict:
    """Split only a newly issued family token, never a grant or an access credential."""
    claims = jwt_keys.decode(token)
    if claims.get("typ") or claims.get("type") or claims.get("access_only"):
        raise ValueError("Expected a new session")
    refresh = {**claims, "typ": "refresh"}
    return {"token": jwt_keys.encode(refresh), **access_from_refresh(refresh)}
