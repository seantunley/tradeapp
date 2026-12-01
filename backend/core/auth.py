"""Passwords, sign-in tokens, the current user and the permission checks (admin, manager, cover agent)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import governance
import jwt as pyjwt
from fastapi import Depends, Header, HTTPException, Query, Request

from core.config import JWT_EXPIRES_IN, JWT_SECRET, logger
from core.db import db


BCRYPT_ROUNDS = 12
MIN_PASSWORD = 12
MAX_PASSWORD_BYTES = 72  # bcrypt ignores (4.x) or refuses (5.x) anything longer


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt(BCRYPT_ROUNDS)).decode()


# Checked when an e-mail has no account, so a failed sign-in costs the same either way (no timing hint).
DUMMY_HASH = "$2b$12$vTvPBl4/SFWI6Lu/8.n7VuzsqB.fwRxyQFGDFMcZTCtczd1tPG.Xi"  # of a random value nobody knows


def needs_rehash(hashed: str) -> bool:
    """True for a hash made with a lower cost than today's (SEC-12); it is replaced at the next sign-in."""
    try:
        return int(hashed.split("$")[2]) < BCRYPT_ROUNDS
    except (IndexError, ValueError):
        return False


async def _breached(pw: str) -> bool:
    """Is this password in a known breach? Have I Been Pwned's range API is sent only the first 5 characters of
    the SHA-1 (k-anonymity), never the password. If the service can't be reached the password is allowed."""
    import hashlib

    import httpx
    digest = hashlib.sha1(pw.encode()).hexdigest().upper()
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            r = await client.get(f"https://api.pwnedpasswords.com/range/{digest[:5]}", headers={"Add-Padding": "true"})
        r.raise_for_status()
    except Exception:
        logger.warning("Breached-password check unavailable; password allowed", exc_info=True)
        return False
    return any(line.split(":")[0] == digest[5:] and not line.endswith(":0") for line in r.text.splitlines())


async def validate_new_password(pw: str) -> None:
    """Every place a password is set (SEC-08): at least 12 characters, within bcrypt's limit, not breached."""
    if len(pw) < MIN_PASSWORD:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD} characters.")
    if len(pw.encode()) > MAX_PASSWORD_BYTES:
        raise HTTPException(400, "Password is too long (72 bytes at most).")
    from core.config import APP_ENV
    if APP_ENV != "test" and await _breached(pw):
        raise HTTPException(400, "This password has appeared in a data breach. Please choose a different one.")


def verify_password(pw: str, hashed: Optional[str]) -> bool:
    if not hashed:  # an account with no password set can't sign in with one (and isn't a crash)
        return False
    try:
        return bcrypt.checkpw(pw.encode(), hashed.encode())
    except Exception:
        logger.warning("verify_password: handled failure, continuing with: return False", exc_info=True)
        return False


def password_version(password_hash: Optional[str]) -> str:
    """A short fingerprint of the password a session was issued under (never the hash itself)."""
    import hashlib
    return hashlib.sha256((password_hash or "").encode()).hexdigest()[:16]


def sign_token(user_id: str, email: str, role: str, password_hash: Optional[str] = None) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "iat": now.timestamp(),  # compared with the user's sessions_valid_from (end_sessions); sub-second
        "exp": now + timedelta(seconds=JWT_EXPIRES_IN),
    }
    if password_hash is not None:  # bound to the password: any later change of password ends this session
        payload["pwv"] = password_version(password_hash)
    return pyjwt.encode(payload, JWT_SECRET, algorithm="HS256")


STRONG_AUTH_SECONDS = 600


def recent_strong_auth(token: str) -> bool:
    """Did this session sign in within 10 minutes with a second factor? Read from the token's `auth_time` and `amr`
    claims ("otp": authenticator code, "hwk": passkey), which sign-in adds with passkeys and MFA (#80). There is no
    password fallback: until #80 is merged no session carries these claims, so whatever requires this is unavailable
    rather than weakly protected."""
    try:
        claims = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except Exception:
        return False
    fresh = datetime.now(timezone.utc).timestamp() - float(claims.get("auth_time") or 0) <= STRONG_AUTH_SECONDS
    return fresh and bool({"otp", "hwk"} & set(claims.get("amr") or []))


DOWNLOAD_GRANT_SECONDS = 300


def sign_download_grant(user_id: str, path: str) -> str:
    """A five-minute token for one GET path, for downloads that open outside the app (an in-app browser can't
    send headers). Session tokens are never put in URLs, where browser history and proxy logs keep them."""
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "typ": "download", "path": path, "iat": now.timestamp(),
               "exp": now + timedelta(seconds=DOWNLOAD_GRANT_SECONDS)}
    return pyjwt.encode(payload, JWT_SECRET, algorithm="HS256")


