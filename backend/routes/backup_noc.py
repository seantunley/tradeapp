"""Backup console. Never pass provider errors or arbitrary request fields to the journal."""
import asyncio
import csv
import io
import json
import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal, Optional

import asyncpg
from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

import docstore
from core import aws_development, backup_aws, backup_billing, backup_monitor as monitor, backup_preflight, backup_providers, backup_store as db, ops_operator
from core.auth import require_admin
from core.db import db as primary
from core.operations_store import SchemaOutdated


def private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/backups", tags=["backup-noc"], dependencies=[Depends(private)])
_log = logging.getLogger(__name__)


@asynccontextmanager
async def session():
    if not monitor.enabled():
        raise HTTPException(503, "Backup collection is disabled")
    try:
        async with db.connection() as conn:
            yield conn
    except (db.Offline, SchemaOutdated, asyncpg.PostgresError, TimeoutError, OSError):
        raise HTTPException(503, "Check the backup store connection, owner migration and restricted grants.") from None


def actions():
    if aws_development.active():
        return dict(copy=False, verify=False, repair=False, retry=False)
    return {"verify": all((os.getenv("BACKUP_DRILL_FUNCTION"), os.getenv("BACKUP_DRILL_ACCESS_KEY_ID"),
                           os.getenv("BACKUP_DRILL_SECRET_ACCESS_KEY"))),
            "repair": os.getenv("BACKUP_REPAIR_REQUESTS") == "enabled",
            "copy": all((os.getenv("BACKUP_COPY_FUNCTION"), os.getenv("BACKUP_DRILL_ACCESS_KEY_ID"),
                         os.getenv("BACKUP_DRILL_SECRET_ACCESS_KEY"))),
            "retry": not backup_billing.enabled() and bool(os.getenv("BACKUP_RAILWAY_RETRY_TOKEN"))}


@router.get("/pulse")
async def pulse(_admin: dict = Depends(require_admin)):
    """Small heartbeat and revision for visible consoles, with when each source was last read.

    A check that finds nothing new leaves the revision alone (so the overview is not read again); its time still
    reaches the page."""
    if not monitor.enabled():
        return {"enabled": False}
    async with session() as conn:
        # One statement keeps the marker and heartbeat on the same database snapshot.
        row = await conn.fetchrow("""
            SELECT (SELECT coalesce(max(seq),0) FROM backup.journal) AS rev,
                   (SELECT max(updated_at) FROM backup.state
                    WHERE name NOT LIKE 'claim:%' AND name <> 'heartbeat') AS latest,
                   (SELECT value FROM backup.state WHERE name='heartbeat') AS beat,
                   (SELECT jsonb_object_agg(name, jsonb_build_array(value->'at', value->'success'))
                    FROM backup.state WHERE name = ANY($1::text[])) AS checks
        """, [*monitor.INTERVAL, "preflight"])
    beat = json.loads(row["beat"] or "{}")
    return {"enabled": True, "revision": f"{row['rev']}-{row['latest']}", "at": beat.get("at"),
            "checks": json.loads(row["checks"] or "{}")}  # {source: [last attempt, last success]}


@router.get("/overview")
async def overview(current: dict = Depends(require_admin), authorization: Optional[str] = Header(None)):
    """Stored protection readings, incident evidence and the latest 30 days of job history."""
    if not monitor.enabled():
        return {"enabled": False}
    now = int(time.time())
    async with session() as conn, conn.transaction(isolation="repeatable_read", readonly=True):
        values = await db.states(conn)
        history = await db.timeline(conn, now)
        feed = await db.logs(conn, limit=5)
    operator = bool(current.get("security_operator"))
    strong = operator and ops_operator.strong(ops_operator.claims_of(authorization))
    sources = {k: {**values[k], "fresh": monitor.fresh(k, values[k], now)}
               for k in monitor.INTERVAL if k in values}
    if check := values.get("preflight"):
        sources["preflight"] = {"at": check["at"], "success": check.get("success"),
                                "fresh": 0 <= now-check["at"] <= 21900, "code": check["status"], "data": {}}
    return {"enabled": True, "now": now, "sources": sources,
            **({"cape": values.get("cape", {})} if aws_development.active() else {}), "alerts": monitor.status(values, now),
            "settings": values.get("settings", {"limits": monitor.DEFAULTS, "revision": 0}),
            "diagnostic": backup_preflight.report(check, allow_plan=strong) if check else None,
            "integrity": values.get("integrity"), "heartbeat": values.get("heartbeat", {}).get("at"),
            "history": [{k: r[k] for k in ("occurred", "source", "kind", "result", "run", "detail")} for r in history],
            "spend_limit": monitor.spend_limit(),
            "history_limited": len(history) == 750, "feed": feed["events"], "actions": actions(),
            "operator": operator, "strong": strong}


