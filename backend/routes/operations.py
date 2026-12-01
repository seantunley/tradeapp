"""Operations telemetry, read-only diagnostics and audited incident acknowledgement."""
import asyncio
import os
import time
from collections import deque
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, Response, HTTPException
from core.operations_store import store
from core.operations_registry import provider_health
from core.operations_deployments import deployments
from pydantic import BaseModel, Field
from core.auth import require_admin
from core.db import client

router = APIRouter(prefix="/operations", tags=["operations"])
_samples = deque(maxlen=2000)
_probe_lock = asyncio.Lock()
_probe_cache = None
_size_cache = None
_stats_cache = None
_jobs = {}

def register_job(name, task):
    """Register long-running tasks only. Running means task exists, not job success."""
    _jobs[name] = task


def job_health():
    """Failed only when a task ended with an exception. A task that returned (e.g. trash retention switched off,
    TRASH_RETENTION_DAYS=0, the default) or was cancelled on shutdown is "stopped", not a failure."""
    jobs = []
    for name, task in _jobs.items():
        error = None
        if not task.done():
            status = "running"
        elif not task.cancelled() and task.exception() is not None:
            status = "failed"
            error = type(task.exception()).__name__  # the class only: messages can carry connection strings
        else:
            status = "stopped"
        jobs.append({"id": name, "status": status, **({"error": error} if error else {})})
    return jobs


def observe(status: int, elapsed_ms: float, module: str = 'other'):
    _samples.append((time.monotonic(), status, elapsed_ms, module))

def request_metrics():
    recent = [(status, ms) for at, status, ms, _ in _samples if time.monotonic() - at <= 60]
    values = sorted(ms for _, ms in recent)
    return {"requests": len(values), "errors": sum(s >= 500 for s, _ in recent),
            "p95_ms": round(values[max(0, (95 * len(values) + 99) // 100 - 1)], 2) if values else None,
            "scope": "local instance; bounded last 60 seconds"}

async def database_probe():
    global _probe_cache, _size_cache, _stats_cache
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
                    if _stats_cache is None or time.monotonic() - _stats_cache[0] >= 60:
                        try:
                            stats = await conn.fetchrow("""SELECT numbackends, xact_commit, xact_rollback, deadlocks,
                                blks_read, blks_hit, temp_bytes FROM pg_stat_database
                                WHERE datname=current_database()""", timeout=0.5)
                            _stats_cache = (time.monotonic(), dict(stats)) if stats else None
                        except Exception:
                            _stats_cache = None
                result = {"stats": _stats_cache[1] if _stats_cache else None, "status": "healthy", "latency_ms": latency,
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
    api_degraded = bool(api["errors"] or (api["p95_ms"] is not None and api["p95_ms"] > 800))
    if api_degraded:
        incidents.append({"severity": "P2", "service": "api", "message": "Server errors or elevated latency in local sample window"})
    providers = await provider_health()
    jobs = job_health()
    if jobs:
        providers = [p for p in providers if p["id"] != "background_jobs"] + [{"id":"background_jobs","status":"failed" if any(j["status"]=="failed" for j in jobs) else "unknown","source":"task existence only; execution outcomes not instrumented"}]
    for service in providers:
        if service["status"] == "failed":
            incidents.append({"severity": "P2", "service": service["id"], "message": "Configured service probe failed"})
    modules = {}
    for at, status, ms, module in _samples:
        if time.monotonic() - at <= 60:
            counts = modules.setdefault(module, {"requests": 0, "errors": 0})
            counts["requests"] += 1
            counts["errors"] += int(status >= 500)
    from core import ops_telemetry
    from core.operations_store import IDENTITY
    return {"instance": IDENTITY, "jobs": jobs, "modules": modules,
            "endpoints": ops_telemetry.endpoints.summary(1)[:30], "flows": ops_telemetry.outbound.summary(1), "observed_at": datetime.now(timezone.utc).isoformat(), "scope": "local instance",
            "database": db, "api": api, "incidents": incidents,
            "services": [{"id": "api", "status": "degraded" if api_degraded else "unknown" if not api["requests"] else "healthy"},
                         {"id": "database", "status": db["status"]}] + providers,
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
        try:
            await store.retire()
        except Exception:
            pass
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


@router.get("/ready", include_in_schema=False)
async def ready(response: Response):
    response.headers["Cache-Control"] = "no-store"
    result = await database_probe()
    healthy = result["status"] == "healthy"
    response.status_code = 200 if healthy else 503
    return {"status": "database_reachable" if healthy else "unavailable"}


@router.get("/history")
async def history(response: Response, hours: int = Query(1, ge=1, le=168), _admin: dict = Depends(require_admin)):
    """Stored minutes for the last `hours` (up to 7 days), averaged into at most ~360 points per instance."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return {"hours": hours, "points": await store.history(hours)}
    except Exception:
        raise HTTPException(503, "Operations history unavailable") from None


class RetiredClosure(Acknowledgement):
    reason: str = Field(min_length=5, max_length=500)


@router.post("/incidents/close-retired")
async def close_retired(body: RetiredClosure, current: dict = Depends(require_admin)):
    """Retire the server that raised this incident (it has stopped reporting): closes everything it raised."""
    reason = body.reason.strip()
    if len(reason) < 5:
        raise HTTPException(422, "Reason required")
    try:
        closed = await store.retire_instance(body.incident_id, str(current["id"]), reason)
    except Exception:
        raise HTTPException(503, "Operations store unavailable") from None
    if not closed:
        raise HTTPException(409, "Incident is not open, or the server that raised it is still reporting")
    return {"closed": closed}


@router.get("/deployments")
async def deployment_history(response: Response, _admin: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    return await deployments()
