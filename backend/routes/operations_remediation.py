"""Operations console, fixing from the console (#96, remediation). Reading is for admins; every action is for an
operations operator (core/ops_operator: an admin granted `security_operator` by another admin, signed in with a
passkey or authenticator code in the last 10 minutes, re-checked on their locked row inside the action's transaction),
needs a reason, and is written to the audit trail in the same transaction.

    GET  /api/operations/remediation              kill switches, the operators an incident can go to, Railway links
    POST /api/operations/switches/{name}          pull or release a kill switch (core/kill_switches)
    POST /api/operations/queries/{pid}/stop       cancel a running statement, or end its connection
    POST /api/operations/incidents/assign         hand an open incident to an operator

Blocking an address is on the Security view (routes/security_ops). Restarting, rolling back or scaling the API is
done on Railway: the console links to the service and its deployments there, and the API holds no Railway token that
could redeploy it (owner's choice, 16 Dec 2026)."""
from __future__ import annotations

import os
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field, StringConstraints

import docstore
import governance
from core import kill_switches, ops_operator, ops_telemetry
from core.auth import require_admin
from core.config import logger
from core.db import client, db
from core.economy import connection_budget
from core.util import now_utc

router = APIRouter(prefix="/operations", tags=["operations"])

Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=500)]


def railway_links() -> Optional[dict]:
    """Where to restart, roll back or scale this API on Railway, from the ids Railway gives every service. None when
    the API is not on Railway (local, tests)."""
    project, service = os.getenv("RAILWAY_PROJECT_ID", "").strip(), os.getenv("RAILWAY_SERVICE_ID", "").strip()
    environment = os.getenv("RAILWAY_ENVIRONMENT_ID", "").strip()
    if not (project and service):
        return None
    base = f"https://railway.com/project/{project}/service/{service}"
    query = f"?environmentId={environment}" if environment else ""
    return {"service": base + query, "deployments": f"{base}/deployments{query}",
            "settings": f"{base}/settings{query}", "environment": os.getenv("RAILWAY_ENVIRONMENT_NAME") or None}


@router.get("/remediation")
async def remediation(response: Response, current: dict = Depends(require_admin),
                      authorization: Optional[str] = Header(None)):
    response.headers["Cache-Control"] = "private, no-store"
    engaged = kill_switches.state()
    needs = ("operator" if not current.get("security_operator")
             else "mfa" if not ops_operator.strong(ops_operator.claims_of(authorization)) else None)
    operators = await db.users.find(
        {"role": "admin", "security_operator": True, "security_locked_at": {"$in": [None, ""]},
         "deleted_at": {"$in": [None, ""]}, "archived_at": {"$in": [None, ""]}},
        {"_id": 0, "id": 1, "email": 1, "name": 1}).sort("email", 1).limit(50).to_text_page()
    return {
        "switches": [{"name": name, "label": info["label"], "effect": info["effect"], "setting": info["setting"],
                      "engaged": name in engaged, **engaged.get(name, {})} for name, info in kill_switches.SWITCHES.items()],
        "operators": operators,
        "railway": railway_links(),
        "can_act": needs is None,
        "act_needs": needs,
    }


class SwitchChange(BaseModel):
    engage: bool
    reason: Reason


@router.post("/switches/{name}")
async def change_switch(name: str, body: SwitchChange, current: dict = Depends(ops_operator.operator)):
    """Pull (engage) or release a kill switch. Pulling one already pulled, or releasing one not pulled, is refused (409)
    so two operators can't both believe they did it."""
    if name not in kill_switches.SWITCHES:
        raise HTTPException(404, "No such kill switch")
    async with docstore.transaction(db):
        await docstore.lock("operations.kill_switches")
        await ops_operator.confirm(db, current)
        doc = await db.operations_settings.find_one({"id": kill_switches.ROW}, {"_id": 0}) or {}
        engaged = dict(doc.get("engaged") or {})
        if body.engage == (name in engaged):
            raise HTTPException(409, "Already " + ("pulled" if body.engage else "released") + ". Reload and check.")
        if body.engage:
            engaged[name] = {"by": current.get("email"), "at": now_utc(), "reason": body.reason}
        else:
            engaged.pop(name)
        await db.operations_settings.update_one({"id": kill_switches.ROW},
                                                {"$set": {"id": kill_switches.ROW, "engaged": engaged}}, upsert=True)
        label = kill_switches.SWITCHES[name]["label"]
        await governance.record("operations.kill_switch", f"Kill switch {'pulled' if body.engage else 'released'}: "
                                f"{label}", entity_type="operations_settings", entity_id=kill_switches.ROW,
                                details={"switch": name, "engaged": body.engage, "reason": body.reason})
    kill_switches.apply({"engaged": engaged})  # this process at once, after the commit
    return {"name": name, "engaged": body.engage}


