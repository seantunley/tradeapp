"""Invoices, payments and holds (#872). Registered only while billing is on; never cached; no Lago call is made here (a
payment is sent to Lago by the jobs loop).

Admins (require_admin):
    GET   /api/admin/billing/invoices                    filter by payer, state, issued from / to; newest first
    GET   /api/admin/billing/invoices/{id}               one invoice with its lines and payments
    POST  /api/admin/billing/invoices/{id}/payments      record a payment: amount_cents, paid_on (YYYY-MM-DD), reference
    GET   /api/admin/billing/overdue                     open invoices past their due date, with each payer's hold
    POST  /api/admin/billing/payers/{payer}/suspend|reinstate
Dealers (their own only):
    GET   /api/billing/invoices                          the dealership's invoices (and its group's, for a group manager)
    GET   /api/billing/invoices/{id}
    GET   /api/billing/account                           on hold or not, what is outstanding, how to pay"""
from __future__ import annotations

import re
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

import docstore
from core.auth import get_current_user, is_manager, require_admin
from core.db import db

from billing import config, invoice_docs, invoices, notices, suspension
from billing.dunning import today_sast

router = APIRouter(prefix="/api", tags=["billing"])
PAYER = re.compile(r"^(grp|dlr)-[A-Za-z0-9_-]{1,64}$")
DEALER_FIELDS = {"_id": 0, "id": 1, "number": 1, "issuing_date": 1, "due_date": 1, "period_from": 1, "period_to": 1,
                 "subtotal_cents": 1, "vat_cents": 1, "total_cents": 1, "paid_cents": 1, "state": 1, "currency": 1,
                 "paid_at": 1, "pdf_at": 1}


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


class PaymentIn(BaseModel):
    amount_cents: int = Field(gt=0, le=100_000_000)
    paid_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    reference: str = Field(min_length=1, max_length=120)


class HoldIn(BaseModel):
    note: Optional[str] = Field(default=None, max_length=300)


# ---------------------------------------------------------------- admin

@router.get("/admin/billing/invoices")
async def list_invoices(response: Response, payer: Optional[str] = None, state: Optional[Literal["open", "paid", "void"]] = None,
                        issued_from: Optional[str] = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
                        issued_to: Optional[str] = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
                        limit: int = Query(100, ge=1, le=500), current: dict = Depends(require_admin)):
    _no_store(response)
    flt: dict = {}
    if payer:
        flt["payer"] = payer[:70]
    if state:
        flt["state"] = state
    if issued_from or issued_to:
        flt["issuing_date"] = {**({"$gte": issued_from} if issued_from else {}), **({"$lte": issued_to} if issued_to else {})}
    rows = await db[invoices.COLL].find(flt, invoices.LIST_FIELDS).sort("issuing_date", -1).to_list(limit)
    return {"invoices": [invoices.dated(r) for r in rows]}  # the period as Lago billed it (#1207)


