"""Operations endpoints that must keep working when the rest of the app can't (review of #38):

    GET /api/operations/ready                   authoritative readiness (core/ops_readiness), for the load
                                                balancer and the watchdog; /live stays "the process answers"
    GET /api/operations/status                  for on-call during an outage: open incidents, which servers
                                                report, alert delivery. Authorised by its own token
                                                (OPS_STATUS_TOKEN, sent as a Bearer token), NOT by the business
                                                database, and read from the operations store only, so it answers
                                                while the business database is down. No topology, no settings.
                                                Not configured (no token, or one under 24 characters): 404.
    GET /api/operations/incidents?state=open|resolved&before_seen=&before_id=
                                                every incident, a page of 100 at a time (admins)
    GET /api/operations/incidents/{id}/actions  who acknowledged, retired or closed it, when and why (admins)
"""
from __future__ import annotations

import hmac
import logging
import os
from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response

from core import ops_readiness, ops_reads
from core.auth import require_admin
from core.operations_store import SchemaOutdated, store

router = APIRouter(prefix="/operations", tags=["operations"])
MIN_TOKEN = 24


async def _from_store(read):
    try:
        got = await read
    except SchemaOutdated as e:
        raise HTTPException(503, str(e)) from None
    except Exception:
        raise HTTPException(503, "Operations store unavailable") from None
    if got is None:
        raise HTTPException(503, "Operations store not configured (OPS_DATABASE_URL)")
    return got


@router.get("/ready", include_in_schema=False)
async def ready(response: Response, x_tradeapp_challenge: Optional[str] = Header(None)):
    response.headers["Cache-Control"] = "no-store"
    result = await ops_readiness.check()
    response.status_code = 200 if result["ready"] else 503
    if not result["ready"] and not result["checks"]["draining"]:  # draining is a normal release
        # Which check failed (#1576); the request log leaves this path out, so it is one line and one alert.
        logging.getLogger("readiness").error("Not ready: %s", ", ".join(f"{k} {v}" for k, v in result["checks"].items()))
    if result["ready"] and isinstance(x_tradeapp_challenge, str):
        from core.standby import proof
        if signature := proof(x_tradeapp_challenge):
            response.headers["X-TradeApp-Standby-Proof"] = signature
    return {"status": "ready" if result["ready"] else "not_ready", "checks": result["checks"]}


@router.get("/status", include_in_schema=False)
async def status(response: Response, authorization: Optional[str] = Header(None)):
    token = os.getenv("OPS_STATUS_TOKEN", "")
    if len(token) < MIN_TOKEN:
        raise HTTPException(404, "Not Found")
    given = (authorization or "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(given.encode(), token.encode()):
        raise HTTPException(401, "Not authorised")
    response.headers["Cache-Control"] = "no-store"
    report = await _from_store(ops_reads.status(store))
    from core import backup_monitor, backup_store
    if backup_monitor.enabled():
        import time
        try:
            async with backup_store.connection() as conn:
                report["backups"] = backup_monitor.summary(await backup_store.states(conn), int(time.time()))
        except Exception:  # silent-ok: preserve independent outage reporting if the optional backup store is down
            report["backups"] = {"status": "unavailable"}
    return report


@router.get("/incidents")
async def incidents(response: Response, state: Literal["open", "resolved"] = "open",
                    before_seen: Optional[datetime] = None, before_id: Optional[str] = Query(None, max_length=100),
                    _admin: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    if (before_seen is None) != (before_id is None):
        raise HTTPException(422, "before_seen and before_id go together (the previous page's `next`)")
    cursor = (before_seen, before_id) if before_seen else None
    return await _from_store(ops_reads.incidents_page(store, resolved=state == "resolved", before=cursor))


@router.get("/incidents/{incident_id}/actions")
async def incident_actions(incident_id: str, response: Response, _admin: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    return {"actions": await _from_store(ops_reads.actions(store, incident_id[:100]))}
