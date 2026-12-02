"""Billing, deposits, invoices and payments (Aug 2026).

Model overview — "prepaid wallet + monthly invoice for record-keeping":

- Every dealership carries a running **wallet balance** (ZAR, stored in
  cents to avoid float drift). All incoming money (paid deposits,
  paid-invoice-allocations) credits the wallet; all outgoing usage
  (submission R50 fee, VIN report fees, etc.) debits the wallet.
- When the wallet balance hits R0 the dealership is **soft-suspended**
  — dealers can still view existing data but the guard
  `assert_dealership_active` blocks *new* submissions, VIN reports and
  Get-Cover placements until the admin loads more deposit.
- Monthly invoicing is a document-generation step, not a wallet event.
  Running `POST /admin/dealerships/{id}/invoices/generate` sums up
  every billable event in the requested calendar month and produces a
  PDF for the accounts contact — the wallet has already been debited
  as the usage happened.
- Deposit requests are separate objects (with their own `DEP-NNNNNN`
  reference) so the admin can email an "invoice-shaped" deposit
  request document out to the dealership before any money moves.
- Refunds are recorded as an explicit `deposit_refunds` line item;
  they debit the wallet in the same way a usage event would.

Every mutation runs through `_recompute_wallet` after commit so the
wallet balance stays consistent even if a code path forgets to update
the cached number directly.
"""
from __future__ import annotations

import asyncio
import contextlib
import io
import json
import logging
import os
import re
import uuid
from datetime import datetime, timezone, timedelta, date
from typing import Any, Literal, Optional

import docstore
from core import invoice_ledger
from core.tenancy import recheck_admin
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, EmailStr, Field

from docstore import AsyncIOMotorDatabase
from xml.sax.saxutils import escape as _xml_escape
from reportlab.lib import colors as _rlcolors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image, PageBreak,
)

logger = logging.getLogger("fourbuy.billing")

# ---------------------------------------------------------------------------
# Wiring — server.py imports this module and injects the mongo client + auth
# dependencies via `init_billing_module(db, deps)`. This keeps the router
# free of any global-state coupling to the FastAPI app in `server.py`.
# ---------------------------------------------------------------------------
_db: Optional[AsyncIOMotorDatabase] = None
_require_admin = None
_get_current_user = None
_upload_pdf_to_cloudinary = None
_send_email = None
_now_utc = None


def init_billing_module(
    *,
    db,
    require_admin,
    get_current_user,
    upload_pdf_to_cloudinary,
    send_email,
    now_utc,
):
    """Called from server.py at import time to wire dependencies."""
    global _db, _require_admin, _get_current_user
    global _upload_pdf_to_cloudinary, _send_email, _now_utc
    _db = db
    _require_admin = require_admin
    _get_current_user = get_current_user
    _upload_pdf_to_cloudinary = upload_pdf_to_cloudinary
    _send_email = send_email
    _now_utc = now_utc


# NOTE: FastAPI's `Depends()` requires a real (possibly-async) callable — a
# `lambda` that *returns* a coroutine won't get awaited and the endpoint will
# then try to `.get()` on a coroutine object.  These thin async shims call
# through to the server-side dependency callables stored by
# `init_billing_module`, while still letting FastAPI resolve Header/Query
# args via the shim's own signature.
from fastapi import Header, Request  # noqa: E402


async def _dep_current_user(request: Request, authorization: Optional[str] = Header(None),
                            x_dealership_id: Optional[str] = Header(None)) -> dict:
    # The dealership header too, so a group manager's billing screens follow the dealership they chose.
    return await _get_current_user(request=request, authorization=authorization, x_dealership_id=x_dealership_id)


async def _dep_require_admin(request: Request, authorization: Optional[str] = Header(None)) -> dict:
    user = await _get_current_user(request=request, authorization=authorization)
    return await _require_admin(current=user)


router = APIRouter(prefix="/api", tags=["billing"])


# ---------------------------------------------------------------------------
# Amount helpers — always store as integer cents. All external APIs accept
# and return rand as decimal (float) so the frontend can render as-is.
# ---------------------------------------------------------------------------
def zar_to_cents(v: Any) -> int:
    """Rand to integer cents with exact decimal rounding (half up). Floats rounded R0.285 to 28c, and NaN or
    infinity crashed with a 500 (RTE-19..28)."""
    from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
    try:
        d = Decimal(str(v).strip())
    except (InvalidOperation, ValueError):
        raise HTTPException(400, "Invalid amount") from None
    if not d.is_finite():
        raise HTTPException(400, "Invalid amount")
    return int((d * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def cents_to_zar(c: Any) -> float:
    try:
        return round(int(c or 0) / 100.0, 2)
    except (TypeError, ValueError):
        return 0.0


# ---------------------------------------------------------------------------
# Reference number sequences (DEP-000001, INV-000001, REF-000001)
# ---------------------------------------------------------------------------
async def _next_ref(counter_key: str, prefix: str) -> str:
    result = await _db.counters.find_one_and_update(
        {"_id": counter_key},
        {"$inc": {"seq": 1}},
        upsert=True,
        return_document=True,
    )
    seq = (result or {}).get("seq") or 1
    return f"{prefix}-{seq:06d}"


# ---------------------------------------------------------------------------
# Wallet computation — the source of truth is the ledger of documents, not
# the cached number on the dealership. `_recompute_wallet` re-derives the
# balance from scratch every time and pushes it back onto the dealership
# for cheap reads.
# ---------------------------------------------------------------------------
async def _recompute_wallet(dealership_id: str) -> dict:
    """Recompute and store the wallet, one recompute per dealership at a time (RTE-16): two recomputes running
    side by side could each read before the other's change and the slower one stored a stale balance. Under
    the lock each recompute sees every change committed before it, so the last stored value is right.

    One transaction on one connection (#37 RR-28): the lock is transaction-scoped (safe behind a transaction-mode
    pooler) and the reads and the write use the lock's own connection, so a full pool can't deadlock it. Tables
    are prepared before the transaction takes its connection.
    ponytail: still sums the dealership's full history each time; keep a running ledger if that gets slow."""
    await docstore.prepare(_db, SPEND_COLLECTIONS)
    async with docstore.transaction(_db):
        await docstore.lock("wallet:" + dealership_id)
        return await _recompute_wallet_unlocked(dealership_id)


async def _recompute_wallet_unlocked(dealership_id: str) -> dict:
    """Recompute the wallet from the primary ledgers and store it on the dealership for cheap reads."""
    totals = await _ledger_totals(dealership_id)
    await _db.dealerships.update_one(
        {"id": dealership_id},
        {"$set": {
            "wallet_credits_cents": totals["total_credits_cents"],
            "wallet_usage_cents": totals["usage_cents"],
            "wallet_refunds_cents": totals["refunds_cents"],
            "wallet_balance_cents": totals["balance_cents"],
            "wallet_updated_at": _now_utc(),
        }},
    )
    return totals


def _ledger_reads(dealership_id: str) -> list[tuple[str, dict]]:
    """What the wallet is derived from: payments in; usage (submission fees, VIN reports, reports on a submission)
    and deposit refunds out."""
    return [
        ("dealer_payments", {"dealership_id": dealership_id}),
        ("submissions", {"dealership_id": dealership_id, "retracted": {"$ne": True}, "billing_charge_cents": {"$exists": True}}),
        ("vin_report_orders", {"dealership_id": dealership_id, "billing_charge_cents": {"$exists": True}}),
        ("report_orders", {"dealership_id": dealership_id, "billing_charge_cents": {"$gt": 0}}),
        ("deposit_refunds", {"dealership_id": dealership_id}),
    ]


def _ledger_sums(payments, subs, vins, reports, refunds) -> dict:
    # Payments recorded before 2026-11-30 have no wallet_credit_cents and keep crediting their full amount.
    total_payments = sum(int(p.get("wallet_credit_cents", p.get("amount_cents")) or 0) for p in payments)
    total_usage = sum(int(d.get("billing_charge_cents") or 0) for d in (*subs, *vins, *reports))
    total_refunds = sum(int(r.get("amount_cents") or 0) for r in refunds)
    total_debits = total_usage + total_refunds
    return {
        "total_credits_cents": total_payments,
        "total_debits_cents": total_debits,
        "usage_cents": total_usage,
        "refunds_cents": total_refunds,
        "balance_cents": total_payments - total_debits,
    }


async def _ledger_totals(dealership_id: str) -> dict:
    """The wallet derived from the primary ledgers, without storing it: total_credits_cents (payments),
    total_debits_cents (usage + refunds), usage_cents, refunds_cents and balance_cents (credits - debits)."""
    return _ledger_sums(*await docstore.read_together(_db, _ledger_reads(dealership_id)))


# How long a purchase counts as in flight (#37 RR-16): a synchronous vendor call answers within minutes, so a claim
# older than this was cut off (e.g. the server stopped) and is released uncharged; a CarTrust order waits for the
# vendor's callback, which can take days.
IN_FLIGHT_SYNC_MINUTES = 60
IN_FLIGHT_CARTRUST_DAYS = 7


def _in_flight_cutoffs() -> tuple[str, str]:
    now = datetime.now(timezone.utc)
    return ((now - timedelta(minutes=IN_FLIGHT_SYNC_MINUTES)).isoformat(),
            (now - timedelta(days=IN_FLIGHT_CARTRUST_DAYS)).isoformat())


def _in_flight_reads(dealership_id: str) -> list[tuple[str, dict]]:
    sync_cut, _ = _in_flight_cutoffs()
    return [
        ("vin_report_orders", {"dealership_id": dealership_id, "status": {"$in": ["pending", "processing"]},
                               "free_for_admin": {"$ne": True}}),
        ("report_orders", {"dealership_id": dealership_id, "status": "processing", "expected_cost_cents": {"$gt": 0},
                           "ordered_at": {"$gte": sync_cut}}),
    ]


def _in_flight_sum(vins, reports) -> int:
    sync_cut, cartrust_cut = _in_flight_cutoffs()
    total = 0
    for v in vins:
        cut = cartrust_cut if v.get("report_type") == "kredo_cartrust" else sync_cut
        if str(v.get("ordered_at") or "") >= cut:
            total += int(round(float(v.get("list_price_zar") or 0) * 100))
    return total + sum(int(r.get("expected_cost_cents") or 0) for r in reports)


async def _in_flight_cents(dealership_id: str) -> int:
    """Purchases already under way but not charged yet (a report being fetched, a VIN order awaiting its vendor):
    counted against the balance so they can't all pass the check before any of them is charged. Only recent ones:
    an order past its limit is released by release_stale_in_flight() and never blocks spending indefinitely."""
    return _in_flight_sum(*await docstore.read_together(_db, _in_flight_reads(dealership_id)))


async def _spendable_cents(dealership_id: str) -> int:
    """The ledger balance minus purchases in flight, read in one statement on the caller's connection: a vendor
    completion committing meanwhile is counted exactly once (#37 RR-16), and no second connection is needed while
    spend_guard holds one, so purchases can't deadlock the pool (#37 RR-22)."""
    docs = await docstore.read_together(_db, _ledger_reads(dealership_id) + _in_flight_reads(dealership_id))
    return _ledger_sums(*docs[:5])["balance_cents"] - _in_flight_sum(*docs[5:])


async def release_stale_in_flight() -> int:
    """Release purchases cut off before their vendor answered (run by the scheduler), never charging them. A
    synchronous report or VIN order still in flight after IN_FLIGHT_SYNC_MINUTES is marked failed (VIN) or moved to
    the trash (reports), as a failed lookup would be. A CarTrust order with no callback after IN_FLIGHT_CARTRUST_DAYS
    is marked expired and reported for an admin. A completion arriving after release never charges blindly: a
    synchronous one is refused, and a late CarTrust report is re-authorised or held (routes/late_reports.py, RR-23)."""
    import trash
    sync_cut, cartrust_cut = _in_flight_cutoffs()
    released = 0
    async for v in _db.vin_report_orders.find({"status": {"$in": ["pending", "processing"]}},
                                              {"_id": 0, "id": 1, "report_type": 1, "ordered_at": 1, "vin": 1}):
        cartrust = v.get("report_type") == "kredo_cartrust"
        if str(v.get("ordered_at") or "") >= (cartrust_cut if cartrust else sync_cut):
            continue
        status, error = (("expired", "No callback from the vendor; not charged. Check with the vendor.") if cartrust
                         else ("failed", "Interrupted before the vendor answered; not charged."))
        res = await _db.vin_report_orders.update_one({"id": v["id"], "status": {"$in": ["pending", "processing"]}},
                                                     {"$set": {"status": status, "error": error}})
        if res.modified_count:
            released += 1
            (logger.error if cartrust else logger.warning)("VIN order %s (%s) released: %s", v["id"], v.get("vin"), error)
    async for r in _db.report_orders.find({"status": "processing", "ordered_at": {"$lt": sync_cut}},
                                          {"_id": 0, "id": 1, "type": 1, "submission_id": 1, "dealership_id": 1}):
        if await trash.move_to_trash(_db, "report_orders", {"id": r["id"], "status": "processing"},
                                     label=f"Interrupted {r.get('type')} order on {r.get('submission_id')}",
                                     reason="Interrupted before the vendor answered; not charged.",
                                     dealership_id=r.get("dealership_id")):
            released += 1
    return released


async def assert_dealership_active(dealership_id: str, feature: str = "this feature") -> None:
    """Raise HTTP 402 if a dealership's wallet is <= 0.

    Called from the write-side endpoints (create submission, VIN report,
    Get Cover). Read endpoints are unaffected so dealers can still view
    everything.

    Dealerships flagged `pay_in_arrears=True` are exempt — they operate
    on credit terms and are billed in arrears via the monthly invoice.

    The balance comes fresh from the ledgers, minus purchases in flight, never from the cached figure on the
    dealership: a charge whose cache refresh failed can't leave spending open (#37 RR-4). Policy (as built,
    awaiting the client's confirmation): spending is allowed while the balance is above zero, so the last
    purchase may take it below zero by one charge.
    """
    if not dealership_id:
        return
    d = await _db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "id": 1, "pay_in_arrears": 1})
    if not d:  # a billable purchase for a dealership that doesn't exist fails closed (#37 RR-16)
        raise HTTPException(403, "Your dealership could not be found. Please contact TradeAPP.")
    # Credit-terms dealerships bypass the wallet-depleted guard.
    if bool(d.get("pay_in_arrears")):
        return
    if await _spendable_cents(dealership_id) <= 0:
        raise HTTPException(
            402,
            f"Your dealership's deposit balance has been depleted. Please contact TradeAPP accounts to top up before using {feature}.",
        )


