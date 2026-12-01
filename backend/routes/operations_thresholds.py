"""Operations console thresholds (#96): the warning and critical levels behind every colour and alert on the
console, shared by all operators, changed by an admin with a reason, and audited. Defaults apply to anything not
set; an unknown measure or a warning past its critical level is refused."""
from __future__ import annotations

from typing import Dict

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

import governance
from core.auth import require_admin
from core.db import db
from core.util import now_utc

router = APIRouter(prefix="/operations", tags=["operations"])

# measure: (warning, critical, higher_is_worse)
DEFAULTS: Dict[str, tuple] = {
    "api_p95_ms": (500, 800, True),
    "api_error_rate": (0.01, 0.05, True),
    "provider_error_rate": (0.02, 0.10, True),
    "provider_p95_ms": (2000, 5000, True),
    "db_latency_ms": (200, 500, True),
    "db_connections_pct": (70, 90, True),
    "db_size_pct": (70, 85, True),
    "db_cache_hit": (0.95, 0.90, False),
    "disk_pct": (80, 90, True),
    "waiting_locks": (5, 20, True),
    "query_seconds": (30, 120, True),
    "cert_days": (21, 7, False),
}
_ID = "thresholds"


def merged(stored: dict | None) -> dict:
    out = {}
    for key, (warn, crit, higher) in DEFAULTS.items():
        s = (stored or {}).get(key) or {}
        out[key] = {"warn": s.get("warn", warn), "crit": s.get("crit", crit), "higher_is_worse": higher,
                    "default": {"warn": warn, "crit": crit}}
    return out


@router.get("/thresholds")
async def get_thresholds(response: Response, _admin: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    doc = await db.operations_settings.find_one({"id": _ID}, {"_id": 0})
    return {"thresholds": merged((doc or {}).get("values")), "updated_at": (doc or {}).get("updated_at"),
            "updated_by": (doc or {}).get("updated_by")}


class Level(BaseModel):
    warn: float
    crit: float


class ThresholdUpdate(BaseModel):
    values: Dict[str, Level]
    reason: str = Field(min_length=5, max_length=300)


@router.put("/thresholds")
async def put_thresholds(body: ThresholdUpdate, current: dict = Depends(require_admin)):
    for key, level in body.values.items():
        if key not in DEFAULTS:
            raise HTTPException(400, f"Unknown measure: {key}")
        higher = DEFAULTS[key][2]
        if (level.warn > level.crit) if higher else (level.warn < level.crit):
            raise HTTPException(400, f"{key}: the warning level must come before the critical level")
        if level.warn < 0 or level.crit < 0:
            raise HTTPException(400, f"{key}: levels can't be negative")
    values = {k: v.model_dump() for k, v in body.values.items()}
    await db.operations_settings.update_one(
        {"id": _ID}, {"$set": {"id": _ID, "values": values, "updated_at": now_utc(), "updated_by": current.get("email")}},
        upsert=True)
    await governance.record("operations.thresholds", f"Operations thresholds changed: {body.reason.strip()}",
                            entity_type="operations_settings", entity_id=_ID, details={"values": values})
    return {"thresholds": merged(values)}
