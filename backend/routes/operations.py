"""Operations telemetry, read-only diagnostics and audited incident acknowledgement."""
import asyncio
from core.sast import in_sast  # every time shown is SAST (#671)
import importlib.util
import os
import shutil
import time
from datetime import datetime, timezone

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Header, Query, Response, HTTPException
from core import aws_development, ops_alerts, ops_operator, ops_telemetry, client_performance
from core.operations_store import IDENTITY, SchemaOutdated, store
from core.operations_registry import provider_health
from pydantic import BaseModel, Field, StringConstraints
from core.auth import require_admin, get_current_user
from core.db import client
from core.economy import connection_budget, diagnostic_budget
from routes.operations_ownership import router as ownership_router

router = APIRouter(prefix="/operations", tags=["operations"])
router.include_router(ownership_router)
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
    from core import ops_jobs
    from trash import TRASH_RETENTION_DAYS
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
        enabled = name != "trash_retention" or TRASH_RETENTION_DAYS > 0
        if not enabled:
            status = "disabled"
        row = {"id": name, "status": status, "enabled": enabled,
               **ops_jobs.reading(name), **({"error": error} if error else {})}
        row["health"], row["health_error"] = ops_jobs.assess(row)
        jobs.append(row)
    return jobs


def request_metrics(now=None, *, limit_ms=None):
    """The API over the last complete minute: exact counts and the merged p95 (within 2%). Requests None: this server
    was not running for that whole minute (unknown, not zero)."""
    minute = int((now or time.time()) // 60) - 1
    t = ops_telemetry.endpoints.totals(minute)
    routes = ops_telemetry.endpoints.summary(1, now=minute * 60 + 30) if t else []
    slowest = max((r for r in routes if r["p95_ms"] is not None), key=lambda r: r["p95_ms"], default=None)
    # Below 20 samples the nearest-rank p95 is the single maximum. Count the
    # affected requests from the same histogram, with the same rounding as p95.
    scope = {}
    if t and limit_ms is not None:
        slow = sum(n for b, n in t["hist"].items() if ops_telemetry.bucket_ms(b) > limit_ms)
        scope = {"over_limit": slow, "isolated_slow": t["requests"] < 20 and 0 < slow < 3}
    return {**scope, "requests": t and t["requests"], "errors": t and t["errors"],
            "p95_ms": ops_telemetry._pct(t["hist"], 95) if t else None,
            "minute": time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(minute * 60)),
            "scope": "this server; the last complete minute",
            "slowest_route": {k: slowest[k] for k in ("key", "requests", "p95_ms")} if slowest else None}