# Read or written inside a guarded purchase: the wallet ledgers, plus what the purchase paths insert.
SPEND_COLLECTIONS = ("users", "dealer_groups", "dealerships", "dealer_payments", "submissions", "vin_report_orders", "report_orders",
                     "deposit_refunds", "cover_offers")
# Everything a money transaction touches (payments, refunds, invoices): created before the transaction starts, since
# a collection's first use in a process takes a connection of its own (#37 RR-28).
MONEY_COLLECTIONS = SPEND_COLLECTIONS + ("counters", "dealer_invoices", "invoice_allocations", "invoice_ledger_findings",
                                         "migrations")


@contextlib.asynccontextmanager
async def spend_guard(dealership_id: Optional[str], feature: str, user: dict):
    """One purchase per dealership at a time (#37 RR-4). Inside the block the balance is checked fresh, under a
    lock held until the block's transaction commits, and the caller writes its charge (or its in-flight order) in
    the block. A second purchase waits, then sees the first one, so simultaneous purchases can't all pass a check
    made before any of them was charged. `user` (whoever is buying) is required: their right to charge this
    dealership is checked again in the same transaction, on locked rows (core.tenancy.recheck_reach).
    No dealership_id (nothing to charge) is allowed only for a user who is an admin as read there, under lock;
    anyone else is refused (400) instead of buying unchecked."""
    from core.tenancy import recheck_reach
    await docstore.prepare(_db, SPEND_COLLECTIONS)  # before the transaction takes its connection (#37 RR-22)
    async with docstore.transaction(_db):
        if dealership_id:
            await docstore.lock("wallet-spend:" + dealership_id)
        await recheck_reach(user, dealership_id)
        if dealership_id:
            await assert_dealership_active(dealership_id, feature)
        yield


# ---------------------------------------------------------------------------
# Company settings — the "who's issuing the invoice" block. Singleton row
# with _id = "default" in company_settings collection.
# ---------------------------------------------------------------------------
COMPANY_SETTINGS_ID = "default"


async def _get_company_settings() -> dict:
    doc = await _db.company_settings.find_one({"_id": COMPANY_SETTINGS_ID}) or {}
    doc.pop("_id", None)
    # Sensible defaults if the admin hasn't populated the record yet.
    return {
        "trading_name": doc.get("trading_name") or "TradeAPP",
        "legal_name": doc.get("legal_name") or "TradeAPP (Pty) Ltd",
        "registration_number": doc.get("registration_number") or "",
        "vat_number": doc.get("vat_number") or "",
        "address_line1": doc.get("address_line1") or "",
        "address_line2": doc.get("address_line2") or "",
        "city": doc.get("city") or "",
        "postal_code": doc.get("postal_code") or "",
        "country": doc.get("country") or "South Africa",
        "email": doc.get("email") or "",
        "phone": doc.get("phone") or "",
        "website": doc.get("website") or "",
        "bank_name": doc.get("bank_name") or "",
        "bank_account_name": doc.get("bank_account_name") or "",
        "bank_account_number": doc.get("bank_account_number") or "",
        "bank_branch_code": doc.get("bank_branch_code") or "",
        "bank_swift": doc.get("bank_swift") or "",
        "vat_rate_percent": 15.0 if doc.get("vat_rate_percent") is None else float(doc["vat_rate_percent"]),
    }


class CompanySettingsUpdate(BaseModel):
    trading_name: Optional[str] = None
    legal_name: Optional[str] = None
    registration_number: Optional[str] = None
    vat_number: Optional[str] = None
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    postal_code: Optional[str] = None
    country: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    bank_name: Optional[str] = None
    bank_account_name: Optional[str] = None
    bank_account_number: Optional[str] = None
    bank_branch_code: Optional[str] = None
    bank_swift: Optional[str] = None
    vat_rate_percent: Optional[float] = None


@router.get("/admin/company-settings")
async def admin_get_company_settings(current: dict = Depends(_dep_require_admin)):
    return {"settings": await _get_company_settings()}


@router.put("/admin/company-settings")
async def admin_update_company_settings(
    payload: CompanySettingsUpdate,
    current: dict = Depends(_dep_require_admin),
):
    updates = {k: v for k, v in payload.dict(exclude_none=True).items()}
    if not updates:
        raise HTTPException(400, "No fields to update")
    updates["updated_at"] = _now_utc()
    await _db.company_settings.update_one(
        {"_id": COMPANY_SETTINGS_ID},
        {"$set": updates},
        upsert=True,
    )
    logger.info("Admin %s updated company settings: keys=%s", current.get("email"), list(updates.keys()))
    return {"settings": await _get_company_settings()}


# ---------------------------------------------------------------------------
# PDF helpers — small ReportLab utilities shared by every billing PDF.
# ---------------------------------------------------------------------------
def _rand(cents: int) -> str:
    """Format an integer cents value as 'R 1 234.56'."""
    v = cents_to_zar(cents)
    # thin-space grouping, avoiding locale headaches
    sign = "-" if v < 0 else ""
    n = abs(v)
    whole, frac = divmod(round(n * 100), 100)
    whole_s = f"{whole:,}".replace(",", " ")
    return f"{sign}R {whole_s}.{frac:02d}"


def _pdf_header(styles: dict, doc_title: str, company: dict, dealership: dict) -> list:
    """Build the top block that appears on every billing PDF: company
    details on the left, dealership (bill-to) on the right, and a title bar."""
    title_style = ParagraphStyle(
        "titleBar", parent=styles["Heading1"],
        fontSize=18, spaceAfter=6, textColor=_rlcolors.HexColor("#0F172A"),
    )
    small = ParagraphStyle("small", parent=styles["Normal"], fontSize=8.5, leading=11)
    heading = ParagraphStyle("head", parent=styles["Normal"], fontSize=9, leading=11, textColor=_rlcolors.HexColor("#0F172A"))

    def _company_para():
        lines = [
            f"<b>{company.get('trading_name', '')}</b>",
            company.get("legal_name", "") or "",
            company.get("address_line1", "") or "",
            company.get("address_line2", "") or "",
            ", ".join([x for x in [company.get("city", ""), company.get("postal_code", "")] if x]) or "",
            f"VAT No: {company.get('vat_number', '')}" if company.get("vat_number") else "",
            f"Reg No: {company.get('registration_number', '')}" if company.get("registration_number") else "",
            f"Email: {company.get('email', '')}" if company.get("email") else "",
            f"Tel: {company.get('phone', '')}" if company.get("phone") else "",
        ]
        return Paragraph("<br/>".join([l for l in lines if l]), small)

    def _dealership_para():
        addr_bits = []
        if dealership.get("address"):
            addr_bits.append(dealership["address"])
        lines = [
            "<b>BILL TO</b>",
            f"<b>{dealership.get('name', '')}</b>",
            "<br/>".join(addr_bits) if addr_bits else "",
            f"VAT No: {dealership.get('vat_no', '')}" if dealership.get("vat_no") else "",
            f"Reg No: {dealership.get('company_reg_no', '')}" if dealership.get("company_reg_no") else "",
        ]
        contact = dealership.get("accounts_contact") or {}
        if any(contact.get(k) for k in ("name", "phone", "email")):
            lines.append("<b>Accounts contact:</b>")
            if contact.get("name"):
                lines.append(contact["name"])
            if contact.get("email"):
                lines.append(contact["email"])
            if contact.get("phone"):
                lines.append(contact["phone"])
        return Paragraph("<br/>".join([l for l in lines if l]), small)

    header_table = Table(
        [[_company_para(), _dealership_para()]],
        colWidths=[95 * mm, 95 * mm],
    )
    header_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    title_bar = Table([[Paragraph(doc_title, title_style)]], colWidths=[190 * mm])
    title_bar.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), _rlcolors.HexColor("#F1F5F9")),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    return [header_table, Spacer(1, 6), title_bar, Spacer(1, 10)]