async def _user_from_token(token: str, *, url_path: Optional[str] = None, acting: Optional[str] = None,
                           writing: bool = False) -> dict:
    """The one place a token becomes a user, for every way of signing in. A token from a URL (`url_path` set)
    must be a download grant for exactly that path; a session token must come in the Authorization header.
    Deleted accounts are refused either way."""
    try:
        decoded = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except Exception:
        raise HTTPException(401, "Invalid token")
    if decoded.get("typ") == "download":
        if url_path is None or decoded.get("path") != url_path:
            raise HTTPException(401, "This link is not valid here. Open the document again from the app.")
    elif url_path is not None:
        raise HTTPException(401, "Sign-in tokens are not accepted in links. Open the document again from the app.")
    elif decoded.get("typ") or decoded.get("type"):  # e.g. a password-reset link token: never a session
        raise HTTPException(401, "Invalid token")
    user = await db.users.find_one({"id": decoded.get("sub")}, {"_id": 0})
    password_hash = (user or {}).pop("password_hash", None)  # compared below, never handed to routes
    if not user:
        raise HTTPException(401, "User not found")
    if user.get("deleted_at"):  # soft-deleted accounts cannot use the API on any path
        raise HTTPException(401, "Account has been deleted")
    # Suspending or archiving an account, or changing its password, takes effect on sessions already open, not
    # only at the next sign-in. Admins can't be suspended from the User Manager.
    if user.get("archived_at") or (user.get("role") != "admin" and user.get("active") is False):
        raise HTTPException(401, "This account is suspended. Please contact TradeAPP.")
    # At or before: a token issued in the same clock tick as a sign-out counts as signed out (Windows clocks tick
    # in ~15 ms steps, so equal times happen).
    if user.get("sessions_valid_from") and decoded.get("iat", 0) <= user["sessions_valid_from"]:
        raise HTTPException(401, "You were signed out. Please sign in again.")
    if decoded.get("pwv") and decoded["pwv"] != password_version(password_hash):
        raise HTTPException(401, "Your password was changed. Please sign in again.")
    # A suspended dealership suspends every member, whatever their own flag says (checked here, centrally).
    if user.get("role") == "dealer" and user.get("dealership_id"):
        dship = await db.dealerships.find_one({"id": user["dealership_id"]}, {"_id": 0, "active": 1})
        if dship and dship.get("active") is False:
            raise HTTPException(401, "This account is suspended. Please contact TradeAPP.")
    # Threat detection (core/threat.py): a lock waits for an admin; a hold lapses by itself.
    if user.get("security_locked_at"):
        raise HTTPException(401, "This account is locked for security. Please contact TradeAPP.")
    if (user.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat():
        raise HTTPException(429, "Unusual activity was detected on this account. Please try again in 15 minutes.")
    if user.get("dealer_group_id") and user.get("role") == "dealer":  # dealer groups (core/tenancy.py)
        from core.tenancy import attach_group
        await attach_group(user, acting, writing)
    governance.set_actor(user)
    return user


def end_sessions() -> dict:
    """The $set that signs a user out everywhere: every token issued before now stops working."""
    return {"sessions_valid_from": datetime.now(timezone.utc).timestamp()}


async def get_current_user(request: Request, authorization: Optional[str] = Header(None),
                           x_dealership_id: Optional[str] = Header(None)) -> dict:
    """The signed-in user. A group manager's app names the dealership it is working in (X-Dealership-Id: an id, or
    "all" on list screens); anyone else's header is ignored."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Missing or invalid Authorization header")
    return await _user_from_token(authorization.split(" ", 1)[1], acting=x_dealership_id,
                                  writing=request.method not in ("GET", "HEAD", "OPTIONS"))


async def _resolve_user_from_token(token: str) -> dict:
    """A session token from the Authorization header (kept for callers that read the header themselves)."""
    return await _user_from_token(token)


async def get_user_flexible(
    request: Request,
    authorization: Optional[str] = Header(None),
    access_token: Optional[str] = Query(None),
) -> dict:
    """For GET endpoints that return documents: the Authorization header, or an `?access_token=` download grant
    for this exact path (see sign_download_grant)."""
    if authorization and authorization.startswith("Bearer "):
        return await _user_from_token(authorization.split(" ", 1)[1])
    if access_token:
        return await _user_from_token(access_token, url_path=request.url.path)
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
