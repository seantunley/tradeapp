"""Invoice ledger: which invoice billed each charge (#37 RR-1, RR-2).

Every charge (a submission fee, a VIN report, a report or cover fee) is billed on at most one invoice, ever. An
`invoice_allocations` row per charge, unique on its key, is written in the same transaction as the invoice that
bills it. So no charge can be invoiced twice, whatever the period or the concurrency, and "not yet invoiced" is
exact. That is what lets reconciliation find a charge that arrived after its month was invoiced, however late.
Functions take the database so billing's own handle (and the test database) is used."""
from __future__ import annotations

import logging

from pymongo.errors import DuplicateKeyError

logger = logging.getLogger(__name__)

ALLOCATIONS = "invoice_allocations"
BACKFILL_MARKER = "invoice_allocations_v1"


def charge_key(line: dict) -> str:
    """The charge an invoice line bills: its kind and the id of the document that carries the charge."""
    return f"{line.get('type')}:{line.get('source_id')}"


LOOKUP_BATCH = 500


async def already_invoiced(db, lines: list[dict]) -> set[str]:
    """The keys among `lines` that some invoice has already billed (looked up in bounded batches)."""
    keys = [charge_key(li) for li in lines]
    billed: set[str] = set()
    for i in range(0, len(keys), LOOKUP_BATCH):
        rows = await db[ALLOCATIONS].find({"charge_key": {"$in": keys[i:i + LOOKUP_BATCH]}},
                                          {"_id": 0, "charge_key": 1}).to_list(None)
        billed |= {r["charge_key"] for r in rows}
    return billed


def allocation_rows(invoice: dict, lines: list[dict], now: str) -> list[dict]:
    return [{"id": charge_key(li), "charge_key": charge_key(li), "charge_type": li.get("type"),
             "source_id": li.get("source_id"), "invoice_id": invoice["id"], "invoice_reference": invoice["reference"],
             "dealership_id": invoice["dealership_id"], "period_start": invoice["period_start"], "allocated_at": now}
            for li in lines]


async def backfill(db, now: str) -> int:
    """Once: allocations for invoices issued before the ledger existed, earliest invoice first (#37 RR-18).

    Restart-safe: an allocation that already points at the same invoice was made by an interrupted earlier run.
    Anything that can't be settled automatically is recorded and pauses invoicing until an admin confirms it is
    reconciled: a charge found on two invoices (kept on the first), and an invoice line with no charge identity."""
    if await db.migrations.find_one({"_id": BACKFILL_MARKER}):
        return 0
    made, doubled, unresolved = 0, [], []
    async for inv in db.dealer_invoices.find({}, {"_id": 0}).sort("generated_at", 1):
        for li in inv.get("line_items") or []:
            if not li.get("source_id"):
                unresolved.append(f"{inv.get('reference')}: {li.get('description') or li.get('type') or 'line'}")
                continue
            row = allocation_rows(inv, [li], now)[0]
            try:
                await db[ALLOCATIONS].insert_one(row)
                made += 1
            except DuplicateKeyError:
                held = await db[ALLOCATIONS].find_one({"charge_key": row["charge_key"]},
                                                      {"_id": 0, "invoice_id": 1, "invoice_reference": 1}) or {}
                if held.get("invoice_id") != inv["id"]:
                    doubled.append(f"{row['charge_key']} on {held.get('invoice_reference')} and {inv.get('reference')}")
    await db.migrations.insert_one({"_id": BACKFILL_MARKER, "at": now, "allocations": made, "doubled": doubled,
                                    "unresolved": unresolved, "reconciled": not (doubled or unresolved)})
    if doubled or unresolved:
        logger.error("Invoicing is paused: %s charges are on more than one invoice and %s invoice lines have no charge "
                     "identity. Review GET /api/admin/billing/ledger, then confirm with POST "
                     "/api/admin/billing/ledger/reconciled.", len(doubled), len(unresolved))
    return made


async def billing_paused(db) -> str | None:
    """Why invoicing must not run yet, or None."""
    m = await db.migrations.find_one({"_id": BACKFILL_MARKER}, {"_id": 0}) or {}
    if m and not m.get("reconciled", True):
        return (f"Invoicing is paused until an admin reconciles the invoice ledger: {len(m.get('doubled') or [])} "
                f"charges on more than one invoice, {len(m.get('unresolved') or [])} invoice lines without a charge "
                "identity (see GET /api/admin/billing/ledger).")
    return None


async def ledger_status(db) -> dict:
    return await db.migrations.find_one({"_id": BACKFILL_MARKER}, {"_id": 0}) or {"reconciled": True, "note": "no backfill needed"}


async def mark_reconciled(db, *, by: str, note: str, now: str) -> bool:
    res = await db.migrations.update_one({"_id": BACKFILL_MARKER, "reconciled": False}, {"$set": {
        "reconciled": True, "reconciled_by": by, "reconciled_at": now, "reconciliation_note": note}})
    return bool(res.modified_count)
