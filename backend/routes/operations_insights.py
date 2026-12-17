"""Operations console detail (#96): endpoints, data flows, database internals and encryption status. Admin only,
read only, never cached by the browser. Every figure says where it comes from; anything that can't be measured
from here is reported as not measured, never guessed."""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import hmac
import logging
import math
import os
import re
import secrets
import shutil
import socket
import ssl
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit
from typing import Literal

import asyncpg
from fastapi import APIRouter, Depends, Query, Request, Response

from docstore import values
from core import ops_telemetry, ops_workflows
from core.ops_inbound import inbound
from core.auth import require_admin
from core.db import client
from core.economy import connection_budget, diagnostic_budget

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/operations", tags=["operations"])
_cert_cache: dict[str, tuple[float, dict, int]] = {}  # host: (read at, result, seconds it stays fresh)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


@router.post("/diagnostics/{area}")
async def diagnostics(area: Literal["operations", "security", "billing"], response: Response,
                      _admin: dict = Depends(require_admin)):
    """Run a fixed, bounded check. Never accept a URL, command, query, or customer identifier."""
    from core.noc_diagnostics import diagnose
    _no_store(response)
    return await diagnose(area)


@router.get("/billing/wall")
async def billing_wall(response: Response, months_ago: int = Query(0, ge=0, le=11),
                       details: bool = False, _admin: dict = Depends(require_admin)):
    """One admin-only snapshot. The off state never opens the ledger or starts a billing job."""
    from fastapi.responses import JSONResponse
    from core.billing_wall import snapshot
    from core.db import db

    _no_store(response)
    try:
        async with asyncio.timeout(5.5):
            return await snapshot(db, months_ago, details)
    except Exception as exc:
        # No SQL, customer details, provider error messages or traceback in the warning.
        logger.warning("Billing wall unavailable (%s)", type(exc).__name__)
        return JSONResponse({"detail": "Billing readings unavailable or beyond the display limit."},
                            status_code=503, headers={"Cache-Control": "private, no-store"})


@router.get("/endpoints")
async def endpoints(response: Response, minutes: int = Query(5, ge=1, le=ops_telemetry.WINDOW),
                    key: str | None = Query(None, max_length=300), _admin: dict = Depends(require_admin),
                    market_timings: bool = False, series_only: bool = False):
    """Every API route seen in the window: rate, 4xx, 5xx, error rate, p50/p95/p99, last server error. With `key`,
    that route's per-minute series for the drill-down."""
    _no_store(response)
    result = {"scope": "this instance", "accuracy": ops_telemetry.ACCURACY, "minutes": minutes,
              "rows": [] if series_only and key else ops_telemetry.endpoints.summary(minutes),
              "series": ops_telemetry.endpoints.series(key)}
    from core.operations_store import IDENTITY
    result["instance"] = IDENTITY["id"]
    if market_timings and _admin.get("security_operator"):
        from core import media_execution, scale_store
        from core.capacity import validate_capacity
        from services import live_listings
        result["market_timings"] = live_listings.stages.summary(minutes)
        result["capacity"] = {**validate_capacity(), "media": media_execution.snapshot(),
                              "workers": await scale_store.workers()}
        if result["capacity"]["market_local_reads"]:
            from services import market_snapshots
            result["capacity"]["market_index"] = {"active": market_snapshots.enabled(),
                                                   "instance_counts": dict(market_snapshots.stats)}
    return result


@router.get("/flows")
async def flows(response: Response, minutes: int = Query(5, ge=1, le=ops_telemetry.WINDOW),
                _admin: dict = Depends(require_admin), sign_in_timings: bool = False):
    """Data flows: clients -> API (all routes) -> database, and API -> each outside provider it called."""
    _no_store(response)
    now = time.time()
    outbound = ops_telemetry.traffic_rows(minutes, now)
    timings = {}
    if sign_in_timings and _admin.get("security_operator"):
        from routes import auth
        timings["sign_in_timings"] = auth.sign_in_timings.summary(minutes)
    from routes.operations_thresholds import effective
    th, _ = await effective(allow_db=False)
    sources = inbound.readings(minutes, now, th, history=ops_telemetry.WINDOW)
    return {**timings, **traffic(now, minutes, outbound), "sources": sources, "outbound": outbound}


