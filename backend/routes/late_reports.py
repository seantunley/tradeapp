"""CarTrust reports delivered after their order was released (#37 RR-23).

An order with no callback after IN_FLIGHT_CARTRUST_DAYS is released uncharged, so its reservation stops counting
against the wallet and the dealer may spend that money. If the report then arrives, charging it unconditionally
could debit money already spent. Instead it is re-authorised like a new purchase, under the wallet lock: charged if
a purchase would be allowed now, otherwise held (not charged, not shown as delivered) until an admin either charges
it, accepting the overdraft, or waives the fee. Both decisions are recorded on the order and audited."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import docstore
from core.auth import require_admin
from core.tenancy import recheck_admin
from core.db import db
from core.util import now_utc

router = APIRouter()

LATE_HELD = "late_held"
HELD_NOTE = "Delivered after the order had expired. On hold for TradeAPP accounts; not charged."


def reservation_counted(order: dict) -> bool:
    """Whether the order is still counted against the wallet (billing._in_flight_cents): in flight and within
    its time limit. Read from the locked row at the moment of completion, never from an earlier status (RR-29)."""
    from routes import billing
    _, cartrust_cut = billing._in_flight_cutoffs()
    return order.get("status") in ("pending", "processing") and str(order.get("ordered_at") or "") >= cartrust_cut


async def may_charge_late(dealership_id: str | None) -> bool:
    """Inside the caller's transaction: take the dealership's wallet lock (held until that transaction commits) and
    check the balance exactly as a new purchase would."""
    from routes import billing
    if not dealership_id:
        return False
    await docstore.lock("wallet-spend:" + dealership_id)
    try:
        await billing.assert_dealership_active(dealership_id, "a late report")
    except HTTPException:
        return False
    return True


def for_dealer(row: dict, current: dict) -> dict:
    """A held report's content stays hidden from the dealer until an admin releases it (charged or waived)."""
    if row.get("status") == LATE_HELD and current.get("role") != "admin":
        return {k: v for k, v in row.items() if k != "result_data"}
    return row


def billing_row(order: dict, cost_zar: int, now: str, note: str) -> dict:
    """The report_orders row that carries the charge (idempotent on vin_report_order_id)."""
    return {
        "id": order["id"], "vin_report_order_id": order["id"], "submission_id": None,
        "dealer_id": order.get("user_id"), "dealership_id": order.get("dealership_id"),
        "vin": order.get("vin"), "make": order.get("make"), "type": "vin_reports.kredo_cartrust",
        "name": order.get("report_label") or "CarTrust NaTIS History", "cost_zar": cost_zar, "status": "delivered",
        "ordered_at": order.get("ordered_at") or now, "ordered_by": order.get("user_id"),
        "ordered_by_name": order.get("ordered_by_name"), "delivered_at": now, "note": note, "billed": True,
    }


@router.get("/admin/billing/late-reports")
async def list_held(current: dict = Depends(require_admin)):
    """Reports held because they arrived after release and the wallet couldn't cover them."""
    rows = await db.vin_report_orders.find({"status": LATE_HELD}, {"_id": 0, "result_data": 0}).sort("ordered_at", 1).to_list(500)
    return {"held": rows}


class ResolveBody(BaseModel):
    action: Literal["charge", "waive"]
    note: str = Field(..., min_length=3, max_length=500)


@router.post("/admin/billing/late-reports/{order_id}/resolve")
async def resolve_held(order_id: str, body: ResolveBody, current: dict = Depends(require_admin)):
    """Release a held report to the dealer: charged (the admin accepts that it may overdraw the wallet) or free."""
    from routes import cartrust
    now = now_utc()
    charge = body.action == "charge"
    fee = cartrust.CARTRUST_VIN_FEE_ZAR if charge else 0
    held = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0, "dealership_id": 1}) or {}
    async with docstore.transaction(db):
        if charge and held.get("dealership_id"):  # serialised with purchases, wallet lock first as everywhere (RR-29)
            await docstore.lock("wallet-spend:" + held["dealership_id"])
        await recheck_admin(current)  # after the wallet lock, the order every purchase takes
        order = await db.vin_report_orders.find_one_and_update(
            {"id": order_id, "status": LATE_HELD},
            {"$set": {"status": "completed", "completed_at": now, "cost_zar": fee, "billing_charge_cents": fee * 100,
                      "billed": charge, "late_resolution": {"action": body.action, "note": body.note,
                                                            "by": current["id"], "at": now}},
             "$unset": {"error": ""}},
            projection={"_id": 0, "result_data": 0})
        if not order:
            raise HTTPException(409, "This report is not on hold.")
        if charge and order.get("dealership_id"):
            await db.report_orders.update_one(
                {"vin_report_order_id": order_id},
                {"$setOnInsert": billing_row(order, fee, now, f"CarTrust delivered late; charged by an admin: {body.note}")},
                upsert=True)
    if charge and order.get("dealership_id"):
        from routes.billing import _recompute_wallet
        await _recompute_wallet(order["dealership_id"])
    return {"status": "completed", "charged": charge}
