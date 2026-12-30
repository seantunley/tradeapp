"""Ownership service availability and queue health (counts only), and the orders and reports a person must sort out:
an order whose outcome the supplier never confirmed, and a report that matched no order (#1499)."""
import json
import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

import docstore
import governance
from core import ops_operator
from core.auth import require_admin
from core.db import db
from core.util import SAST, now_utc, parse_iso
from core.vin import typed_vin
from routes import cartrust, cartrust_reorder
from services.cartrust_ownership import CALL_OVER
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


def _needs(current: dict, authorization: Optional[str]) -> Optional[str]:
    """What this admin still needs before they may change anything here, or None."""
    return ("operator" if not current.get("security_operator")
            else "mfa" if not ops_operator.strong(ops_operator.claims_of(authorization)) else None)


@router.get("/ownership")
async def get_ownership(response: Response, current: dict = Depends(require_admin),
                        authorization: Optional[str] = Header(None)):
    response.headers["Cache-Control"] = "private, no-store"
    needs = _needs(current, authorization)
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


# ---- Orders and reports a person must sort out (#1499) ----
#
# An order that was sent and never answered may have been accepted, so the system never sends it again on its own. A
# person asks the supplier for its reference and releases it here when there is no such order: the dealer may then order
# again. A report that matched no order is kept with its PDF and is attached here to the order it belongs to, only one
# for the same VIN, by the same writes as that order's own callback (cartrust.attach_kept), or dismissed.

P = cartrust_reorder.P
LIST_MAX = 50
DISMISSED_MAX = 20
_DISMISSED = {"resolved": True, "resolution.what": "dismissed"}
_GONE = "This has already been dealt with. Refresh the list."