def traffic(now: float, minutes: int, outbound: list[dict], *, series_minutes: int = ops_telemetry.WINDOW,
            wall: bool = False):
    """Use the same clock for every trace. The original flows route keeps its 15-minute chart."""
    return {"scope": "this instance", "accuracy": ops_telemetry.ACCURACY, "outbound_scope": ops_telemetry.OUTBOUND_SCOPE,
            "minutes": minutes, "inbound": ops_telemetry.endpoints.combined(minutes, now),
            "provider_last_success": ops_telemetry.provider_successes(),
            "series": {"api": ops_telemetry.endpoints.series(now=now, minutes=ops_telemetry.WINDOW if wall else series_minutes),
                       "providers": {
                r["key"]: ops_telemetry.traffic_series(r["key"], now, series_minutes) for r in outbound}}}


@router.get("/edge")
async def edge(response: Response, _admin: dict = Depends(require_admin)):
    """Read aggregate Worker measurements for the configured account and script only."""
    _no_store(response)
    from core.ops_edge import worker_metrics
    return await worker_metrics()


@router.get("/topology")
async def topology(response: Response, _admin: dict = Depends(require_admin)):
    """Every declared service (core.operations_catalogue) with its live or planned status, the edges between them,
    and the measured traffic on the API's outbound flows."""
    _no_store(response)
    from routes.operations import collect
    from routes.operations_thresholds import effective
    snap = await collect()
    th, _ = await effective()
    return topology_reading(snap, th, 5, detail=False)


def topology_reading(snap: dict, th: dict, minutes: int, *, detail: bool, wall: bool = False,
                     client: ops_telemetry.Meter | None = None) -> dict:
    from core.operations_catalogue import topology as build
    now = time.time()
    outbound = ops_telemetry.traffic_rows(minutes, now)
    for r in outbound:
        r["status"] = ops_workflows.severity(r, th)
    statuses = measured_statuses(snap, outbound, th, minutes=minutes, now=now)
    history = ops_telemetry.WINDOW if wall else minutes
    sources = inbound.readings(minutes, now, th, history=history if detail else 0, client=client)
    for name, row in sources.items():
        n = row["requests"]
        state = row["status"]
        note = f"{n} API request{'s' if n != 1 else ''} in {minutes} min" if n else f"No traffic in {minutes} min"
        if row.get("latency_only"):
            critical = state == "failed"
            limit = th["api_p95_ms"]["crit" if critical else "warn"]
            level = "critical" if critical else "warning"
            metric = "slowest source p95" if "worst_peer_p95_ms" in row else "API p95"
            latency = row.get("worst_peer_p95_ms", row["p95_ms"])
            note += f", {metric} {latency:g} ms ({level} limit {limit:g} ms)"
        if not row["complete"]:
            note += " (partial window)"
        probe = statuses.get(name, {})
        if probe.get("source") == "configured HTTPS probe":
            state = max((state, probe["status"]), key=lambda s: _RANK.get(s, 0))
            note += ", health probe " + probe["status"]
            if probe["status"] in ("failed", "degraded"):
                row.pop("latency_only", None)
        statuses[name] = {"status": state, "source": note}
    graph = build(statuses)
    for node in graph["nodes"]:
        if sources.get(node["id"], {}).get("latency_only"):
            node["latency_only"] = True
    graph.update(flows=outbound, instance=snap["instance"]["id"], observed_at=snap["observed_at"],
                 database_ms=snap["database"].get("latency_ms"), minutes=minutes)
    if detail:
        graph["traffic"] = traffic(now, minutes, outbound, series_minutes=minutes, wall=wall)
        graph["traffic"]["sources"] = sources
    return graph


_RANK = {"failed": 3, "degraded": 2, "healthy": 1, "unknown": 0}


