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


def sign_token(user_id: str, email: str, role: str, password_hash: Optional[str] = None, *,
               epoch: int = 0) -> str:
    """A session. `password_hash` binds it to that password (pwv), `epoch` to the user's session generation when
    the sign-in was checked (sv): a change of either, at any moment after, ends it (see sign_session)."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "iat": now.timestamp(),  # compared with the user's sessions_valid_from (end_sessions); sub-second
        "exp": now + timedelta(seconds=JWT_EXPIRES_IN),
        "sv": epoch,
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


def _epoch(user: dict) -> int:
    """The user's session generation: raised by one by every end_sessions(), never by anything else."""
    return int(user.get("session_gen") or 0)


async def sign_session(user: dict) -> str:
    """A session for `user`, the record read BEFORE its password was checked, carrying the hash that was verified.
    The account is read again just before signing: a different password, or sessions ended, or the account
    suspended, archived or deleted since that read, and it is refused (401). The token is bound to the verified
    password and to the generation of that first read (pwv, sv), so a reset or sign-out committing at any moment
    after it (even between this re-read and the signature) ends the session too, whatever the clocks say."""
    fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0}) or {}
    if (fresh.get("password_hash") != user.get("password_hash") or _epoch(fresh) != _epoch(user)
            or fresh.get("deleted_at") or fresh.get("archived_at")
            or (fresh.get("role") != "admin" and fresh.get("active") is False)):
        raise HTTPException(401, "Your account changed while signing in. Please sign in again.")
    return sign_token(user["id"], user["email"], user["role"], password_hash=user["password_hash"],
                      epoch=_epoch(user))


DOWNLOAD_GRANT_SECONDS = 300


def sign_download_grant(user_id: str, path: str, session: dict, user: dict) -> str:
    """A five-minute token for one GET path, for downloads that open outside the app (an in-app browser can't
    send headers). Session tokens are never put in URLs, where browser history and proxy logs keep them. The grant
    inherits the issuing session's binding: its issue time (iat), password (pwv) and the generation it was
    checked under (sv), so it is checked exactly as the session is and ends with it."""
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "typ": "download", "path": path, "iat": session.get("iat", now.timestamp()),
               "sv": session["sv"], "exp": now + timedelta(seconds=DOWNLOAD_GRANT_SECONDS)}
    if session.get("pwv"):
        payload["pwv"] = session["pwv"]
    return pyjwt.encode(payload, JWT_SECRET, algorithm="HS256")


async def _user_from_token(token: str, *, url_path: Optional[str] = None, acting: Optional[str] = None,
                           writing: bool = False) -> dict:
    return (await _session_from_token(token, url_path=url_path, acting=acting, writing=writing))[0]


async def _session_from_token(token: str, *, url_path: Optional[str] = None, acting: Optional[str] = None,
                              writing: bool = False) -> tuple[dict, dict]:
    """The one place a token becomes a user (and its claims), for every way of signing in. A token from a URL
    (`url_path` set) must be a download grant for exactly that path; a session token must come in the
    Authorization header. Deleted accounts are refused either way; every other check below applies to grants and
    sessions alike. A group manager's acting dealership is attached here (core.tenancy.attach_group)."""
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
    # Sessions ended since it was checked. A token without an integer sv (issued before generations existed) is
    # refused: everyone signed in before this release signs in once more, and no old token outlives a revocation.
    if type(decoded.get("sv")) is not int or decoded["sv"] != _epoch(user):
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
    user["_session"] = {"iat": decoded.get("iat", 0), "sv": decoded.get("sv"), "pwv": decoded.get("pwv")}
    governance.set_actor(user)
    return user, decoded


def end_sessions(update: Optional[dict] = None) -> dict:
    """`update` (a Mongo-style update of the user) that also signs the user out everywhere: session_gen goes up by
    one, atomically under the row lock, so two revocations in the same clock tick still give two generations and
    every token issued under an older one stops working. sessions_valid_from ($max: never moves back) is kept as a
    second, time-based cut-off."""
    update = {**(update or {})}
    update["$inc"] = {**update.get("$inc", {}), "session_gen": 1}
    update["$max"] = {**update.get("$max", {}), "sessions_valid_from": datetime.now(timezone.utc).timestamp()}
    return update


async def current_session(request: Request, authorization: Optional[str] = Header(None),
                          x_dealership_id: Optional[str] = Header(None)) -> tuple[dict, dict]:
    """The user and the session token's claims. A group manager's app names the dealership it is working in
    (X-Dealership-Id: an id, or "all" on list screens); anyone else's header is ignored."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Missing or invalid Authorization header")
    return await _session_from_token(authorization.split(" ", 1)[1], acting=x_dealership_id,
                                     writing=request.method not in ("GET", "HEAD", "OPTIONS"))


async def get_current_user(request: Request, authorization: Optional[str] = Header(None),
                           x_dealership_id: Optional[str] = Header(None)) -> dict:
    """The signed-in user (see current_session)."""
    return (await current_session(request, authorization, x_dealership_id))[0]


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