def _pdf_footer(story: list, company: dict) -> None:
    small = ParagraphStyle("footer", fontSize=8, leading=10, textColor=_rlcolors.HexColor("#64748B"))
    bank_lines = [
        "<b>BANKING DETAILS</b>",
        f"Bank: {company.get('bank_name', '')}" if company.get("bank_name") else "",
        f"Account name: {company.get('bank_account_name', '')}" if company.get("bank_account_name") else "",
        f"Account no: {company.get('bank_account_number', '')}" if company.get("bank_account_number") else "",
        f"Branch code: {company.get('bank_branch_code', '')}" if company.get("bank_branch_code") else "",
        f"SWIFT: {company.get('bank_swift', '')}" if company.get("bank_swift") else "",
    ]
    story.append(Spacer(1, 14))
    story.append(Paragraph("<br/>".join([l for l in bank_lines if l]), small))


def _totals_table(subtotal: int, vat: int, total: int, vat_percent: float) -> Table:
    rows = [
        ["Subtotal", _rand(subtotal)],
        [f"VAT ({vat_percent:.0f}%)", _rand(vat)],
        ["TOTAL DUE", _rand(total)],
    ]
    t = Table(rows, colWidths=[60 * mm, 40 * mm], hAlign="RIGHT")
    t.setStyle(TableStyle([
        ("ALIGN", (0, 0), (-1, -1), "RIGHT"),
        ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
        ("BACKGROUND", (0, -1), (-1, -1), _rlcolors.HexColor("#0F172A")),
        ("TEXTCOLOR", (0, -1), (-1, -1), _rlcolors.HexColor("#FFFFFF")),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("LINEBELOW", (0, 0), (-1, -2), 0.4, _rlcolors.HexColor("#E5E7EB")),
    ]))
    return t


def _render_pdf(doc_title: str, story_body: list, company: dict, dealership: dict) -> bytes:
    """Assemble a full PDF from the header + provided body flowables."""
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=15 * mm, rightMargin=15 * mm,
        topMargin=15 * mm, bottomMargin=15 * mm,
        title=doc_title,
    )
    styles = getSampleStyleSheet()
    story: list = _pdf_header(styles, doc_title, company, dealership)
    story.extend(story_body)
    _pdf_footer(story, company)
    doc.build(story)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Strict payment allocation — admin records that money hit the bank.
#
# Aug 2026 refactor: every payment MUST be tied to either an existing
# invoice (`invoice_id`) OR flagged as a top-up deposit
# (`is_deposit=True`). There is no legacy "deposit request" flow any
# more — invoices are generated automatically on the 1st of each
# month, so the only reason a dealer would send money before an
# invoice exists is to pre-load the wallet, which is exactly what a
# deposit top-up captures.
# ---------------------------------------------------------------------------
class DealerPaymentCreate(BaseModel):
    amount_zar: float
    payment_date: str  # YYYY-MM-DD
    bank_reference: str
    notes: Optional[str] = ""
    # Exactly one of these must be set:
    #   • invoice_id      — closes/partly-closes an invoice
    #   • is_deposit=True — pure top-up (no invoice link)
    invoice_id: Optional[str] = None
    is_deposit: bool = False


def _fingerprint(*parts) -> str:
    """What makes two money requests the same one (free-text notes are never part of it)."""
    import hashlib
    return hashlib.sha256(json.dumps(list(parts), default=str).encode()).hexdigest()


def _payment_fingerprint(dealership_id, amount_cents, invoice_id, is_deposit, payment_date, bank_reference) -> str:
    return _fingerprint(dealership_id, int(amount_cents), invoice_id, bool(is_deposit), payment_date, (bank_reference or "").strip())


def _refund_fingerprint(dealership_id, amount_cents, refund_date, bank_reference) -> str:
    return _fingerprint("refund", dealership_id, int(amount_cents), refund_date, (bank_reference or "").strip())


async def _prior_by_key(coll, key: str, fingerprint: str, stored_fingerprint) -> Optional[dict]:
    """The record already made with this key, or None. The key used for different details (another dealership,
    amount, invoice, date or reference) is refused rather than answered with an unrelated record. A record stored
    before fingerprints existed is compared by its stored details (#37 RR-12)."""
    prior = await coll.find_one({"idempotency_key": key}, {"_id": 0})
    if prior and (prior.get("idempotency_fingerprint") or stored_fingerprint(prior)) != fingerprint:
        raise HTTPException(409, "This Idempotency-Key was already used for a different request.")
    return prior


async def _prior_payment(key: str, fingerprint: str) -> Optional[dict]:
    return await _prior_by_key(_db.dealer_payments, key, fingerprint, lambda p: _payment_fingerprint(
        p.get("dealership_id"), p.get("amount_cents") or 0, p.get("invoice_id"), p.get("is_deposit"),
        p.get("payment_date"), p.get("bank_reference")))


@router.post("/admin/dealerships/{dealership_id}/payments")
async def admin_record_payment(
    dealership_id: str,
    payload: DealerPaymentCreate,
    current: dict = Depends(_dep_require_admin),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key", max_length=100),
):
    """Record that money has been received. Strict allocation is
    required — the admin must pick either an invoice this payment
    settles, or explicitly flag the payment as a deposit top-up. If
    the payment is against an invoice AND the invoice is only
    partially settled the invoice is automatically re-emailed to the
    accounts contact with the updated `balance_due`."""
    d = await _db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    if not payload.invoice_id and not payload.is_deposit:
        raise HTTPException(
            400,
            "A payment must be allocated to an invoice OR marked as a deposit top-up — unallocated payments are not accepted.",
        )
    if payload.invoice_id and payload.is_deposit:
        raise HTTPException(
            400,
            "A payment can be either against an invoice OR a deposit top-up — not both.",
        )
    amount_cents = zar_to_cents(payload.amount_zar)
    if amount_cents <= 0:
        raise HTTPException(400, "Amount must be > 0")
    # Money must never be recorded twice by a retry (#37 RR-3): every payment carries a key, bound to the
    # dealership and the payment's details. A repeat returns the payment already recorded; the same key with
    # different details is refused.
    if not idempotency_key:
        raise HTTPException(400, "An Idempotency-Key header is required, so a retried request can't record the payment twice.")
    fingerprint = _payment_fingerprint(dealership_id, amount_cents, payload.invoice_id, payload.is_deposit,
                                       payload.payment_date, payload.bank_reference)
    # One transaction, holding a lock on the key: an identical request waits for this one to commit and then
    # finds the payment recorded, instead of racing it into the overpayment check or the paid-total check.
    await docstore.prepare(_db, MONEY_COLLECTIONS)  # before the transaction takes its connection (RR-28)
    async with docstore.transaction(_db):
        await docstore.lock("dealer-payment:" + idempotency_key)
        await recheck_admin(current)  # the admin as stored now, under lock
        prior = await _prior_payment(idempotency_key, fingerprint)
        if prior:
            return {"payment": prior, "duplicate": True}
        doc, invoice_after = await _record_payment(dealership_id, payload, amount_cents, current, idempotency_key, fingerprint)
    await _recompute_wallet(dealership_id)

    # Every payment against an invoice re-sends the invoice, so the dealer sees the running balance. The response
    # says what really happened to that e-mail (#37 RR-15).
    invoice_email = "not_applicable"
    if invoice_after:
        to_addr = (d.get("accounts_contact") or {}).get("email")
        if not (to_addr and _send_email):
            invoice_email = "no_accounts_contact" if not to_addr else "email_not_configured"
        else:
            company = invoice_after.get("issuer") or await _get_company_settings()
            subject = (
                f"Payment received — Invoice {invoice_after['reference']} "
                f"({'settled' if invoice_after['status'] == 'paid' else 'balance updated'}) — {company.get('trading_name', '')}"
            )
            sent = await _email_invoice(invoice_after, invoice_after.get("customer") or d, company, to_addr, subject)
            invoice_email = "sent" if sent else "failed"
    doc.pop("_id", None)
    return {"payment": doc, "invoice_email": invoice_email}


async def _record_payment(dealership_id: str, payload: "DealerPaymentCreate", amount_cents: int, current: dict,
                          key: str, fingerprint: str) -> tuple[dict, Optional[dict]]:
    """Inside the caller's transaction: allocate the payment to its invoice (if any) and store it."""
    invoice_doc: Optional[dict] = None
    if payload.invoice_id:
        invoice_doc = await _db.dealer_invoices.find_one(
            {"id": payload.invoice_id, "dealership_id": dealership_id},
            {"_id": 0},
        )
        if not invoice_doc:
            raise HTTPException(404, "Invoice not found for this dealership.")

    # Allocate to the invoice first, as a compare-and-set on the paid total, so two payments recorded at
    # the same moment can't overwrite each other, and an invoice can't be paid beyond what it's owed.
    invoice_after: Optional[dict] = None
    wallet_credit_cents = amount_cents
    set_fields: dict = {}
    if invoice_doc:
        paid = int(invoice_doc.get("total_paid_cents") or 0)
        total = int(invoice_doc.get("total_cents") or 0)
        due = total - paid
        if amount_cents > due:
            raise HTTPException(
                400,
                f"This payment ({_rand(amount_cents)}) is more than the balance due on {invoice_doc['reference']} "
                f"({_rand(max(due, 0))}). Record the balance against the invoice and the excess as a deposit top-up.",
            )
        new_paid = paid + amount_cents
        status = "paid" if new_paid >= total else "partial"
        set_fields = {"total_paid_cents": new_paid, "status": status, "paid_at": _now_utc() if status == "paid" else None}
        invoice_after = {**invoice_doc, **set_fields}
        # Only the part of the invoice that was drawn from the wallet goes back onto it; VAT added on top
        # of VAT-exclusive lines is owed to SARS, not free usage. Older invoices: the subtotal was the debit.
        # Allocated cumulatively: each payment credits the rounded share at its new paid total minus the share
        # already credited, so partial payments always add up to exactly the original debit (no cent drift).
        wallet_debit = int(invoice_doc.get("wallet_debit_cents", invoice_doc.get("subtotal_cents") or 0))
        share = (lambda p: int(round(p * wallet_debit / total)) if total else 0)
        wallet_credit_cents = share(new_paid) - share(paid)

    doc = {
        "id": str(uuid.uuid4()),
        "dealership_id": dealership_id,
        "amount_cents": amount_cents,
        "amount_zar": cents_to_zar(amount_cents),
        "payment_date": payload.payment_date,
        "bank_reference": (payload.bank_reference or "").strip(),
        "notes": (payload.notes or "").strip(),
        "invoice_id": payload.invoice_id,
        "is_deposit": bool(payload.is_deposit),
        "wallet_credit_cents": wallet_credit_cents,
        "recorded_at": _now_utc(),
        "recorded_by": current["id"],
    }
    doc["idempotency_key"] = key
    doc["idempotency_fingerprint"] = fingerprint
    # The invoice's paid total and the payment are one ledger entry, in the caller's transaction.
    if invoice_doc:
        res = await _db.dealer_invoices.update_one(
            {"id": payload.invoice_id, "total_paid_cents": invoice_doc.get("total_paid_cents")}, {"$set": set_fields})
        if res.matched_count == 0:  # a different payment changed it a moment ago (the same one waits on the key)
            raise HTTPException(409, "Another payment was just recorded against this invoice. Refresh and try again.")
    await _db.dealer_payments.insert_one(doc)
    return doc, invoice_after


# ---------------------------------------------------------------------------
# Deposit refund — money leaving the wallet
# ---------------------------------------------------------------------------
class DepositRefundCreate(BaseModel):
    amount_zar: float
    refund_date: str
    bank_reference: str
    notes: Optional[str] = ""