def measured_statuses(snap: dict, flows: list[dict], th: dict, *, minutes: int = 5, now: float | None = None) -> dict[str, dict]:
    """Each service's status and what it rests on. The API from its last complete minute of requests; the database
    from its most recent actual probe; a service with providers (operations_catalogue `measured_by`) from their measured calls
    over the selected window against the provider thresholds. A configured health probe counts too: the worse of the
    two wins. No calls is said as such, never shown as healthy or as "not monitored"."""
    from core.operations_catalogue import CATALOGUE
    from routes.operations import database_probe_source
    out = {s["id"]: dict(s) for s in snap["services"]}
    api, db = snap["api"], snap["database"]
    note = out.get("api", {}).get("note")
    out["api"] = {**out.get("api", {}), "source": (
        f"measured: {api['requests']} requests in the last minute, {api['errors'] or 0} server errors"
        + (f", slowest 5% {api['p95_ms']:g} ms" if api.get("p95_ms") is not None else "")
        + (f" ({note})" if note else "")
        if api.get("requests") else "no app requests in the last complete minute (the console's own are not counted)")}
    out["database"] = {**out.get("database", {}), "source":
                       database_probe_source(db, bool((snap.get("economy") or {}).get("enabled")))}
    warn_ms, crit_ms = th["provider_p95_ms"]["warn"], th["provider_p95_ms"]["crit"]
    auth = ops_workflows.assess(ops_telemetry.endpoints.combined(minutes, now or time.time(), ops_workflows.SIGN_IN), th)
    auth_state = auth["status"]
    sign_ins = f"no sign-ins in the last {minutes} minutes"
    if auth["requests"]:
        delay = f"p95 {auth['p95_ms']:g} ms" if auth["p95_ms"] is not None else "too few samples for p95"
        calls = "request" if auth["requests"] == 1 else "requests"
        errors = "error" if auth["server_errors"] == 1 else "errors"
        sign_ins = f"{auth['requests']} sign-in {calls} in {minutes} min, {auth['server_errors']} server {errors}, {delay}"
    if not auth["complete"]:
        sign_ins += " (partial window)"
    probe = out.get("authentication", {})
    if probe.get("source") == "configured HTTPS probe":
        auth_state = max((auth_state, probe["status"]), key=lambda s: _RANK.get(s, 0))
        sign_ins += "; health probe " + probe["status"]
    out["authentication"] = {"status": auth_state, "source": sign_ins}

    for service in CATALOGUE:
        names = service.get("measured_by")
        if not names:
            continue
        rows = [r for r in flows if r["key"] in names and r["requests"]]
        # A token check can expose an outage, but cannot prove email submission works.
        if service["id"] == "email":
            rows = [r for r in rows if r["key"] != ops_telemetry.POSTMARK_CHECK or r.get("failures")]
        if not rows:
            measured = {"status": "unknown", "source": f"no calls in the last {minutes} minutes"}
        else:
            # The card takes its worst provider's status: one busy healthy provider can't hide another that is down.
            states = {r["key"]: ops_workflows.severity(r, th) for r in rows}
            status = max(states.values(), key=lambda s: _RANK[s])
            who = ", ".join(f"{r['key']} {r.get('failures', 0)} of {r['requests']} failed ({states[r['key']]})" for r in rows)
            worst_ms = max((r["p95_ms"] or 0) for r in rows)
            measured = {"status": status, "source": f"measured in {minutes} min: {who}; worst provider's slowest 5% "
                                                    f"{worst_ms:g} ms (warning {warn_ms:g}, critical {crit_ms:g})"}
        probe = out.get(service["id"])
        if probe and probe.get("source") == "configured HTTPS probe":
            worse = probe if _RANK.get(probe["status"], 0) > _RANK.get(measured["status"], 0) else measured
            measured = {**worse, "source": measured["source"] + "; health probe " + probe["status"]}
        unset = [name for name, keys in (service.get("setup") or {}).items() if not all(os.environ.get(k) for k in keys)]
        if unset:
            measured = {**measured, "source": measured["source"] + "; not configured on this server: " + ", ".join(unset)}
        if not (probe and probe.get("status") == "planned"):
            out[service["id"]] = measured
    return out


