"""A car's paid reports, when the dealer edits the car and it is loaded again as a new version (#1117, #1499).

The reports belong to the car (its VIN), not to one version of its record. While the VIN is unchanged they move to the
new version in the transaction that saves it (`carry`): the stored reports, their orders, the Trust Report's picked
sections and a tyres and recall analysis still to be made. An ownership report still on its way moves with its order,
so its callback, matched by the order's own reference, finds the new version. With another VIN they stay on the old
version, which they are about, and the dealer is told which.

Nothing is ever in two places, so nothing is paid for or charged twice:
- an edit waits while a report is being fetched (`refuse_while_fetching`): its answer would be stored on the version
  that was replaced;
- a version that was replaced, or is being replaced, orders nothing (`refuse_replaced`). It is read under the row's
  lock after the order's own claim is written, and the edit looks for claims after it has marked the row, so one of
  the two always sees the other;
- `report_car_id`, the version the reports were first ordered on, stays the key of what is charged once per car
  (`charge_id`)."""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

import docstore
from core import trust_sections
from core.db import db
from core.report_catalog import call_cutoff
from core.vin import typed_vin, vin_unknown

# The stored reports. Not the market estimate or the advert text: both are made for one version's own details.
FIELDS = ("reports", "outvin_spec", "bimmer_spec", "mb_spec", "landrover_osh", "porsche_vin_decode", "ferrari_vin_decode",
          "tyre_estimate", "tyre_estimate_at", "vehicle_insights", "vehicle_insights_at")
TABLES = ("report_orders", "report_ai_jobs", "ai_result_claims")  # what this touches beside the car: opened first
CLAIMS = ("trust_report_order", "kredo_vin_history", "tyre_estimate", "vehicle_insights")  # submission_ai._one_at_a_time
BEING_FETCHED = "A report for this vehicle is being fetched just now. Please save again in a few minutes."
REPLACED = "This vehicle was edited and saved as a new version. Open the new version to order its reports."


def charge_id(sub: dict) -> str:
    """The car's id in the charges made once per car, the same for every version that carries its reports."""
    return sub.get("report_car_id") or sub["id"]


def same_car(old: dict, new: dict) -> bool:
    """The new version is the car the reports are about: the same VIN, or none was known yet."""
    return vin_unknown(old.get("vin")) or typed_vin(old.get("vin")) == typed_vin(new.get("vin"))


async def refuse_replaced(sub_id: str) -> None:
    """409 when the car was replaced by a new version, or is being saved as one. Read under the row's lock: call it
    after the order's claim is written and before the supplier is asked."""
    async with docstore.transaction(db):
        rows = await db.submissions.find_locked({"id": sub_id}, {"_id": 0, "retracted": 1})
    if rows and rows[0].get("retracted") is True:
        raise HTTPException(409, REPLACED)


async def refuse_while_fetching(sub_id: str) -> None:
    """423 while a supplier's answer is about to be stored on this version. Inside the transaction that marks the car
    as being replaced, after the mark. A call that was cut off counts for a few minutes only. Not a 409: on that the
    app drops its TransUnion quote (it was refused) and would pay for another."""
    now = datetime.now(timezone.utc)
    car = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **{
        f"reports.kredo_cartrust.{k}": 1 for k in ("status", "ordered_at", "dispatched_at", "reconcile.at",
                                                   "auto_reorder.state", "auto_reorder.dispatch_at")}}) or {}
    kct = (car.get("reports") or {}).get("kredo_cartrust") or {}
    auto, recent = kct.get("auto_reorder") or {}, (now - timedelta(minutes=5)).isoformat()
    busy = (kct.get("status") == "ordering" and not kct.get("reconcile")
            and (kct.get("dispatched_at") or kct.get("ordered_at") or "") > recent)
    busy = busy or (auto.get("state") == "dispatching" and (auto.get("dispatch_at") or "") > recent)
    busy = busy or await db.ai_result_claims.find_one(
        {"id": {"$in": [f"{sub_id}:{k}" for k in CLAIMS]}, "until": {"$gt": time.time()}}, {"_id": 0, "id": 1})
    busy = busy or await db.report_orders.find_one(
        {"submission_id": sub_id, "status": "processing", "ordered_at": {"$gt": call_cutoff()}},
        {"_id": 0, "id": 1})
    busy = busy or await db.report_ai_jobs.find_one(
        {"id": trust_sections.TYRES_JOB.format(sub_id), "status": "pending", "lease_until": {"$gt": now.isoformat()}},
        {"_id": 0, "id": 1})
    if busy:
        raise HTTPException(423, BEING_FETCHED)


def _names(old: dict, orders: list) -> list[str]:
    have = trust_sections.bought(old, orders)
    return [trust_sections.LABELS[code] for code in trust_sections.SECTIONS if code in have]


async def left_behind(old_id: str) -> list[str]:
    """The reports that stayed with this version when it was edited to another VIN, for the dealer: what `carry` named,
    once more for an edit whose answer was lost."""
    old = await db.submissions.find_one({"id": old_id}, trust_sections.PROJECTION) or {}
    return _names(old, await db.report_orders.find({"submission_id": old_id}, {"_id": 0, "type": 1, "status": 1}).to_list(50))


async def carry(old_id: str, doc: dict) -> list[str]:
    """Inside the transaction that saves `doc`, the car's new version, before it is inserted: the reports move to it.
    With another VIN nothing moves, and the reports the car had are named, for the dealer."""
    old = (await db.submissions.find_locked({"id": old_id}, {
        **trust_sections.PROJECTION, **dict.fromkeys((*FIELDS, "report_car_id"), 1)}))[0]
    orders = await db.report_orders.find({"submission_id": old_id}, {"_id": 0, "type": 1, "status": 1}).to_list(50)
    if not same_car(old, doc):
        return _names(old, orders)
    doc["report_car_id"] = charge_id(old)
    moved = {k: old[k] for k in FIELDS if old.get(k) is not None}
    # A car from before #1479 stores no sections: what it keeps for that reason is stored now, as with a first pick.
    sections = sorted(set(old.get(trust_sections.FIELD) or ()) | trust_sections.legacy(old))
    doc.update(moved, **{trust_sections.FIELD: sections})
    if orders:
        await db.report_orders.update_many({"submission_id": old_id}, {"$set": {"submission_id": doc["id"]}})
    if moved or sections:
        await db.submissions.update_one({"id": old_id}, {"$set": {trust_sections.FIELD: []},
                                                         **({"$unset": dict.fromkeys(moved, "")} if moved else {})})
    job = await db.report_ai_jobs.find_one({"id": trust_sections.TYRES_JOB.format(old_id), "status": "pending"}, {"_id": 0})
    if job:  # its id names the car: a row of its own for the new version
        await db.report_ai_jobs.delete_one({"id": job["id"]})
        key = trust_sections.TYRES_JOB.format(doc["id"])
        await db.report_ai_jobs.insert_one({**job, "_id": key, "id": key, "submission_id": doc["id"],
                                            "lease_token": None, "lease_until": None})
    return []