@router.get("/admin/billing/invoices/{invoice_id}")
async def get_invoice(invoice_id: str, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    inv = await db[invoices.COLL].find_one({"id": invoice_id}, {"_id": 0, "lago_updated_at": 0, "lago_mark_until": 0})
    if not inv:
        raise HTTPException(404, "Invoice not found")
    pays = await db[invoices.PAYMENTS].find({"invoice_id": invoice_id}, {"_id": 0}).sort("at", 1).to_list(200)
    return {"invoice": invoices.dated(inv), "payments": pays, "hold": await suspension.state(inv["payer"])}


def _pdf(found: tuple[bytes, str] | None) -> Response:
    if not found:
        raise HTTPException(404, "This invoice's PDF isn't ready yet.")
    pdf, number = found
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", number or "invoice")
    return Response(content=pdf, media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="TradeAPP_Tax_Invoice_{safe}.pdf"', "Cache-Control": "no-store"})


@router.get("/admin/billing/invoices/{invoice_id}/pdf")
async def get_invoice_pdf(invoice_id: str, current: dict = Depends(require_admin)):
    return _pdf(await invoice_docs.load(invoice_id, None))


@router.post("/admin/billing/invoices/{invoice_id}/payments")
async def add_payment(invoice_id: str, payload: PaymentIn, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    try:
        paid_on = date.fromisoformat(payload.paid_on)
    except ValueError:
        raise HTTPException(400, "The payment date is not a valid date.")
    if paid_on.isoformat() > today_sast():
        raise HTTPException(400, "The payment date can't be in the future.")
    return await invoices.record_payment(invoice_id, payload.amount_cents, paid_on.isoformat(), payload.reference.strip(), current)


@router.get("/admin/billing/overdue")
async def overdue(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    today = today_sast()
    rows = await db[invoices.COLL].find({"state": "open", "due_date": {"$lt": today}}, invoices.LIST_FIELDS) \
        .sort("due_date", 1).to_list(1000)
    held = {h["id"]: h for h in await db[suspension.COLL].find({"active": True}, {"_id": 0}).to_list(1000)}
    for r in rows:
        r["days_overdue"] = (date.fromisoformat(today) - date.fromisoformat(r["due_date"])).days
        r["hold_on"] = invoices.hold_date(r)
        r["on_hold"] = r["payer"] in held
    return {"invoices": rows, "holds": list(held.values())}


async def _payer_known(payer: str) -> None:
    if not PAYER.match(payer):
        raise HTTPException(400, "A payer is grp-<group id> or dlr-<dealership id>.")
    coll, pid = (db.dealer_groups, payer[4:]) if payer.startswith("grp-") else (db.dealerships, payer[4:])
    if not await coll.find_one({"id": pid}, {"_id": 0, "id": 1}):
        raise HTTPException(404, "Payer not found")


@router.post("/admin/billing/payers/{payer}/suspend")
async def suspend(payer: str, response: Response, payload: Optional[HoldIn] = None, current: dict = Depends(require_admin)):
    _no_store(response)
    await _payer_known(payer)
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        if not await suspension.hold(payer, "admin", None, current.get("id") or "admin"):
            raise HTTPException(409, "This account is already on hold.")
        await notices.to_client("suspended", payer, None, f"admin:{payer}:{today_sast()}")
    return {"ok": True}


@router.post("/admin/billing/payers/{payer}/reinstate")
async def reinstate(payer: str, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    await _payer_known(payer)
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        hold = await suspension.state(payer)
        if not hold or not await suspension.lift(payer, current.get("id") or "admin"):
            raise HTTPException(409, "This account is not on hold.")
        await notices.to_client("reinstated", payer, None, hold["since"])
    return {"ok": True}


# ---------------------------------------------------------------- dealers

def _dealer_payers(user: dict) -> list[str]:
    """The payers whose invoices this user may read: their dealership's own, and for a group manager each of the group's
    dealerships and the group itself."""
    if user.get("role") != "dealer":
        raise HTTPException(403, "For dealers only.")
    if not (is_manager(user) or user.get("dealer_group_id")):  # owner, 11 Dec 2026: billing is for managers only
        raise HTTPException(403, "Billing is for managers only.")
    ids = user.get("dealership_ids") or [user.get("dealership_id")]
    out = [f"dlr-{d}" for d in ids if d]
    if user.get("dealer_group_id") and user.get("dealership_ids"):
        out.append(f"grp-{user['dealer_group_id']}")
    return out


@router.get("/billing/invoices")
async def my_invoices(response: Response, current: dict = Depends(get_current_user)):
    _no_store(response)
    rows = await db[invoices.COLL].find({"payer": {"$in": _dealer_payers(current)}, "state": {"$ne": "void"}}, DEALER_FIELDS) \
        .sort("issuing_date", -1).to_list(120)
    return {"invoices": [invoices.dated(r) for r in rows]}


@router.get("/billing/invoices/{invoice_id}")
async def my_invoice(invoice_id: str, response: Response, current: dict = Depends(get_current_user)):
    _no_store(response)
    inv = await db[invoices.COLL].find_one({"id": invoice_id, "payer": {"$in": _dealer_payers(current)}, "state": {"$ne": "void"}},
                                           {**DEALER_FIELDS, "lines": 1})
    if not inv:
        raise HTTPException(404, "Invoice not found")
    inv["lines"] = [{k: line.get(k) for k in ("name", "units", "amount_cents", "vat_cents")} for line in inv.get("lines") or []]
    return {"invoice": invoices.dated(inv)}


@router.get("/billing/invoices/{invoice_id}/pdf")
async def my_invoice_pdf(invoice_id: str, current: dict = Depends(get_current_user)):
    return _pdf(await invoice_docs.load(invoice_id, _dealer_payers(current)))


@router.get("/billing/account")
async def my_account(response: Response, current: dict = Depends(get_current_user)):
    _no_store(response)
    payers = _dealer_payers(current)
    held = await suspension.on_hold(current.get("dealership_id"))
    owing = await db[invoices.COLL].find({"payer": {"$in": payers}, "state": "open"},
                                         {"_id": 0, "id": 1, "number": 1, "due_date": 1, "total_cents": 1, "paid_cents": 1}) \
        .sort("due_date", 1).to_list(50)
    return {"on_hold": held, "message": config.HOLD_MESSAGE if held else None, "how_to_pay": config.payment_details() or None,
            "outstanding": [{**o, "due_cents": o["total_cents"] - int(o.get("paid_cents") or 0)} for o in owing]}