@router.get("/database")
async def database(response: Response, _admin: dict = Depends(require_admin), summary: bool = False):
    """Connections against the server limit, what is running and waiting, cache hit, deadlocks, the largest tables,
    replication, and size against the plan limit (OPS_DB_SIZE_LIMIT_GB). One run at a time for every admin, at
    most every DB_EVERY seconds, on one connection, within DB_DEADLINE seconds; a figure that didn't arrive in time
    is None (unknown). Statements are shown as fingerprints: literals, numbers and comments removed."""
    global _db_cache
    _no_store(response)
    async with _db_lock:
        if _db_cache is None or time.monotonic() - _db_cache[0] >= DB_EVERY:
            _db_cache = (time.monotonic(), await _database_now())
    checked, reading = _db_cache
    if summary:
        # Same deadline and shared cache. No query identifiers, session details or table inventory on a wall.
        fields = ("connections", "waiting_locks", "cache_hit_ratio", "deadlocks", "size", "complete")
        reading = {key: reading.get(key) for key in fields}
    return {**reading, "age_seconds": round(time.monotonic() - checked, 1)}


DB_EVERY, DB_DEADLINE, TABLES_EVERY = 10, 4.0, 300
_db_lock = asyncio.Lock()
_db_cache: tuple[float, dict] | None = None
_tables_cache: tuple[float, list] | None = None
# Anything that can carry a value: quoted or dollar-quoted strings (to the end when the text was cut off), numbers,
# comments. Backslash escapes count as part of a string, so `E'it\'s'` can't end it early (over-removal is safe).
_LITERAL = re.compile(r"\$(\w*)\$.*?(?:\$\1\$|\Z)|'(?:[^'\\]|''|\\.)*(?:'|\Z)|\b\d+(?:\.\d+)?\b|--[^\n]*|/\*.*?(?:\*/|\Z)",
                      re.S)


OPERATIONS = frozenset({"SELECT", "INSERT", "UPDATE", "DELETE", "WITH", "BEGIN", "COMMIT", "ROLLBACK", "COPY",
                        "CREATE", "ALTER", "DROP", "VACUUM", "ANALYZE", "LOCK", "SET", "SHOW", "FETCH", "DECLARE"})
_ID_KEY = secrets.token_bytes(32)  # per process: an id matches readings from this server, and can't be guessed back


def fingerprint(sql: str | None) -> dict | None:
    """What kind of statement it is and an id to match the same statement across readings. No text of it is
    returned: a regular expression is not an SQL parser, so a quoted identifier, nested comment or cut-off token
    could still carry a value. The id is a keyed hash of the statement with its values removed."""
    if not sql:
        return None
    shape = re.sub(r"\s+", " ", _LITERAL.sub("?", sql)).strip()
    shape = re.sub(r"\(\s*\?(?:\s*,\s*\?)+\s*\)", "(?)", shape)  # IN (?, ?, ?) -> IN (?): one id per statement
    word = (re.match(r"[A-Za-z]+", shape) or [""])[0].upper()
    return {"operation": word if word in OPERATIONS else "OTHER",
            "id": hmac.new(_ID_KEY, shape.encode(), hashlib.sha256).hexdigest()[:12]}


def execution_id(pid: int, backend_start, query_start, statement: dict | None) -> str | None:
    """One run of one statement on one connection (#96 review): the same statement run again on the same pooled
    connection gets a new id, so a stop aimed at what the operator saw can't reach a later request. Keyed like the
    statement id, so it can't be guessed or read back."""
    if not statement or backend_start is None or query_start is None:
        return None
    run = f"{pid}|{backend_start.isoformat()}|{query_start.isoformat()}|{statement['id']}"
    return hmac.new(_ID_KEY, run.encode(), hashlib.sha256).hexdigest()[:16]


async def _database_now() -> dict:
    """Every figure within DB_DEADLINE of wall time, whatever it waits on (the pool, a connection, a lock, a query):
    at the deadline the reading is cut off, its connection released, and what arrived is returned."""
    out: dict = {"connections": None, "running": None, "waiting_locks": None, "cache_hit_ratio": None,
                 "migration": {"status": "unknown"},
                 "deadlocks": None, "commits": None, "rollbacks": None, "temp_bytes": None, "tables": None,
                 "replication": {"status": "unknown", "replicas": []}, "instance_disk": _disk(),
                 "size": {"bytes": None, **_size_limit()}}
    try:
        await asyncio.wait_for(_fill(out), diagnostic_budget(DB_DEADLINE, 20.0) + 0.25)
    except (asyncio.TimeoutError, TimeoutError):
        pass
    out.pop("_stats", None)
    out["complete"] = all(out[k] is not None for k in ("connections", "running", "waiting_locks", "cache_hit_ratio", "tables"))
    return out


