"""Operations console thresholds (#96): the warning and critical levels behind every colour on the console, and
the critical levels the collector raises incidents at for the measures in ALERTING (routes/operations.collect);
the others colour the console only. Shared by all admins.

Changing them follows the security operator policy of PR #85 (routes/security_operators.py), so there is one
operator model: an admin granted `security_operator` by another admin, signed in with a passkey or an
authenticator code (#80) within the last 10 minutes; no password fallback. Until #80 is merged no session
carries those claims, so changes are unavailable (403, step_up: mfa) rather than weakly protected. Inside the
change's transaction the actor is re-read under a row lock and checked again (still an admin and operator, not
locked, held, deleted, archived or suspended, this session not ended). A change names the revision it was made
against, so two operators can't overwrite each other; the change and its before/after audit entry commit together
or not at all. A measure set to null goes back to its default (the rollback). On the combined stack these checks
become #85's shared helpers (core.auth.recent_strong_auth, security_operators._usable / _session_current)."""
from __future__ import annotations

import asyncio
import hashlib
import time
from datetime import datetime, timezone
from typing import Dict, Optional

import jwt as pyjwt
from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

import docstore
import governance
from core.auth import require_admin
from core.config import JWT_SECRET
from core.db import db
from core.util import now_utc

router = APIRouter(prefix="/operations", tags=["operations"])

STRONG_AUTH_SECONDS = 600
STEP_UP = {"step_up": "mfa", "message": "Sign in with your passkey or authenticator code (within 10 minutes) "
                                        "to change thresholds."}
# The measures the server raises incidents at (critical level); the rest colour the console only.
ALERTING = ("api_p95_ms", "api_error_rate", "db_latency_ms", "provider_error_rate", "db_connections_pct", "disk_pct",
            "cert_days")  # core/ops_alerts.evaluate


def _claims(authorization: Optional[str]) -> dict:
    try:
        return pyjwt.decode((authorization or "").removeprefix("Bearer "), JWT_SECRET, algorithms=["HS256"])
    except Exception:
        return {}


def _strong(claims: dict) -> bool:
    """A passkey ("hwk") or authenticator code ("otp") sign-in within 10 minutes (#80's claims; as #85)."""
    fresh = time.time() - float(claims.get("auth_time") or 0) <= STRONG_AUTH_SECONDS
    return fresh and bool({"otp", "hwk"} & set(claims.get("amr") or []))


def _usable(user: Optional[dict]) -> bool:
    """An admin and operator account that can act right now (as #85's security_operators._usable)."""
    return bool(user and user.get("role") == "admin" and user.get("security_operator")
                and not (user.get("security_locked_at") or user.get("deleted_at") or user.get("archived_at"))
                and user.get("active") is not False
                and (user.get("security_hold_until") or "") <= datetime.now(timezone.utc).isoformat())


def _password_version(password_hash: Optional[str]) -> str:
    """As core.auth.password_version on the security stack (#74): a short fingerprint of the password."""
    return hashlib.sha256((password_hash or "").encode()).hexdigest()[:16]


def _session_current(user: dict, claims: dict) -> bool:
    """Strict, as #85's _session_current: not ended since it began (sessions_valid_from), an integer session
    generation (sv, #83) equal to the user's now, and a password version (pwv, #74) equal to the current password.
    A token without sv or pwv (issued before those existed) is refused, never accepted as current."""
    ended = user.get("sessions_valid_from") or 0
    return (type(claims.get("sv")) is int and claims["sv"] == int(user.get("session_gen") or 0)
            and isinstance(claims.get("pwv"), str) and claims["pwv"] == _password_version(user.get("password_hash"))
            and not (ended and float(claims.get("iat") or 0) <= ended))


def _still_strong(claims: dict) -> None:
    """Checked again under the lock: a sign-in that lapsed, or a token that expired, while the change waited doesn't
    count."""
    if float(claims.get("exp") or 0) <= time.time():
        raise HTTPException(401, "Your sign-in has expired. Please sign in again.")
    if not _strong(claims):
        raise HTTPException(403, STEP_UP)


async def _operator(current: dict = Depends(require_admin), authorization: Optional[str] = Header(None)) -> dict:
    if not current.get("security_operator"):
        raise HTTPException(403, "Changing thresholds needs a security operator (granted by another admin).")
    claims = _claims(authorization)
    if not _strong(claims):
        raise HTTPException(403, STEP_UP)
    return {**current, "_claims": claims}

# measure: (warning, critical, higher_is_worse, lowest allowed, highest allowed)
DEFAULTS: Dict[str, tuple] = {
    "api_p95_ms": (500, 800, True, 1, 60000),
    "api_error_rate": (0.01, 0.05, True, 0, 1),
    "provider_error_rate": (0.02, 0.10, True, 0, 1),
    "provider_p95_ms": (2000, 5000, True, 1, 120000),
    "db_latency_ms": (200, 500, True, 1, 60000),
    "db_connections_pct": (70, 90, True, 1, 100),
    "db_size_pct": (70, 85, True, 1, 100),
    "db_cache_hit": (0.95, 0.90, False, 0, 1),
    "disk_pct": (80, 90, True, 1, 100),
    "waiting_locks": (5, 20, True, 1, 10000),
    "query_seconds": (30, 120, True, 1, 86400),
    "cert_days": (21, 7, False, 1, 365),
}
_ID = "thresholds"
_effective: tuple[float, dict] | None = None


