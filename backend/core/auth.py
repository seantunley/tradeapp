"""Passwords, sign-in tokens, the current user and the permission checks (admin, manager, cover agent)."""
from __future__ import annotations

import logging
import math
import os
import re
import time
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Optional

import bcrypt
import governance
from fastapi import Depends, Header, HTTPException, Query, Request

from core import cover_pages, jwt_keys, read_budget, session_family
from core.config import JWT_EXPIRES_IN, MFA_TEST_OFF, MFA_TEST_OFF_EMAILS, logger
from core.db import db
from core.helpdesk_access import HELPDESK_ROLES, check_request as check_helpdesk_request

if TYPE_CHECKING:
    from core.photo_store import GalleryAccess, PhotoAccess

    AccountRead = PhotoAccess | GalleryAccess | cover_pages.WindowRead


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
    """Every place a password is set (SEC-08): at least 12 characters, within bcrypt's limit, not breached. Spaces at
    the start or end are part of the password, but don't count towards its length or hide a breached one."""
    if len(pw.strip()) < MIN_PASSWORD:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD} characters"
                                 + (", not counting spaces at the start or end." if len(pw) >= MIN_PASSWORD else "."))
    if len(pw.encode()) > MAX_PASSWORD_BYTES:
        raise HTTPException(400, "Password is too long (72 bytes at most).")
    from core.config import APP_ENV
    if APP_ENV != "test" and await _breached(pw.strip()):
        raise HTTPException(400, "This password has appeared in a data breach. Please choose a different one.")


def verify_password(pw: str, hashed: Optional[str]) -> bool:
    if not hashed:  # an account with no password set can't sign in with one (and isn't a crash)
        return False
    try:
        # The first 72 bytes, as bcrypt 4 used: bcrypt 5 refuses longer input, which would lock out an account whose
        # password was set before MAX_PASSWORD_BYTES existed (#576). New passwords are capped at 72 bytes anyway.
        return bcrypt.checkpw(pw.encode()[:MAX_PASSWORD_BYTES], hashed.encode())
    except Exception:
        logger.warning("verify_password: handled failure, continuing with: return False", exc_info=True)
        return False


SECOND_FACTORS = {"otp", "hwk"}  # an authenticator-app or recovery code; a passkey
_WORKSPACE_ONLY = HELPDESK_ROLES | {"regional_manager"}
_MFA_ROLES = _WORKSPACE_ONLY | {"admin"}
STEP_UP_SECONDS = 600  # changing sign-in factors needs a password or factor checked this recently
STEP_UP = "Confirm it's you to change your sign-in settings."


def password_version(password_hash: Optional[str]) -> str:
    """A short fingerprint of the password a session was issued under (never the hash itself)."""
    import hashlib
    return hashlib.sha256((password_hash or "").encode()).hexdigest()[:16]


def session_key(claims: dict) -> str:
    """What a pending factor or passkey set-up is bound to: the session's stable family id (`fid`), so a quiet renewal of
    the token doesn't break a set-up in progress (#714 review); a token without one (issued before renewals) by its own id."""
    return claims.get("fid") or claims.get("sid") or ""


def is_session(claims: dict) -> bool:
    """An ordinary session or a split sign-in's access credential. Every other token TradeAPP signs names its purpose
    (`typ`: download, refresh; `type`: password reset, account set-up) and is never one."""
    return not (claims.get("typ") or claims.get("type"))


def sign_token(user_id: str, email: str, role: str, password_hash: Optional[str] = None, *,
               amr=("pwd",), auth_time: Optional[float] = None, pwv: Optional[str] = None,
               epoch: int = 0, ttl: Optional[int] = None, fid: Optional[str] = None, sid: Optional[str] = None) -> str:
    """A session. `amr` says how it was signed in (pwd, otp, hwk); `auth_time` is when a password or factor was
    last checked (a step-up renews it). `pwv` (or `password_hash`) binds it to a password, `epoch` to the user's
    session generation at the check (sv): a change of either, at any moment after, ends it (core.mfa.issue_token).
    `sid` is random per token (a renewal gives a new one); `fid` is the session family the token belongs to, the same
    through every renewal (core.session_family): what a renewal is checked against and a sign-out revokes. `sid` is given
    only to sign the family's CURRENT token again (a second tab renewing with the previous one)."""
    import secrets
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "iat": now.timestamp(),  # compared with the user's sessions_valid_from (end_sessions); sub-second
        "exp": now + timedelta(seconds=ttl or JWT_EXPIRES_IN),  # ttl: shorter for admins (core.mfa.issue_token)
        "sv": epoch,
        "sid": sid or secrets.token_urlsafe(16),
        "amr": sorted(set(amr)),
        "auth_time": auth_time or now.timestamp(),
    }
    if password_hash is not None:  # bound to the password: any later change of password ends this session
        payload["pwv"] = password_version(password_hash)
    if pwv is not None:
        payload["pwv"] = pwv
    if fid:
        payload["fid"] = fid
    return jwt_keys.encode(payload)


