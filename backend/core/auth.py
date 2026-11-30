"""Passwords, sign-in tokens, the current user and the permission checks (admin, manager, cover agent)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import governance
import jwt as pyjwt
from fastapi import Depends, Header, HTTPException, Query

from server import db, JWT_EXPIRES_IN, JWT_SECRET, logger  # late import: loaded after server is defined


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt(10)).decode()


def verify_password(pw: str, hashed: Optional[str]) -> bool:
    if not hashed:  # an account with no password set can't sign in with one (and isn't a crash)
        return False
    try:
        return bcrypt.checkpw(pw.encode(), hashed.encode())
    except Exception:
        logger.warning("verify_password: handled failure, continuing with: return False", exc_info=True)
        return False


def sign_token(user_id: str, email: str, role: str) -> str:
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "exp": datetime.now(timezone.utc) + timedelta(seconds=JWT_EXPIRES_IN),
    }
    return pyjwt.encode(payload, JWT_SECRET, algorithm="HS256")


async def get_current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Missing or invalid Authorization header")
    token = authorization.split(" ", 1)[1]
    try:
        decoded = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except Exception:
        raise HTTPException(401, "Invalid token")
    user = await db.users.find_one({"id": decoded["sub"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(401, "User not found")
    # Soft-deleted accounts cannot use the API — enforced at the
    # dependency layer so no downstream endpoint accidentally serves
    # a tombstoned user.
    if user.get("deleted_at"):
        raise HTTPException(401, "Account has been deleted")
    governance.set_actor(user)
    return user


async def _resolve_user_from_token(token: str) -> dict:
    """Decode a raw JWT (from Authorization header or `access_token` query param).

    Used by GET endpoints that need to be embed-able inside a mobile in-app
    browser (WebBrowser.openBrowserAsync) which cannot forward custom headers.
    """
    try:
        decoded = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except Exception:
        raise HTTPException(401, "Invalid token")
    user = await db.users.find_one({"id": decoded["sub"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(401, "User not found")
    governance.set_actor(user)
    return user


async def get_user_flexible(
    authorization: Optional[str] = Header(None),
    access_token: Optional[str] = Query(None),
) -> dict:
    """Auth dependency that accepts either the Authorization header OR an
    `?access_token=` query parameter. Only intended for GET endpoints that
    return blob content (PDFs) previewable in an in-app browser.
    """
    if authorization and authorization.startswith("Bearer "):
        return await _resolve_user_from_token(authorization.split(" ", 1)[1])
    if access_token:
        return await _resolve_user_from_token(access_token)
    raise HTTPException(401, "Missing authentication")


# Two separate dealer permissions (DEAL-12). The old `is_pricing_agent` flag did both jobs; users who only
# have it keep both permissions, and admins can now grant each on its own.
def is_manager(user: dict) -> bool:
    """Managerial rights inside the user's OWN dealership: deal tracking, stock, suppliers, dealer offers."""
    return bool(user.get("is_manager", user.get("is_pricing_agent")))


def is_cover_agent(user: dict) -> bool:
    """Give Cover: read OTHER dealerships' submissions (TradeAPP's price hidden) and place covers on them."""
    return bool(user.get("is_cover_agent", user.get("is_pricing_agent")))


async def require_admin(current: dict = Depends(get_current_user)) -> dict:
    if current.get("role") != "admin":
        raise HTTPException(403, "Admin access required")
    return current