def merged(stored: dict | None) -> dict:
    out = {}
    for key, (warn, crit, higher, lo, hi) in DEFAULTS.items():
        s = (stored or {}).get(key) or {}
        out[key] = {"warn": s.get("warn", warn), "crit": s.get("crit", crit), "higher_is_worse": higher,
                    "default": {"warn": warn, "crit": crit}, "range": [lo, hi], "alerts": key in ALERTING}
    return out


async def effective() -> tuple[dict, dict]:
    """The levels in force for the collector, and where they came from: {source: stored | last_known | defaults,
    revision, read_seconds_ago}. Read at most every 30 s; while the database doesn't answer within a second the last
    known levels (or the defaults) are used, and the source says so, so monitoring never waits on it."""
    global _effective
    if _effective is None or time.monotonic() - _effective[0] >= 30:
        try:
            doc = await asyncio.wait_for(db.operations_settings.find_one({"id": _ID}, {"_id": 0}), 1) or {}
            _effective = (time.monotonic(), merged(doc.get("values")), {"source": "stored", "revision": doc.get("revision", 0),
                                                                        "read_at": time.monotonic()})
        except Exception:
            known = _effective and _effective[2]["source"] != "defaults"
            _effective = (time.monotonic(), _effective[1] if _effective else merged(None),
                          {**(_effective[2] if known else {"revision": None, "read_at": None}),
                           "source": "last_known" if known else "defaults"})
    meta = _effective[2]
    return _effective[1], {"source": meta["source"], "revision": meta["revision"],
                           "read_seconds_ago": None if meta["read_at"] is None else round(time.monotonic() - meta["read_at"])}


@router.get("/thresholds")
async def get_thresholds(response: Response, current: dict = Depends(require_admin),
                         authorization: Optional[str] = Header(None)):
    response.headers["Cache-Control"] = "private, no-store"
    doc = await db.operations_settings.find_one({"id": _ID}, {"_id": 0}) or {}
    needs = ("operator" if not current.get("security_operator")
             else "mfa" if not _strong(_claims(authorization)) else None)
    return {"thresholds": merged(doc.get("values")), "revision": doc.get("revision", 0),
            "updated_at": doc.get("updated_at"), "updated_by": doc.get("updated_by"),
            "can_change": needs is None, "change_needs": needs}


class Level(BaseModel):
    warn: float = Field(allow_inf_nan=False)
    crit: float = Field(allow_inf_nan=False)


class ThresholdChange(BaseModel):
    revision: int = Field(ge=0)
    values: Dict[str, Optional[Level]] = Field(min_length=1, max_length=len(DEFAULTS))
    reason: str = Field(max_length=300)


def _check(key: str, level: Level) -> None:
    if key not in DEFAULTS:
        raise HTTPException(400, f"Unknown measure: {key}")
    _, _, higher, lo, hi = DEFAULTS[key]
    if not (lo <= level.warn <= hi and lo <= level.crit <= hi):
        raise HTTPException(400, f"{key}: levels must be between {lo} and {hi}")
    if (level.warn > level.crit) if higher else (level.warn < level.crit):
        raise HTTPException(400, f"{key}: the warning level must come before the critical level")


@router.patch("/thresholds")
async def change_thresholds(body: ThresholdChange, current: dict = Depends(_operator)):
    """Changes only the measures named; null puts one back to its default."""
    global _effective
    reason = body.reason.strip()
    if len(reason) < 5:
        raise HTTPException(422, "A reason of at least 5 characters is required")
    for key, level in body.values.items():
        if level is None:
            if key not in DEFAULTS:
                raise HTTPException(400, f"Unknown measure: {key}")
        else:
            _check(key, level)
    async with docstore.transaction(db):
        await docstore.lock("operations.thresholds")
        # The actor as stored now, locked until this commits: a demotion, operator removal, lock, hold or sign-out
        # that landed after the request was authorised wins.
        me = (await db.users.find_locked({"id": current.get("id")}) or [None])[0]
        if not _usable(me):
            raise HTTPException(403, "Your operator access has changed. Reload and try again.")
        if not _session_current(me, current["_claims"]):
            raise HTTPException(401, "You were signed out. Please sign in again.")
        _still_strong(current["_claims"])
        doc = await db.operations_settings.find_one({"id": _ID}, {"_id": 0}) or {}
        if doc.get("revision", 0) != body.revision:
            raise HTTPException(409, "The levels were changed by someone else since you loaded them")
        before = dict(doc.get("values") or {})
        after = dict(before)
        for key, level in body.values.items():
            if level is None:
                after.pop(key, None)
            else:
                after[key] = level.model_dump()
        revision = body.revision + 1
        await db.operations_settings.update_one(
            {"id": _ID}, {"$set": {"id": _ID, "values": after, "revision": revision, "updated_at": now_utc(),
                                   "updated_by": current.get("email")}}, upsert=True)
        await governance.record("operations.thresholds", f"Operations thresholds changed: {reason}",
                                entity_type="operations_settings", entity_id=_ID,
                                details={"revision": revision, "before": {k: before.get(k) for k in body.values},
                                         "after": {k: after.get(k) for k in body.values}})
    _effective = (time.monotonic(), merged(after), {"source": "stored", "revision": revision, "read_at": time.monotonic()})  # others within 30 s
    return {"thresholds": merged(after), "revision": revision}
