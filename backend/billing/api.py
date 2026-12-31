"""Invoices, payments and holds (#872). Registered only while billing is on; never cached; no Lago call is made here (a
payment is sent to Lago by the jobs loop).

Admins (require_admin):
    GET   /api/admin/billing/invoices                    filter by payer, state, issued from / to; newest first
    GET   /api/admin/billing/invoices/{id}               one invoice with its lines and payments
    POST  /api/admin/billing/invoices/{id}/payments      record a payment: amount_cents, paid_on (YYYY-MM-DD), reference
    GET   /api/admin/billing/overdue                     open invoices past their due date, with each payer's hold
    POST  /api/admin/billing/payers/{payer}/suspend|reinstate
    POST  /api/admin/billing/payers/{payer}/charges/by-hand   charges Lago can't bill any more were invoiced by hand: ids, reference
    GET   /api/admin/billing/credits                     bundles, every payer's credit balance, requests not yet invoiced
    PUT   /api/admin/billing/credits/bundles             replace the bundles: [{id?, name, credits, price_cents, enabled}]
    POST  /api/admin/billing/credits/{payer}/adjust      add or take away credits: credits (+/-), reason, key (once only)
    POST  /api/admin/billing/credits/requests/{id}/cancel     a request nothing will invoice any more (its client was stopped)
    POST  /api/admin/billing/credits/{payer}/move        move credits this payer can no longer use to who pays now: to, credits, key
Dealers (their own only):
    GET   /api/billing/invoices                          the dealership's invoices (and its group's, for a group manager)
    GET   /api/billing/invoices/{id}
    GET   /api/billing/account                           on hold or not, what is outstanding, how to pay
    GET   /api/billing/credits                           the payer's credit balance, bundles on offer, recent movements
    POST  /api/billing/credits/requests                  ask for a bundle's tax invoice: bundle_id"""
from __future__ import annotations

import re
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field

import docstore
import governance
from core.auth import get_current_user, is_manager, require_admin
from core.db import db

from billing import capture, clients, config, credits, invoice_docs, invoices, items, notices, suspension
from billing.dunning import today_sast

router = APIRouter(prefix="/api", tags=["billing"])
PAYER = re.compile(r"^(grp|dlr)-[A-Za-z0-9_-]{1,64}$")
DEALER_FIELDS = {"_id": 0, "id": 1, "number": 1, "issuing_date": 1, "due_date": 1, "period_from": 1, "period_to": 1,
                 "subtotal_cents": 1, "vat_cents": 1, "total_cents": 1, "paid_cents": 1, "state": 1, "currency": 1,
                 "paid_at": 1, "pdf_at": 1, "credits": 1}  # credits: set on a credit invoice (#1479)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


class PaymentIn(BaseModel):
    amount_cents: int = Field(gt=0, le=100_000_000)
    paid_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    reference: str = Field(min_length=1, max_length=120)


class ReverseIn(BaseModel):
    reason: str = Field(min_length=3, max_length=200)


class HoldIn(BaseModel):
    note: Optional[str] = Field(default=None, max_length=300)


class ByHandIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=500)
    reference: str = Field(min_length=3, max_length=120)


class BundleIn(BaseModel):
    id: Optional[str] = Field(default=None, max_length=40)
    name: str = Field(min_length=1, max_length=60)
    credits: int = Field(ge=1, le=items.MAX_CREDITS)
    price_cents: int = Field(ge=1, le=items.MAX_CENTS)  # never free: a zero invoice would add credits nobody paid for
    enabled: bool = True


class BundlesIn(BaseModel):
    bundles: list[BundleIn] = Field(max_length=credits.MAX_BUNDLES)


class AdjustIn(BaseModel):
    credits: int = Field(ge=-items.MAX_CREDITS, le=items.MAX_CREDITS)
    reason: str = Field(min_length=3, max_length=200)
    key: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")  # made by the screen when the form opens: a double press is one