STRONG_AUTH_SECONDS = 600


def recent_strong_auth(token: str) -> bool:
    """Did this session sign in within 10 minutes with a second factor? Read from the token's `auth_time` and `amr`
    claims ("otp": authenticator code, "hwk": passkey), which sign-in sets (core.mfa.issue_token). There is no
    password fallback."""
    try:
        claims = jwt_keys.decode(token)
    except Exception:  # silent-ok: a token that won't decode means not signed in (no claims): the caller is treated as anonymous
        return False
    fresh = datetime.now(timezone.utc).timestamp() - float(claims.get("auth_time") or 0) <= STRONG_AUTH_SECONDS
    return fresh and (test_session_ok(claims) or bool(SECOND_FACTORS & set(claims.get("amr") or [])))


# Testing only (core.config.MFA_TEST_OFF). A password-only sign-in it allows is tagged "tst" in the token's amr and
# counts only while the switch is on, the account is still listed, and the token was issued since that account was last
# listed with the switch on (`accounts`, kept in the database by load_mfa_test_since at start-up), so turning it off ends
# those sessions, and turning it on again or listing an account again doesn't revive them. Each account keeps its own
# time: adding or removing someone else doesn't end its sessions (#1129). A download grant issued from such a session
# lives its own 5 minutes.
TEST_AMR = "tst"
MFA_TEST: dict = {"accounts": {}}


def _test_account(email: Optional[str]) -> str:
    """An account's key in the switch's record ("*" locally, where an empty list means every account): a hash, so the
    record holds no addresses."""
    import hashlib
    return hashlib.sha256((email or "").strip().lower().encode()).hexdigest() if MFA_TEST_OFF_EMAILS else "*"


def mfa_test_off(email: Optional[str]) -> bool:
    """This account may sign in without a second factor (testing only)."""
    return MFA_TEST_OFF and (not MFA_TEST_OFF_EMAILS or (email or "").strip().lower() in MFA_TEST_OFF_EMAILS)


def test_session_ok(claims: dict, email: Optional[str] = None) -> bool:
    """A "tst" (password-only, switch on) session that still counts. `email`: the account as it is now."""
    email = email if email is not None else claims.get("email")
    since = MFA_TEST["accounts"].get(_test_account(email))
    return (TEST_AMR in (claims.get("amr") or ()) and "pwd" in (claims.get("amr") or ())
            and mfa_test_off(email) and since is not None and float(claims.get("iat") or 0) >= since)


async def load_mfa_test_since() -> None:
    """At start-up: an account newly listed while the switch is on (the switch turned on, the account added, or removed
    and added back) has its sessions counted from now; an account that stays listed keeps its time. Read and written
    under one lock, so two servers starting together agree. Meant for one development server: a replica still running
    the old settings keeps them until it is replaced."""
    import hashlib

    import docstore
    key = {"_id": "mfa_test_off"}
    async with docstore.transaction(db):
        await docstore.lock("mfa-test-off")
        doc = await db.operations_settings.find_one(key) or {}
        if not MFA_TEST_OFF:
            if doc.get("on"):
                await db.operations_settings.update_one(key, {"$set": {"on": False, "listed": None, "accounts": {}}})
            MFA_TEST["accounts"] = {}
            return
        kept = dict(doc.get("accounts") or {}) if doc.get("on") else {}
        # The record before #1129 held one time for the whole list and a hash of it: the same list keeps that time.
        if doc.get("on") and "accounts" not in doc and doc.get("listed") == hashlib.sha256(
                ",".join(sorted(MFA_TEST_OFF_EMAILS)).encode()).hexdigest():
            kept = {_test_account(e): doc["since"] for e in MFA_TEST_OFF_EMAILS or ("",)}
        now = datetime.now(timezone.utc).timestamp()
        accounts = {k: float(kept.get(k, now)) for k in {_test_account(e) for e in MFA_TEST_OFF_EMAILS or ("",)}}
        if not doc.get("on") or doc.get("accounts") != accounts:
            await db.operations_settings.update_one(key, {"$set": {"on": True, "listed": None, "since": None,
                                                                    "accounts": accounts}}, upsert=True)
            logger.warning("MFA_TEST_OFF is on for %d listed account(s): two-factor sign-in is off for them.",
                           len(MFA_TEST_OFF_EMAILS))
    MFA_TEST["accounts"] = accounts


