"""Daily reconciliation: invoice every charge no invoice has billed yet, however late it arrived (#37 RR-1, RR-17),
in bounded work (#37 RR-27).

Charges are read one SAST month at a time, in pages of PAGE ordered by id within the month's date-index range, and
each page is checked against the invoice ledger, so memory holds one page whatever the history. A cursor records
the month before which every charge was found invoiced. A daily run re-checks from one month before it (a charge
committed just after its month was checked lands there). A full sweep from the month invoicing began runs on the
first run of each month, again daily until one succeeds, and whenever there is no cursor yet; it also counts the
charges from before invoicing began, which are reported to an admin, never invoiced automatically. Charges that
can't be keyed or billed (no string id, no dealership) are reported, never silently skipped."""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import AsyncIterator, Optional

from core import invoice_ledger

logger = logging.getLogger(__name__)

PAGE = 500
CURSOR = "reconcile_cursor"
EXCEPTIONS = "billing_exceptions"  # the durable register of charges reconciliation can't invoice (#37 RR-34)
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


# Exactly what now_utc() writes (datetime.isoformat in UTC): the month windows compare text, so only one spelling of a
# UTC instant sorts correctly against their boundaries (#37 RR-41).
CANONICAL_UTC = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?\+00:00")


def valid_charge_date(v) -> bool:
    """A real timestamp, from 2000 on, in the app's own canonical UTC form (#37 RR-37, RR-39, RR-41). Not text that
    only sorts like one (2026-02-30, 2026-11-XX), and not naive, date-only, another offset, "Z", a space separator or
    a compact date: the month windows compare text against UTC boundaries, so "2026-11-30T23:30:00+02:00" (a November
    charge in SAST) would sort into December. The app writes now_utc(); anything else (imported or edited history) is
    registered for an admin to correct."""
    if not isinstance(v, str) or not CANONICAL_UTC.fullmatch(v):
        return False
    try:
        return datetime.fromisoformat(v).year >= 2000
    except ValueError:
        return False


def _entry(coll: str, d: dict, reason: str) -> dict:
    """A register entry, with what it takes to look the record up again and re-check it directly."""
    if isinstance(d.get("id"), str):
        return {"key": f"{coll}:{d['id']}", "coll": coll, "lookup": {"id": d["id"]}, "reason": reason}
    return {"key": f"{coll}:_id:{d.get('_id')}", "coll": coll, "lookup": {"_id": d.get("_id")}, "reason": reason}


async def _uninvoiced(b, start: datetime, end: datetime, malformed: list, known: set) -> AsyncIterator[str]:
    """The dealership of each charge in [start, end) that no invoice has billed, read a page at a time. A charge
    the pages can't key, date or bill (no string id, a charge date that isn't a real timestamp, no dealership, or a
    dealership that doesn't exist) is added to `malformed`, never silently skipped (#37 RR-31, RR-34, RR-37)."""
    window = {"$gte": b._utc_iso(start), "$lt": b._utc_iso(end)}
    for coll, field, extra in CHARGES:
        base = {"billing_charge_cents": {"$gt": 0}, field: window, **extra}
        # Every one, never a truncated sample (#37 RR-36): only the internal id is read, and such rows are rare.
        async for d in b._db[coll].find({**base, "id": {"$not": {"$type": "string"}}}, {"_id": 1}):
            malformed.append(_entry(coll, d, "a charge with no usable id"))
        last = None
        while True:
            # Keyset on id: order within the month doesn't matter, and one sort key lets docstore sort in SQL on the
            # month's date-index range (#37 RR-27).
            flt = {**base, "id": {"$type": "string", **({"$gt": last} if last is not None else {})}}
            page = await b._db[coll].find(flt, {"_id": 0, "id": 1, "dealership_id": 1, "type": 1, field: 1}).sort(
                "id", 1).limit(PAGE).to_list(PAGE)
            lines = [{"type": _kind(coll, d), "source_id": d.get("id")} for d in page]
            billed = await invoice_ledger.already_invoiced(b._db, lines)
            for d, li in zip(page, lines):
                if invoice_ledger.charge_key(li) in billed:
                    continue
                did = d.get("dealership_id")
                if not valid_charge_date(d.get(field)):  # sorts inside the month but isn't a real date (#37 RR-37)
                    malformed.append(_entry(coll, d, f"a charge with no usable charge date ({field}: {d.get(field)!r})"))
                elif isinstance(did, str) and did in known:
                    yield did
                else:
                    malformed.append(_entry(coll, d, f"an uninvoiced charge for dealership {did!r}, which doesn't exist"
                                            if did else "an uninvoiced charge with no dealership"))
            if len(page) < PAGE:
                break
            last = page[-1].get("id")


async def _undated(b, malformed: list, now: datetime) -> None:
    """Charges outside every month's window because their charge date is missing, not a string, before 2000, or in
    the future (an unparseable text sorts there too): added to `malformed`, never silently left out (#37 RR-36). The
    date conditions are served by SQL (type check, date index), so only the strays are read."""
    future = b._utc_iso(now + timedelta(days=1))
    for coll, field, extra in CHARGES:
        for cond in ({"$not": {"$type": "string"}}, {"$type": "string", "$lt": "2000-01-01"}, {"$type": "string", "$gt": future}):
            async for d in b._db[coll].find({"billing_charge_cents": {"$gt": 0}, field: cond, **extra}, {"_id": 1, "id": 1, field: 1}):
                malformed.append(_entry(coll, d, f"a charge with no usable charge date ({field}: {d.get(field)!r})"))


