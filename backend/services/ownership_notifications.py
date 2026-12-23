"""Dealer alerts for the first arrival of ownership history (#1449)."""
from urllib.parse import quote

from core import notify_outbox
from core.trust_sections import ownership_withheld
from notifications.recipients import reaches

TABLES = ("cover_offers", "users", "dealerships", "dealer_groups", "notify_outbox", "alerts")


async def _queue(key, user, dealership, path, *, cover_id=None, finance=False):
    # Only the signed-in detail may disclose a car, its owners or a report. Give cover
    # has its own view, so never send it the ordering dealer's link or promises of access.
    await notify_outbox.enqueue(f"{key}:{user}", "push", [user], {
        "title": ("Vehicle history updated" if cover_id else
                  "Finance history ready" if finance else "Ownership history ready"),
        "message": ("Open Give cover to review the vehicle." if cover_id else
                    # Bought alone, it is only in the Trust Report: the car's page has no ownership report to open.
                    "Open the vehicle to view it in the Trust Report." if finance else
                    "Open Reports to view your report." if path == "/vin-reports" else
                    "Open the vehicle to view your report."),
        "action_url": path, "kind": "update", "dealership_id": dealership, "pref": "ownership_ready",
        **({"ownership_cover_submission": cover_id} if cover_id else {}),
    })


async def received(db, *, sub_id=None, vin_order_id=None):
    """Called with the first populated stamp, inside its transaction. Re-read only
    routing fields. The original order time survives a replacement request and a
    late arrival from the first request, unlike either request's external id."""
    if vin_order_id:
        order = await db.vin_report_orders.find_one(
            {"id": vin_order_id, "report_type": "kredo_cartrust", "status": "completed",
             "result_data.ownership_status": "populated"},
            {"_id": 0, "dealership_id": 1, "user_id": 1, "ordered_at": 1})
        if order and await reaches(order.get("user_id"), order.get("dealership_id")):
            await _queue(f"report-ready:vin:{vin_order_id}:{order.get('ordered_at')}", order["user_id"],
                         order["dealership_id"], "/vin-reports")
        return

    sub = await db.submissions.find_one(
        {"id": sub_id, "retracted": {"$ne": True}, "deleted_at": None,
         "reports.kredo_cartrust.status": "completed", "reports.kredo_cartrust.ownership_status": "populated"},
        {"_id": 0, "dealership_id": 1, "reports.kredo_cartrust.ordered_by_id": 1,
         "reports.kredo_cartrust.ordered_at": 1, "reports.kredo_cartrust.sections": 1})
    if not sub or not sub.get("dealership_id"):
        return
    report = sub["reports"]["kredo_cartrust"]
    key = f"report-ready:car:{sub_id}:{report.get('ordered_at')}"
    path_id = quote(sub_id, safe="")
    if await reaches(report.get("ordered_by_id"), sub["dealership_id"]):
        await _queue(key, report["ordered_by_id"], sub["dealership_id"], "/vehicle/" + path_id,
                     finance=ownership_withheld(report))

    from routes.submission_edits import OPEN_COVER
    covers = await db.cover_offers.find(
        {"submission_id": sub_id, "status": {"$in": OPEN_COVER}},
        {"_id": 0, "agent_user_id": 1, "agent_dealership_id": 1}).to_list(None)
    for user, dealer in {(c.get("agent_user_id"), c.get("agent_dealership_id")) for c in covers}:
        if await reaches(user, dealer, covering_for=sub["dealership_id"]):
            await _queue(key, user, dealer, "/cover/" + path_id, cover_id=sub_id)


async def still_covering(db, sub_id, user_id, dealership_id):
    """An outbox retry may run after the dealer withdrew or lost Give cover."""
    from routes.submission_edits import OPEN_COVER
    sub = await db.submissions.find_one({"id": sub_id, "retracted": {"$ne": True}, "deleted_at": None},
                                        {"_id": 0, "dealership_id": 1})
    if not sub or not sub.get("dealership_id") or not await reaches(user_id, dealership_id,
                                                                  covering_for=sub["dealership_id"]):
        return False
    return bool(await db.cover_offers.find_one(
        {"submission_id": sub_id, "agent_user_id": user_id, "agent_dealership_id": dealership_id,
         "status": {"$in": OPEN_COVER}}, {"_id": 0, "id": 1}))


async def mark_received(db, *, sub_id=None, vin_order_id=None):
    """Stamp and enqueue once, in the transaction that stored confirmed owners."""
    from core.util import now_utc
    coll = db.submissions if sub_id else db.vin_report_orders
    prefix = "reports.kredo_cartrust." if sub_id else "result_data."
    changed = await coll.update_one(
        {"id": sub_id or vin_order_id, prefix + "ownership_status": "populated",
         prefix + "ownership_received_at": {"$exists": False}},
        {"$set": {prefix + "ownership_received_at": now_utc()}})
    if not changed.matched_count:
        return
    if sub_id:
        # An in-flight paid request still needs its reference reconciled.
        await coll.update_one({"id": sub_id, prefix + "hold.open": True,
                               prefix + "auto_reorder.state": {"$ne": "dispatching"}},
                              {"$set": {prefix + "hold.open": False}})
    await received(db, sub_id=sub_id, vin_order_id=vin_order_id)
