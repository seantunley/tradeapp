"""Ownership service availability and queue health. Admins see counts only."""
import json
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

import docstore
import governance
from core import ops_operator
from core.auth import require_admin
from core.db import db
from core.util import SAST, now_utc, parse_iso
from routes import cartrust_reorder
from services.ownership_calendar import CALENDAR_ID, Calendar, read_calendar

router = APIRouter()


class CalendarChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    calendar: Calendar
    revision: int = Field(strict=True, ge=0)
    reason: str = Field(min_length=5, max_length=300)

    @model_validator(mode="after")
    def complete(self):
        if self.calendar.model_fields_set != set(Calendar.model_fields):
            raise ValueError("Supply all service windows and closed dates")
        if len(set(self.calendar.closed_dates)) != len(self.calendar.closed_dates):
            raise ValueError("Closed dates must be unique")
        if len(self.reason.strip()) < 5:
            raise ValueError("A reason of at least 5 characters is required")
        return self


async def _metrics(calendar: Calendar, now: datetime) -> dict:
    midnight = now.astimezone(SAST).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    today = " || ".join(f'@.{stamp} >= "{midnight.isoformat()}" && @.{stamp} <= "{now.isoformat()}"'
                        for stamp in ("ownership_received_at", "auto_reorder.ordered_at"))
    # One JSON path, so the car's index finds the waiting and the completed reports, and Postgres unpacks each of those
    # cars once (#1444): every other car stays unread. Only a completed report is ever given either of today's stamps.
    asked = ('$.reports.kredo_cartrust ? (@.hold.open == true || @.status == "ordering" || @.status == "pending" || '
             f'(@.status == "completed" && ({today})))')
    cars = db.submissions
    async with docstore._acquire(await cars._conn_pool()) as conn:
        rows = await conn.fetch(f"""
            SELECT (SELECT jsonb_object_agg(key, value) FROM jsonb_each(doc #> '{{reports,kredo_cartrust}}')
                     WHERE key = ANY($2::text[]))::text AS report
              FROM {cars._tbl} WHERE doc @? $1::jsonpath""", asked,
            ["status", "ordered_at", "ownership_received_at", "ownership_status", "hold", "auto_reorder"])
    opened = calendar.is_open(now)
    scheduled = processing = overdue = reorders = settled = successes = deliveries = 0
    elapsed = 0.0
    for row in rows:
        report = json.loads(row["report"])
        hold = report.get("hold") or {}
        received = parse_iso(report.get("ownership_received_at"))
        ordered = parse_iso(report.get("ordered_at"))
        populated = report.get("ownership_status") == "populated"
        if received and ordered and midnight <= received <= now and ordered <= received:
            elapsed += (received - ordered).total_seconds()
            deliveries += 1
        retry = parse_iso((report.get("auto_reorder") or {}).get("ordered_at"))
        if retry and midnight <= retry <= now:
            reorders += 1
            if populated or not hold.get("open"):
                settled += 1
                successes += int(populated)
        if populated or not (hold.get("open") or report.get("status") in ("ordering", "pending")):
            continue
        resumes = parse_iso(hold.get("resumes_at"))
        due = parse_iso(hold.get("due_at"))
        if not opened or (resumes and resumes > now):
            scheduled += 1
        else:
            processing += 1
            if due and due <= now:
                overdue += 1
    return {"is_open": opened, "next_open": calendar.next_open(now), "as_of": now,
            "scheduled": scheduled, "processing": processing, "overdue": overdue, "reorders_today": reorders,
            "average_minutes": round(elapsed / deliveries / 60, 1) if deliveries else None,
            "success_percent": round(100 * successes / settled, 1) if settled else None}


@router.get("/ownership")
async def get_ownership(response: Response, current: dict = Depends(require_admin),
                        authorization: Optional[str] = Header(None)):
    response.headers["Cache-Control"] = "private, no-store"
    needs = ("operator" if not current.get("security_operator")
             else "mfa" if not ops_operator.strong(ops_operator.claims_of(authorization)) else None)
    calendar, revision = await read_calendar(db)
    return {"calendar": calendar, "revision": revision, "can_change": needs is None, "change_needs": needs,
            **await _metrics(calendar, datetime.now(timezone.utc))}


@router.patch("/ownership")
async def change_ownership(body: CalendarChange, current: dict = Depends(ops_operator.operator)):
    async with docstore.transaction(db):
        await docstore.lock("operations.ownership")
        await ops_operator.confirm(db, current)
        before, revision = await read_calendar(db)
        if revision != body.revision:
            raise HTTPException(409, "Service hours changed since you loaded them. Refresh and try again.")
        revision += 1
        after = body.calendar.model_dump(mode="json")
        await db.operations_settings.update_one(
            {"id": CALENDAR_ID}, {"$set": {"id": CALENDAR_ID, "calendar": after, "revision": revision,
                                           "updated_at": now_utc(), "updated_by": current.get("email")}}, upsert=True)
        await governance.record("operations.ownership", f"Ownership service hours changed: {body.reason.strip()}",
                                entity_type="operations_settings", entity_id=CALENDAR_ID,
                                details={"revision": revision, "before": before.model_dump(mode="json"), "after": after})
    cartrust_reorder.nudge()
    return {"calendar": after, "revision": revision}