class QueryStop(BaseModel):
    mode: Literal["cancel", "terminate"]
    # the run the console showed (connection, start times and statement): a later run of the same statement is refused
    execution_id: str = Field(min_length=1, max_length=32)
    reason: Reason


@router.post("/queries/{pid}/stop")
async def stop_query(pid: int, body: QueryStop, current: dict = Depends(ops_operator.operator)):
    """cancel: stop the statement; its transaction rolls back and the connection stays. terminate: end the connection
    (for a session stuck idle in a transaction, or one that ignores a cancel). Only a statement in this database that
    is still running the statement the operator saw; never this check's own connection. The database refuses to stop
    another login's work (the owner job's, say) unless this login may signal it: that is reported, not retried."""
    from routes.operations_insights import execution_id, fingerprint
    stale = "That statement is no longer running. Reload and check."
    pool = await client._pool.get()
    async with docstore.transaction(db):
        await docstore.lock("operations.queries")
        await ops_operator.confirm(db, current)
        async with ops_telemetry.probe_connection(pool, timeout=connection_budget(1.5)) as conn:
            row = await conn.fetchrow("""SELECT query, state, backend_start, query_start FROM pg_stat_activity
                WHERE pid = $1 AND datname = current_database() AND pid <> pg_backend_pid()""", pid, timeout=2)
            seen = fingerprint(row["query"]) if row else None
            if (not row or row["state"] == "idle" or not seen
                    or execution_id(pid, row["backend_start"], row["query_start"], seen) != body.execution_id):
                raise HTTPException(409, stale)
            fn = "pg_cancel_backend" if body.mode == "cancel" else "pg_terminate_backend"
            try:
                # The signal is sent only if the same run is still there when it is sent: a statement that finished
                # and a new one on the same pooled connection since the check above has a new query_start (#96 review).
                done = await conn.fetchval(f"""SELECT {fn}(pid) FROM pg_stat_activity
                    WHERE pid = $1 AND backend_start = $2 AND query_start = $3 AND state <> 'idle'
                      AND datname = current_database()""", pid, row["backend_start"], row["query_start"], timeout=5)
            except Exception as e:
                # the operator gets the 409 below; the log keeps only the error type, never the statement text
                logger.warning("operations: %s refused for pid %s (%s)", fn, pid, type(e).__name__)
                done = False
            if done is None:
                raise HTTPException(409, stale)
        if not done:
            raise HTTPException(409, "The database did not stop it: it finished, or it belongs to another database "
                                     "login this one may not signal.")
        await governance.record("operations.query_stopped",
                                f"Database {'statement cancelled' if body.mode == 'cancel' else 'connection ended'}: "
                                f"{seen['operation']} {seen['id']}", entity_type="database", entity_id=str(pid),
                                details={"mode": body.mode, "statement": seen, "reason": body.reason})
    return {"pid": pid, "mode": body.mode, "stopped": True}


class Assignment(BaseModel):
    incident_id: str = Field(min_length=1, max_length=100)
    assignee_id: str = Field(min_length=1, max_length=100)
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=400)]


@router.post("/incidents/assign")
async def assign(body: Assignment, current: dict = Depends(ops_operator.operator)):
    """Hand an open incident to an operator (yourself included). Shown in the incident's history; the latest
    assignment is its owner. The operator it goes to must be able to act on it now."""
    from routes.operations import store
    if not os.getenv("OPS_DATABASE_URL"):
        raise HTTPException(503, "Operations store not configured")
    async with docstore.transaction(db):
        await ops_operator.confirm(db, current)
        to = (await db.users.find_locked({"id": body.assignee_id}) or [None])[0]
        if not ops_operator.usable(to):
            raise HTTPException(409, "That person can't take incidents: they must be an unlocked operations operator.")
        text = f"to {to.get('email')}: {body.note}"
        try:
            changed = await store.assign(body.incident_id, str(current["id"]), current.get("email"), text)
        except Exception:
            raise HTTPException(503, "Operations store unavailable") from None
        if not changed:
            raise HTTPException(409, "Incident resolved or missing")
        await governance.record("operations.incident_assigned", f"Incident assigned to {to.get('email')}",
                                entity_type="operations", entity_id=body.incident_id,
                                details={"assignee_id": to["id"], "note": body.note})
    return {"assigned": True, "assignee": to.get("email")}