def history_minutes(after, db):
    """Complete minutes this server has not stored yet (at most the meter window): exact per-minute counts and
    the latency histogram, so stored minutes never overlap and add up across servers. The database reading belongs
    to the latest minute only; earlier ones (after a store outage) leave it unknown."""
    last = int(time.time() // 60) - 1
    first = max(last - ops_telemetry.WINDOW + 2, (after or 0) + 1)
    rows = []
    for minute in range(first, last + 1):
        t = ops_telemetry.endpoints.totals(minute)
        if t is not None:
            rows.append({"minute": minute, "started_at": IDENTITY["started_at"], **t})
    if rows and rows[-1]["minute"] == last:
        rows[-1].update(database_ms=db.get("latency_ms"), db_size_bytes=db.get("size_bytes"),
                        connections=(db.get("stats") or {}).get("numbackends"))
    return rows


async def database_probe():
    global _probe_cache, _size_cache, _stats_cache
    async with _probe_lock:
        if _probe_cache and time.monotonic() - _probe_cache[0] < 5:
            return _probe_cache[1]
        start = time.monotonic()
        deadline = diagnostic_budget(3)
        try:
            async with asyncio.timeout(deadline):
                pool = await client._pool.get()
                async with ops_telemetry.probe_connection(pool, timeout=connection_budget(2)) as conn:
                    await conn.fetchval("SELECT 1", timeout=1)
                    from core.ops_tls import client_tls
                    tls = client_tls(conn)
                    latency = round((time.monotonic() - start) * 1000, 2)
                    if _size_cache is None or time.monotonic() - _size_cache[0] >= 300:
                        try:
                            size = await conn.fetchval("SELECT pg_database_size(current_database())", timeout=0.5)
                            _size_cache = (time.monotonic(), size)
                        except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
                            _size_cache = None
                    if _stats_cache is None or time.monotonic() - _stats_cache[0] >= 60:
                        try:
                            stats = await conn.fetchrow("""SELECT numbackends, xact_commit, xact_rollback, deadlocks,
                                blks_read, blks_hit, temp_bytes FROM pg_stat_database
                                WHERE datname=current_database()""", timeout=0.5)
                            _stats_cache = (time.monotonic(), dict(stats)) if stats else None
                        except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
                            _stats_cache = None
                result = {"stats": _stats_cache[1] if _stats_cache else None, "status": "healthy", "latency_ms": latency,
                          "observed_at": time.time(), "tls": tls,
                          "size_bytes": _size_cache[1] if _size_cache else None,
                          "pool_size": pool.get_size(), "pool_idle": pool.get_idle_size(),
                          "pool_max": pool.get_max_size()}
        except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
            result = {"status": "failed", "latency_ms": None, "size_bytes": None, "observed_at": time.time(), "probe_timeout_seconds": deadline}
        _probe_cache = (time.monotonic(), result)
        return result

def database_probe_source(db, on_demand=False):
    """Describe a reading, not a promised polling cadence."""
    checked = db.get("observed_at") or db.get("last_checked_at")
    at = in_sast(checked) if checked is not None else None  # SAST (#671); a value that isn't a time: none
    when = at.strftime("%Y-%m-%d %H:%M:%S SAST") if at else None
    if db.get("status") == "unknown":
        prefix = "On-demand probe" if on_demand else "Database probe"
        return prefix + (" — not currently measured; last checked at " + when
                         if when else " — not currently measured; no reading yet")
    result = f"answered in {db['latency_ms']:g} ms" if db.get("latency_ms") is not None else "no answer"
    prefix = "On-demand probe" if on_demand else "Database probe"
    return prefix + (" — last checked at " + when if when else "") + ": " + result


async def collect(*, background: bool = False):
    from routes.operations_thresholds import ALERTING, effective
    from core.config import APP_ECONOMY_MODE
    passive = background and APP_ECONOMY_MODE
    from core import recovery_status, backup_monitor

    async def recovery():
        return await recovery_status.reading() if recovery_status.configured() else None

    if passive:
        # Heartbeats and incident persistence continue on the independent store.
        # Never acquire a primary connection here, even to read thresholds.
        th, th_source = await effective(allow_db=False)
        db = {"status": "unknown", "latency_ms": None, "size_bytes": None,
              "last_checked_at": _probe_cache[1].get("observed_at") if _probe_cache else None,
              "measurement": "on_demand_only"}
        providers, backup = await asyncio.gather(provider_health(allow_probes=False), recovery())
    else:
        # Each reading has its own deadline. Keep primary reads out of passive heartbeats.
        (th, th_source), db, providers, backup = await asyncio.gather(
            effective(), database_probe(), provider_health(), recovery())
    if backup is not None:
        providers = [p for p in providers if p["id"] != "backups"] + [backup]
    limit_ms = th["api_p95_ms"]["crit"]
    api = request_metrics(limit_ms=limit_ms)
    jobs = job_health()
    if jobs:
        from core.ops_jobs import service_health
        providers = [p for p in providers if p["id"] != "background_jobs"] + [{"id":"background_jobs","status":service_health(jobs),"source":"scheduler outcomes are local to this process"}]
    pool_pct = (100 * (db["pool_size"] - db["pool_idle"]) / db["pool_max"]
                if db.get("pool_max") and db.get("pool_size") is not None and db.get("pool_idle") is not None else None)
    # Providers are judged on whole 5-minute blocks that don't overlap (the last complete one), so two readings
    # in a row are two separate stretches of calls, not the same calls counted twice.
    block = int(time.time() // 300)
    supplier_calls = ops_telemetry.gateway_rows(5, now=block * 300 - 1)
    incidents, clear = ops_alerts.evaluate(
        db=db, api=api, probes=[p for p in providers if p.get("source") == "configured HTTPS probe"
                               or (p["id"] == "backups" and p.get("recovery"))] + backup_monitor.probe(), jobs=jobs,
        flows=supplier_calls, minute=str(block - 1), th=th,
        pool_pct=pool_pct, disk_pct=_disk_pct(), certs=_cached_certs(), cert_hosts=_cert_hosts())
    raised = {i["service"] for i in incidents}
    if "database" in raised and db["status"] == "healthy":
        db = {**db, "status": "degraded"}
    # The API reads degraded only when two complete minutes in a row break a critical level, as an incident needs
    # two readings to open: one slow request in a quiet minute is a note on a healthy API, not a status. Every view
    # (topology, overview, NOC) takes it from here, so they can't disagree.
    api_slow_alone = "api" in raised and not ops_alerts.api_problems(
        request_metrics(time.time() - 60, limit_ms=limit_ms), {k: v["crit"] for k, v in th.items()})
    api_degraded = "api" in raised and not api_slow_alone
    minute = time.time() - 60
    modules = {r["key"]: {"requests": r["requests"], "errors": r["server_errors"]}
               for r in ops_telemetry.modules.summary(1, now=minute)}
    return {"instance": IDENTITY, "jobs": jobs, "modules": modules,
            "economy": {"enabled": APP_ECONOMY_MODE, "background_database_probes": not APP_ECONOMY_MODE},
            "limits": {k: th[k]["crit"] for k in ALERTING}, "limits_source": th_source,
            "endpoints": ops_telemetry.endpoints.summary(1, now=minute)[:30], "flows": ops_telemetry.gateway_rows(1, now=minute), "observed_at": datetime.now(timezone.utc).isoformat(), "scope": "local instance",
            "database": db, "api": api, "incidents": incidents, "clear": clear,
            "good_calls": ops_alerts.good_calls(supplier_calls, str(block - 1)),
            "services": [{"id": "api", "status": "degraded" if api_degraded else "unknown" if not api["requests"] else "healthy",
                          **({"note": "one slow minute, not repeated: degraded only after two in a row"}
                             if api_slow_alone else {})},
                         {"id": "database", "status": db["status"], "source": database_probe_source(db, APP_ECONOMY_MODE)}] + providers,
            "deployment": {"version": os.getenv("APP_COMMIT_SHA") or os.getenv("RAILWAY_GIT_COMMIT_SHA") or os.getenv("GIT_COMMIT"),
                           "region": os.getenv("RAILWAY_REPLICA_REGION") or os.getenv("RAILWAY_REGION")},
            # What this server can do: alerts need the operations store (incidents) and a webhook (sending); the
            # Security tab needs threat detection's routes (PRs #83/#85).
            # preview: these alerts are not yet watched from outside or certified (#38/#39/#41/#105); the console
            # says so rather than claim complete monitoring.
            "alerting": {"store": bool(os.getenv("OPS_DATABASE_URL")), "preview": True,
                         "webhook": bool(os.getenv("OPS_ALERT_WEBHOOK_URL") and os.getenv("OPS_ALERT_WEBHOOK_TOKEN"))},
            "features": {"security": importlib.util.find_spec("routes.security_ops") is not None},
            "controls": {"mode": "read_only"}}


def _disk_pct():
    try:
        u = shutil.disk_usage("/")
        return 100 * u.used / u.total if u.total else None
    except OSError:
        return None


def _cached_certs():
    """The latest certificate readings (the collector's own hourly check, or the Encryption view's)."""
    from routes.operations_insights import _cert_cache
    return [entry[1] for entry in _cert_cache.values()]


_evidence = ops_alerts.Evidence()
_cert_task: asyncio.Future | None = None


def _cert_hosts() -> list[str]:
    """Every host whose certificate is watched: the public hosts and the API host (OPS_API_HOST)."""
    from routes.operations_insights import _HOST, _public_hosts
    hosts, _ = _public_hosts()
    api_host = (os.getenv("OPS_API_HOST") or "").strip().lower()
    if _HOST.match(api_host) and api_host not in hosts:
        hosts.append(api_host)
    return hosts


def _check_certificates() -> None:
    """In the background, whether or not anyone has the console open: each host is read again when it is due (a
    valid certificate hourly; a failed or unreachable one within 5 minutes, so an invalid certificate is confirmed
    quickly). One check at a time and within its deadline (routes/operations_insights._certificates)."""
    global _cert_task
    if _cert_task is not None and not _cert_task.done():
        return
    from routes.operations_insights import _certificates
    hosts = _cert_hosts()
    if hosts:
        _cert_task = asyncio.ensure_future(_certificates(hosts))
        _cert_task.add_done_callback(lambda t: t.cancelled() or t.exception())


async def collector_loop():
    from core.config import APP_ECONOMY_MODE
    last_warning = None

    def warn(message):
        # Governance persists warning logs to the primary. Avoid a failed
        # operations store causing a write every five seconds in economy mode.
        nonlocal last_warning
        now = time.monotonic()
        if not APP_ECONOMY_MODE or last_warning is None or now - last_warning >= 3600:
            import logging
            logging.getLogger("operations").warning(message)
            last_warning = now

    if not os.getenv("OPS_DATABASE_URL"):
        import logging
        logging.getLogger("operations").warning(
            "OPS_DATABASE_URL is not set: no incidents are stored and no alerts are sent from this server")
    try:
        while True:
            try:
                if os.getenv("OPS_DATABASE_URL"):
                    _check_certificates()
                    snap = await collect(background=True)
                    # Opened or cleared only on CONFIRM distinct readings in a row (core/ops_alerts.Evidence).
                    snap["incidents"], snap["cleared"] = _evidence.update(snap["incidents"], snap.pop("clear"),
                                                                          snap.pop("good_calls"))
                    await store.publish(snap, history_minutes(store.written_through, snap["database"]))
                    await store.notify()
                    last_warning = None
            except SchemaOutdated as e:
                warn(str(e))
            except Exception:
                # Operations must never stop the business runtime. Do not log DSNs or provider responses.
                warn("Operations collector failed")
            await asyncio.sleep(5)
    finally:
        try:
            await store.retire()
        except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
            pass
        finally:
            await store.close()


async def _shared_snapshot():
    try:
        shared = await store.read()
        return {"shared": shared, "shared_status": "available" if shared is not None else "not_configured"}
    except SchemaOutdated as e:
        return {"shared": None, "shared_status": "schema_outdated", "shared_problem": str(e)}
    except Exception:  # silent-ok: fail closed, incident controls require an available store
        return {"shared": None, "shared_status": "failed"}


@router.get("/snapshot")
async def snapshot(
    response: Response,
    _admin: dict = Depends(require_admin),
    database_timings: bool = False,
    topology_minutes: Annotated[Optional[int], Query(ge=1, le=ops_telemetry.WINDOW)] = None,
    workflows: bool = False,
    wall: bool = False,
    client_timings: bool = True,
):
    response.headers["Cache-Control"] = "private, no-store"
    result, shared = await asyncio.gather(collect(), _shared_snapshot())
    result.update(shared)
    # Per-job recovery evidence is internal to the collector. The UI already
    # receives each job's health, even when it has no incident.
    from core.ops_jobs import JOB_PREFIX
    result["clear"] = {k: v for k, v in result.get("clear", {}).items() if not k.startswith(JOB_PREFIX)}
    from core.running_costs.store import permitted
    result["features"] = {**result.get("features", {}), "running_costs": permitted(_admin)}
    # A lone slow minute is a note on the API card, not a live problem on the overview or NOC (the collector
    # still sees every reading, so an incident opens after two in a row, as before).
    if any(s["id"] == "api" and s.get("note") for s in result["services"]):
        result["incidents"] = [i for i in result["incidents"] if i["service"] != "api"]
    can_ack = bool(_admin.get("security_operator") and result["shared_status"] == "available")
    result["controls"] = {"mode": "incident_acknowledgement" if result["shared_status"] == "available" else "read_only",
                          "can_acknowledge": can_ack}
    # Attach only the visible panel to this reading. No second collect(), paid calls or extra primary probes.
    if wall:
        if _admin.get("security_operator"):
            from routes.auth import sign_in_timings
            result["sign_in_timings"] = [{k: r[k] for k in ("key", "requests", "p95_ms")}
                                         for r in sign_in_timings.summary(5)]
        topology_minutes = 5  # fixed provider window, longer aggregate API chart on this same server
        # The wall uses aggregate traffic and the topology's provider window. Leave route inventories
        # and other servers' full reports on their dedicated views.
        result.pop("endpoints", None)
        result.pop("flows", None)
        if result["shared"]:
            result["shared"] = {**result["shared"], "instances": [
                {k: row[k] for k in ("id", "observed_at", "stale") if k in row}
                for row in result["shared"].get("instances", [])
            ]}
    if topology_minutes or workflows:
        from routes.operations_thresholds import effective
        th, _ = await effective()
        samples = client_performance.meter if _admin.get("security_operator") and client_performance.enabled() else None
        if topology_minutes:
            from routes.operations_insights import topology_reading
            result["topology"] = topology_reading(result, th, topology_minutes, detail=True, wall=wall, client=samples)
        if workflows:
            from core.ops_workflows import workflows as read_workflows
            result["workflows"] = read_workflows(th, client=samples, console=not wall)
    if _admin.get("security_operator"):
        from core.config import APP_STAGE, IS_PRODUCTION, MFA_TEST_OFF
        from billing.config import enabled as billing_enabled
        result["readiness_checks"] = {
            "stage": APP_STAGE if IS_PRODUCTION else "local",
            "mfa_exception": MFA_TEST_OFF,
            "billing": "configured" if billing_enabled() else (
                "incomplete" if os.getenv("BILLING_ENABLED", "").strip().lower() == "true" else "disabled"),
            "backup_reporting": bool(os.getenv("OPS_BACKUP_STATUS_URL", "").strip() or os.getenv("RECOVERY_BUCKET")),
            "external_monitor": bool(os.getenv("OPS_EXTERNAL_MONITOR_URL", "").strip()),
        }
        # Older callers still receive the detail. Other panels keep the sampling flag for workflow reuse.
        result["client_performance"] = client_performance.snapshot(detail=client_timings and not wall)
        if database_timings:
            result["database_timings"] = ops_telemetry.database.summary()
    return result


@router.post("/client-performance", status_code=202)
async def ingest_client_performance(body: client_performance.Batch, current: dict = Depends(get_current_user)):
    """Accept bounded sampled client performance measurements without raw URLs or identifying fields."""
    if not client_performance.enabled():
        raise HTTPException(404, "Client performance collection is disabled")
    if not client_performance.admit(str(current["id"])):
        raise HTTPException(429, "Client performance collection limit")
    client_performance.record(body)
    return {"ok": True}


class Acknowledgement(BaseModel):
    incident_id: str = Field(min_length=1, max_length=100)


class AcknowledgeBody(Acknowledgement):
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)]  # who and what, for the record


