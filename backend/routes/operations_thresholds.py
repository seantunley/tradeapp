"""Operations console thresholds (#96): the warning and critical levels behind every colour on the console and
the critical levels the collector raises incidents at (routes/operations.collect). Shared by all operators,
changed only by an operator (OPS_OPERATORS) with a reason. A change names the revision it was made against, so
two operators can't overwrite each other, and the change and its before/after audit entry commit together or
not at all. A measure set to null goes back to its default (the rollback)."""
from __future__ import annotations

import asyncio
import time
from typing import Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

import docstore
import governance
from core.auth import is_operator, require_admin, require_operator
from core.db import db
from core.util import now_utc

router = APIRouter(prefix="/operations", tags=["operations"])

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
                    "default": {"warn": warn, "crit": crit}, "range": [lo, hi]}
    return out


async def effective() -> dict:
    """The levels in force, for the collector: read at most every 30 s; the last known (or the defaults) while the
    database doesn't answer within a second, so monitoring never waits on it."""
    global _effective
    if _effective is None or time.monotonic() - _effective[0] >= 30:
        try:
            doc = await asyncio.wait_for(db.operations_settings.find_one({"id": _ID}, {"_id": 0}), 1)
            _effective = (time.monotonic(), merged((doc or {}).get("values")))
        except Exception:
            _effective = (time.monotonic(), _effective[1] if _effective else merged(None))
    return _effective[1]


@router.get("/thresholds")
async def get_thresholds(response: Response, current: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    doc = await db.operations_settings.find_one({"id": _ID}, {"_id": 0}) or {}
    return {"thresholds": merged(doc.get("values")), "revision": doc.get("revision", 0),
            "updated_at": doc.get("updated_at"), "updated_by": doc.get("updated_by"), "can_change": is_operator(current)}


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
async def change_thresholds(body: ThresholdChange, current: dict = Depends(require_operator)):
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
    _effective = (time.monotonic(), merged(after))  # this server applies it now; others within 30 s
    return {"thresholds": merged(after), "revision": revision}
