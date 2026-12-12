"""Each issued invoice's sealed tax invoice PDF (#892, renderer #864): built once by the billing job, off the request path,
stored like other generated PDFs (core.storage: private R2, or the database), then the client is told it is ready.
Viewing or downloading an invoice never re-renders it.

No seller details (config.seller) means no tax invoice: the owner is told once and the invoices wait. An invoice whose
numbers don't add up is never drawn (InvoiceError): it is marked and the owner is told, once."""
from __future__ import annotations

import logging

import docstore
from core import storage
from core.db import db
from core.sast import in_sast
from core.util import now_utc

from billing import clients, config, invoices, notices

logger = logging.getLogger(__name__)
BATCH = 20  # per pass: each is a short CPU render; the next pass does the rest
# The stored PDF (R2 pointer, or base64 without R2) is kept in its own table, never in the invoice record that lists read;
# the invoice only gets `pdf_at`, which the screens use to offer the download. An invoice still waiting for its period
# (check "incomplete": a payment update arrived before invoice.created) is drawn once the period is in (invoices.apply).
TODO = {"state": {"$in": ["open", "paid"]}, "pdf_at": {"$exists": False}, "pdf_error": {"$exists": False},
        "check": {"$ne": "incomplete"}}


async def client_details(payer: str) -> dict:
    """The payer as the invoice addresses it: the details Lago's customer carries (clients.describe)."""
    rec_id = payer if payer.startswith("grp-") else await clients.client_of(payer[4:])
    rec = await db[clients.COLL].find_one({"id": rec_id}, {"_id": 0, "id": 1, "payer_mode": 1, "billing_email": 1, "vat_no": 1}) \
        or {"id": rec_id}
    c = next((p["customer"] for p in await clients.describe(rec) if p["id"] == payer), {})
    out = {"name": c.get("name") or payer, "vat_number": c.get("tax_identification_number") or "",
           "address": c.get("address_line1") or "", "billing_email": c.get("email") or ""}
    if payer.startswith("grp-"):
        g = await db.dealer_groups.find_one({"id": payer[4:]}, {"_id": 0, "dealership_ids": 1}) or {}
        ids = g.get("dealership_ids") or []
        out["dealerships"] = [d.get("name") or d["id"] for d in
                              await db.dealerships.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1}).to_list(len(ids) or 1)]
    return out


def _sast_day(ts, fallback: str) -> str:
    """The SAST date of a Lago time: a November period starts at 2026-10-31T22:00:00Z, which is 1 November in SAST."""
    d = in_sast(ts)
    return d.date().isoformat() if d else fallback


def document(inv: dict) -> dict:
    """A stored invoice (invoices.trim) in the renderer's shape. Amounts excl. VAT, whole cents."""
    lines = []
    for ln in inv.get("lines") or []:
        units, amount = float(ln.get("units") or 0), int(ln.get("amount_cents") or 0)
        lines.append({"description": ln.get("name") or "TradeAPP", "quantity": units or 1,
                      "unit_price_cents": round(amount / units) if units else amount, "amount_cents": amount})
    return {"number": inv["number"], "issue_date": inv["issuing_date"], "due_date": inv["due_date"],
            "period_from": _sast_day(inv.get("period_from"), inv["issuing_date"]),
            "period_to": _sast_day(inv.get("period_to"), inv["issuing_date"]),
            "currency": inv.get("currency") or config.CURRENCY, "lines": lines,
            "subtotal_cents": inv["subtotal_cents"], "vat_rate_percent": config.VAT_PERCENT, "vat_cents": inv["vat_cents"],
            "total_cents": inv["total_cents"], "paid_cents": 0}  # as issued: what is paid later shows in the app


async def build_missing() -> int:
    """Build, store and announce the PDFs still missing. Returns how many were built."""
    from pdf_documents.tax_invoice import InvoiceError, render_tax_invoice_pdf
    fields = {"_id": 0, "id": 1, "number": 1, "payer": 1, "state": 1, "issuing_date": 1, "due_date": 1, "period_from": 1,
              "period_to": 1, "currency": 1, "lines": 1, "subtotal_cents": 1, "vat_cents": 1, "total_cents": 1}
    rows = await db[invoices.COLL].find(TODO, fields).to_list(BATCH)
    if not rows:
        return 0
    seller = config.seller()
    if not seller:
        await notices.to_owner("seller-missing", "seller", "Tax invoices are waiting for TradeAPP's details",
                               [f"{len(rows)} invoice(s) can't be issued as tax invoices until BILLING_SELLER is set "
                                "(legal name, VAT number, registration number, address, and the bank details to print)."])
        return 0
    built = 0
    for inv in rows:
        try:
            pdf = await render_tax_invoice_pdf(document(inv), seller, await client_details(inv["payer"]))
        except InvoiceError as e:  # a wrong tax invoice is never issued: marked, and the owner told once
            await db[invoices.COLL].update_one({"id": inv["id"]}, {"$set": {"pdf_error": str(e)[:200]}})
            logger.warning("billing: invoice %s not drawn (%s)", inv["id"], e)
            await notices.to_owner("invoice-unbuilt", inv["id"], f"Invoice {inv['number']} could not be drawn",
                                   [f"{inv['payer']}: invoice {inv['number']}: {e} Check it in Lago; it is not sent."])
            continue
        stored = await storage.store_pdf(pdf)
        await docstore.prepare(db, invoices.TABLES)
        async with docstore.transaction(db):
            done = await db[invoices.COLL].update_one({"id": inv["id"], "pdf_at": {"$exists": False}},
                                                      {"$set": {"pdf_at": now_utc()}})
            if done.modified_count:
                await db[invoices.PDFS].update_one({"id": inv["id"]}, {"$set": {"id": inv["id"], "pdf": stored}}, upsert=True)
            if done.modified_count and inv["state"] == "open":
                await notices.to_client("issued", inv["payer"], inv, inv["id"])
        built += 1
    return built


async def load(inv_id: str, payers: list[str] | None) -> tuple[bytes, str] | None:
    """The stored PDF and its number, for an invoice the caller may read (`payers`; None for an admin)."""
    q = {"id": inv_id, "state": {"$ne": "void"}, "pdf_at": {"$exists": True}}
    if payers is not None:
        q["payer"] = {"$in": payers}
    inv = await db[invoices.COLL].find_one(q, {"_id": 0, "number": 1})
    row = inv and await db[invoices.PDFS].find_one({"id": inv_id}, {"_id": 0, "pdf": 1})
    if not row:
        return None
    return await storage.load_pdf(row["pdf"]), inv["number"]