@router.post("/incidents/acknowledge")
async def acknowledge(body: AcknowledgeBody, current: dict = Depends(require_admin),
                      authorization: Optional[str] = Header(None)):
    """An operations operator (an admin granted `security_operator`, the one operator model) says someone is on
    it, with a note; recorded with who and when, and shown on the incident (review of #38, P2-10). The operator is
    checked at the door and again on their locked row with this session (ops_operator), so access removed, a lock
    or a sign-out in between is honoured. Acknowledging never silences or closes an incident."""
    if not current.get("security_operator"):
        raise HTTPException(403, "Only an operations operator can acknowledge incidents. Ask another admin to grant "
                                 "you operator access.")
    if not os.getenv("OPS_DATABASE_URL"):
        raise HTTPException(503, "Operations store not configured")
    claims = ops_operator.claims_of(authorization)
    import docstore
    from core.db import db
    await docstore.prepare(db, ["users"])
    async with docstore.transaction(db):
        me = (await db.users.find_locked({"id": current["id"]}) or [None])[0]
        if not ops_operator.usable(me) or not ops_operator.session_current(me, claims):
            raise HTTPException(403, "Your operator access or session has changed. Sign in again and retry.")
        try:
            changed = await store.acknowledge(body.incident_id, str(current["id"]), current.get("email"), body.note)
        except Exception:
            raise HTTPException(503, "Operations store unavailable") from None
    if not changed:
        raise HTTPException(409, "Incident already acknowledged, resolved or missing")
    return {"acknowledged": True}