class Settle(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reason: str = Field(min_length=5, max_length=400)


class OrderChoice(Settle):
    kind: Literal["car", "vin"]  # an order on a car, or one from the VIN reports page
    order_id: str = Field(min_length=1, max_length=80)


def _unconfirmed(now: datetime) -> dict:
    return {"$or": [{P + "status": "ordering", P + "dispatched_at": {"$exists": True},
                     P + "ordered_at": {"$lt": (now - CALL_OVER).isoformat()}},
                    {P + "status": "pending", P + "reconcile": {"$exists": True}}]}


_VIN_UNCONFIRMED = {"report_type": "kredo_cartrust", "status": "pending", "reconcile": {"$exists": True}}
_CAR_FIELDS = {"_id": 0, "id": 1, "reference": 1, "vin": 1, "dealership_id": 1, **{P + k: 1 for k in (
    "status", "ordered_at", "vin", "ack.client_guid", "ownership_status")}}
_VIN_FIELDS = {"_id": 0, **dict.fromkeys(("id", "vin", "dealership_id", "status", "ordered_at", "kredo_client_guid",
                                          "result_data.ownership_status"), 1)}


def _car_row(row: dict) -> dict:
    report = cartrust_reorder._report(row)
    return {"kind": "car", "id": row["id"], "reference": row.get("reference"), "vin": report.get("vin") or row.get("vin"),
            "dealership_id": row.get("dealership_id"), "status": report.get("status"), "ordered_at": report.get("ordered_at"),
            "client_guid": (report.get("ack") or {}).get("client_guid"), "owners": report.get("ownership_status")}


def _vin_row(row: dict) -> dict:
    return {"kind": "vin", "id": row["id"], "reference": None, "vin": row.get("vin"), "dealership_id": row.get("dealership_id"),
            "status": row.get("status"), "ordered_at": row.get("ordered_at"), "client_guid": row.get("kredo_client_guid"),
            "owners": (row.get("result_data") or {}).get("ownership_status")}


def _takes_report(order: dict) -> bool:
    """An order still without its report, or delivered without the owners: a kept report may be put on it."""
    return order["status"] in ("ordering", "pending", "failed") or (
        order["status"] == "completed" and order["owners"] not in ("populated", "no_record"))


async def _orders_for(vins: list) -> list:
    if not vins:
        return []
    cars = await db.submissions.find({P + "vin": {"$in": vins}}, _CAR_FIELDS).to_list(LIST_MAX * 4)
    # An order from before #1499 that was never answered holds no VIN of its own: found by the car's.
    cars += await db.submissions.find({"vin": {"$in": vins}, P + "status": "ordering", P + "vin": {"$exists": False}},
                                      _CAR_FIELDS).to_list(LIST_MAX)
    orders = await db.vin_report_orders.find({"vin": {"$in": vins}, "report_type": "kredo_cartrust"},
                                             _VIN_FIELDS).to_list(LIST_MAX * 4)
    return [o for o in (*map(_car_row, cars), *map(_vin_row, orders)) if _takes_report(o)]


@router.get("/ownership/unresolved")
async def unresolved(response: Response, current: dict = Depends(require_admin),
                     authorization: Optional[str] = Header(None)):
    """The unconfirmed orders and the unmatched reports, each report with the orders for its VIN it may be put on, and
    the newest dismissed reports, which can be put back (#1614). Metadata only: never a report's content. Read when the
    screen opens, after an action and on Refresh."""
    response.headers["Cache-Control"] = "private, no-store"
    now = datetime.now(timezone.utc)
    cars = await db.submissions.find(_unconfirmed(now), _CAR_FIELDS).to_list(LIST_MAX)
    vins = await db.vin_report_orders.find(_VIN_UNCONFIRMED, _VIN_FIELDS).to_list(LIST_MAX)
    reports = await db.cartrust_unmatched_callbacks.find({"resolved": False}, {"_id": 0, **dict.fromkeys((
        "id", "received_at", "reason", "vin", "client_guid", "status", "has_report", "fetch_error"), 1)}) \
        .sort("received_at", -1).to_list(LIST_MAX)
    dismissed = await db.cartrust_unmatched_callbacks.find(_DISMISSED, {"_id": 0, **dict.fromkeys((
        "id", "received_at", "resolved_at", "reason", "vin", "client_guid"), 1)}) \
        .sort("resolved_at", -1).to_list(DISMISSED_MAX)
    choices = await _orders_for(sorted({r["vin"] for r in reports if r.get("has_report") and r.get("vin")}))
    orders = sorted([*map(_car_row, cars), *map(_vin_row, vins)], key=lambda o: o["ordered_at"] or "", reverse=True)
    names = {d["id"]: d.get("name") for d in await db.dealerships.find(
        {"id": {"$in": sorted({o["dealership_id"] for o in (*orders, *choices) if o["dealership_id"]})}},
        {"_id": 0, "id": 1, "name": 1}).to_list(None)}

    def shown(order: dict) -> dict:
        return {**{k: v for k, v in order.items() if k not in ("dealership_id", "owners")},
                "dealership": names.get(order["dealership_id"])}
    needs = _needs(current, authorization)
    return {"orders": [shown(o) for o in orders],
            "reports": [{**r, "has_report": bool(r.get("has_report")),
                         "orders": [shown(o) for o in choices if r.get("has_report") and typed_vin(o["vin"]) == r.get("vin")]}
                        for r in reports],
            "dismissed": dismissed,
            "can_change": needs is None, "change_needs": needs}


@router.post("/ownership/orders/release")
async def release_order(body: OrderChoice, current: dict = Depends(ops_operator.operator)):
    """The supplier has no such order: it failed, so the dealer may order again. Only an unconfirmed one. It keeps its
    reference, so a report that arrives for it after all still finds it (unless it was ordered again)."""
    now, at = datetime.now(timezone.utc), now_utc()
    async with docstore.transaction(db):
        await ops_operator.confirm(db, current)
        if body.kind == "car":
            done = await db.submissions.update_one({"id": body.order_id, **_unconfirmed(now)}, {
                "$set": {P + "status": "failed", P + "failed_at": at, P + "error": cartrust.OWNERSHIP_FAILED,
                         P + "released": {"at": at, "by": current["id"]}},
                "$unset": {P + "reconcile": "", P + "dispatched_at": ""}})
        else:
            done = await db.vin_report_orders.update_one({"id": body.order_id, **_VIN_UNCONFIRMED}, {
                "$set": {"status": "failed", "failure": "unavailable", "error": "Released: the supplier has no such order.",
                         "completed_at": at, "released": {"at": at, "by": current["id"]}},
                "$unset": {"reconcile": ""}})
        if not done.matched_count:
            raise HTTPException(409, _GONE)
        await _audit("released an unconfirmed ownership order", body, body.order_id, {"kind": body.kind})
    return {"ok": True}


async def _audit(what: str, body: Settle, entity_id: str, details: dict) -> None:
    await governance.record("operations.ownership", f"Ownership History: {what}: {body.reason}",
                            entity_type="ownership_order", entity_id=entity_id, details=details)


async def _settle(report_id: str, body: Settle, current: dict, what: str, details: dict) -> None:
    """Inside the caller's transaction: the person checked again, the kept report settled once and the audit entry."""
    await ops_operator.confirm(db, current)
    done = await db.cartrust_unmatched_callbacks.update_one({"id": report_id, "resolved": False}, {"$set": {
        "resolved": True, "resolved_at": now_utc(), "resolved_by": current["id"], "resolution": details}})
    if not done.matched_count:
        raise HTTPException(409, _GONE)
    await _audit(what, body, report_id, details)


@router.post("/ownership/reports/{report_id}/attach")
async def attach_report(report_id: str, body: OrderChoice, current: dict = Depends(ops_operator.operator)):
    """Put a kept report on the order it belongs to: only an order for the report's own VIN that still lacks its
    report. The order completes and is charged as by its own callback, once."""
    row = await db.cartrust_unmatched_callbacks.find_one({"id": report_id, "resolved": False}, {"_id": 0})
    if not row:
        raise HTTPException(409, _GONE)
    coll, fields, shape = ((db.submissions, _CAR_FIELDS, _car_row) if body.kind == "car"
                           else (db.vin_report_orders, {**_VIN_FIELDS, "report_type": 1}, _vin_row))
    found = await coll.find_one({"id": body.order_id}, fields)
    order = shape(found) if found and found.get("report_type", "kredo_cartrust") == "kredo_cartrust" else None
    vin = typed_vin(row.get("vin"))
    if not order or not vin or typed_vin(order["vin"]) != vin or typed_vin(found.get("vin")) != vin:
        raise HTTPException(409, "This report is for a different VIN, so it can't be put on that order.")
    if not _takes_report(order):
        raise HTTPException(409, "That order already has its report.")
    guid = order["client_guid"]
    if not guid:  # sent before #1499, so its reference was lost: it gets one, only while it still has none
        guid = str(uuid.uuid4())
        at, named = ((P + "ordered_at", {P + "ack": {"client_guid": guid}, P + "vin": vin}) if body.kind == "car"
                     else ("ordered_at", {"kredo_client_guid": guid}))
        none = P + "ack.client_guid" if body.kind == "car" else "kredo_client_guid"
        given = await coll.update_one({"id": body.order_id, at: order["ordered_at"], none: None}, {"$set": named})
        if not given.matched_count:
            raise HTTPException(409, _GONE)

    async def settle() -> None:
        await _settle(report_id, body, current, "put a kept report on its order",
                      {"what": "attached", "kind": body.kind, "order_id": body.order_id})
    await cartrust.attach_kept(row, guid, settle)
    return {"ok": True}


@router.post("/ownership/reports/{report_id}/dismiss")
async def dismiss_report(report_id: str, body: Settle, current: dict = Depends(ops_operator.operator)):
    """A kept report that belongs to no order here: taken off the list. Its record stays."""
    async with docstore.transaction(db):
        await _settle(report_id, body, current, "dismissed a report that matches no order", {"what": "dismissed"})
    return {"ok": True}


@router.post("/ownership/reports/{report_id}/put-back")
async def put_back_report(report_id: str, body: Settle, current: dict = Depends(ops_operator.operator)):
    """A report dismissed by mistake (#1614): on the list again, to attach or dismiss. Never one that was attached."""
    async with docstore.transaction(db):
        await ops_operator.confirm(db, current)
        done = await db.cartrust_unmatched_callbacks.update_one({"id": report_id, **_DISMISSED}, {
            "$set": {"resolved": False}, "$unset": {"resolved_at": "", "resolved_by": "", "resolution": ""}})
        if not done.matched_count:
            raise HTTPException(409, _GONE)
        await _audit("put a dismissed report back on the list", body, report_id, {"what": "put back"})
    return {"ok": True}
