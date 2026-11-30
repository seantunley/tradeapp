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
    """Once: allocations for invoices issued before the ledger existed, earliest invoice first. A charge found on
    two older invoices is reported (it stays allocated to the first), never silently dropped."""
    if await db.migrations.find_one({"_id": BACKFILL_MARKER}):
        return 0
    made, doubled = 0, []
    async for inv in db.dealer_invoices.find({}, {"_id": 0}).sort("generated_at", 1):
        for row in allocation_rows(inv, [li for li in inv.get("line_items") or [] if li.get("source_id")], now):
            try:
                await db[ALLOCATIONS].insert_one(row)
                made += 1
            except DuplicateKeyError:
                doubled.append(f"{row['charge_key']} on {inv.get('reference')}")
    if doubled:
        logger.error("Charges billed on more than one invoice before the ledger existed (kept on the first): %s",
                     "; ".join(doubled))
    await db.migrations.insert_one({"_id": BACKFILL_MARKER, "at": now, "allocations": made, "doubled": doubled})
    return made
