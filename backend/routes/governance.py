"""Admin API for data governance: the audit trail, the system log and the trash.

    GET  /api/admin/audit                              newest first; filter by collection, entity, actor, event, date
    GET  /api/admin/audit/{collection}/{entity_id}     the full history of one record
    GET  /api/admin/system-logs                        newest first; filter by level, scope, text
    GET  /api/admin/governance/health                  failures of the trail and logs themselves, since start
    GET  /api/admin/trash                              deleted records, newest first
    GET  /api/admin/trash/{id}                         one entry, with a preview of what it holds
    POST /api/admin/trash/{id}/restore                 put it back
    POST /api/admin/trash/{id}/purge                   delete permanently (reason required)

The lists are paged in SQL (newest first by insertion order, `before` = the `seq` of the last row seen), so
they stay fast however large the trail grows.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

import docstore
import governance
import trash
from core.auth import require_admin
from core.db import db
from routes.security_operators import step_up

router = APIRouter(prefix="/api", tags=["governance"])


async def _page(collection: str, equals: dict, *, since: Optional[str], until: Optional[str], text: Optional[str],
                text_fields: tuple, before: Optional[int], limit: int, time_field: str, drop: tuple = (),
                extra: tuple = ()) -> dict:
    """`extra`: fixed SQL conditions (no parameters, never user text)."""
    coll = db[collection]
    pool = await coll._conn_pool()
    where, args = [], []
    for field, value in equals.items():
        if value not in (None, ""):
            args.append(str(value))
            where.append(f"doc->>'{field}' = ${len(args)}")
    if since:
        args.append(since)
        where.append(f"doc->>'{time_field}' >= ${len(args)}")
    if until:
        args.append(until)
        where.append(f"doc->>'{time_field}' < ${len(args)}")
    if text:
        args.append(f"%{text}%")
        where.append("(" + " OR ".join(f"doc->>'{f}' ILIKE ${len(args)}" for f in text_fields) + ")")
    where.extend(extra)
    if before:
        args.append(before)
        where.append(f"seq < ${len(args)}")
    args.append(limit)
    sql = (f"SELECT seq, raw FROM {coll._tbl}" + (" WHERE " + " AND ".join(where) if where else "")
           + f" ORDER BY seq DESC LIMIT ${len(args)}")
    async with docstore._pooled(pool) as conn:
        rows = await conn.fetch(sql, *args)
    items = []
    for r in rows:
        d = docstore._load(r["raw"])
        d.pop("_id", None)
        for k in drop:
            d.pop(k, None)
        d["seq"] = r["seq"]
        items.append(d)
    return {"items": items, "next_before": items[-1]["seq"] if len(items) == limit else None}


@router.get("/admin/audit")
async def admin_audit(
    collection: Optional[str] = None, entity_id: Optional[str] = None, actor_id: Optional[str] = None,
    event: Optional[str] = None, dealership_id: Optional[str] = None, request_id: Optional[str] = None,
    since: Optional[str] = None, until: Optional[str] = None, q: Optional[str] = None,
    before: Optional[int] = None, limit: int = Query(100, ge=1, le=500),
    errors_only: bool = False,
    current: dict = Depends(require_admin),
):
    """`errors_only`: entries the trail could not build in full (they carry `error`), so a hole can be listed (#286).
    Reading it is itself recorded (#283), once per set of filters (paging on is the same view)."""
    equals = {"collection": collection, "entity_id": entity_id, "actor_id": actor_id, "event": event,
              "dealership_id": dealership_id, "request_id": request_id}
    page = await _page(governance.AUDIT_COLLECTION, equals,
                       since=since, until=until, text=q, text_fields=("summary", "actor_name", "actor_email", "path", "entity_id"),
                       before=before, limit=limit, time_field="at", extra=("doc ? 'error'",) if errors_only else ())
    await _viewed("viewed.audit_trail", "Read the audit trail", governance.AUDIT_COLLECTION,
                  {**equals, "since": since, "until": until, "q": q, "errors_only": errors_only or None})
    return page


async def _viewed(event: str, summary: str, collection: str, filters: dict) -> None:
    """The question is the view (its filters, as given, hashed into the view's key); the entry keeps only the filter
    names and their masked, cut-short values, never the search text (business_events.kept_filters)."""
    from core import business_events
    used = {k: v for k, v in filters.items() if v}
    await business_events.viewed(event, summary + (f" ({', '.join(sorted(used))})" if used else ""), collection, None,
                                 view=used, filters=business_events.kept_filters(used))


EXPORT_MAX = 10000
AUDIT_COLUMNS = ["at", "event", "summary", "actor_name", "actor_email", "actor_role", "collection", "entity_id", "dealership_id",
                 "method", "path", "ip", "request_id", "changed_fields", "changes", "details", "error"]
LOG_COLUMNS = ["at", "level", "scope", "message", "where", "request_id", "path", "actor_id"]


async def _export(collection: str, columns: list, equals: dict, *, since, until, text, text_fields, extra, name: str) -> Response:
    """The filtered list as a CSV file: up to EXPORT_MAX rows, newest first. The export is itself on the audit trail
    (the request, and a named event with the filters used)."""
    from core import audit_reports, business_events
    items, before = [], None
    while len(items) < EXPORT_MAX:
        page = await _page(collection, equals, since=since, until=until, text=text, text_fields=text_fields, before=before,
                           limit=500, time_field="at", extra=extra)
        items.extend(page["items"])
        before = page["next_before"]
        if not before:
            break
    await business_events.emit("audit.exported", f"Exported {len(items[:EXPORT_MAX])} {name} rows", collection, None,
                               rows=len(items[:EXPORT_MAX]), filters={k: v for k, v in {**equals, "since": since, "until": until, "q": text}.items() if v})
    return Response(audit_reports.rows_to_csv(columns, items[:EXPORT_MAX]), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="tradeapp-{name}.csv"', "Cache-Control": "no-store"})


@router.get("/admin/audit/export.csv")
async def admin_audit_export(
    collection: Optional[str] = None, entity_id: Optional[str] = None, actor_id: Optional[str] = None,
    event: Optional[str] = None, dealership_id: Optional[str] = None, request_id: Optional[str] = None,
    since: Optional[str] = None, until: Optional[str] = None, q: Optional[str] = None, errors_only: bool = False,
    current: dict = Depends(require_admin),
):
    return await _export(governance.AUDIT_COLLECTION, AUDIT_COLUMNS,
                         {"collection": collection, "entity_id": entity_id, "actor_id": actor_id, "event": event,
                          "dealership_id": dealership_id, "request_id": request_id},
                         since=since, until=until, text=q, text_fields=("summary", "actor_name", "actor_email", "path", "entity_id"),
                         extra=("doc ? 'error'",) if errors_only else (), name="audit")


@router.get("/admin/system-logs/export.csv")
async def admin_system_logs_export(
    level: Optional[str] = None, scope: Optional[str] = None, request_id: Optional[str] = None,
    since: Optional[str] = None, until: Optional[str] = None, q: Optional[str] = None,
    current: dict = Depends(require_admin),
):
    return await _export(governance.SYSTEM_LOG_COLLECTION, LOG_COLUMNS,
                         {"level": level and level.upper(), "scope": scope, "request_id": request_id},
                         since=since, until=until, text=q, text_fields=("message", "scope", "where"), extra=(), name="system-log")


@router.get("/admin/reports")
async def admin_reports(current: dict = Depends(require_admin)):
    from core import audit_reports
    return {"reports": [{"name": k, "title": t, "description": d} for k, (t, d) in audit_reports.REPORTS.items()]}


async def _report(name: str, since: Optional[str], until: Optional[str]) -> dict:
    from core import audit_reports, business_events
    try:
        report = await audit_reports.run(db, name, since, until)
    except KeyError:
        raise HTTPException(404, "No such report")
    except ValueError as e:
        raise HTTPException(400, str(e) or "That date can't be read. Use YYYY-MM-DD.")
    await business_events.emit("audit.report_run", f"Ran the {report['title']} report", "audit_events", None,
                               report=name, since=report["since"], until=report["until"])
    return report


@router.get("/admin/reports/{name}/export.csv")
async def admin_report_export(name: str, since: Optional[str] = None, until: Optional[str] = None,
                              current: dict = Depends(require_admin)):
    from core import audit_reports
    report = await _report(name, since, until)
    return Response(audit_reports.to_csv(report), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="tradeapp-{name}.csv"', "Cache-Control": "no-store"})


@router.get("/admin/reports/{name}")
async def admin_report(name: str, since: Optional[str] = None, until: Optional[str] = None,
                       current: dict = Depends(require_admin)):
    """One report for a period (the last 7 days unless `since` and `until` are given, as YYYY-MM-DD or ISO)."""
    return await _report(name, since, until)


class AcknowledgeBody(BaseModel):
    note: str = Field(..., min_length=3, max_length=1000)


@router.get("/admin/findings")
async def admin_findings(status: Optional[str] = "open", severity: Optional[str] = None, category: Optional[str] = None,
                         rule: Optional[str] = None, q: Optional[str] = None, before: Optional[int] = None,
                         limit: int = Query(100, ge=1, le=500), current: dict = Depends(require_admin)):
    """What the log scans found (#293), newest first. `status`: open (the default), acknowledged, or all."""
    from core import log_scans
    return await _page(log_scans.FINDINGS, {"status": None if status == "all" else status, "severity": severity,
                                            "category": category, "rule": rule},
                       since=None, until=None, text=q, text_fields=("title", "detail", "rule"),
                       before=before, limit=limit, time_field="first_seen")


@router.get("/admin/findings/summary")
async def admin_findings_summary(current: dict = Depends(require_admin), badge: bool = False):
    """Open findings counted by severity and by kind, and when the scan last ran: the cockpit's badge."""
    from core import log_scans
    if badge:
        return {"open": await db[log_scans.FINDINGS].count_documents({"status": "open"})}
    by_severity, by_category = {s: 0 for s in log_scans.SEVERITIES}, {c: 0 for c in log_scans.CATEGORIES}
    async for f in db[log_scans.FINDINGS].find({"status": "open"}, {"_id": 0, "severity": 1, "category": 1}):
        by_severity[f.get("severity")] = by_severity.get(f.get("severity"), 0) + 1
        by_category[f.get("category")] = by_category.get(f.get("category"), 0) + 1
    return {"open": sum(by_severity.values()), "by_severity": by_severity, "by_category": by_category,
            "categories": log_scans.CATEGORIES, "scan": dict(log_scans.COUNTS), "scan_every_seconds": log_scans.SCAN_EVERY_S,
            # the last pass by any server: which rules failed, are behind or were capped, and e-mails still owed
            "coverage": (await db[log_scans.STATE].find_one({"id": "state"}, {"_id": 0, "coverage": 1}) or {}).get("coverage")}


@router.post("/admin/findings/{finding_id}/acknowledge")
async def admin_acknowledge_finding(finding_id: str, body: AcknowledgeBody, current: dict = Depends(require_admin)):
    """A finding stays open until an admin acknowledges it with a note saying what was checked or done."""
    from core import log_scans
    try:
        fresh = await log_scans.acknowledge(db, finding_id, body.note, current)
    except ValueError as e:  # spaces are not a note
        raise HTTPException(422, str(e))
    if not fresh:
        raise HTTPException(404, "No open finding with that id (already acknowledged?)")
    return {"finding": fresh}


@router.post("/admin/findings/scan")
async def admin_scan_now(current: dict = Depends(require_admin)):
    """Run the log scans now instead of waiting for the next pass."""
    from core import log_scans
    return await log_scans.scan(db)


@router.get("/admin/audit/events")
async def admin_audit_events(current: dict = Depends(require_admin)):
    """The named business events (#282), grouped, for the audit screen's filter."""
    from core.business_events import EVENTS, RETIRED
    groups: dict[str, list] = {}
    for name, (group, meaning) in EVENTS.items():
        groups.setdefault(group, []).append({"event": name, "meaning": meaning})
    for name, (group, meaning) in RETIRED.items():  # after the live ones in each group (#638)
        groups.setdefault(group, []).append({"event": name, "meaning": meaning, "retired": True})
    return {"groups": [{"group": g, "events": items} for g, items in groups.items()]}


@router.get("/admin/audit/integrity")
async def admin_audit_integrity(current: dict = Depends(require_admin)):
    """Is the trail append-only at the database (read from the triggers actually there), is sealing running, are
    seals signed with a key, and what did the last verification find (#284)."""
    from core import audit_integrity
    return audit_integrity.state()


@router.post("/admin/audit/verify")
async def admin_audit_verify(limit: Optional[int] = Query(None, ge=1, le=5000000),
                             anchor: Optional[str] = Query(None, max_length=120, pattern=r"^\d+:[0-9a-f]{64}$"),
                             current: dict = Depends(require_admin)):
    """Verify the trail against its seals now. Every seal is checked unless `limit` asks for only the newest (the
    result is then "incomplete"). `anchor` is a value saved earlier from a verification (`head.anchor`, also in the
    daily log line): the check fails if the chain no longer contains it."""
    from core import audit_integrity
    return await audit_integrity.verify(db, limit, anchor=anchor)


@router.get("/admin/governance/health")
async def admin_governance_health(current: dict = Depends(require_admin)):
    """What has gone wrong with the trail and the logs themselves on this server since it started: audit events
    whose write failed (waiting, written late, lost), degraded entries, log records dropped before start-up, and
    requests refused before the audit layer (#280, #286). Zeros are the healthy answer."""
    return {"scope": "this server process, since start", **governance.health()}


@router.get("/admin/audit/{collection}/{entity_id}")
async def admin_record_history(collection: str, entity_id: str, before: Optional[int] = None,
                               limit: int = Query(200, ge=1, le=500), current: dict = Depends(require_admin)):
    page = await _page(governance.AUDIT_COLLECTION, {"collection": collection, "entity_id": entity_id},
                       since=None, until=None, text=None, text_fields=(), before=before, limit=limit, time_field="at")
    await _viewed("viewed.audit_trail", "Read a record's audit history", governance.AUDIT_COLLECTION,
                  {"collection": collection, "entity_id": entity_id})
    return page


@router.get("/admin/system-logs")
async def admin_system_logs(
    level: Optional[str] = None, scope: Optional[str] = None, request_id: Optional[str] = None,
    since: Optional[str] = None, until: Optional[str] = None, q: Optional[str] = None,
    before: Optional[int] = None, limit: int = Query(100, ge=1, le=500),
    current: dict = Depends(require_admin),
):
    equals = {"level": level and level.upper(), "scope": scope, "request_id": request_id}
    page = await _page(governance.SYSTEM_LOG_COLLECTION, equals,
                       since=since, until=until, text=q, text_fields=("message", "scope", "where"),
                       before=before, limit=limit, time_field="at")
    await _viewed("viewed.system_log", "Read the system log", governance.SYSTEM_LOG_COLLECTION,
                  {**equals, "since": since, "until": until, "q": q})
    return page


@router.get("/admin/trash")
async def admin_trash(collection: Optional[str] = None, dealership_id: Optional[str] = None, q: Optional[str] = None,
                      before: Optional[int] = None, limit: int = Query(100, ge=1, le=500),
                      current: dict = Depends(require_admin)):
    page = await _page(trash.TRASH, {"collection": collection, "dealership_id": dealership_id},
                       since=None, until=None, text=q, text_fields=("label", "reason", "entity_id"),
                       before=before, limit=limit, time_field="deleted_at", drop=("bundle",))
    page["retention_days"] = trash.TRASH_RETENTION_DAYS
    return page


@router.get("/admin/trash/{trash_id}")
async def admin_trash_entry(trash_id: str, current: dict = Depends(require_admin)):
    entry = await db[trash.TRASH].find_one({"id": trash_id}, {"_id": 0})
    if not entry:
        raise HTTPException(404, "Not in the trash (already restored or permanently deleted)")
    # Never the fields the audit trail omits (a stored PDF's bytes, governance.AUDIT_OMIT_FIELDS): metadata only.
    preview = [{"collection": p["collection"], "documents": governance.sanitize([
        {k: v for k, v in d.items() if k != "_id" and k not in governance.AUDIT_OMIT_FIELDS.get(p["collection"], ())}
        for d in p["documents"][:20]])} for p in entry.pop("bundle")]
    return {**entry, "preview": preview}


@router.post("/admin/trash/{trash_id}/restore")
async def admin_trash_restore(trash_id: str, current: dict = Depends(require_admin)):
    try:
        restored = await trash.restore(db, trash_id)
    except trash.RestoreConflict as e:
        raise HTTPException(409, str(e))
    if not restored:
        raise HTTPException(404, "Not in the trash (already restored or permanently deleted)")
    return {"restored": restored}


class PurgeBody(BaseModel):
    reason: str = Field(..., min_length=5, max_length=500)


@router.post("/admin/trash/{trash_id}/purge")
async def admin_trash_purge(trash_id: str, body: PurgeBody, request: Request, current: dict = Depends(require_admin)):
    """Delete for good. Needs a fresh second factor (#1459): nothing can bring the record back."""
    if (ask := step_up(request)) is not None:
        return ask
    purged = await trash.purge(db, trash_id, body.reason.strip())
    if not purged:
        raise HTTPException(404, "Not in the trash (already restored or permanently deleted)")
    return {"purged": purged}