def _epoch(user: dict) -> int:
    """The user's session generation: raised by one by every end_sessions(), never by anything else."""
    return int(user.get("session_gen") or 0)


DOWNLOAD_GRANT_SECONDS = 300


def sign_download_grant(user_id: str, path: str, session: dict, user: dict) -> str:
    """A five-minute token for one GET path, for downloads that open outside the app (an in-app browser can't
    send headers). Session tokens are never put in URLs, where browser history and proxy logs keep them. The grant
    inherits the issuing session's binding: its issue time (iat), password (pwv) and the generation it was
    checked under (sv), so it is checked exactly as the session is and ends with it."""
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "typ": "download", "path": path, "iat": session.get("iat", now.timestamp()),
               "sv": session["sv"], "exp": now + timedelta(seconds=DOWNLOAD_GRANT_SECONDS)}
    for k in ("pwv", "fid"):  # fid: the grant ends with its sign-in's family (core.session_family), not only on expiry
        if session.get(k):
            payload[k] = session[k]
    return jwt_keys.encode(payload)


# A photo link's grant (#546) lives PHOTO_GRANT_HOURS to twice that: its expiry is rounded up to a whole period, so
# the same photo has the same URL all period and the viewer's browser cache keeps working. A leaked link works until
# then (never past the session's own end, nor past a sign-out or password change: it is checked as the session is).
PHOTO_GRANT_HOURS = int(os.environ.get("PHOTO_GRANT_HOURS", "12"))


