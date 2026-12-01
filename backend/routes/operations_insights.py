"""Operations console detail (#96): endpoints, data flows, database internals and encryption status. Admin only,
read only, never cached by the browser. Every figure says where it comes from; anything that can't be measured
from here is reported as not measured, never guessed."""
from __future__ import annotations

import asyncio
import os
import shutil
import socket
import ssl
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query, Response

from core import ops_telemetry
from core.auth import require_admin
from core.db import client

router = APIRouter(prefix="/operations", tags=["operations"])
_cert_cache: dict[str, tuple[float, dict]] = {}


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


@router.get("/endpoints")
async def endpoints(response: Response, minutes: int = Query(5, ge=1, le=ops_telemetry.WINDOW),
                    key: str | None = Query(None, max_length=300), _admin: dict = Depends(require_admin)):
    """Every API route seen in the window: rate, 4xx, 5xx, error rate, p50/p95/p99, last server error. With `key`,
    that route's per-minute series for the drill-down."""
    _no_store(response)
    return {"scope": "this instance", "accuracy": ops_telemetry.ACCURACY, "minutes": minutes,
            "rows": ops_telemetry.endpoints.summary(minutes),
            "series": ops_telemetry.endpoints.series(key)}


@router.get("/flows")
async def flows(response: Response, minutes: int = Query(5, ge=1, le=ops_telemetry.WINDOW),
                _admin: dict = Depends(require_admin)):
    """Data flows: clients -> API (all routes) -> database, and API -> each outside provider it called."""
    _no_store(response)
    api = ops_telemetry.endpoints.summary(minutes)
    total = sum(r["requests"] for r in api)
    return {"scope": "this instance", "accuracy": ops_telemetry.ACCURACY, "minutes": minutes,
            "inbound": {"requests": total, "per_minute": round(total / minutes, 1),
                        "server_errors": sum(r["server_errors"] for r in api)},
            "outbound": ops_telemetry.outbound.summary(minutes),
            "series": {"api": ops_telemetry.endpoints.series(), "providers": {
                r["key"]: ops_telemetry.outbound.series(r["key"]) for r in ops_telemetry.outbound.summary(minutes)}}}


@router.get("/topology")
async def topology(response: Response, _admin: dict = Depends(require_admin)):
    """Every declared service (core.operations_catalogue) with its live or planned status, the edges between them,
    and the measured traffic on the API's outbound flows."""
    _no_store(response)
    from core.operations_catalogue import topology as build
    from routes.operations import collect
    snap = await collect()
    graph = build({s["id"]: s for s in snap["services"]})
    graph["flows"] = ops_telemetry.outbound.summary(5)
    return graph


@router.get("/database")
async def database(response: Response, _admin: dict = Depends(require_admin)):
    """Connections against the server limit, what is running and waiting, cache hit, deadlocks, the largest tables,
    replication, and size against the plan limit (OPS_DB_SIZE_LIMIT_GB)."""
    _no_store(response)
    pool = await client._pool.get()
    async with pool.acquire(timeout=2) as conn:
        q = lambda sql: conn.fetch(sql, timeout=2)  # noqa: E731
        by_state = {r["state"] or "background": r["n"] for r in await q(
            "SELECT state, count(*) AS n FROM pg_stat_activity WHERE datname = current_database() GROUP BY state")}
        max_conn = int(await conn.fetchval("SHOW max_connections", timeout=2))
        running = [dict(r) for r in await q("""
            SELECT pid, state, wait_event_type, extract(epoch FROM now() - query_start)::float AS seconds,
                   left(regexp_replace(query, '\\s+', ' ', 'g'), 160) AS query
            FROM pg_stat_activity WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid()
            ORDER BY query_start LIMIT 10""")]
        waiting_locks = await conn.fetchval("SELECT count(*) FROM pg_locks WHERE NOT granted", timeout=2)
        stats = dict(await conn.fetchrow("""
            SELECT blks_hit, blks_read, deadlocks, xact_commit, xact_rollback, temp_bytes,
                   pg_database_size(current_database()) AS size_bytes
            FROM pg_stat_database WHERE datname = current_database()""", timeout=2))
        tables = [dict(r) for r in await q("""
            SELECT relname AS name, pg_total_relation_size(relid) AS bytes, n_live_tup AS rows, n_dead_tup AS dead_rows
            FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10""")]
        try:
            replicas = [dict(r) for r in await q("""SELECT application_name, state, sync_state,
                extract(epoch FROM replay_lag)::float AS replay_lag_seconds FROM pg_stat_replication""")]
            replication = {"status": "measured", "replicas": replicas}
        except Exception:
            replication = {"status": "not_permitted", "replicas": []}
    reads = (stats["blks_hit"] or 0) + (stats["blks_read"] or 0)
    limit_gb = float(os.getenv("OPS_DB_SIZE_LIMIT_GB") or 0)
    return {
        "connections": {"by_state": by_state, "total": sum(by_state.values()), "max": max_conn,
                        "pool": {"size": pool.get_size(), "idle": pool.get_idle_size(), "max": pool.get_max_size()}},
        "running": running, "waiting_locks": waiting_locks,
        "cache_hit_ratio": round(stats["blks_hit"] / reads, 4) if reads else None,
        "deadlocks": stats["deadlocks"], "commits": stats["xact_commit"], "rollbacks": stats["xact_rollback"],
        "temp_bytes": stats["temp_bytes"],
        "size": {"bytes": stats["size_bytes"], "limit_bytes": int(limit_gb * 1024 ** 3) or None,
                 "limit_source": "OPS_DB_SIZE_LIMIT_GB" if limit_gb else "not configured"},
        "tables": tables, "replication": replication,
        "instance_disk": _disk(),
    }