@router.post("/admin/dealerships/{dealership_id}/deposit-refund")
async def admin_record_deposit_refund(
    dealership_id: str,
    payload: DepositRefundCreate,
    current: dict = Depends(_dep_require_admin),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key", max_length=100),
):
    """Record money paid back to a dealer. Like payments, every refund carries an idempotency key bound to its
    details, so a retried request never records it twice (#37 RR-10)."""
    d = await _db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    amount_cents = zar_to_cents(payload.amount_zar)
    if amount_cents <= 0:
        raise HTTPException(400, "Amount must be > 0")
    if not idempotency_key:
        raise HTTPException(400, "An Idempotency-Key header is required, so a retried request can't record the refund twice.")
    fingerprint = _refund_fingerprint(dealership_id, amount_cents, payload.refund_date, payload.bank_reference)
    await docstore.prepare(_db, MONEY_COLLECTIONS)  # before the transaction takes its connection (RR-28)
    async with docstore.transaction(_db):
        await docstore.lock("deposit-refund:" + idempotency_key)
        await recheck_admin(current)
        prior = await _prior_by_key(_db.deposit_refunds, idempotency_key, fingerprint, lambda p: _refund_fingerprint(
            p.get("dealership_id"), p.get("amount_cents") or 0, p.get("refund_date"), p.get("bank_reference")))
        if prior:
            return {"refund": prior, "duplicate": True}
        doc = {
            "id": str(uuid.uuid4()),
            "reference": await _next_ref("ref_seq", "REF"),
            "dealership_id": dealership_id,
            "amount_cents": amount_cents,
            "amount_zar": cents_to_zar(amount_cents),
            "refund_date": payload.refund_date,
            "bank_reference": (payload.bank_reference or "").strip(),
            "notes": (payload.notes or "").strip(),
            "recorded_at": _now_utc(),
            "recorded_by": current["id"],
            "idempotency_key": idempotency_key,
            "idempotency_fingerprint": fingerprint,
        }
        await _db.deposit_refunds.insert_one(doc)
    await _recompute_wallet(dealership_id)
    doc.pop("_id", None)
    return {"refund": doc}


# ---------------------------------------------------------------------------
# Monthly invoice generation.
# ---------------------------------------------------------------------------
class InvoiceGenerateBody(BaseModel):
    year: int
    month: int   # 1-12
    email_to: Optional[EmailStr] = None


@router.post("/admin/dealerships/{dealership_id}/invoices/generate")
async def admin_generate_monthly_invoice(
    dealership_id: str,
    payload: InvoiceGenerateBody,
    current: dict = Depends(_dep_require_admin),
):
    if not await _db.dealerships.find_one({"id": dealership_id}, {"_id": 1}):
        raise HTTPException(404, "Dealership not found")
    if payload.month < 1 or payload.month > 12:
        raise HTTPException(400, "Invalid month")
    label = datetime(payload.year, payload.month, 1).strftime("%B %Y")
    period_start = _period_bounds(payload.year, payload.month)[0].date().isoformat()
    already = await _db.dealer_invoices.find_one({"dealership_id": dealership_id, "period_start": period_start}, {"_id": 1})
    # An invoiced period gets a supplementary invoice only for charges that arrived after it was issued.
    try:
        doc = await _create_invoice(dealership_id, payload.year, payload.month, current["id"], email_to=payload.email_to)
    except BillingPaused as e:
        raise HTTPException(409, str(e)) from None
    if not doc:
        raise HTTPException(409, f"{label} is fully invoiced: no new charges since." if already else f"No billable activity in {label}.")
    return {"invoice": doc}


@router.post("/admin/dealerships/{dealership_id}/invoices/{invoice_id}/resend-email")
async def admin_resend_invoice_email(
    dealership_id: str,
    invoice_id: str,
    current: dict = Depends(_dep_require_admin),
):
    """Re-send an already-generated invoice by email to the accounts
    contact currently on file for the dealership. Useful if the contact
    changed, if the original delivery failed, or if the dealer just
    lost the email. Does NOT regenerate the PDF — the same Cloudinary
    URL from the original generation is re-linked."""
    d = await _db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    inv = await _db.dealer_invoices.find_one({"id": invoice_id, "dealership_id": dealership_id}, {"_id": 0})
    if not inv:
        raise HTTPException(404, "Invoice not found")
    to_addr = (d.get("accounts_contact") or {}).get("email")
    if not to_addr:
        raise HTTPException(400, "No accounts contact email on file for this dealership.")
    if not _send_email:
        raise HTTPException(500, "Email transport is not configured.")
    company = await _get_company_settings()
    issuer = inv.get("issuer") or company
    if not await _email_invoice(inv, inv.get("customer") or d, issuer, to_addr,
                                f"Invoice {inv['reference']} — {inv['period_label']} — {issuer.get('trading_name', '')}"):
        raise HTTPException(502, "The e-mail could not be sent. It is recorded as failed and will be retried.")
    logger.info("Admin %s re-sent invoice %s to %s", current.get("email"), inv["reference"], to_addr)
    return {"emailed_to": to_addr, "emailed_at": _now_utc()}


# ---------------------------------------------------------------------------
# Invoice PDF stream endpoints (Aug 2026).
#
# Cloudinary's default policy blocks raw PDFs (401 "deny or ACL
# failure"), so we can't rely on the stored `pdf_url` for in-app
# viewing. Instead these endpoints re-render the PDF from the
# invoice's stored line items on demand and stream it back to the
# authenticated caller. The regeneration is cheap (<100 ms) and
# guarantees the document always reflects the current company
# settings/branding.
# ---------------------------------------------------------------------------
async def _stream_invoice_pdf_response(invoice_id: str, dealership_id: str) -> Response:
    d = await _db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    inv = await _db.dealer_invoices.find_one({"id": invoice_id, "dealership_id": dealership_id}, {"_id": 0})
    if not inv:
        raise HTTPException(404, "Invoice not found")
    company = inv.get("issuer") or await _get_company_settings()  # as issued; older invoices: current details
    pdf = await asyncio.to_thread(_build_invoice_pdf, inv, inv.get("customer") or d, company)
    filename = f"invoice_{inv['reference']}_{inv['period_label'].replace(' ', '_')}.pdf"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename={filename}"},
    )


@router.get("/admin/dealerships/{dealership_id}/invoices/{invoice_id}.pdf")
async def admin_invoice_pdf(
    dealership_id: str,
    invoice_id: str,
    current: dict = Depends(_dep_require_admin),
):
    return await _stream_invoice_pdf_response(invoice_id, dealership_id)


@router.get("/billing/my-invoice/{invoice_id}.pdf")
async def dealer_invoice_pdf(
    invoice_id: str,
    current: dict = Depends(_dep_current_user),
):
    """Dealer-scoped PDF stream — the caller can only view their own
    dealership's invoices."""
    dealership_id = current.get("dealership_id")
    if not dealership_id:
        raise HTTPException(403, "Not linked to a dealership.")
    return await _stream_invoice_pdf_response(invoice_id, dealership_id)


# South Africa has no daylight saving: billing months run 00:00 SAST on the 1st to 00:00 SAST on the next 1st.
SAST = timezone(timedelta(hours=2), "SAST")


def _period_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    start = datetime(year, month, 1, tzinfo=SAST)
    end = datetime(year + (month == 12), month % 12 + 1, 1, tzinfo=SAST)
    return start, end


def _utc_iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _local_date(iso: Optional[str]) -> str:
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(SAST).date().isoformat()
    except ValueError:
        return str(iso or "")[:10]


def _vat_rate(company: dict) -> float:
    rate = company.get("vat_rate_percent")
    return 15.0 if rate is None else float(rate)


def _invoice_totals(line_items: list[dict], vat_percent: float) -> dict:
    """Submission fees are priced VAT-inclusive (R50 incl. VAT); VIN reports are VAT-exclusive.
    The wallet is debited each line's stored amount, so `wallet_debit_cents` is the most an
    invoice payment may credit back to the wallet (VAT never becomes free usage)."""
    incl = sum(li["amount_cents"] for li in line_items if li.get("vat_inclusive"))
    excl = sum(li["amount_cents"] for li in line_items if not li.get("vat_inclusive"))
    vat_on_excl = int(round(excl * vat_percent / 100))
    vat = int(round(incl * vat_percent / (100 + vat_percent))) + vat_on_excl
    total = incl + excl + vat_on_excl
    return {"subtotal_cents": total - vat, "vat_cents": vat, "total_cents": total, "wallet_debit_cents": incl + excl}


async def _invoice_line_items(dealership_id: str, start: datetime, end: datetime) -> list[dict]:
    """Every charge falls in exactly one period, by the immutable time it was charged:
    submissions when created (every submission is charged on creation), VIN reports when completed."""
    window = {"$gte": _utc_iso(start), "$lt": _utc_iso(end)}
    lines: list[dict] = []
    async for s in _db.submissions.find(
        {"dealership_id": dealership_id, "retracted": {"$ne": True}, "billing_charge_cents": {"$gt": 0}, "created_at": window},
        {"_id": 0, "id": 1, "reference": 1, "billing_charge_cents": 1, "make_name": 1, "model_name": 1, "year": 1, "created_at": 1},
    ).sort("created_at", 1):
        desc = f"{s.get('reference', '')} · {s.get('year', '')} {s.get('make_name', '')} {s.get('model_name', '')}"
        lines.append({"type": "submission", "source_id": s.get("id"), "charged_at": s.get("created_at"),
                      "reference": s.get("reference"), "date": _local_date(s.get("created_at")),
                      "description": desc.strip(), "amount_cents": int(s["billing_charge_cents"]), "vat_inclusive": True})
    async for v in _db.vin_report_orders.find(
        {"dealership_id": dealership_id, "billing_charge_cents": {"$gt": 0}, "completed_at": window},
        {"_id": 0, "id": 1, "reference": 1, "report_type": 1, "vin": 1, "billing_charge_cents": 1, "completed_at": 1},
    ).sort("completed_at", 1):
        lines.append({"type": "vin_report", "source_id": v.get("id"), "charged_at": v.get("completed_at"),
                      "reference": v.get("reference"), "date": _local_date(v.get("completed_at")),
                      "description": f"VIN report ({v.get('report_type', '')}) · {v.get('vin', '')}".strip(),
                      "amount_cents": int(v["billing_charge_cents"]), "vat_inclusive": False})
    async for r in _db.report_orders.find(
        {"dealership_id": dealership_id, "billing_charge_cents": {"$gt": 0}, "delivered_at": window},
        {"_id": 0, "id": 1, "submission_id": 1, "name": 1, "vin": 1, "billing_charge_cents": 1, "delivered_at": 1,
         "type": 1, "vat_inclusive": 1},
    ).sort("delivered_at", 1):
        lines.append({"type": "cover_fee" if r.get("type") == "cover_offer" else "report", "source_id": r.get("id"),
                      "submission_id": r.get("submission_id"),
                      "charged_at": r.get("delivered_at"), "reference": None, "date": _local_date(r.get("delivered_at")),
                      "description": f"{r.get('name', 'Report')} · {r.get('vin', '')}".strip(),
                      "amount_cents": int(r["billing_charge_cents"]), "vat_inclusive": bool(r.get("vat_inclusive"))})
    # A charge whose date only sorts like one (2026-02-30, 2026-11-XX) isn't invoiced: reconciliation registers it for
    # an admin to correct (#37 RR-37). Charges the app writes always carry a real timestamp (now_utc()).
    from routes.billing_reconcile import valid_charge_date
    return [li for li in lines if valid_charge_date(li.get("charged_at"))]