@router.get("/live", include_in_schema=False)
async def live(response: Response):
    response.headers["Cache-Control"] = "no-store"
    if aws_development.active():
        response.headers["X-TradeApp-Dev-Check"] = "ok" if aws_development.monitor_ok() else "attention"
    return {"status": "alive"}


@router.get("/history")
async def history(response: Response, hours: int = Query(1, ge=1, le=168), _admin: dict = Depends(require_admin)):
    """Stored minutes for the last `hours` (up to 7 days), in at most ~360 buckets (core/operations_store.history)."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        got = await store.history(hours)
        if got is None:
            return {"hours": hours, "status": "not_configured", "points": [], "totals": []}
        return {"hours": hours, "status": "available", **got}
    except Exception:
        raise HTTPException(503, "Operations history unavailable") from None


# Chosen by the console for each operator action (#111): a repeat with the same id returns the recorded result, and
# after a timeout GET /operator-actions/{id} says whether it happened.
ActionId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{8,64}$")]


class RetiredClosure(Acknowledgement):
    instance: str = Field(min_length=1, max_length=64)  # the server the operator saw: a different one is refused
    reason: str = Field(min_length=5, max_length=500)
    action_id: ActionId | None = None


class StoppedRetirement(BaseModel):
    instances: list[str] = Field(min_length=1, max_length=100)  # exactly the stopped servers the operator saw
    reason: str = Field(min_length=5, max_length=500)
    action_id: ActionId | None = None


class AlertReplay(BaseModel):
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=500)]
    limit: int = Field(50, ge=1, le=200)  # at most this many, oldest first
    action_id: ActionId


async def _retire(instances: list[str], reason: str, current: dict, incident_id: str | None = None,
                  action_id: str | None = None) -> int:
    """Retiring closes incidents, so it is held to the operator policy (core/ops_operator): checked at the start,
    and again on the actor's locked row while the retirement runs. The store retires only if every named server is
    still not reporting (all or nothing)."""
    reason = reason.strip()
    if len(reason) < 5:
        raise HTTPException(422, "Reason required")
    import docstore
    from core.db import db as app_db
    try:
        # One deadline for the whole action. The two databases don't commit together: if the outcome is unknown
        # (a timeout), reload: a retired server has nothing open, so trying again is refused rather than doubled.
        async with asyncio.timeout(10):
            async with docstore.transaction(app_db):  # the actor's row stays locked until the retirement is done
                await ops_operator.confirm(app_db, current)
                closed = await store.retire_servers(instances, str(current["id"]), reason, incident_id, action_id)
    except HTTPException:
        raise
    except TimeoutError:
        raise HTTPException(504, "No answer in time: checking whether the servers were retired.") from None
    except Exception:
        raise HTTPException(503, "Operations store unavailable") from None
    if closed is None:
        raise HTTPException(409, "Not retired: a server named is reporting again or has nothing open. Reload and check.")
    return closed


@router.post("/incidents/close-retired")
async def close_retired(body: RetiredClosure, current: dict = Depends(ops_operator.operator)):
    """Retire the server that raised this incident (it has stopped reporting): closes everything it raised."""
    return {"closed": await _retire([body.instance], body.reason, current, body.incident_id, body.action_id)}


@router.post("/incidents/retire-stopped")
async def retire_stopped(body: StoppedRetirement, current: dict = Depends(ops_operator.operator)):
    """Retire the stopped servers the operator lists, closing all they raised (with the reason)."""
    return {"closed": await _retire(sorted(set(body.instances)), body.reason, current, action_id=body.action_id),
            "retired": len(set(body.instances))}


@router.post("/alerts/replay-failed")
async def replay_failed_alerts(body: AlertReplay, current: dict = Depends(ops_operator.operator)):
    """Queue up to `limit` alerts that were given up on again (after the webhook is fixed), oldest first. Operator
    only, with a reason; recorded with who and why in the operations store (with the replay) and the audit log, and
    held to one deadline. On a timeout, GET /operator-actions/{action_id} says whether it happened (#111)."""
    import docstore
    import governance
    from core.db import db as app_db
    try:
        async with asyncio.timeout(10):
            async with docstore.transaction(app_db):
                await ops_operator.confirm(app_db, current)
                queued = await store.replay_failed_alerts(str(current["id"]), body.reason, body.limit, body.action_id)
                if queued is None:
                    raise HTTPException(503, "Operations store unavailable")
                await governance.record("ops_alert_replay", f"Replayed {queued} failed alert(s): {body.reason}",
                                        entity_type="operations", entity_id=body.action_id,
                                        details={"queued": queued, "limit": body.limit, "reason": body.reason}, db=app_db)
    except HTTPException:
        raise
    except TimeoutError:
        raise HTTPException(504, "No answer in time: check the action before replaying again.") from None
    except Exception:
        raise HTTPException(503, "Operations store unavailable") from None
    return {"queued": queued, "action_id": body.action_id}


@router.get("/operator-actions/{action_id}")
async def operator_action(action_id: str, response: Response, _admin: dict = Depends(require_admin)):
    """Whether an operator action (a replay, a retirement) committed, and its result: after a timeout, the answer
    instead of a guess. 404: it never happened, so trying again is safe."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        got = await store.operator_action(action_id)
    except Exception:
        raise HTTPException(503, "Operations store unavailable") from None
    if got is None:
        raise HTTPException(404, "No such action: it didn't happen, so it is safe to try again.")
    return got