def _disk() -> dict:
    """The API instance's own disk (container volume), not the database's."""
    try:
        u = shutil.disk_usage("/")
        return {"total_bytes": u.total, "used_bytes": u.used, "free_bytes": u.free}
    except OSError:
        return {"status": "not_measured"}


@router.get("/encryption")
async def encryption(response: Response, _admin: dict = Depends(require_admin)):
    """What is encrypted, checked from here: the database connection's TLS, keys present (never their values),
    and certificate expiry for the public hosts. At-rest encryption is the provider's and is reported as such."""
    _no_store(response)
    pool = await client._pool.get()
    async with pool.acquire(timeout=2) as conn:
        row = await conn.fetchrow("SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()", timeout=2)
    db_tls = dict(row) if row else {"ssl": None}
    hosts = _public_hosts()
    certs = await asyncio.gather(*(_certificate(h) for h in hosts))
    checks = [
        {"id": "database_in_transit", "label": "Database connection encrypted (TLS)",
         "status": "ok" if db_tls.get("ssl") else "fail", "detail": f"{db_tls.get('version')} {db_tls.get('cipher')}"
         if db_tls.get("ssl") else "Plain connection"},
        {"id": "database_at_rest", "label": "Database encrypted at rest", "status": "provider",
         "detail": "Managed by the database provider; not verifiable from the application"},
        {"id": "mfa_key", "label": "MFA secret encryption key loaded",
         "status": "ok" if os.getenv("MFA_ENCRYPTION_KEY") else "fail"},
        {"id": "jwt_secret", "label": "Session signing secret at least 32 characters",
         "status": "ok" if len(os.getenv("JWT_SECRET") or "") >= 32 else "fail"},
        *({"id": f"certificate:{c['host']}", "label": f"Certificate {c['host']}", **c} for c in certs),
    ]
    if not hosts:
        checks.append({"id": "certificates", "label": "Public certificates", "status": "not_measured",
                       "detail": "Checked in production, or set OPS_TLS_HOSTS"})
    return {"checked_at": datetime.now(timezone.utc).isoformat(), "checks": checks}


def _public_hosts() -> list[str]:
    explicit = [h.strip() for h in (os.getenv("OPS_TLS_HOSTS") or "").split(",") if h.strip()]
    if explicit or os.getenv("APP_ENV", "production") != "production":
        return explicit[:10]
    origins = os.getenv("CORS_ALLOWED_ORIGINS", "https://www.tradeapp.co.za,https://tradeapp.co.za").split(",")
    return [urlsplit(o.strip()).hostname for o in origins if o.strip().startswith("https://")][:10]


async def _certificate(host: str) -> dict:
    cached = _cert_cache.get(host)
    if cached and time.monotonic() - cached[0] < 3600:
        return cached[1]

    def read() -> dict:
        ctx = ssl.create_default_context()
        with socket.create_connection((host, 443), timeout=3) as sock, ctx.wrap_socket(sock, server_hostname=host) as s:
            expires = ssl.cert_time_to_seconds(s.getpeercert()["notAfter"])
        days = int((expires - time.time()) // 86400)
        return {"host": host, "status": "ok" if days > 21 else "warn" if days > 7 else "fail",
                "detail": f"Valid, expires in {days} days", "days_left": days}
    try:
        result = await asyncio.to_thread(read)
    except Exception as e:  # invalid chain, expired, unreachable
        result = {"host": host, "status": "fail", "detail": type(e).__name__}
    _cert_cache[host] = (time.monotonic(), result)
    return result