async def month_summary(dealership_id: str, year: int, month: int) -> dict:
    """What a dealership is charged for one month, built from exactly the lines its invoice will carry.
    Amounts are VAT-inclusive (submission fees as charged; VAT-exclusive reports grossed up)."""
    start, end = _period_bounds(year, month)
    lines = await _invoice_line_items(dealership_id, start, end)
    totals = _invoice_totals(lines, _vat_rate(await _get_company_settings()))
    subs = [li for li in lines if li["type"] == "submission"]
    reports = [li for li in lines if li["type"] != "submission"]
    sub_cents = sum(li["amount_cents"] for li in subs)
    return {
        "submission_count": len(subs),
        "submission_amount_zar": cents_to_zar(sub_cents),
        "report_count": len(reports),
        "report_amount_zar": cents_to_zar(totals["total_cents"] - sub_cents),
        "vat_zar": cents_to_zar(totals["vat_cents"]),
        "amount_zar": cents_to_zar(totals["total_cents"]),
        "items": [{"id": li["source_id"], "reference": li["reference"], "vehicle": li["description"].split(" · ", 1)[-1],
                   "created_at": li["charged_at"], "fee_zar": cents_to_zar(li["amount_cents"]), "billable": True} for li in subs],
        "report_items": [{"type": li["type"], "name": li["description"].split(" · ", 1)[0],
                          "vin": li["description"].split(" · ", 1)[-1], "cost_zar": cents_to_zar(li["amount_cents"]),
                          "status": "delivered", "ordered_at": li["charged_at"], "submission_id": li.get("submission_id")}
                         for li in reports],
    }


async def _email_invoice(inv: dict, dealership: dict, company: dict, to_addr: str, subject: str) -> bool:
    """Send an invoice e-mail and record what really happened: emailed_at only on success; otherwise
    email_status "failed" with the error, retried by the scheduler (R32-13)."""
    error = None
    try:
        ok = bool(_send_email and await _send_email(to=to_addr, subject=subject,
                                                    html=_invoice_email_html(inv, dealership, company, inv.get("pdf_url"))))
        if not ok:
            error = "the mail service did not accept the message" if _send_email else "e-mail is not configured"
    except Exception as e:
        ok, error = False, f"{type(e).__name__}: {e}"[:300]
    now = _now_utc()
    fields = {"email_status": "sent" if ok else "failed", "email_attempted_at": now, "email_error": error,
              "email_subject": subject, "email_pending_to": None if ok else to_addr}
    if ok:
        fields.update({"emailed_to": to_addr, "emailed_at": now})
    else:
        logger.error("Invoice %s e-mail to %s failed: %s", inv.get("reference"), to_addr, error)
    await _db.dealer_invoices.update_one({"id": inv["id"]}, {"$set": fields, "$inc": {"email_attempts": 1}})
    return ok


async def retry_failed_invoice_emails(max_attempts: int = 5) -> int:
    """Re-send invoice e-mails that failed (run by the scheduler). Returns how many were sent this time."""
    sent = 0
    company = await _get_company_settings()
    async for inv in _db.dealer_invoices.find({"email_status": "failed", "email_attempts": {"$lt": max_attempts}}, {"_id": 0}):
        d = await _db.dealerships.find_one({"id": inv["dealership_id"]}, {"_id": 0}) or {}
        to_addr = inv.get("email_pending_to") or (d.get("accounts_contact") or {}).get("email")
        if to_addr and await _email_invoice(inv, inv.get("customer") or d, inv.get("issuer") or company, to_addr,
                                            inv.get("email_subject") or f"Invoice {inv['reference']}"):
            sent += 1
    return sent


_CUSTOMER_FIELDS = ("id", "name", "address", "company_reg_no", "vat_no", "accounts_contact")


class BillingPaused(Exception):
    """Invoicing is paused until an admin reconciles the invoice ledger."""


class LedgerReconciledBody(BaseModel):
    note: str = Field(..., min_length=5, max_length=2000)


@router.get("/admin/billing/ledger")
async def admin_ledger_status(current: dict = Depends(_dep_require_admin)):
    """The invoice-ledger backfill's findings: charges on more than one invoice, lines without a charge identity."""
    return await invoice_ledger.ledger_status(_db)


class LedgerFindingResolution(BaseModel):
    """allocated: the line billed this charge (charge_key, e.g. "submission:<id>"), now allocated to that invoice.
    not_a_charge: the line bills no tracked charge (an agreed manual fee). credited: a doubled charge was refunded
    (refund_id of a deposit refund to the dealership covering the duplicated amount)."""
    resolution: Literal["allocated", "not_a_charge", "credited"]
    reference: str = Field(..., min_length=5, max_length=500)
    charge_key: Optional[str] = Field(None, max_length=200)
    refund_id: Optional[str] = Field(None, max_length=100)


class LedgerApprovalBody(BaseModel):
    """A finance approval (#37 RR-33): `adjustment` lets an allocation differ from its line; `not_a_charge` confirms a
    line bills no tracked charge. Recorded once, never edited; someone else must apply it."""
    kind: Literal["adjustment", "not_a_charge"]
    document_reference: str = Field(..., min_length=5, max_length=300)
    note: str = Field(..., min_length=10, max_length=1000)
    # Exactly what is approved (#37 RR-35): the amount in cents, and for an adjustment the charge it accepts.
    amount_cents: int = Field(..., ge=0)
    charge_key: Optional[str] = Field(None, max_length=200)


@router.get("/admin/billing/reconcile-exceptions")
async def admin_reconcile_exceptions(current: dict = Depends(_dep_require_admin)):
    """Charges reconciliation can't invoice (no usable id, or no existing dealership), kept until a full sweep no
    longer finds them (#37 RR-34)."""
    from routes.billing_reconcile import EXCEPTIONS
    return {"open": await _db[EXCEPTIONS].find({"open": True}).sort("first_seen", 1).to_list(500)}


class FinanceApproverBody(BaseModel):
    approver: bool


@router.put("/admin/billing/finance-approvers/{user_id}")
async def admin_set_finance_approver(user_id: str, body: FinanceApproverBody, current: dict = Depends(_dep_require_admin)):
    """Designate or remove a finance approver for ledger exceptions (#37 RR-35, RR-38). Only an owner whose user id
    is in the deployment's BILLING_OWNER_USER_IDS may do it (not any admin, and not by e-mail, which an admin could
    edit: RR-40), never for themselves, and every change is kept in an append-only record (finance_approver_changes)
    besides the audit trail."""
    from core.config import BILLING_OWNER_USER_IDS
    if not BILLING_OWNER_USER_IDS:
        raise HTTPException(403, "No billing owner is configured, so finance approvers can't be designated yet.")
    if current["id"] not in BILLING_OWNER_USER_IDS:
        raise HTTPException(403, "Only a billing owner can designate finance approvers.")
    if user_id == current["id"]:
        raise HTTPException(403, "An owner can't designate themselves; another owner must.")
    now = _now_utc()
    await docstore.prepare(_db, ("users", "finance_approver_changes"))
    async with docstore.transaction(_db):
        res = await _db.users.update_one({"id": user_id}, {"$set": {"finance_approver": body.approver,
                                                                    "finance_approver_set_by": current["id"],
                                                                    "finance_approver_set_at": now}})
        if not res.matched_count:
            raise HTTPException(404, "User not found")
        await _db.finance_approver_changes.insert_one({"id": str(uuid.uuid4()), "user_id": user_id,
                                                      "approver": body.approver, "by": current["id"],
                                                      "by_email": current.get("email"), "at": now})
    return {"user_id": user_id, "finance_approver": body.approver}


@router.post("/admin/billing/ledger/findings/{finding_id}/approvals")
async def admin_ledger_approve(finding_id: str, body: LedgerApprovalBody, current: dict = Depends(_dep_require_admin)):
    try:
        return await invoice_ledger.approve(_db, finding_id, kind=body.kind, document_reference=body.document_reference,
                                            note=body.note, by=current["id"], now=_now_utc(),
                                            charge_key=body.charge_key, amount_cents=body.amount_cents)
    except invoice_ledger.Unverified as e:
        raise HTTPException(409, str(e))


@router.post("/admin/billing/ledger/findings/{finding_id}/resolve")
async def admin_ledger_resolve(finding_id: str, body: LedgerFindingResolution, current: dict = Depends(_dep_require_admin)):
    """Resolve one ledger finding, checked against the records first (#37 RR-24)."""
    try:
        return await invoice_ledger.resolve(_db, finding_id, body.model_dump(exclude_none=True), by=current["id"], now=_now_utc())
    except invoice_ledger.Unverified as e:
        raise HTTPException(409, str(e))


@router.post("/admin/billing/ledger/reconciled")
async def admin_ledger_reconciled(body: LedgerReconciledBody, current: dict = Depends(_dep_require_admin)):
    """Let invoicing run again, once every finding is resolved and still verifies (#37 RR-24)."""
    outstanding = await invoice_ledger.mark_reconciled(_db, by=current["id"], note=body.note, now=_now_utc())
    if outstanding:
        raise HTTPException(409, {"message": "The ledger is not reconciled yet.", "outstanding": outstanding})
    return {"status": "reconciled"}


async def _create_invoice(dealership_id: str, year: int, month: int, generated_by: str, email_to: Optional[str] = None) -> Optional[dict]:
    """Create, store and email one dealership's invoice for one month. Returns None when the period is
    already invoiced or has no billable activity. Shared by the admin endpoint and the monthly scheduler."""
    d = await _db.dealerships.find_one({"id": dealership_id})
    if not d:
        return None
    paused = await invoice_ledger.billing_paused(_db)
    if paused:  # an unreconciled ledger must not produce more invoices (#37 RR-18)
        raise BillingPaused(paused)
    start, end = _period_bounds(year, month)
    period_start = start.date().isoformat()
    company = await _get_company_settings()
    vat_percent = _vat_rate(company)
    # One run per dealership and period at a time, in one transaction (#37 RR-2): the charges are read, the ones no
    # invoice has billed yet are kept, and the invoice, its number and one allocation per charge commit together.
    # A concurrent run waits and then finds nothing left to bill, so no charge is billed twice and no invoice number
    # is used up by a run that doesn't issue an invoice.
    await docstore.prepare(_db, MONEY_COLLECTIONS)  # before the transaction takes its connection (RR-28)
    async with docstore.transaction(_db):
        await docstore.lock(f"invoice:{dealership_id}:{period_start}")
        line_items = await _invoice_line_items(dealership_id, start, end)
        billed = await invoice_ledger.already_invoiced(_db, line_items)
        # A period already invoiced gets a supplementary invoice for the charges that reached it later (R32-13).
        line_items = [li for li in line_items if invoice_ledger.charge_key(li) not in billed]
        if not line_items:
            return None
        issued = await _db.dealer_invoices.find({"dealership_id": dealership_id, "period_start": period_start},
                                                {"_id": 0, "supplement": 1}).to_list(None)
        supplement = max((inv.get("supplement") or 0 for inv in issued), default=-1) + 1
        now = _now_utc()
        doc = {
            "id": str(uuid.uuid4()),
            "reference": await _next_ref("inv_seq", "INV"),
            "dealership_id": dealership_id,
            "period_start": period_start,
            "period_end": (end - timedelta(days=1)).date().isoformat(),
            "period_label": start.strftime("%B %Y") + (f" (supplementary {supplement})" if supplement else ""),
            "supplement": supplement,
            # The legal details as they were when it was issued: later edits to the company settings or the
            # dealership don't change an issued tax invoice (R32-13).
            "issuer": {k: v for k, v in company.items() if k != "_id"},
            "customer": {k: d.get(k) for k in _CUSTOMER_FIELDS if k in d},
            "line_items": line_items,
            **_invoice_totals(line_items, vat_percent),
            "vat_rate_percent": vat_percent,
            "total_paid_cents": 0,
            "status": "outstanding",
            "generated_at": now,
            "generated_by": generated_by,
        }
        # The PDF is rendered on demand from the stored line items (Cloudinary blocks raw PDFs).
        await _db.dealer_invoices.insert_one(doc)
        await _db[invoice_ledger.ALLOCATIONS].insert_many(invoice_ledger.allocation_rows(doc, line_items, now))
    to_addr = email_to or (d.get("accounts_contact") or {}).get("email")
    if to_addr and await _email_invoice(doc, doc["customer"], doc["issuer"], to_addr,
                                        f"Invoice {doc['reference']} — {doc['period_label']} — {company['trading_name']}"):
        doc["emailed_to"] = to_addr
    doc.pop("_id", None)
    return doc