class Filters(BaseModel):
    source: str = Field("", max_length=28, pattern="^[a-z_]*$")
    kind: str = Field("", max_length=28, pattern="^[a-z_]*$")
    result: str = Field("", max_length=28, pattern="^[a-z_]*$")
    run: str = Field("", max_length=64, pattern="^[a-zA-Z0-9-]*$")
    start: int = Field(0, ge=0, le=10**11)
    cursor: str = Field("", max_length=36, pattern=r"^([0-9]{1,12}\.[0-9]{1,18})?$")

    def arguments(self):
        return {**self.model_dump(exclude={"cursor"}), "before": tuple(map(int, self.cursor.split("."))) if self.cursor else None}


@router.get("/logs")
async def logs(filters: Filters = Depends(), _admin: dict = Depends(require_admin)):
    """A descending page of dedicated backup journal entries."""
    async with session() as conn:
        return await db.logs(conn, limit=20, **filters.arguments())


def spreadsheet(value):
    text = str(value)
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r")) else text


@router.post("/export")
async def export(filters: Filters, current: dict = Depends(require_admin)):
    """Record a filtered export and return its CSV content."""
    async with session() as conn, conn.transaction():
        rows = await db.logs(conn, limit=2000, **filters.arguments())
        if rows["next"]:
            raise HTTPException(422, "More than 2,000 records. Narrow the time range or provider.")
        await db.append(conn, [db.event("operator", "export", "recorded", actor=current["id"],
                                       count=len(rows["events"]), filters=filters.model_dump(exclude={"run", "cursor"}))])
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["ID", "Time (UTC)", "Source", "Type", "Result", "Run", "Actor", "Details"])
    for r in rows["events"]:
        writer.writerow(map(spreadsheet, [r["seq"], datetime.fromtimestamp(r["occurred"], timezone.utc).isoformat(),
                                          r["source"], r["kind"], r["result"], r["run"], r["actor"],
                                          json.dumps(r["detail"], sort_keys=True)]))
    return {"csv": buf.getvalue()}


@router.post("/check")
async def check(current: dict = Depends(require_admin),
                source: Literal["vault", "web", "storage", "requests", "db", "ops", "billing", "redis", "kit"] = "vault"):
    """Recheck the reader and vault or one fixed backup source without advancing the collector heartbeat."""
    if aws_development.active():
        raise HTTPException(409, "Cape Town uses the host timer. Refresh the recorded evidence.")
    if source != "vault":
        async with session() as conn:
            if not await db.claim(conn, "diagnose-" + source, 60):
                raise HTTPException(429, "A check recently started for this source. Wait one minute.")
        await monitor.poll(source, int(time.time()), asyncio.Semaphore(1), manual=True)
        # A completed poll may have recorded a provider error. Read its outcome from the protected overview.
        return {"source": source}
    async with session() as conn:
        if not await db.claim(conn, "diagnose", 15):
            raise HTTPException(429, "Another check just started. Wait 15 seconds.")
    data = await backup_preflight.probe(current["id"])
    await monitor.poll("vault", int(time.time()), asyncio.Semaphore(1), manual=True)
    return backup_preflight.report(data)


