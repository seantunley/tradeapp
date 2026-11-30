"""Read-only, instance-scoped operations foundation. No schema changes."""
import asyncio
import os
import time
from collections import deque
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Response, HTTPException
from core.operations_store import store
from pydantic import BaseModel, Field
from core.auth import require_admin
from core.db import client

router = APIRouter(prefix="/operations", tags=["operations"])
_samples = deque(maxlen=2000)
_probe_lock = asyncio.Lock()
_probe_cache = None
_size_cache = None

def observe(status: int, elapsed_ms: float, module: str = 'other'):
    _samples.append((time.monotonic(), status, elapsed_ms, module))

def request_metrics():
    recent = [(status, ms) for at, status, ms, _ in _samples if time.monotonic() - at <= 60]
    values = sorted(ms for _, ms in recent)
    return {"requests": len(values), "errors": sum(s >= 500 for s, _ in recent),
            "p95_ms": round(values[max(0, (95 * len(values) + 99) // 100 - 1)], 2) if values else None,
            "scope": "local instance; bounded last 60 seconds"}

async def database_probe():
    global _probe_cache, _size_cache
    async with _probe_lock:
        if _probe_cache and time.monotonic() - _probe_cache[0] < 5:
            return _probe_cache[1]
        start = time.monotonic()
        try:
            async with asyncio.timeout(3):
                pool = await client._pool.get()
                async with pool.acquire(timeout=2) as conn:
                    await conn.fetchval("SELECT 1", timeout=1)
                    latency = round((time.monotonic() - start) * 1000, 2)
                    if _size_cache is None or time.monotonic() - _size_cache[0] >= 300:
                        try:
                            size = await conn.fetchval("SELECT pg_database_size(current_database())", timeout=0.5)
                            _size_cache = (time.monotonic(), size)
                        except Exception:
                            _size_cache = None
                result = {"status": "healthy", "latency_ms": latency,
                          "size_bytes": _size_cache[1] if _size_cache else None,
                          "pool_size": pool.get_size(), "pool_idle": pool.get_idle_size(),
                          "pool_max": pool.get_max_size()}
        except Exception:
            result = {"status": "failed", "latency_ms": None, "size_bytes": None}
        _probe_cache = (time.monotonic(), result)
        return result

async def collect():
    db = await database_probe()
    api = request_metrics()
    incidents = []
    if db["status"] == "failed":
        incidents.append({"severity": "P1", "service": "database", "message": "Database probe failed"})
    if db["status"] == "healthy" and db["latency_ms"] is not None and db["latency_ms"] > 500:
        incidents.append({"severity": "P2", "service": "database", "message": "Database response exceeds 500 ms"})
        db = {**db, "status": "degraded"}
    if api["errors"]:
        incidents.append({"severity": "P2", "service": "api", "message": "Server errors observed in local sample window"})
    modules = {}
    for at, status, ms, module in _samples:
        if time.monotonic() - at <= 60:
            counts = modules.setdefault(module, {"requests": 0, "errors": 0})
            counts["requests"] += 1
            counts["errors"] += int(status >= 500)
    return {"modules": modules, "observed_at": datetime.now(timezone.utc).isoformat(), "scope": "local instance",
            "database": db, "api": api, "incidents": incidents,
            "services": [{"id": "api", "status": "degraded" if api["errors"] else "unknown" if not api["requests"] else "healthy"},
                         {"id": "database", "status": db["status"]},
                         {"id": "replication", "status": "unknown"},
                         {"id": "secondary_host", "status": "unknown"},
                         {"id": "external_monitor", "status": "unknown"},
                         {"id": "background_jobs", "status": "unknown"}],
            "deployment": {"version": os.getenv("VERCEL_GIT_COMMIT_SHA") or os.getenv("APP_COMMIT_SHA") or os.getenv("RAILWAY_GIT_COMMIT_SHA") or os.getenv("GIT_COMMIT"), "region": os.getenv("VERCEL_REGION")},
            "controls": {"mode": "read_only"}}

async def collector_loop():
    try:
        while True:
            try:
                if os.getenv("OPS_DATABASE_URL"):
                    await store.publish(await collect())
                    await store.notify()
            except Exception:
                # Operations must never stop the business runtime. Do not log DSNs or provider responses.
                import logging
                logging.getLogger("operations").warning("Operations collector failed")
            await asyncio.sleep(5)
    finally:
        await store.close()


@router.get("/snapshot")
async def snapshot(response: Response, _admin: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    result = await collect()
    try:
        result["shared"] = await store.read()
        result["shared_status"] = "available" if result["shared"] is not None else "not_configured"
    except Exception:
        result["shared"] = None
        result["shared_status"] = "failed"
    result["controls"] = {"mode": "incident_acknowledgement" if result["shared_status"] == "available" else "read_only"}
    return result


class Acknowledgement(BaseModel):
    incident_id: str = Field(min_length=1, max_length=100)


@router.post("/incidents/acknowledge")
async def acknowledge(body: Acknowledgement, current: dict = Depends(require_admin)):
    if not os.getenv("OPS_DATABASE_URL"):
        raise HTTPException(503, "Operations store not configured")
    try:
        changed = await store.acknowledge(body.incident_id, str(current["id"]))
    except Exception:
        raise HTTPException(503, "Operations store unavailable") from None
    if not changed:
        raise HTTPException(409, "Incident already acknowledged, resolved or missing")
    return {"acknowledged": True}


@router.get("/live", include_in_schema=False)
async def live(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return {"status": "alive"}