async def ensure_billing_indexes() -> None:
    """Uniqueness the billing code relies on, enforced by the database. Called at startup.
    One invoice per dealership per period; one order per report type per submission."""
    from unique_indexes import ensure_unique_indexes
    failed = await ensure_unique_indexes(_db)
    if failed:
        raise RuntimeError(f"Required unique indexes missing: {', '.join(failed)}")


async def run_monthly_invoice_batch(year: Optional[int] = None, month: Optional[int] = None) -> dict:
    """Generate invoices for every dealership for one month (default: the prior calendar month, SAST).
    Idempotent: `_create_invoice` skips dealerships already invoiced for the period. Run by the scheduler
    and callable ad hoc via `POST /admin/billing/run-monthly-batch`."""
    if year is None or month is None:
        year, month = _prior_month_sast()
    paused = await invoice_ledger.billing_paused(_db)
    if paused:  # logged once; not marked complete, so it runs once the ledger is reconciled
        logger.error("Monthly invoice batch (%s-%02d) not run: %s", year, month, paused)
        return {"generated": 0, "skipped": 0, "failed": 1, "paused": paused, "year": year, "month": month}
    generated = 0
    skipped = 0
    failed = 0
    async for d in _db.dealerships.find({}, {"_id": 0, "id": 1}):
        try:
            res = await _create_invoice(d["id"], year, month, "system:cron")
            if res:
                generated += 1
            else:
                skipped += 1
        except Exception:
            failed += 1
            logger.exception("Monthly invoice for %s failed", d["id"])
    logger.info("Monthly invoice batch: %s generated, %s skipped, %s failed (period=%s-%02d)", generated, skipped, failed, year, month)
    return {"generated": generated, "skipped": skipped, "failed": failed, "year": year, "month": month}


def _sast_month(iso: Optional[str]) -> Optional[tuple[int, int]]:
    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(SAST)
        return t.year, t.month
    except ValueError:
        return None


async def _invoicing_began() -> Optional[datetime]:
    """The first month any invoice was issued for. Charges before it predate invoicing (e.g. imported history) and
    are never invoiced automatically; they are reported instead."""
    first = await _db.dealer_invoices.find({}, {"_id": 0, "period_start": 1}).sort("period_start", 1).limit(1).to_list(1)
    if not first:
        return None
    d = date.fromisoformat(first[0]["period_start"])
    return datetime(d.year, d.month, 1, tzinfo=SAST)


async def reconcile_uninvoiced_charges(now: Optional[datetime] = None, full: Optional[bool] = None) -> dict:
    """Invoice every charge no invoice has billed yet, in bounded pages (routes/billing_reconcile.py)."""
    from routes.billing_reconcile import reconcile_uninvoiced_charges as run
    return await run(now=now, full=full)


@router.post("/admin/billing/run-monthly-batch")
async def admin_run_monthly_batch(current: dict = Depends(_dep_require_admin)):
    """Manual trigger for the same batch the scheduler runs on the 1st
    of every month. Handy for catching up if the app was down at
    month-end, or for an initial back-fill after enabling the feature.
    """
    return await run_monthly_invoice_batch()


def _build_invoice_pdf(invoice: dict, dealership: dict, company: dict) -> bytes:
    styles = getSampleStyleSheet()
    body: list = []
    meta = Table(
        [["Invoice:", invoice["reference"]],
         ["Period:", invoice["period_label"]],
         ["Date issued:", (invoice["generated_at"] or _now_utc()).split("T")[0]]],
        colWidths=[35 * mm, 100 * mm],
    )
    meta.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    body.append(meta)
    body.append(Spacer(1, 10))
    # Line items
    rows = [["#", "Date", "Description", "Amount"]]
    for i, li in enumerate(invoice["line_items"], 1):
        desc = _xml_escape(li["description"]) + (" <i>(incl. VAT)</i>" if li.get("vat_inclusive") else "")
        rows.append([str(i), li["date"], Paragraph(desc, styles["BodyText"]), _rand(li["amount_cents"])])
    items = Table(rows, colWidths=[10 * mm, 22 * mm, 118 * mm, 30 * mm], repeatRows=1)
    items.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _rlcolors.HexColor("#0F172A")),
        ("TEXTCOLOR", (0, 0), (-1, 0), _rlcolors.HexColor("#FFFFFF")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.25, _rlcolors.HexColor("#E5E7EB")),
        ("ALIGN", (0, 0), (0, -1), "CENTER"),
        ("ALIGN", (3, 0), (3, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    body.append(items)
    body.append(Spacer(1, 8))
    # Render the stored figures: older invoices added VAT on top, newer ones extract it from VAT-inclusive fees.
    totals = _totals_table(invoice["subtotal_cents"], invoice["vat_cents"], invoice["total_cents"], invoice.get("vat_rate_percent", 15.0))
    body.append(totals)
    body.append(Spacer(1, 12))
    body.append(Paragraph(
        f"<b>Please use reference <font color='#B45309'>{invoice['reference']}</font> when making payment.</b>",
        styles["BodyText"],
    ))
    return _render_pdf(f"TAX INVOICE — {invoice['period_label']}", body, company, dealership)


def _invoice_email_html(invoice: dict, dealership: dict, company: dict, pdf_url: Optional[str]) -> str:
    # `pdf_url` is now always None (Cloudinary blocks raw PDF
    # delivery). The dealer downloads the PDF from within the app
    # instead — the streaming endpoint requires auth so we can't
    # embed a public link in the email. If in future we add a
    # public signed-URL flow it can be passed here.
    app_url = os.environ.get("EXPO_PUBLIC_APP_URL") or os.environ.get("APP_PUBLIC_URL") or ""
    link = ""
    if app_url:
        base = app_url.rstrip("/")
        link = f"<p><a href='{base}/billing'>Log in and open the Billing tab to download your PDF</a></p>"
    elif pdf_url:
        link = f"<p><a href='{pdf_url}'>Download invoice PDF</a></p>"
    contact_name = (dealership.get("accounts_contact") or {}).get("name") or "there"
    return f"""
<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0F172A;">
  <h2 style="margin:0 0 10px;">Invoice {invoice['reference']}</h2>
  <p>Hello {contact_name},</p>
  <p>Please find your invoice for the period <b>{invoice['period_label']}</b> below.</p>
  <p><b>Invoice total:</b> {_rand(invoice['total_cents'])}<br/>
     <b>Paid to date:</b> {_rand(invoice.get('total_paid_cents') or 0)}<br/>
     <b>Balance due:</b> {_rand(max(0, invoice['total_cents'] - (invoice.get('total_paid_cents') or 0)))}<br/>
     <b>Reference to use:</b> {invoice['reference']}</p>
  {link}
  <p>Thanks,<br/>{company['trading_name']}<br/>Accounts</p>
</div>
"""


# ---------------------------------------------------------------------------
# Statement (full ledger for the dealership)
# ---------------------------------------------------------------------------
@router.get("/admin/dealerships/{dealership_id}/statement.pdf")
async def admin_statement_pdf(
    dealership_id: str,
    current: dict = Depends(_dep_require_admin),
):
    d = await _db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    company = await _get_company_settings()
    # Collect everything (deposit-request concept removed Aug 2026 —
    # payments are now either invoice allocations or standalone
    # deposit top-ups).
    invoices = await _db.dealer_invoices.find({"dealership_id": dealership_id}, {"_id": 0}).sort("generated_at", 1).to_list(1000)
    payments = await _db.dealer_payments.find({"dealership_id": dealership_id}, {"_id": 0}).sort("recorded_at", 1).to_list(2000)
    refunds = await _db.deposit_refunds.find({"dealership_id": dealership_id}, {"_id": 0}).sort("recorded_at", 1).to_list(1000)

    events: list[tuple[str, str, str, int]] = []  # (iso_ts, kind, description, delta_cents)
    for pay in payments:
        # The amount the wallet was credited (VAT on VAT-exclusive lines isn't wallet credit).
        credit = int(pay.get("wallet_credit_cents", pay.get("amount_cents")) or 0)
        if pay.get("kind") == "cover_fee":  # legacy: cover fees were once stored as negative payments
            kind, desc = "Cover fee", pay.get("notes") or "Cover placed"
        elif pay.get("invoice_id"):
            kind = "Payment (invoice)"
            desc = f"Payment received · ref {pay.get('bank_reference', '')} (against invoice)"
        else:
            kind = "Deposit top-up"
            desc = f"Deposit top-up · ref {pay.get('bank_reference', '')}"
        events.append((pay.get("recorded_at") or "", kind, desc, credit))
    for inv in invoices:
        events.append((inv.get("generated_at") or "", "Invoice raised", f"{inv['reference']} · {inv['period_label']}", 0))
    for rf in refunds:
        events.append((rf.get("recorded_at") or "", "Deposit refund", rf.get("reference", ""), -int(rf["amount_cents"])))

    # Every charge on its own date (RTE-15: usage used to be one undated lump at today's date, so the running
    # balance was wrong at every earlier date). Same lines and amounts the wallet and invoices use.
    all_time = await _invoice_line_items(dealership_id, datetime(2000, 1, 1, tzinfo=SAST), datetime(2100, 1, 1, tzinfo=SAST))
    kinds = {"submission": "Submission fee", "vin_report": "VIN report", "report": "Vehicle report", "cover_fee": "Cover fee"}
    for li in all_time:
        events.append((li.get("charged_at") or "", kinds.get(li["type"], "Charge"), li["description"], -int(li["amount_cents"])))
    wallet = await _recompute_wallet(dealership_id)

    events.sort(key=lambda e: e[0])
    running = 0
    rows = [["Date", "Type", "Description", "Debit", "Credit", "Balance"]]
    for ts, kind, desc, delta in events:
        running += delta
        debit = "" if delta >= 0 else _rand(-delta)
        credit = _rand(delta) if delta > 0 else ""
        rows.append([ts.split("T")[0] if ts else "", kind, desc, debit, credit, _rand(running)])
    styles = getSampleStyleSheet()
    tbl = Table(rows, colWidths=[22 * mm, 30 * mm, 78 * mm, 20 * mm, 20 * mm, 22 * mm], repeatRows=1)
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _rlcolors.HexColor("#0F172A")),
        ("TEXTCOLOR", (0, 0), (-1, 0), _rlcolors.HexColor("#FFFFFF")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.25, _rlcolors.HexColor("#E5E7EB")),
        ("ALIGN", (3, 1), (5, -1), "RIGHT"),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]))
    body = [tbl, Spacer(1, 12), Paragraph(
        f"<b>Wallet balance as at {date.today().isoformat()}: {_rand(wallet['balance_cents'])}</b>",
        styles["BodyText"],
    )]
    pdf = await asyncio.to_thread(_render_pdf, "STATEMENT OF ACCOUNT", body, company, d)
    # Header values must be latin-1: a name like "Société" crashed the download with a 500 (RTE-15).
    safe = re.sub(r"[^A-Za-z0-9_-]+", "_", d.get("name") or "dealership").strip("_") or "dealership"
    return Response(content=pdf, media_type="application/pdf", headers={
        "Content-Disposition": f"inline; filename=statement_{safe}_{date.today().isoformat()}.pdf",
    })