def sign_photo_grant(path: str, session: dict, user: dict) -> str:
    """A download grant (see sign_download_grant) for one photo path, stable for a period. It carries the acting
    dealership the session read the car under (a group manager), so the photo is checked in the same scope."""
    period = PHOTO_GRANT_HOURS * 3600
    exp = (int(time.time()) // period + 2) * period
    # A grant of a family session is stable all period (the browser keeps the photo) and ends with the family: a sign-out,
    # a replay, or its idle deadline (checked on every use). Capping it at the token's own end would change the link at
    # every renewal. An older token (no family) still caps it.
    if isinstance(session.get("exp"), (int, float)) and not session.get("fid"):
        exp = min(exp, int(session["exp"]))
    # A quiet renewal changes iat but preserves the last authentication time.
    # Only move the grant timestamp earlier, never past a sign-out boundary.
    issued = session.get("iat", 0)
    verified = session.get("auth_time")
    if (session.get("fid") and type(verified) in (float, int)
            and (user.get("sessions_valid_from") or 0) < verified <= issued):
        issued = verified
    payload = {"sub": user["id"], "typ": "download", "path": path, "iat": issued, "sv": session["sv"],
               "exp": exp}
    for k in ("pwv", "acting", "fid"):
        if session.get(k):
            payload[k] = session[k]
    return jwt_keys.encode(payload)


# uvicorn's access log prints every request's path and query string: a photo or download grant there would sit in the
# logs as a working link until it expires (#561 review). It is printed as `access_token=…` instead.
_GRANT_IN_URL = re.compile(r"((?:access_)?token=)[^&\s\"']+")


class _NoGrantsInAccessLog(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(_GRANT_IN_URL.sub(r"\1…", a) if isinstance(a, str) else a for a in record.args)
        return True


logging.getLogger("uvicorn.access").addFilter(_NoGrantsInAccessLog())


async def _user_from_token(token: str, *, url_path: Optional[str] = None, acting: Optional[str] = None,
                           writing: bool = False) -> dict:
    return (await _session_from_token(token, url_path=url_path, acting=acting, writing=writing))[0]


# What a person sees when a session or document link can no longer be used: the app shows it on the sign-in screen
# (#520; it used to show "Token expired" and "Missing or invalid Authorization header").
SESSION_ENDED = "Your session has ended. Please sign in again."
LINK_ENDED = "This link has expired. Open the document again from the app."


async def _session_from_token(token: str, *, url_path: Optional[str] = None, acting: Optional[str] = None,
                              writing: bool = False, request_method: Optional[str] = None,
                              request_path: Optional[str] = None, photo: Optional[AccountRead] = None) -> tuple[dict, dict]:
    """The one place a token becomes a user (and its claims), for every way of signing in. A token from a URL
    (`url_path` set) must be a download grant for exactly that path; a session token must come in the
    Authorization header. Deleted accounts are refused either way; every other check below applies to grants and
    sessions alike, and admin or manager sessions signed in without a second factor are refused (older sessions,
    or a dealer since made a manager). A group manager's acting dealership is attached here (core.tenancy.attach_group)."""
    try:
        decoded = jwt_keys.decode(token)
    except Exception:  # expired, tampered or not ours
        raise HTTPException(401, LINK_ENDED if url_path is not None else SESSION_ENDED)
    if decoded.get("typ") == "download":
        if url_path is None or decoded.get("path") != url_path:
            raise HTTPException(401, "This link is not valid here. Open the document again from the app.")
        acting = decoded.get("acting") or acting  # a photo grant keeps the scope it was issued in (sign_photo_grant)
    elif url_path is not None:
        raise HTTPException(401, "Sign-in tokens are not accepted in links. Open the document again from the app.")
    elif decoded.get("typ") == "refresh":
        if request_method != "POST" or request_path not in ("/api/auth/access", "/api/auth/renew", "/api/auth/logout"):
            raise HTTPException(401, SESSION_ENDED)
    elif not is_session(decoded):  # e.g. a password-reset link token
        raise HTTPException(401, SESSION_ENDED)
    from core import live_changes
    fenced_at = live_changes.fence()  # before the read: a drop after it means this request's copy is too old (#332)
    user = await _user_for_claims(decoded, acting, writing, photo=photo,
                                  detail=request_method == "GET" and bool(re.fullmatch(r"/api/(?:cover/)?submissions/[^/]+", request_path or "")),
                                  exchange=request_path == "/api/auth/access",
                                  profile=request_path in ("/api/auth/me", "/api/auth/access"))
    from core.tenancy import check_regional_request, is_regional
    governance.set_actor(user)
    if user.get("role") in HELPDESK_ROLES:
        check_helpdesk_request(request_method, request_path)
        return user, decoded  # never subscribe support staff to trading activity
    if not (url_path is not None and is_regional(user)):  # a photo link was checked with its claims (_user_for_claims)
        check_regional_request(user, request_method, request_path)
    if not decoded.get("typ") and user.get("role") != "regional_manager":
        live_changes.remember(user, decoded["sv"], fenced_at, decoded.get("fid"))
    return user, decoded


def check_continuation(claims: dict) -> None:
    """Only for work admitted with a valid token. Never admits a new request.
    A split access proof expires before its sign-in. Grants and legacy sessions
    remain bounded by their own expiry. Live family checks still apply.
    """
    expires = claims.get("exp")
    if type(expires) not in (int, float) or not math.isfinite(expires):
        raise HTTPException(401, SESSION_ENDED)
    if claims.get("access_only") is True and claims.get("fid") and not claims.get("typ"):
        idle = claims.get("idle_exp")
        if type(idle) is not int or idle < expires:
            raise HTTPException(401, SESSION_ENDED)
        expires = idle
    if expires <= time.time():
        raise HTTPException(401, SESSION_ENDED)


async def reload_user(user: dict) -> dict:
    """This request's user read again now, through every check a new request with the same session makes (the
    account, its home dealership, the session, the second factor, the group's reach), for work that must not act on
    what was read when the request began: a stored PDF before it is served (core/stored_documents). Raises as
    signing in would."""
    claims = user.get("_session") or {}
    check_continuation(claims)
    fresh = await _user_for_claims({**claims, "sub": user.get("id")}, claims.get("acting"), bool(claims.get("writing")))
    check_continuation(claims)
    return fresh


# A user row without the account's two photos (base64, up to ~0.7 MB together; every other field is under 1 KB).
# The request's user is read this way, so the photos stay in Postgres (docstore drops them in SQL); the few
# screens that show them read them themselves (GET /auth/me, a car's submitter, its covers) (#548).
WITHOUT_PHOTOS = {"_id": 0, "profile_pic": 0, "cover_photo": 0}


# Only the profile route needs this projection. Never attach a full dealership to a request or a session.
SESSION_DEALER = {"_id": 0, "id": 1, "name": 1, "province": 1, "address": 1, "active": 1}


async def account_with_home(flt: dict, *, profile: bool = False):
    user, home, _ = await _account_snapshot(flt, profile=profile)
    return user, home


async def _account_snapshot(flt: dict, *, profile: bool, fid: Optional[str] = None, exchange: bool = False,
                            photo: Optional[AccountRead] = None, detail: bool = False):
    """Read a single account and its own dealership from one fresh snapshot.

    Only plain string IDs take the joined path. Recheck both projected rows against
    the lossless fields, and use the ordinary lookup if a legacy value is ambiguous.
    The locks taken during token issuance are separate from this read.
    """
    import docstore

    tables = ("users", "dealerships") + (("session_families",) if fid else ())
    if photo:
        tables += photo.tables
    async with docstore.read_connection(db, tables, overlap_reset=photo is not None or detail) as reader:
        where = db.users._where()
        window = isinstance(photo, cover_pages.WindowRead)
        window_sql = photo.columns(where) if window else ""
        match = db.users._filter_sql(where, flt)
        if match:
            account = docstore._read_col(WITHOUT_PHOTOS, flt, None, where.args, db.users._flags_tbl)
            fields = SESSION_DEALER if profile else {"_id": 0, "active": 1}
            home = docstore._read_col(fields, {"id": True}, None, where.args, db.dealerships._flags_tbl)
            family_sql = "NULL::text"
            if fid:
                family_fields = session_family.LIVE_FIELDS
                if exchange:
                    family_fields = {**family_fields, "id": 1, "current_sid": 1, "prev_sid": 1,
                                     "prev_renewable": 1, "rotated_at": 1}
                family_filter = {"id": fid}
                family_match = db.session_families._filter_sql(where, family_filter)
                if family_match:
                    family_col = docstore._read_col(family_fields, family_filter, None,
                                                    where.args, db.session_families._flags_tbl)
                    family_sql = (f"(SELECT {family_col} FROM {db.session_families._tbl} "
                                  f"WHERE {family_match} ORDER BY seq + 0 LIMIT 1)")
            photo_sql = window_sql if window else photo.columns(where) if photo else ""
            row = await reader.fetchrow(f"""
                SELECT u.raw AS account, d.raw AS home, {family_sql} AS family{photo_sql}
                FROM (SELECT {account}, doc->'dealership_id' AS did, doc->>'role' AS role
                      FROM {db.users._tbl} WHERE {match} ORDER BY seq + 0 LIMIT 1) u
                LEFT JOIN LATERAL (
                    SELECT {home} FROM {db.dealerships._tbl}
                    WHERE u.role = 'dealer' AND jsonb_typeof(u.did) = 'string'
                      AND (doc @> jsonb_build_object('id', u.did)
                           OR doc @> jsonb_build_object('id', jsonb_build_array(u.did)))
                    ORDER BY seq + 0 LIMIT 1
                ) d ON true""", *where.args)
            if not row:
                return None, None, None
            family = None
            if fid and row["family"] is not None:
                record = docstore._load(row["family"])
                if docstore._match(record, family_filter):
                    family = docstore._project(record, family_fields)
            candidate = docstore._load(row["account"])
            if docstore._match(candidate, flt):
                user = docstore._project(candidate, WITHOUT_PHOTOS)
                if photo and photo_sql and (family or (window and not fid)):
                    photo.collect(row)
                did = user.get("dealership_id")
                if user.get("role") != "dealer" or not did:
                    return user, None, family
                if isinstance(did, str) and "\x00" not in did:
                    if row["home"] is None:
                        return user, None, family
                    dealer = docstore._load(row["home"])
                    if docstore._match(dealer, {"id": did}):
                        return user, docstore._project(dealer, fields), family
        user = await db.users.find_one(flt, WITHOUT_PHOTOS, _reader=reader)
        return user, await home_dealership(user, profile=profile, reader=reader) if user else None, None


async def _user_for_claims(decoded: dict, acting: Optional[str], writing: bool, *, profile: bool = False,
                           exchange: bool = False, photo: Optional[AccountRead] = None, detail: bool = False) -> dict:
    # Revocation must be visible on the next request, even on a different server.
    # Read both rows in one statement. No snapshot survives this request.
    fid = decoded.get("fid")
    family = None
    if (isinstance(fid, str) and fid and "\x00" not in fid and db is session_family.db):
        user, home, family = await _account_snapshot({"id": decoded.get("sub")}, profile=profile, fid=fid,
                                                     exchange=exchange, photo=photo, detail=detail)
    elif not fid and (isinstance(photo, cover_pages.WindowRead) or detail):
        user, home, _ = await _account_snapshot({"id": decoded.get("sub")}, profile=profile, photo=photo, detail=detail)
    else:
        user, home = await account_with_home({"id": decoded.get("sub")}, profile=profile)
    if not user:
        raise HTTPException(401, SESSION_ENDED)
    password_hash = user.pop("password_hash", None)
    refused = account_refusal(user, home)
    if refused:
        raise refused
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
    # The sign-in's family (core.session_family): a signed-out or replayed one authorizes nothing, whatever its token's
    # expiry; a download grant also ends at the family's idle deadline (its own expiry can be hours away).
    if decoded.get("fid"):
        refused_message = "You were signed out. Please sign in again."
        if family is None:  # includes missing or ambiguous legacy IDs
            await session_family.check_live(decoded["fid"], decoded.get("sub"), refused_message, fresh=writing)
        else:
            session_family.require_live_row(decoded["fid"], decoded.get("sub"), refused_message, family)
        if exchange and decoded.get("typ") == "refresh":
            await session_family.guard(fid, user["id"], decoded.get("sid"), refused_message, verified_row=family)
    elif session_family.REQUIRE_FAMILY:
        # Signed in before sessions had families (they could not be signed out on the server): sign in once more.
        raise HTTPException(401, "You were signed out. Please sign in again.")
    amr = set(decoded.get("amr") or ())
    if user.get("role") in HELPDESK_ROLES or decoded.get("role") in HELPDESK_ROLES:
        # No URL grants, test-switch sessions or credentials issued for a different role.
        if (decoded.get("typ") == "download" or decoded.get("role") != user.get("role")
                or not SECOND_FACTORS.intersection(amr) or TEST_AMR in amr):
            raise HTTPException(401, SESSION_ENDED)
    if TEST_AMR in amr and not test_session_ok(decoded, user.get("email")):  # switch off, unlisted, or turned on since
        raise HTTPException(401, "Sign in again with your passkey or authenticator code.")
    if decoded.get("typ") != "download" and role_requires_mfa(user) and not (SECOND_FACTORS | {TEST_AMR}) & amr:
        raise HTTPException(401, "Sign in again with your passkey or authenticator code.")
    if user.get("role") == "regional_manager":
        from core.tenancy import attach_regional, is_car_photo
        # A link to a car's photo (#1054) and no other document.
        if decoded.get("typ") == "download" and not is_car_photo(decoded.get("path")):
            raise HTTPException(403, "Regional managers cannot use download grants.")
        await attach_regional(user, acting, writing)
    if user.get("dealer_group_id") and user.get("role") == "dealer":  # dealer groups (core/tenancy.py)
        from core.tenancy import attach_group
        await attach_group(user, acting, writing)
    # Reuse this request's status read on restore. An acting dealership still needs its own lookup.
    if profile:
        user["_session_dealership"] = home if home and home.get("id") == user.get("dealership_id") else None
    # The validated claims reload_user checks again: the session's binding, how it signed in, whether it is a download
    # grant, when it runs out, and the scope it was read with (acting dealership, writing). Request-internal: never
    # returned (routes/auth.py drops "_" keys) nor audited.
    user["_session"] = {"iat": decoded.get("iat", 0), "sv": decoded.get("sv"), "pwv": decoded.get("pwv"),
                        "role": decoded.get("role"),
                        "auth_time": decoded.get("auth_time"), "idle_exp": decoded.get("idle_exp"),
                        "access_only": decoded.get("access_only") is True,
                        "family_deadline": family.get("deadline") if family else None,
                        "amr": decoded.get("amr"), "typ": decoded.get("typ"), "exp": decoded.get("exp"),
                        "path": decoded.get("path"), "acting": acting, "writing": writing, "fid": decoded.get("fid")}
    return user


def account_refusal(user: dict, dealership: Optional[dict]) -> Optional[HTTPException]:
    """Why this account may not act now, or None. The one rule for every request (_session_from_token) and, under
    the row locks, for every sign-in and factor change (core.mfa.hold), so the two can't drift apart.
    Suspending or archiving an account takes effect on sessions already open; admins can't be suspended from the
    User Manager. A suspended home dealership suspends every member, whatever their own flag says. Threat detection
    (PR #85): a lock waits for an admin; a hold lapses by itself."""
    if user.get("deleted_at"):  # soft-deleted accounts cannot use the API on any path
        return HTTPException(401, "Account has been deleted")
    if (user.get("archived_at") or (user.get("role") != "admin" and user.get("active") is False)
            or (user.get("role") == "dealer" and dealership is not None and dealership.get("active") is False)):
        return HTTPException(401, "This account is suspended. Please contact TradeApp.")
    if user.get("security_locked_at"):
        return HTTPException(401, "This account is locked for security. Please contact TradeApp.")
    if (user.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat():
        return HTTPException(429, "Unusual activity was detected on this account. Please try again in 15 minutes.")
    return None


async def home_dealership(user: dict, *, locked: bool = False, profile: bool = False, reader=None) -> Optional[dict]:
    """A dealer's own dealership (None for others). `locked`: inside a transaction, its row locked until it commits."""
    if user.get("role") != "dealer" or not user.get("dealership_id"):
        return None
    projection = SESSION_DEALER if profile else {"_id": 0, "active": 1}
    if locked:
        return (await db.dealerships.find_locked({"id": user["dealership_id"]}, projection) or [None])[0]
    return await db.dealerships.find_one({"id": user["dealership_id"]}, projection, _reader=reader)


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
                          x_dealership_id: Optional[str] = Header(None),
                          x_session_family: Optional[str] = Header(None)) -> tuple[dict, dict]:
    """The user and the session token's claims. A group manager's app names the dealership it is working in
    (X-Dealership-Id: an id, or "all" on list screens); anyone else's header is ignored. The app names the sign-in its
    screen belongs to (X-Session-Family) on every change: if the browser's shared token is now another sign-in's (the person
    signed in again in another window), the change is refused (409) rather than done under the new sign-in from a stale screen."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, SESSION_ENDED)
    read = request.method in ("GET", "HEAD", "OPTIONS") or read_budget.body_read(request.method, request.url.path)
    gallery = None
    if (request.method == "GET" and "window" in request.query_params
            and request.url.path in ("/api/cover/declined-submissions", "/api/cover/submissions", "/api/cover/mine")):
        gallery = cover_pages.WindowRead(db, request, authorization, x_dealership_id)
    if request.method == "GET" and request.url.path.endswith("/media"):
        path = re.fullmatch(r"/api/submissions/([^/\x00]+)/media", request.url.path)
        if path and "original" not in request.query_params:
            from core import photo_store
            if db is photo_store.db:
                gallery = photo_store.GalleryAccess(path[1])
    # Match role allowlists against the ASGI router path, independent of the host header.
    session = await _session_from_token(authorization.split(" ", 1)[1], acting=x_dealership_id,
                                        writing=not read, photo=gallery,
                                        request_method=request.method, request_path=request.scope["path"])
    # Direct callers may omit FastAPI's Header default. Read the actual request in that case.
    expected_family = x_session_family if isinstance(x_session_family, str) else request.headers.get("x-session-family")
    if expected_family and expected_family != session[1].get("fid"):
        raise HTTPException(409, "You signed in again in another window. Reload this page to continue.")
    await _billing_hold(session[0], request)
    await _request_budget(session[0], request)
    if isinstance(gallery, cover_pages.WindowRead):
        request.state.cover_window = gallery
    elif gallery and gallery.rows:
        request.state.gallery_access = gallery
    return session


async def _request_budget(user: dict, request: Request) -> None:
    """Several dependencies may resolve the same authenticated request. Admit it once."""
    if request.scope.get("_budget_charged"):
        return
    from core import threat
    wait, hourly, finding = await read_budget.work_budgets.admit(
        user, request.method, request.url.path, time.monotonic(), count_reads=threat.ENABLED)
    if finding and (ctx := governance._request.get()):
        await threat._safe_act(db, ctx, user["id"], "budget", detail={
            "kind": finding, "budget": read_budget.BUDGETS[finding], "window_s": read_budget.WINDOW_S})
    if hourly:
        raise HTTPException(429, read_budget.message(hourly), headers={"Retry-After": str(hourly)})
    if wait:
        raise HTTPException(429, "Too many requests. Please try again in a minute.", headers={"Retry-After": str(wait)})
    request.scope["_budget_charged"] = True


async def _billing_hold(user: dict, request: Request) -> None:
    """A dealership on hold for an unpaid invoice can view, not act or download (billing/suspension.py). Nothing while
    billing is off."""
    from billing import suspension
    await suspension.guard(user, request.method, request.url.path)


async def get_current_user(request: Request, authorization: Optional[str] = Header(None),
                           x_dealership_id: Optional[str] = Header(None),
                           x_session_family: Optional[str] = Header(None)) -> dict:
    """The signed-in user (see current_session)."""
    return (await current_session(request, authorization, x_dealership_id, x_session_family))[0]


async def recent_session(session: tuple[dict, dict] = Depends(current_session)) -> tuple[dict, dict]:
    """For changing sign-in factors: a password or factor checked in the last 10 minutes, else 428 and the app
    asks for one (POST /auth/step-up), so a stolen session alone can't add or remove factors."""
    if datetime.now(timezone.utc).timestamp() - float(session[1].get("auth_time") or 0) > STEP_UP_SECONDS:
        raise HTTPException(428, STEP_UP)
    return session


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
    photo = None
    path = re.fullmatch(r"/api/submissions/([^/\x00]+)/photos/([0-9a-f]{16,64})", request.url.path)
    if path:
        from core import photo_store
        if db is photo_store.db:
            photo = photo_store.PhotoAccess(path[1], path[2])
    if authorization and authorization.startswith("Bearer "):
        user, _ = await _session_from_token(authorization.split(" ", 1)[1], photo=photo)
    elif access_token:
        user, _ = await _session_from_token(access_token, url_path=request.url.path, photo=photo)
    else:
        raise HTTPException(401, SESSION_ENDED)
    await _billing_hold(user, request)
    await _request_budget(user, request)
    if photo and photo.rows:
        request.state.photo_access = photo
    return user


# Two separate dealer permissions (DEAL-12). The old `is_pricing_agent` flag did both jobs; users who only
# have it keep both permissions, and admins can now grant each on its own.
def is_manager(user: dict) -> bool:
    """Managerial rights inside the user's OWN dealership: deal tracking, stock, suppliers, dealer offers."""
    return user.get("role") not in _WORKSPACE_ONLY and bool(user.get("is_manager", user.get("is_pricing_agent")))


# Manager and Give cover access are switched on by TradeApp (routes/cover.admin_set_permissions), never by a dealership.
ASK_MANAGER = "Ask a manager at your dealership, or contact TradeApp support if you need manager access."


def role_requires_mfa(user: dict) -> bool:
    """Admins, staff and managers (including group managers) need a passkey or an authenticator app. This is
    the role's rule, used for the privileged session length and factor safeguards even while the test switch is on."""
    from core.tenancy import has_reporting
    return (has_reporting(user) or user.get("role") in _MFA_ROLES
            or is_manager(user) or bool(user.get("dealer_group_id")))


def second_factor_required(user: dict) -> bool:
    """Helpdesk access always requires a factor, even when the test switch covers the whole development site."""
    return user.get("role") in HELPDESK_ROLES or (role_requires_mfa(user) and not mfa_test_off(user.get("email")))


def is_cover_agent(user: dict) -> bool:
    """Give Cover: read OTHER dealerships' submissions (TradeAPP's price hidden) and place covers on them."""
    return user.get("role") not in _WORKSPACE_ONLY and bool(user.get("is_cover_agent", user.get("is_pricing_agent")))


async def require_admin(current: dict = Depends(get_current_user)) -> dict:
    if current.get("role") != "admin":
        raise HTTPException(403, "Admin access required")
    return current