class Control(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    action: Literal["ack", "limits", "verify", "retry", "repair", "copy"]
    target: str = Field("", max_length=64, pattern="^[A-Za-z0-9-]*$")
    revision: int = Field(0, ge=0)
    reason: Literal["policy", "exercise", "incident"]
    limits: dict[str, list[int]] = Field(default_factory=dict, max_length=4)
    confirmed: bool = False


def validate_limits(limits):
    if set(limits) != set(monitor.DEFAULTS) or any(len(pair) != 2 or not 1 <= pair[0] < pair[1] <= 10080
                                                  for pair in limits.values()):
        raise HTTPException(422, "Each warning must be positive and below critical.")


async def record_control(conn, body, actor, operation):
    await conn.execute("SELECT pg_advisory_xact_lock(hashtext('backup-controls'))")
    values = await db.states(conn)
    now = int(time.time())
    key, target = body.action, body.target
    info = {"reason": body.reason}
    if key == "limits":
        validate_limits(body.limits)
        prior = values.get("settings", {})
        if prior.get("revision", 0) != body.revision:
            raise HTTPException(409, "Thresholds have changed. Refresh the dashboard.")
        info.update(before=prior.get("limits", monitor.DEFAULTS), after=body.limits)
        await db.put(conn, "settings", {"limits": body.limits, "revision": body.revision+1})
    elif key == "ack":
        alerts = values.get("alerts", {})
        item = next((a for a in monitor.status(values, now) if target and a["id"] == target), None)
        if not item or item["ack"]:
            raise HTTPException(409, "The alert has changed. Reload the dashboard.")
        alerts[item["source"]]["ack"] = {"at": now, "actor": actor}
        await db.put(conn, "alerts", alerts)
    else:
        if not 0 <= now-values.get("heartbeat", {}).get("at", 0) <= 240:
            raise HTTPException(409, "Backup heartbeat is stale.")
        if not body.confirmed or not actions()[key]:
            raise HTTPException(403, "Action requires confirmation and a dedicated integration.")
        if key in ("repair", "copy"):
            check = values.get("preflight", {})
            repair = key == "repair"
            expected = check.get("revision") if repair else str(check.get("at"))
            if not values.get("integrity", {}).get("valid"):
                raise HTTPException(409, "Verify Backup Logs integrity first.")
            if (not target or body.reason != "incident" or target != expected
                    or not 0 <= now-check.get("at", 0) <= 120
                    or check.get("status") != ("missing" if repair else "ok")):
                raise HTTPException(409, "Run Check now and review the current plan.")
        elif key == "verify":
            points = values.get("points", {})
            if not monitor.fresh("points", points, now) or target not in {p["run"] for p in points["data"]["points"]}:
                raise HTTPException(409, "Select a currently listed recovery point.")
        else:
            if target not in ("billing", "redis") or not monitor.fresh(target, values.get(target, {}), now):
                raise HTTPException(409, "Check the latest volume inventory.")
            if values[target]["data"].get("offsite"):
                raise HTTPException(409, "This route uses an independent billing archive.")
            last = values[target]["data"]["latest"]
            if last and now-last < values.get("settings", {}).get("limits", monitor.DEFAULTS)["railway"][0]*3600:
                raise HTTPException(409, "A recent snapshot already exists.")
        if not await db.claim(conn, "operator:"+(target if key == "retry" else key), 1800):
            raise HTTPException(409, "An action was already requested in the last 30 minutes. Check Backup Logs.")
        info.update(request=operation)
    await db.append(conn, [db.event("operator", key, "requested" if key in actions() else "recorded",
                                   actor=actor, run=target or operation, **info)])


@router.post("/controls")
async def control(body: Control, current: dict = Depends(ops_operator.operator)):
    """Acknowledge a finding, change thresholds or submit a confirmed development action."""
    if aws_development.active() and body.action in ("copy", "retry", "verify", "repair"):
        raise HTTPException(409, "This action belongs to the original recovery site.")
    operation = uuid.uuid4().hex
    async with docstore.transaction(primary):
        await ops_operator.confirm(primary, current)
        async with session() as conn, conn.transaction():
            await record_control(conn, body, current["id"], operation)
    if body.action == "repair":
        return {"result": "requested", "request": operation}
    if body.action not in ("verify", "retry", "copy"):
        return {"result": "recorded"}
    # The durable request and throttle must commit before an external effect.
    # No blind repeat after an ambiguous timeout, no provider calls under a DB lock.
    try:
        if body.action == "copy":
            if (await backup_preflight.current())["status"] != "ok":
                result = "blocked"
            else:
                await asyncio.to_thread(backup_aws.start_copy, operation)
                result = "submitted"
        elif body.action == "verify":
            await asyncio.to_thread(backup_aws.verify, body.target, operation)
        else:
            await backup_providers.railway(body.target, int(time.time()), retry=True)
        if body.action != "copy":
            result = "submitted"
    except Exception:
        _log.warning("Backup %s submission unconfirmed. Check provider history before retrying.", body.action)
        result = "unconfirmed"
    try:
        async with session() as conn:
            await db.append(conn, [db.event("operator", body.action, result, run=body.target,
                                           actor=current["id"], request=operation)])
    except Exception:
        # The request is already durable. Do not invite a second submission after an external effect.
        _log.error("Backup %s result could not be journalled for request %s. Check provider history.",
                   body.action, operation)
    return {"result": result, "request": operation}