# ---------------------------------------------------------------------------
# Debtors Report — live snapshot of what every dealership owes.
#
# For each dealership we compute:
#   • wallet_balance_cents   — the running ledger (credits − debits).
#                              A positive value means we hold prepaid
#                              deposit for them; negative means they
#                              have consumed more than they've paid
#                              (only possible for arrears dealers).
#   • outstanding_invoiced   — sum of (total_cents − total_paid_cents)
#                              for every invoice with status != paid.
#   • amount_owed            — max(0, −wallet_balance_cents), i.e. the
#                              cash they'd need to send today to clear
#                              their ledger. Positive-wallet dealers
#                              show R 0 here.
#
# The PDF lists everyone but sorts biggest-owed first so admin can
# triage collections. A grand total sits at the bottom.
# ---------------------------------------------------------------------------
@router.get("/admin/billing/debtors-report.pdf")
async def admin_debtors_report_pdf(
    current: dict = Depends(_dep_require_admin),
):
    company = await _get_company_settings()
    rows: list[dict] = []
    async for d in _db.dealerships.find({}, {"_id": 0}).sort("name", 1):
        # Always recompute so the snapshot is truthful even if the
        # cached number is stale.
        wallet = await _recompute_wallet(d["id"])
        # Sum outstanding invoice balances
        outstanding_cents = 0
        async for inv in _db.dealer_invoices.find(
            {"dealership_id": d["id"], "status": {"$ne": "paid"}},
            {"_id": 0, "total_cents": 1, "total_paid_cents": 1},
        ):
            outstanding_cents += max(0, int(inv.get("total_cents") or 0) - int(inv.get("total_paid_cents") or 0))
        wallet_balance = int(wallet.get("balance_cents") or 0)
        # "Amount owed today" — what the dealer would need to pay to
        # bring their ledger to zero. Anything above zero on the
        # wallet means we owe them (or they're pre-loaded); we only
        # care about the deficit here.
        amount_owed_cents = max(0, -wallet_balance)
        rows.append({
            "id": d["id"],
            "name": d.get("name") or "(unnamed)",
            "contact_name": (d.get("accounts_contact") or {}).get("name") or "",
            "contact_email": (d.get("accounts_contact") or {}).get("email") or "",
            "wallet_balance_cents": wallet_balance,
            "outstanding_cents": outstanding_cents,
            "amount_owed_cents": amount_owed_cents,
            "pay_in_arrears": bool(d.get("pay_in_arrears")),
            "active": d.get("active", True),
        })

    # Sort: highest amount owed first, then largest outstanding invoice, then name.
    rows.sort(key=lambda r: (-r["amount_owed_cents"], -r["outstanding_cents"], r["name"].lower()))

    styles = getSampleStyleSheet()
    header_style = ParagraphStyle("dhead", parent=styles["Normal"], fontSize=8.5, textColor=_rlcolors.HexColor("#FFFFFF"), fontName="Helvetica-Bold")
    cell_style = ParagraphStyle("dcell", parent=styles["Normal"], fontSize=8.5, leading=11)
    small = ParagraphStyle("dsmall", parent=styles["Normal"], fontSize=7.5, leading=10, textColor=_rlcolors.HexColor("#64748B"))

    table_rows: list[list] = [[
        Paragraph("Dealership", header_style),
        Paragraph("Accounts contact", header_style),
        Paragraph("Terms", header_style),
        Paragraph("Wallet", header_style),
        Paragraph("Outstanding\ninvoices", header_style),
        Paragraph("Amount owed", header_style),
    ]]

    grand_wallet = 0
    grand_outstanding = 0
    grand_owed = 0
    for r in rows:
        contact_lines = []
        if r["contact_name"]:
            contact_lines.append(r["contact_name"])
        if r["contact_email"]:
            contact_lines.append(f"<font color='#64748B'>{r['contact_email']}</font>")
        contact_cell = Paragraph("<br/>".join(contact_lines) or "—", cell_style)
        terms = "Credit (arrears)" if r["pay_in_arrears"] else "Prepaid"
        if not r["active"]:
            terms += "<br/><font color='#B91C1C'>Inactive</font>"
        table_rows.append([
            Paragraph(f"<b>{r['name']}</b>", cell_style),
            contact_cell,
            Paragraph(terms, cell_style),
            Paragraph(_rand(r["wallet_balance_cents"]), cell_style),
            Paragraph(_rand(r["outstanding_cents"]) if r["outstanding_cents"] else "—", cell_style),
            Paragraph(
                f"<b>{_rand(r['amount_owed_cents'])}</b>" if r["amount_owed_cents"] else "—",
                cell_style,
            ),
        ])
        grand_wallet += r["wallet_balance_cents"]
        grand_outstanding += r["outstanding_cents"]
        grand_owed += r["amount_owed_cents"]

    # Total row
    table_rows.append([
        Paragraph("<b>TOTAL</b>", cell_style),
        Paragraph(f"<font color='#64748B'>{len(rows)} dealerships</font>", cell_style),
        Paragraph("", cell_style),
        Paragraph(f"<b>{_rand(grand_wallet)}</b>", cell_style),
        Paragraph(f"<b>{_rand(grand_outstanding)}</b>", cell_style),
        Paragraph(f"<b>{_rand(grand_owed)}</b>", cell_style),
    ])

    tbl = Table(
        table_rows,
        colWidths=[42 * mm, 48 * mm, 22 * mm, 24 * mm, 26 * mm, 28 * mm],
        repeatRows=1,
    )
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _rlcolors.HexColor("#0F172A")),
        ("GRID", (0, 0), (-1, -1), 0.25, _rlcolors.HexColor("#E5E7EB")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ALIGN", (3, 1), (5, -1), "RIGHT"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        # Total row styling
        ("BACKGROUND", (0, -1), (-1, -1), _rlcolors.HexColor("#F1F5F9")),
        ("LINEABOVE", (0, -1), (-1, -1), 0.8, _rlcolors.HexColor("#0F172A")),
    ]))

    now = datetime.now(timezone.utc)
    intro = Paragraph(
        f"<b>Snapshot generated:</b> {now.strftime('%Y-%m-%d %H:%M UTC')}<br/>"
        f"<b>Dealerships in report:</b> {len(rows)}<br/>"
        "<i>Amount owed = negative wallet balance (i.e. cash the dealer needs to send to clear their ledger). "
        "Positive wallets are prepaid and owe nothing today.</i>",
        small,
    )
    body = [intro, Spacer(1, 8), tbl]

    # A single-dealership _pdf_header expects a dealership dict — use
    # a stub since the "BILL TO" side is meaningless on an aggregate
    # report. The header block still renders the company (TradeAPP)
    # info on the left.
    stub_dealership = {"name": "ALL DEALERSHIPS", "address": ""}
    pdf = _render_pdf("DEBTORS REPORT — LIVE SNAPSHOT", body, company, stub_dealership)
    filename = f"debtors_report_{date.today().isoformat()}.pdf"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename={filename}"},
    )


# ---------------------------------------------------------------------------
# Overview / Summary endpoints
# ---------------------------------------------------------------------------
@router.get("/admin/dealerships/{dealership_id}/billing-summary")
async def admin_billing_summary(
    dealership_id: str,
    current: dict = Depends(_dep_require_admin),
):
    d = await _db.dealerships.find_one({"id": dealership_id}, {"_id": 0})
    if not d:
        raise HTTPException(404, "Dealership not found")
    wallet = await _recompute_wallet(dealership_id)
    invoices = await _db.dealer_invoices.find({"dealership_id": dealership_id}, {"_id": 0}).sort("generated_at", -1).to_list(200)
    payments = await _db.dealer_payments.find({"dealership_id": dealership_id}, {"_id": 0}).sort("recorded_at", -1).to_list(500)
    refunds = await _db.deposit_refunds.find({"dealership_id": dealership_id}, {"_id": 0}).sort("recorded_at", -1).to_list(200)
    pay_in_arrears = bool(d.get("pay_in_arrears"))
    return {
        "dealership": {
            "id": d["id"], "name": d.get("name"), "address": d.get("address"),
            "vat_no": d.get("vat_no"), "company_reg_no": d.get("company_reg_no"),
            "accounts_contact": d.get("accounts_contact") or {},
            "active": d.get("active", True),
            "pay_in_arrears": pay_in_arrears,
        },
        "wallet": {
            "balance_zar": cents_to_zar(wallet["balance_cents"]),
            "credits_zar": cents_to_zar(wallet["total_credits_cents"]),
            "usage_zar": cents_to_zar(wallet["usage_cents"]),
            "refunds_zar": cents_to_zar(wallet["refunds_cents"]),
            "suspended": (not pay_in_arrears) and wallet["balance_cents"] <= 0,
            "pay_in_arrears": pay_in_arrears,
        },
        "invoices": invoices,
        "payments": payments,
        "refunds": refunds,
    }


class BillingTermsUpdate(BaseModel):
    pay_in_arrears: bool


@router.patch("/admin/dealerships/{dealership_id}/billing-terms")
async def admin_update_billing_terms(
    dealership_id: str,
    payload: BillingTermsUpdate,
    current: dict = Depends(_dep_require_admin),
):
    """Toggle whether a dealership operates on credit terms
    (`pay_in_arrears=True`) or prepaid-wallet terms (default). When
    on credit terms the wallet-depleted guard is bypassed on all
    write endpoints — submissions, VIN reports and Get Cover can go
    ahead regardless of balance."""
    d = await _db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "id": 1, "name": 1})
    if not d:
        raise HTTPException(404, "Dealership not found")
    await _db.dealerships.update_one(
        {"id": dealership_id},
        {"$set": {"pay_in_arrears": bool(payload.pay_in_arrears), "billing_terms_updated_at": _now_utc()}},
    )
    logger.info(
        "Admin %s set pay_in_arrears=%s for dealership %s (%s)",
        current.get("email"), payload.pay_in_arrears, dealership_id, d.get("name"),
    )
    return {"dealership_id": dealership_id, "pay_in_arrears": bool(payload.pay_in_arrears)}


OVERVIEW_MAX_DEALERSHIPS = 2000