async def _fill(out: dict) -> None:
    deadline = time.monotonic() + diagnostic_budget(DB_DEADLINE, 20.0)
    left = lambda: deadline - time.monotonic()  # noqa: E731
    try:
        pool = await client._pool.get()
        out["pool"] = {"size": pool.get_size(), "idle": pool.get_idle_size(), "max": pool.get_max_size()}
        async with ops_telemetry.probe_connection(pool, timeout=min(connection_budget(1.5), left())) as conn:
            async def fetch(sql, one=False):
                if left() < 0.2:
                    raise TimeoutError
                return await (conn.fetchrow if one else conn.fetch)(sql, timeout=min(1.5, left()))

            async def field(name, read):
                try:
                    out[name] = await read()
                except Exception:  # timed out, not permitted: unknown  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
                    pass

            async def migration():
                from core.db import db
                from scripts.database_roles import RECORD, migration_evidence
                row = await conn.fetchrow(
                    f"SELECT doc->>'commit' AS commit, doc->>'environment' AS environment, "
                    f"doc->>'prepared_at' AS prepared_at, doc->>'result' AS result, "
                    f"doc->>'verified_at' AS verified_at, doc->>'last_failed_check' AS last_failed_check "
                    f"FROM {db.migrations._tbl} WHERE _id = $1",
                    values._key(RECORD), timeout=min(0.5, left()))
                return migration_evidence(dict(row) if row else None)

            async def connections():
                by_state = {r["state"] or "background": r["n"] for r in await fetch(
                    "SELECT state, count(*) AS n FROM pg_stat_activity WHERE datname = current_database() GROUP BY state")}
                limit = await fetch("SELECT current_setting('max_connections')::int AS n", one=True)
                return {"by_state": by_state, "total": sum(by_state.values()), "max": limit["n"], "pool": out.get("pool")}

            async def running():
                rows = await fetch("""
                    SELECT pid, state, wait_event_type, wait_event, extract(epoch FROM now() - query_start)::float AS seconds,
                           query, backend_start, query_start
                    FROM pg_stat_activity WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid()
                    ORDER BY query_start LIMIT 10""")
                listed = []
                for r in rows:
                    statement = fingerprint(r["query"])
                    listed.append({**{k: r[k] for k in ("pid", "state", "wait_event_type", "wait_event", "seconds")},
                                "query": statement,
                                "execution": execution_id(r["pid"], r["backend_start"], r["query_start"], statement)})
                return listed

            async def stats():
                row = await fetch("""SELECT blks_hit, blks_read, deadlocks, xact_commit, xact_rollback, temp_bytes,
                        pg_database_size(current_database()) AS size_bytes
                    FROM pg_stat_database WHERE datname = current_database()""", one=True)
                reads = (row["blks_hit"] or 0) + (row["blks_read"] or 0)
                out.update(cache_hit_ratio=round(row["blks_hit"] / reads, 4) if reads else None, deadlocks=row["deadlocks"],
                           commits=row["xact_commit"], rollbacks=row["xact_rollback"], temp_bytes=row["temp_bytes"])
                out["size"]["bytes"] = row["size_bytes"]

            async def tables():
                global _tables_cache
                if _tables_cache is None or time.monotonic() - _tables_cache[0] >= TABLES_EVERY:
                    _tables_cache = (time.monotonic(), [dict(r) for r in await fetch("""
                        SELECT relname AS name, pg_total_relation_size(relid) AS bytes, n_live_tup AS rows,
                               n_dead_tup AS dead_rows
                        FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10""")])
                return _tables_cache[1]

            async def replication():
                try:
                    rows = await fetch("""SELECT application_name, state, sync_state,
                        extract(epoch FROM replay_lag)::float AS replay_lag_seconds FROM pg_stat_replication""")
                except asyncpg.InsufficientPrivilegeError:
                    return {"status": "not_permitted", "replicas": []}
                # A managed provider (Neon) runs its replicas where this user can't see them: none visible proves nothing.
                return {"status": "measured" if rows else "none_visible", "replicas": [dict(r) for r in rows]}

            await field("connections", connections)
            await field("running", running)
            await field("waiting_locks", lambda: conn.fetchval("SELECT count(*) FROM pg_locks WHERE NOT granted",
                                                               timeout=max(0.1, min(1.5, left()))))
            await field("_stats", stats)
            await field("tables", tables)
            await field("replication", replication)
            if left() > 0.2:
                await field("migration", migration)
    except Exception:  # no connection within the deadline: everything stays unknown  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
        pass


