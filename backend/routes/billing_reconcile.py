"""Daily reconciliation: invoice every charge no invoice has billed yet, however late it arrived (#37 RR-1, RR-17),
in bounded work (#37 RR-27).

Charges are read one SAST month at a time, in pages of PAGE ordered by (charge time, id) on the date indexes, and
each page is checked against the invoice ledger, so memory holds one page whatever the history. A cursor records
the month before which every charge was found invoiced. A daily run re-checks from one month before it (a charge
committed just after its month was checked lands there); a full sweep from the month invoicing began runs on the
1st of each month and whenever there is no cursor yet, and also counts the charges from before invoicing began,
which are reported to an admin, never invoiced automatically."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import AsyncIterator, Optional

from core import invoice_ledger

logger = logging.getLogger(__name__)

PAGE = 500
CURSOR = "reconcile_cursor"
# Where each kind of charge lives and the time that decides its invoice month (as billing._invoice_line_items).
CHARGES = (("submissions", "created_at", {"retracted": {"$ne": True}}),
           ("vin_report_orders", "completed_at", {}),
           ("report_orders", "delivered_at", {}))


def _kind(coll: str, doc: dict) -> str:
    if coll == "submissions":
        return "submission"
    if coll == "vin_report_orders":
        return "vin_report"
    return "cover_fee" if doc.get("type") == "cover_offer" else "report"


async def _uninvoiced(b, start: datetime, end: datetime) -> AsyncIterator[str]:
    """The dealership of each charge in [start, end) that no invoice has billed, read a page at a time."""
    window = {"$gte": b._utc_iso(start), "$lt": b._utc_iso(end)}
    for coll, field, extra in CHARGES:
        last = None
        while True:
            flt = {"billing_charge_cents": {"$gt": 0}, field: window, **extra}
            if last:  # keyset: after the last (time, id) seen, so equal times can't repeat or skip a charge
                flt["$or"] = [{field: {"$gt": last[0]}}, {field: last[0], "id": {"$gt": last[1]}}]
            page = await b._db[coll].find(flt, {"_id": 0, "id": 1, "dealership_id": 1, "type": 1, field: 1}).sort(
                [(field, 1), ("id", 1)]).limit(PAGE).to_list(PAGE)
            lines = [{"type": _kind(coll, d), "source_id": d.get("id")} for d in page]
            billed = await invoice_ledger.already_invoiced(b._db, lines)
            for d, li in zip(page, lines):
                if d.get("dealership_id") and invoice_ledger.charge_key(li) not in billed:
                    yield d["dealership_id"]
            if len(page) < PAGE:
                break
            last = (page[-1].get(field), page[-1].get("id"))


def _month_start(t: datetime, tz) -> datetime:
    return datetime(t.year, t.month, 1, tzinfo=tz)


async def reconcile_uninvoiced_charges(now: Optional[datetime] = None, full: Optional[bool] = None) -> dict:
    """Invoice every uninvoiced charge from the month invoicing began (or, daily, from one month before the cursor)
    up to the last completed month, each on a supplementary invoice for its own month."""
    from routes import billing as b
    now = (now or datetime.now(timezone.utc)).astimezone(b.SAST)
    end = _month_start(now, b.SAST)  # the current month is invoiced after it ends
    paused = await invoice_ledger.billing_paused(b._db)
    if paused:
        return {"generated": 0, "failed": 1, "exceptions": 0, "paused": paused, "from": None, "to": end.date().isoformat()}
    began = await b._invoicing_began()
    if began is None:
        return {"generated": 0, "failed": 0, "exceptions": 0, "from": None, "to": end.date().isoformat()}
    cursor = await b._db.billing_scheduler.find_one({"_id": CURSOR}, {"_id": 0}) or {}
    full = (not cursor or now.day == 1) if full is None else full
    scan_from = began
    if not full:
        clean = datetime.fromisoformat(cursor["clean_before"]).astimezone(b.SAST)
        scan_from = max(began, _month_start(clean - timedelta(days=1), b.SAST))
    generated = failed = 0
    first_open = None
    month = scan_from
    while month < end:
        dealers = {d async for d in _uninvoiced(b, *b._period_bounds(month.year, month.month))}
        for did in sorted(dealers):
            try:
                if await b._create_invoice(did, month.year, month.month, "system:reconcile"):
                    generated += 1
            except Exception:
                failed += 1
                first_open = first_open or month
                logger.exception("Reconciling uninvoiced charges for %s (%s-%02d) failed", did, month.year, month.month)
        month = _month_start(month + timedelta(days=32), b.SAST)
    exceptions = cursor.get("exceptions", 0)
    if full:
        exceptions = 0
        async for _ in _uninvoiced(b, datetime(2000, 1, 1, tzinfo=b.SAST), began):
            exceptions += 1
    await b._db.billing_scheduler.update_one({"_id": CURSOR}, {"$set": {
        "clean_before": (first_open or end).isoformat(), "exceptions": exceptions, "full": full, "at": b._now_utc()}},
        upsert=True)
    if generated or failed:
        logger.info("Invoice reconciliation: %s supplementary invoices, %s failed", generated, failed)
    if exceptions:
        logger.warning("%s charges dated before invoicing began (%s) are on no invoice and are not invoiced "
                       "automatically. Invoice their month from the admin billing page if they should be billed.",
                       exceptions, began.date().isoformat())
    return {"generated": generated, "failed": failed, "exceptions": exceptions, "full": full,
            "from": scan_from.date().isoformat(), "to": end.date().isoformat()}