def _whole_cents(k: str) -> str:
    """SQL: the invoice field is a JSON number that is a non-negative whole number of cents (CASE, so nothing
    that isn't a number is ever cast)."""
    return (f"COALESCE(CASE WHEN jsonb_typeof(doc -> '{k}') = 'number' "
            f"THEN (doc ->> '{k}')::numeric >= 0 AND (doc ->> '{k}')::numeric % 1 = 0 END, false)")


async def _owed_by_dealership() -> tuple[dict, int]:
    """What each dealership still owes on unpaid invoices: the debtors report's sum (unpaid part of every invoice
    not marked paid), computed by PostgreSQL in one grouped query, so the database returns one row per dealership
    instead of every invoice. Returns ({dealership_id: (cents, invoice_count, malformed_count)}, orphan_count).
    An invoice is summed only if total_cents is a non-negative whole number and total_paid_cents is missing, null
    or a non-negative whole number; any other invoice (text, negative, fractional) is left out of the sum and
    counted as malformed, never taken as zero. Unpaid invoices whose dealership doesn't exist are counted as
    orphans: they are in no dealer's total."""
    inv, dlr = _db.dealer_invoices, _db.dealerships
    pool = await inv._conn_pool()
    await dlr._conn_pool()  # the dealerships table exists before it is joined
    ok = (f"({_whole_cents('total_cents')} AND (COALESCE(jsonb_typeof(doc -> 'total_paid_cents'), 'null') = 'null' "
          f"OR {_whole_cents('total_paid_cents')}))")
    due = (f"CASE WHEN {ok} THEN GREATEST(0, (doc ->> 'total_cents')::numeric "
           f"- COALESCE((doc ->> 'total_paid_cents')::numeric, 0)) END")
    async with docstore._acquire(pool) as c:
        rows = await c.fetch(f"SELECT d, SUM(due)::bigint AS cents, COUNT(*) FILTER (WHERE due > 0) AS n, "
                             f"COUNT(*) FILTER (WHERE due IS NULL) AS bad, COUNT(*) AS cnt, "
                             f"EXISTS (SELECT 1 FROM {dlr._tbl} x WHERE x.doc ->> 'id' = d) AS known "
                             f"FROM (SELECT doc ->> 'dealership_id' AS d, {due} AS due FROM {inv._tbl} "
                             f"WHERE doc ->> 'status' IS DISTINCT FROM 'paid') i GROUP BY d")
    owed = {r["d"]: (int(r["cents"] or 0), int(r["n"]), int(r["bad"])) for r in rows if r["n"] or r["bad"]}
    return owed, sum(int(r["cnt"]) for r in rows if not r["known"])


async def _overview_page(after: tuple[str, str] | None, limit: int) -> list[tuple[str, str]]:
    """(name key, id) of the next `limit` dealerships after `after` in (name, id) byte order: a keyset page, so
    dealerships added, renamed or removed meanwhile never shift a later page onto rows already shown."""
    coll = _db.dealerships
    pool = await coll._conn_pool()
    key = ("COALESCE(doc ->> 'name', '') COLLATE \"C\"", "COALESCE(doc ->> 'id', '') COLLATE \"C\"")
    async with docstore._acquire(pool) as c:
        rows = await c.fetch(f"SELECT {key[0]} AS k, {key[1]} AS id FROM {coll._tbl} "
                             f"WHERE ({key[0]}, {key[1]}) > ($1, $2) ORDER BY 1, 2 LIMIT {int(limit)}",
                             *(after or ("", "")))
    return [(r["k"], r["id"]) for r in rows]


@router.get("/admin/billing/overview")
async def admin_billing_overview(after_name: str | None = None, after_id: str | None = None,
                                 current: dict = Depends(_dep_require_admin)):
    """One page of up to OVERVIEW_MAX_DEALERSHIPS in (name, id) order; while more remain, `next` is the cursor to
    pass back as after_name/after_id for the next page."""
    total = await _db.dealerships.count_documents({})
    keys = await _overview_page((after_name or "", after_id) if after_id is not None else None,
                                OVERVIEW_MAX_DEALERSHIPS + 1)
    more, keys = len(keys) > OVERVIEW_MAX_DEALERSHIPS, keys[:OVERVIEW_MAX_DEALERSHIPS]
    found = {d["id"]: d for d in await _db.dealerships.find({"id": {"$in": [i for _, i in keys]}}, {"_id": 0})
             .to_list(None)}
    dealerships = [found[i] for _, i in keys if i in found]
    owed, orphans = await _owed_by_dealership()
    rows = []
    for d in dealerships:
        # Only recompute occasionally to keep the overview cheap; use cached value if present.
        balance = int(d.get("wallet_balance_cents") or 0)
        if "wallet_balance_cents" not in d:
            w = await _recompute_wallet(d["id"])
            balance = w["balance_cents"]
        pay_in_arrears = bool(d.get("pay_in_arrears"))
        rows.append({
            "id": d["id"],
            "name": d.get("name"),
            "accounts_contact": d.get("accounts_contact") or {},
            "wallet_balance_zar": cents_to_zar(balance),
            "wallet_usage_zar": cents_to_zar(d.get("wallet_usage_cents") or 0),
            "wallet_credits_zar": cents_to_zar(d.get("wallet_credits_cents") or 0),
            "pay_in_arrears": pay_in_arrears,
            "suspended": (not pay_in_arrears) and balance <= 0,
            "outstanding_zar": cents_to_zar(owed.get(d["id"], (0, 0, 0))[0]),
            "unpaid_invoice_count": owed.get(d["id"], (0, 0, 0))[1],
            "malformed_invoice_count": owed.get(d["id"], (0, 0, 0))[2],
            "totals_complete": not owed.get(d["id"], (0, 0, 0))[2],  # False: outstanding_zar leaves invoices out
        })
    # Say so when the list is cut short, rather than silently showing part of it.
    return {"dealerships": rows, "total": total, "truncated": more,
            "next": {"name": keys[-1][0], "id": keys[-1][1]} if more else None,
            "malformed_invoices": sum(v[2] for v in owed.values()), "orphan_invoices": orphans}


@router.get("/billing/my-summary")
async def dealer_billing_my_summary(current: dict = Depends(_dep_current_user)):
    dealership_id = current.get("dealership_id")
    if not dealership_id:
        return {"wallet": {"balance_zar": 0, "suspended": False, "pay_in_arrears": False}, "invoices": [], "payments": []}
    d = await _db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "pay_in_arrears": 1}) or {}
    pay_in_arrears = bool(d.get("pay_in_arrears"))
    wallet = await _recompute_wallet(dealership_id)
    invoices = await _db.dealer_invoices.find(
        {"dealership_id": dealership_id},
        {"_id": 0, "line_items": 0},  # line items are heavy; PDF has them.
    ).sort("generated_at", -1).to_list(120)
    payments = await _db.dealer_payments.find(
        {"dealership_id": dealership_id},
        {"_id": 0},
    ).sort("recorded_at", -1).to_list(120)
    return {
        "wallet": {
            "balance_zar": cents_to_zar(wallet["balance_cents"]),
            "credits_zar": cents_to_zar(wallet["total_credits_cents"]),
            "usage_zar": cents_to_zar(wallet["usage_cents"]),
            "suspended": (not pay_in_arrears) and wallet["balance_cents"] <= 0,
            "pay_in_arrears": pay_in_arrears,
        },
        "invoices": invoices,
        "payments": payments,
    }


__all__ = [
    "router",
    "init_billing_module",
    "assert_dealership_active",
    "zar_to_cents",
    "cents_to_zar",
    "run_monthly_invoice_batch",
    "start_monthly_invoice_scheduler",
]


# ---------------------------------------------------------------------------
# Monthly invoice scheduler (Aug 2026).
#
# A tiny in-process asyncio loop that fires `run_monthly_invoice_batch`
# once per calendar month, on the 1st, covering the prior month. Uses
# a lightweight sentinel document in `billing_scheduler` to guarantee
# we only invoice once per month even if the server restarts on the
# 1st. Sleeping in ~15 minute checks keeps the drift bounded to
# under a coffee-break so the invoices land close to midnight local
# time without pounding the event loop.
# ---------------------------------------------------------------------------
import asyncio as _billing_asyncio  # avoid clashes with server.py imports


def _prior_month_sast(now: Optional[datetime] = None) -> tuple[int, int]:
    now = (now or datetime.now(timezone.utc)).astimezone(SAST)
    return (now.year - 1, 12) if now.month == 1 else (now.year, now.month - 1)


async def _monthly_scheduler_loop() -> None:
    """Long-running task, cancelled on shutdown. Every configured interval (15 minutes by default) it checks whether last month's batch has
    completed and runs it if not, so a server that was down on the 1st catches up when it comes back, and
    dealerships that failed are retried. Safe on several instances at once: invoice creation is idempotent
    per dealership and period (unique index), so the marker only saves repeated work."""
    logger.info("Monthly invoice scheduler started")
    import governance
    from core import ops_jobs
    from core.config import BILLING_SCHEDULER_INTERVAL_SECONDS as interval
    governance._system_actor.set("billing-scheduler")
    while True:
        ops_jobs.start('billing_scheduler', interval)
        error = None
        backlog = None
        try:
            year, month = _prior_month_sast()
            key = f"monthly_invoice:{year:04d}-{month:02d}"
            marker = await _db.billing_scheduler.find_one({"_id": key}) or {}
            if not marker.get("completed", "ran_at" in marker):  # markers written before 2026-11-30 mean it ran
                logger.info("Monthly invoice batch triggered by scheduler (period=%s-%02d)", year, month)
                result = await run_monthly_invoice_batch(year, month)
                if result["failed"]:
                    error = "MonthlyBatchIncomplete"
                await _db.billing_scheduler.update_one(
                    {"_id": key},
                    {"$set": {"ran_at": _now_utc(), "result": result, "completed": result["failed"] == 0}},
                    upsert=True,
                )
            # Daily, after the monthly batch: charges that reached an already invoiced month, however late (RR-1).
            day_key = f"reconcile:{datetime.now(SAST).date().isoformat()}"
            if not (await _db.billing_scheduler.find_one({"_id": day_key}) or {}).get("completed"):
                result = await reconcile_uninvoiced_charges()
                if result["failed"]:
                    error = "ReconciliationIncomplete"
                await _db.billing_scheduler.update_one(
                    {"_id": day_key}, {"$set": {"ran_at": _now_utc(), "result": result, "completed": result["failed"] == 0}},
                    upsert=True)
            await retry_failed_invoice_emails()
            await release_stale_in_flight()  # purchases cut off before their vendor answered: released, not charged
            # This backlog is retryable invoice emails only, not all billing work.
            try:
                backlog = await _billing_asyncio.wait_for(_db.dealer_invoices.count_documents(
                    {"email_status": "failed", "email_attempts": {"$lt": 5}}), timeout=2)
            except Exception:
                pass  # missing telemetry must not fail the scheduler
        except _billing_asyncio.CancelledError:
            raise
        except Exception as exc:
            error = type(exc).__name__
            logger.exception("Monthly scheduler iteration errored")  # never let a bad iteration kill the loop
        ops_jobs.finish('billing_scheduler', interval, error=error, backlog=backlog)
        await _billing_asyncio.sleep(interval)


def start_monthly_invoice_scheduler() -> _billing_asyncio.Task:
    """Kick off the background scheduler. Idempotent — call once at
    FastAPI startup. Returns the task handle so callers can await
    cancellation on shutdown if desired.
    """
    task = _billing_asyncio.create_task(_monthly_scheduler_loop(), name="billing-monthly-scheduler")
    return task