def _size_limit() -> dict:
    raw = (os.getenv("OPS_DB_SIZE_LIMIT_GB") or "").strip()
    try:
        gb = float(raw) if raw else 0.0
    except ValueError:
        gb = -1.0
    if not math.isfinite(gb) or gb < 0:
        return {"limit_bytes": None, "limit_source": "OPS_DB_SIZE_LIMIT_GB is not a number of gigabytes"}
    return {"limit_bytes": int(gb * 1024 ** 3) or None, "limit_source": "OPS_DB_SIZE_LIMIT_GB" if gb else "not configured"}


def _disk() -> dict:
    """The API instance's own disk (container volume), not the database's."""
    try:
        u = shutil.disk_usage("/")
        return {"total_bytes": u.total, "used_bytes": u.used, "free_bytes": u.free}
    except OSError:
        return {"status": "not_measured"}


@router.get("/encryption")
async def encryption(request: Request, response: Response, _admin: dict = Depends(require_admin)):
    """What is encrypted, checked from here: the database connection's TLS, keys present (never their values),
    and certificate expiry for the public hosts. At-rest encryption is the provider's and is reported as such.
    Certificates are read at most hourly, one refresh at a time, within CERT_DEADLINE seconds; each says when."""
    _no_store(response)
    from core.ops_tls import client_tls, server_tls
    db_tls = client_tls(None)
    pg_tls = server_tls(None)
    try:
        async with asyncio.timeout(diagnostic_budget(3)):
            pool = await client._pool.get()
            async with ops_telemetry.probe_connection(pool, timeout=connection_budget(1.5)) as conn:
                db_tls = client_tls(conn)
                try:
                    row = await conn.fetchrow("SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()", timeout=1.5)
                    pg_tls = server_tls(row)
                except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
                    pass
    except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
        pass
    hosts, invalid = _public_hosts()
    api_host = (request.url.hostname or "").lower()  # the API's own host, as the console reached it
    if request.url.scheme == "https" and _HOST.match(api_host) and api_host not in hosts:
        hosts.append(api_host)
    from routes.operations_thresholds import effective
    th, _ = await effective()
    certs = [_graded(c, th["cert_days"]) for c in await _certificates(hosts)]
    mfa = importlib.util.find_spec("core.mfa") is not None  # two-factor sign-in arrives with PR #80
    checks = [
        {"id": "database_in_transit", "label": "Application to database endpoint (client TLS)", **db_tls},
        {"id": "database_server_transport", "label": "PostgreSQL-side session transport", **pg_tls},
        {"id": "database_at_rest", "label": "Database encrypted at rest", "status": "provider",
         "detail": "Managed by the database provider; not verifiable from the application"},
        {"id": "mfa_key", "label": "MFA secret encryption key loaded",
         **({"status": "ok" if os.getenv("MFA_ENCRYPTION_KEY") else "fail"} if mfa else
            {"status": "not_measured", "detail": "Two-factor sign-in is not on this server yet (PR #80)"})},
        {"id": "jwt_secret", "label": "Session signing secret at least 32 characters",
         "status": "ok" if len(os.getenv("JWT_SECRET") or "") >= 32 else "fail"},
        _visitor_ip_check(),
        *({"id": f"certificate:{c['host']}", "label": f"Certificate {c['host']}", **c} for c in certs),
        *({"id": "certificate_hosts", "label": "Certificate host list", "status": "fail",
           "detail": f"Not a host name, skipped: {', '.join(invalid)}"} for _ in invalid[:1]),
    ]
    if not hosts:
        checks.append({"id": "certificates", "label": "Public certificates", "status": "not_measured",
                       "detail": "Checked in production, or set OPS_TLS_HOSTS"})
    return {"checked_at": datetime.now(timezone.utc).isoformat(), "checks": checks}