class MoveIn(BaseModel):
    to: str = Field(max_length=70)
    credits: int = Field(ge=1, le=items.MAX_CREDITS)
    key: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")


class CreditRequestIn(BaseModel):
    bundle_id: str = Field(min_length=1, max_length=40)


# ---------------------------------------------------------------- admin

async def _named(rows: list[dict], key: str = "payer") -> list[dict]:
    """These rows with a group payer's name on them: a deleted group is on no list the app has (#1499)."""
    names = await clients.names({r[key] for r in rows if r[key].startswith("grp-")})
    for r in rows:
        if names.get(r[key]):
            r["payer_name"] = names[r[key]]
    return rows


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
    rows = await db[invoices.COLL].find(flt, invoices.LIST_FIELDS).sort("issuing_date", -1).limit(limit).to_list(None)
    return {"invoices": [invoices.dated(r) for r in await _named(rows)]}  # the period as Lago billed it (#1207)


@router.get("/admin/billing/invoices/{invoice_id}")
async def get_invoice(invoice_id: str, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    inv = await db[invoices.COLL].find_one({"id": invoice_id}, {"_id": 0, "lago_updated_at": 0, "lago_mark_until": 0})
    if not inv:
        raise HTTPException(404, "Invoice not found")
    await _named([inv])
    pays = await db[invoices.PAYMENTS].find({"invoice_id": invoice_id}, {"_id": 0}).sort("at", 1).to_list(200)
    return {"invoice": invoices.dated(inv), "payments": pays, "hold": await suspension.state(inv["payer"]),
            "reversal": await invoices.if_reversed(inv)}


def _pdf(found: tuple[bytes, str] | None) -> Response:
    if not found:
        raise HTTPException(404, "This invoice's PDF isn't ready yet.")
    pdf, number = found
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", number or "invoice")
    return Response(content=pdf, media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="TradeApp_Tax_Invoice_{safe}.pdf"', "Cache-Control": "no-store"})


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


@router.post("/admin/billing/invoices/{invoice_id}/payments/{payment_id}/reverse")
async def reverse_payment(invoice_id: str, payment_id: str, payload: ReverseIn, response: Response,
                          current: dict = Depends(require_admin)):
    """Take back a payment recorded by mistake, with a reason. Kept on the invoice and on the audit trail."""
    _no_store(response)
    if len(payload.reason.strip()) < 3:
        raise HTTPException(400, "Say why the payment is reversed.")
    return await invoices.reverse_payment(invoice_id, payment_id, payload.reason.strip(), current)


@router.get("/admin/billing/overdue")
async def overdue(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    today = today_sast()
    rows = await db[invoices.COLL].find({"state": "open", "due_date": {"$lt": today}, **invoices.NOT_CREDITS},
                                        invoices.LIST_FIELDS).sort("due_date", 1).to_list(None)
    held = {h["id"]: h for h in await db[suspension.COLL].find({"active": True}, {"_id": 0}).to_list(None)}
    for r in rows:
        r["days_overdue"] = (date.fromisoformat(today) - date.fromisoformat(r["due_date"])).days
        r["hold_on"] = invoices.hold_date(r)
        r["on_hold"] = r["payer"] in held
    return {"invoices": await _named(rows), "holds": await _named(list(held.values()), "id")}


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
    """Also for a payer whose group or dealership was deleted while on hold (#1615)."""
    _no_store(response)
    if not PAYER.match(payer):
        raise HTTPException(400, "A payer is grp-<group id> or dlr-<dealership id>.")
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        await invoices.lock_payer(payer)
        hold = await suspension.state(payer)
        if not hold or not await suspension.lift(payer, current.get("id") or "admin"):
            raise HTTPException(409, "This account is not on hold.")
        await invoices.waive_holds(payer)
        await notices.to_client("reinstated", payer, None, hold["since"])
    return {"ok": True}


@router.post("/admin/billing/payers/{payer}/charges/by-hand")
async def charges_by_hand(payer: str, payload: ByHandIn, response: Response, current: dict = Depends(require_admin)):
    """The charges the owner was told to invoice by hand have been: they leave the counts. Nothing is billed here."""
    _no_store(response)
    if not PAYER.match(payer):
        raise HTTPException(400, "A payer is grp-<group id> or dlr-<dealership id>.")
    if len(payload.reference.strip()) < 3:
        raise HTTPException(400, "Enter the number of the invoice you made, or a note.")
    await docstore.prepare(db, (capture.CHARGES, governance.AUDIT_COLLECTION))
    async with docstore.transaction(db):
        if not await capture.by_hand(payer, set(payload.ids), payload.reference.strip(), current.get("id") or "admin"):
            raise HTTPException(409, "Some of these charges are no longer waiting to be invoiced by hand. Reopen Balances and try again.")
    return {"ok": True}


# ---------------------------------------------------------------- credits (#1479), admin

@router.get("/admin/billing/credits")
async def admin_credits(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    balances = await db[credits.BALANCES].find({}, {"_id": 0, "id": 1, "balance": 1, "updated_at": 1}).to_list(None)
    asked = await db[credits.REQUESTS].find({"state": {"$in": [*credits.WAITING, "refused"]}},
                                            {"_id": 0, "id": 1, "payer": 1, "name": 1, "credits": 1, "price_cents": 1, "at": 1,
                                             "state": 1, "error": 1, "attempted_at": 1}).sort("at", -1).to_list(200)
    for r in asked:
        r["cancellable"] = credits.cancellable(r)
        r.pop("attempted_at", None)
    left = {r["payer"]: {"name": r["name"], "move_to": r["move_to"]} for r in await credits.left_behind()}
    return {"bundles": await credits.bundles(), "balances": [{"payer": b["id"], "balance": int(b.get("balance") or 0),
                                                              "updated_at": b.get("updated_at"), **left.get(b["id"], {})} for b in balances],
            "requests": await _named(asked)}


@router.put("/admin/billing/credits/bundles")
async def put_bundles(payload: BundlesIn, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    given = [b.model_dump() for b in payload.bundles]
    for b in given:
        b["name"] = b["name"].strip()
        if not b["name"]:
            raise HTTPException(400, "Every bundle needs a name.")
    return {"bundles": await credits.save_bundles(given)}


@router.post("/admin/billing/credits/{payer}/adjust")
async def adjust_credits(payer: str, payload: AdjustIn, response: Response, current: dict = Depends(require_admin)):
    """An admin's credit adjustment, with its reason, on the ledger and the audit trail."""
    _no_store(response)
    await _payer_known(payer)
    if not payload.credits:
        raise HTTPException(400, "Enter the number of credits to add or take away.")
    await docstore.prepare(db, credits.TABLES)
    try:
        got = await credits.add(payer, payload.credits, f"adjust:{payload.key}", "adjust", current.get("id") or "admin",
                                reason=payload.reason.strip())
    except credits.Short:
        raise HTTPException(400, "That would take the balance below zero.")
    if got is None:
        raise HTTPException(409, "This adjustment is already recorded.")
    return {"payer": payer, "balance": got}


@router.post("/admin/billing/credits/requests/{request_id}/cancel")
async def cancel_credit_request(request_id: str, response: Response, current: dict = Depends(require_admin)):
    """A credit request that was refused, or that has not been sent to Lago yet. On the audit trail."""
    _no_store(response)
    await docstore.prepare(db, credits.TABLES)
    async with clients.changing():  # billing can't be started for it meanwhile
        r = await db[credits.REQUESTS].find_one({"id": request_id}, {"_id": 0})
        if not r:
            raise HTTPException(404, "Request not found")
        if not credits.cancellable(r) or not await credits.cancel(r, current.get("id") or "admin"):
            raise HTTPException(409, "This request can't be cancelled: it was already sent to Lago, so it may have an invoice.")
    return {"ok": True}


@router.post("/admin/billing/credits/{payer}/move")
async def move_credits(payer: str, payload: MoveIn, response: Response, current: dict = Depends(require_admin)):
    """Credits left with a payer that no longer pays for any dealership, moved to one that pays for them now. Only an admin
    moves them, only there, and once per key; both sides are on the ledger."""
    _no_store(response)
    await docstore.prepare(db, (*credits.TABLES, governance.TRASH_COLLECTION))
    async with clients.changing():  # who pays can't change meanwhile
        if payload.to not in (await clients.replaced([payer])).get(payer, []):
            raise HTTPException(409, "These credits can only go to who pays now for the same dealerships. Reopen Credits to see who that is.")
        try:
            got = await credits.move(payer, payload.to, payload.credits, payload.key, current.get("id") or "admin")
        except credits.Short:
            raise HTTPException(400, "That is more than the credits it has.")
    if got is None:
        raise HTTPException(409, "Another move is already recorded with this key. Reopen Credits and try again.")
    return {"payer": payer, "balance": got[0], "to": payload.to, "to_balance": got[1]}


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


# ---------------------------------------------------------------- credits (#1479), managers

async def _credit_payer(user: dict) -> str | None:
    """The payer whose credits this manager sees and buys: the one their dealership's charges go to, when they may read
    its invoices. None when billing has not started for it."""
    payers = _dealer_payers(user)
    payer = await clients.payer_for(user.get("dealership_id"))
    return payer if payer in payers else None


@router.get("/billing/credits")
async def my_credits(response: Response, current: dict = Depends(get_current_user)):
    """Small reads, made when the Billing section opens, never on a timer."""
    _no_store(response)
    payer = await _credit_payer(current)
    if not payer:
        return {"available": False, "balance": 0, "bundles": [], "history": [], "requests": []}
    asked = await db[credits.REQUESTS].find({"payer": payer, "state": {"$in": list(credits.WAITING)}},
                                            {"_id": 0}).sort("at", -1).to_list(credits.MAX_OPEN)
    return {"available": True, "balance": await credits.balance(payer),
            "bundles": [{k: b[k] for k in ("id", "name", "credits", "price_cents")} for b in await credits.bundles(True)],
            "history": await credits.history(payer), "requests": [credits.public(r) for r in asked]}


@router.post("/billing/credits/requests")
async def request_credits(payload: CreditRequestIn, response: Response,
                          idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key", max_length=100),
                          current: dict = Depends(get_current_user)):
    """A manager asks for a bundle. The tax invoice is issued by the billing jobs loop, off this request (no Lago call
    here), and shows in their invoices once it is ready. Credits are added when an admin records its payment.
    The app sends the same Idempotency-Key when it asks again after a lost answer, and gets its first request back."""
    _no_store(response)
    payer = await _credit_payer(current)
    if not payer:
        raise HTTPException(409, "Billing has not started for your dealership yet.")
    rid = credits.request_id(payer, payload.bundle_id, current.get("id"), idempotency_key)
    before = await credits.asked(rid) if idempotency_key else None
    if before:
        return {"request": before}
    bundle = next((b for b in await credits.bundles(True) if b["id"] == payload.bundle_id), None)
    if not bundle:
        raise HTTPException(404, "This bundle is no longer offered.")
    # ponytail: counted, then written: two presses at the same instant could both pass; the cap only stops a pile-up
    if await credits.open_count(payer, invoices.COLL) >= credits.MAX_OPEN:
        raise HTTPException(409, f"You already have {credits.MAX_OPEN} credit invoices waiting. Pay one first.")
    row = await credits.request(payer, bundle, current.get("id"), rid)
    invoices._wake()  # the jobs loop issues it now, not at its next daily pass
    return {"request": row}