async def _problem(b, coll: str, doc: dict | None, known: set, now: datetime) -> str | None:
    """Why this record still can't be invoiced, checked directly, or None if it no longer is a problem: fixed, no
    longer a charge, or invoiced (#37 RR-37)."""
    field, extra = next((f, x) for c, f, x in CHARGES if c == coll)
    try:
        if not doc or int(doc.get("billing_charge_cents") or 0) <= 0 or (extra and doc.get("retracted") is True):
            return None
    except (TypeError, ValueError):
        return None
    if not isinstance(doc.get("id"), str):
        return "a charge with no usable id"
    v = doc.get(field)
    if not valid_charge_date(v) or v > b._utc_iso(now + timedelta(days=1)):
        return f"a charge with no usable charge date ({field}: {v!r})"
    if await invoice_ledger.already_invoiced(b._db, [{"type": _kind(coll, doc), "source_id": doc["id"]}]):
        return None
    did = doc.get("dealership_id")
    if not (isinstance(did, str) and did in known):
        return f"an uninvoiced charge for dealership {did!r}, which doesn't exist" if did else "an uninvoiced charge with no dealership"
    return None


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
    this_month = f"{now.year:04d}-{now.month:02d}"
    # A full sweep each month until one succeeds: from the 1st, or the first run after it if the service was down,
    # retried daily while one fails (#37 RR-31).
    full = (not cursor or cursor.get("full_sweep_month") != this_month) if full is None else full
    scan_from = began
    if not full:
        clean = datetime.fromisoformat(cursor["clean_before"]).astimezone(b.SAST)
        scan_from = max(began, _month_start(clean - timedelta(days=1), b.SAST))
    generated = failed = 0
    first_open = None
    malformed: list = []
    started = b._now_utc()
    # ponytail: every dealership id in memory, fine for thousands; query per charge if it ever grows past that
    known = {d["id"] async for d in b._db.dealerships.find({}, {"_id": 0, "id": 1}) if isinstance(d.get("id"), str)}
    month = scan_from
    while month < end:
        dealers = {d async for d in _uninvoiced(b, *b._period_bounds(month.year, month.month), malformed, known)}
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
        async for _ in _uninvoiced(b, datetime(2000, 1, 1, tzinfo=b.SAST), began, malformed, known):
            exceptions += 1
        await _undated(b, malformed, now)
    # The register keeps each problem charge until a full sweep no longer finds it; a daily run, which sees only
    # recent months, adds to it but never clears it (#37 RR-34).
    for m in malformed:
        await b._db[EXCEPTIONS].update_one({"_id": m["key"]}, {
            "$set": {"reason": m["reason"], "coll": m["coll"], "lookup": m["lookup"], "last_seen": started, "open": True},
            "$setOnInsert": {"first_seen": started}}, upsert=True)
    # An entry this run didn't see is closed only after its record is re-checked directly: a scan that didn't
    # cover it (the current month, a daily run's range) proves nothing about it (#37 RR-37).
    async for e in b._db[EXCEPTIONS].find({"open": True, "last_seen": {"$lt": started}}):
        if not e.get("coll") or not e.get("lookup"):
            continue  # nothing to re-check it with: left open for an admin
        reason = await _problem(b, e["coll"], await b._db[e["coll"]].find_one(e["lookup"], {"_id": 0}), known, now)
        if reason:
            await b._db[EXCEPTIONS].update_one({"_id": e["_id"]}, {"$set": {"reason": reason, "last_checked": started}})
        else:
            await b._db[EXCEPTIONS].update_one({"_id": e["_id"]}, {"$set": {"open": False, "cleared_at": started}})
    open_count = await b._db[EXCEPTIONS].count_documents({"open": True})
    done = {"clean_before": (first_open or end).isoformat(), "exceptions": exceptions, "full": full,
            "open_exceptions": open_count, "at": started}
    if full and not failed:
        done["full_sweep_month"] = this_month
    await b._db.billing_scheduler.update_one({"_id": CURSOR}, {"$set": done}, upsert=True)
    if open_count:
        logger.error("Invoice reconciliation: %s charges can't be invoiced (no usable id, or no existing dealership). "
                     "See GET /api/admin/billing/reconcile-exceptions.", open_count)
    if generated or failed:
        logger.info("Invoice reconciliation: %s supplementary invoices, %s failed", generated, failed)
    if exceptions:
        logger.warning("%s charges dated before invoicing began (%s) are on no invoice and are not invoiced "
                       "automatically. Invoice their month from the admin billing page if they should be billed.",
                       exceptions, began.date().isoformat())
    return {"generated": generated, "failed": failed, "exceptions": exceptions, "full": full,
            "malformed": [f"{m['key']}: {m['reason']}" for m in malformed], "open_exceptions": open_count,
            "from": scan_from.date().isoformat(), "to": end.date().isoformat()}