def _visitor_ip_check() -> dict:
    """Current authenticated metadata health; untrusted direct traffic is diagnostic history only."""
    from core.origin_guard import visitor_ip_health
    return {"id": "origin_visitor_ip", "label": "Visitor IPs from the Worker", **visitor_ip_health()}


_HOST = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
CERT_EVERY, CERT_RETRY, CERT_DEADLINE = 3600, 300, 6.0
_cert_lock = asyncio.Lock()


def _public_hosts() -> tuple[list[str], list[str]]:
    """Host names to check (at most 10) and any configured entries that aren't host names (IPs, ports, URLs)."""
    explicit = [h.strip().lower() for h in (os.getenv("OPS_TLS_HOSTS") or "").split(",") if h.strip()]
    if explicit or os.getenv("APP_ENV", "production") != "production":
        names = explicit
    else:
        origins = os.getenv("CORS_ALLOWED_ORIGINS", "https://www.tradeapp.co.za,https://tradeapp.co.za").split(",")
        names = [(urlsplit(o.strip()).hostname or "") for o in origins if o.strip().startswith("https://")]
    return [h for h in names if _HOST.match(h)][:10], [h for h in names if not _HOST.match(h)][:10]


async def _certificates(hosts: list[str]) -> list[dict]:
    async with _cert_lock:  # one refresh at a time, however many admins are looking
        due = [h for h in hosts if h not in _cert_cache or time.monotonic() - _cert_cache[h][0] >= _cert_cache[h][2]]
        if due:
            tasks = [asyncio.ensure_future(asyncio.to_thread(_read_certificate, h)) for h in due]
            done, _ = await asyncio.wait(tasks, timeout=CERT_DEADLINE)
            for host, task in zip(due, tasks):
                if task in done and task.exception() is None:
                    result = task.result()
                elif task in done and isinstance(task.exception(), (ssl.SSLError, ssl.CertificateError)):
                    result = {"host": host, "status": "fail", "detail": type(task.exception()).__name__}  # bad chain
                elif task in done:  # DNS or network: unknown, tried again in CERT_RETRY, never cached as failing
                    result = {"host": host, "status": "not_measured",
                              "detail": f"Not reached ({type(task.exception()).__name__}); trying again shortly"}
                else:
                    task.add_done_callback(lambda t: t.exception())  # the thread finishes on its own; nothing waits
                    result = {"host": host, "status": "not_measured", "detail": f"No answer within {CERT_DEADLINE:g} s"}
                result["checked_at"] = datetime.now(timezone.utc).isoformat()
                result["read_at"] = time.time()  # how fresh it is, for the certificate alert
                # A valid certificate has no status until graded (it depends on the thresholds), so .get, not [].
                _cert_cache[host] = (time.monotonic(), result,
                                     CERT_RETRY if result.get("status") in ("not_measured", "fail") else CERT_EVERY)
    return [_cert_cache[h][1] for h in hosts]


def _read_certificate(host: str) -> dict:
    ctx = ssl.create_default_context()  # verifies the chain and that the certificate names this host
    with socket.create_connection((host, 443), timeout=3) as sock, ctx.wrap_socket(sock, server_hostname=host) as s:
        expires = ssl.cert_time_to_seconds(s.getpeercert()["notAfter"])
    days = int((expires - time.time()) // 86400)
    return {"host": host, "detail": f"Valid, expires in {days} days", "days_left": days}


def _graded(cert: dict, levels: dict) -> dict:
    """A certificate's status from the cert_days thresholds in force (not fixed numbers)."""
    if cert.get("days_left") is None:
        return cert
    days = cert["days_left"]
    return {**cert, "status": "fail" if days <= levels["crit"] else "warn" if days <= levels["warn"] else "ok"}
