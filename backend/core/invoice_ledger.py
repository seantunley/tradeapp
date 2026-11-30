"""Invoice ledger: which invoice billed each charge (#37 RR-1, RR-2).

Every charge (a submission fee, a VIN report, a report or cover fee) is billed on at most one invoice, ever. An
`invoice_allocations` row per charge, unique on its key, is written in the same transaction as the invoice that
bills it. So no charge can be invoiced twice, whatever the period or the concurrency, and "not yet invoiced" is
exact. That is what lets reconciliation find a charge that arrived after its month was invoiced, however late.
Functions take the database so billing's own handle (and the test database) is used."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

logger = logging.getLogger(__name__)

ALLOCATIONS = "invoice_allocations"
BACKFILL_MARKER = "invoice_allocations_v1"


def charge_key(line: dict) -> str:
    """The charge an invoice line bills: its kind and the id of the document that carries the charge."""
    return f"{line.get('type')}:{line.get('source_id')}"


LOOKUP_BATCH = 500


async def already_invoiced(db, lines: list[dict]) -> set[str]:
    """The keys among `lines` that some invoice has already billed.

    With the database guaranteeing every charge key is a string (unique_indexes.STRING_ONLY), one exact look-up on the
    unique index answers it: about 3 ms for 500 keys at 200,000 allocations, where the general Mongo-style `$in`
    (which must also match arrays) scans the table (#37 RR-27). Without the constraint, the general query."""
    import docstore
    from unique_indexes import string_only_constraint
    keys = list({charge_key(li) for li in lines})
    if not keys:
        return set()
    coll = db[ALLOCATIONS]
    pool = await coll._conn_pool()
    async with docstore._acquire(pool) as c:  # the caller's transaction connection when there is one
        if await c.fetchval("SELECT 1 FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2",
                            coll._tbl, string_only_constraint("charge_key")):
            rows = await c.fetch(f"SELECT doc #>> '{{charge_key}}' AS k FROM {coll._tbl} WHERE jsonb_typeof(doc #> "
                                 f"'{{charge_key}}') = 'string' AND doc #>> '{{charge_key}}' = ANY($1::text[])", keys)
            return {r["k"] for r in rows}
    billed: set[str] = set()
    for i in range(0, len(keys), LOOKUP_BATCH):
        rows = await db[ALLOCATIONS].find({"charge_key": {"$in": keys[i:i + LOOKUP_BATCH]}},
                                          {"_id": 0, "charge_key": 1}).to_list(None)
        billed |= {r["charge_key"] for r in rows}
    return billed


def allocation_rows(invoice: dict, lines: list[dict], now: str, indexes: list[int] | None = None) -> list[dict]:
    """One allocation per line, recording which line of the invoice billed the charge (`indexes`, by default the
    lines' positions), so a charge billed twice on one invoice can be told apart from a restarted run (#37 RR-33)."""
    return [{"id": charge_key(li), "charge_key": charge_key(li), "charge_type": li.get("type"),
             "source_id": li.get("source_id"), "invoice_id": invoice["id"], "invoice_reference": invoice["reference"],
             "dealership_id": invoice["dealership_id"], "period_start": invoice["period_start"], "allocated_at": now,
             "line_index": indexes[i] if indexes else i}
            for i, li in enumerate(lines)]


FINDINGS = "invoice_ledger_findings"
APPROVALS = "invoice_ledger_approvals"
APPROVAL_KINDS = ("adjustment", "not_a_charge")
LEDGER_LOCK = "invoice-ledger:reconcile"
# Each kind of charge: where it lives and the time that decides its invoice month (as billing._invoice_line_items).
SOURCES = {"submission": ("submissions", "created_at"), "vin_report": ("vin_report_orders", "completed_at"),
           "report": ("report_orders", "delivered_at"), "cover_fee": ("report_orders", "delivered_at")}


def _kind_of(coll: str, doc: dict) -> str:
    """The canonical kind of the charge a row carries: a report_orders row is a cover fee or a report, never both."""
    if coll == "report_orders":
        return "cover_fee" if doc.get("type") == "cover_offer" else "report"
    return {"submissions": "submission", "vin_report_orders": "vin_report"}[coll]


def _sast_month(iso) -> str | None:
    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(timezone(timedelta(hours=2)))
        return f"{t.year:04d}-{t.month:02d}"
    except ValueError:
        return None


def billed_cents(inv: dict, line: dict) -> int:
    """What the dealer was billed for one line, VAT included."""
    amount = int(line.get("amount_cents") or 0)
    return amount if line.get("vat_inclusive") else round(amount * (1 + float(inv.get("vat_rate_percent", 15)) / 100))


async def _record(db, finding: dict) -> None:
    try:  # deterministic ids as the primary key: a restarted backfill finds its earlier findings already recorded
        await db[FINDINGS].insert_one({"_id": finding["id"], **finding})
    except DuplicateKeyError:
        pass


async def backfill(db, now: str) -> int:
    """Once: allocations for invoices issued before the ledger existed, earliest invoice first (#37 RR-18).

    Restart-safe: an allocation that already points at the same invoice was made by an interrupted earlier run.
    Anything that can't be settled automatically is recorded as a finding and pauses invoicing until every finding
    is resolved and verified (#37 RR-24): a charge found on two invoices (kept on the first), and an invoice line
    with no charge identity."""
    if await db.migrations.find_one({"_id": BACKFILL_MARKER}):
        return 0
    made, doubled, unresolved = 0, [], []
    async for inv in db.dealer_invoices.find({}, {"_id": 0}).sort("generated_at", 1):
        seen: set[str] = set()  # charges an earlier line of this invoice already billed
        for n, li in enumerate(inv.get("line_items") or []):
            base = {"invoice_id": inv["id"], "invoice_reference": inv.get("reference"),
                    "dealership_id": inv.get("dealership_id"), "line_index": n, "billed_cents": billed_cents(inv, li),
                    "line_type": li.get("type"), "amount_cents": int(li.get("amount_cents") or 0),
                    "period": str(inv.get("period_start") or "")[:7],
                    "description": li.get("description") or li.get("type") or "line", "found_at": now}
            if not li.get("source_id"):
                unresolved.append(f"{inv.get('reference')}: {base['description']}")
                await _record(db, {"id": f"line:{inv['id']}:{n}", "kind": "unresolved", **base})
                continue
            row = allocation_rows(inv, [li], now, [n])[0]
            repeated = row["charge_key"] in seen
            seen.add(row["charge_key"])
            try:
                await db[ALLOCATIONS].insert_one(row)
                made += 1
            except DuplicateKeyError:
                held = await db[ALLOCATIONS].find_one({"charge_key": row["charge_key"]}, {
                    "_id": 0, "invoice_id": 1, "invoice_reference": 1, "line_index": 1}) or {}
                # Restart work only if this very line made it (allocations made before line indexes were recorded:
                # the first line of this invoice billing that charge); another line, even on the same invoice, bills
                # it a second time (#37 RR-33).
                restart = held.get("invoice_id") == inv["id"] and not repeated and held.get("line_index", n) == n
                if not restart:
                    doubled.append(f"{row['charge_key']} on {held.get('invoice_reference')} and {inv.get('reference')}")
                    # One finding per line: a charge three times on one invoice is two findings (#37 RR-35).
                    await _record(db, {"id": f"dup:{row['charge_key']}:{inv['id']}:{n}", "kind": "doubled",
                                       "charge_key": row["charge_key"], "kept_on": held.get("invoice_reference"), **base})
    await db.migrations.insert_one({"_id": BACKFILL_MARKER, "at": now, "allocations": made, "doubled": doubled,
                                    "unresolved": unresolved, "reconciled": not (doubled or unresolved)})
    if doubled or unresolved:
        logger.error("Invoicing is paused: %s charges are on more than one invoice and %s invoice lines have no charge "
                     "identity. Resolve each finding (GET /api/admin/billing/ledger), then POST "
                     "/api/admin/billing/ledger/reconciled.", len(doubled), len(unresolved))
    return made


async def billing_paused(db) -> str | None:
    """Why invoicing must not run yet, or None."""
    m = await db.migrations.find_one({"_id": BACKFILL_MARKER}, {"_id": 0}) or {}
    if m and not m.get("reconciled", True):
        open_ = await db[FINDINGS].count_documents({"resolution": {"$exists": False}})
        return (f"Invoicing is paused until the invoice ledger is reconciled: {open_} of "
                f"{len(m.get('doubled') or []) + len(m.get('unresolved') or [])} findings still to resolve "
                "(see GET /api/admin/billing/ledger).")
    return None


async def ledger_status(db) -> dict:
    status = await db.migrations.find_one({"_id": BACKFILL_MARKER}, {"_id": 0}) or {"reconciled": True,
                                                                                      "note": "no backfill needed"}
    status["findings"] = await db[FINDINGS].find({}, {"_id": 0}).sort("id", 1).to_list(None)
    status["approvals"] = await db[APPROVALS].find({}).sort("at", 1).to_list(None)
    return status


async def approve(db, finding_id: str, *, kind: str, document_reference: str, note: str, by: str, now: str,
                  charge_key: str | None = None, amount_cents: int | None = None) -> dict:
    """A finance approval for one finding, recorded once and never edited (#37 RR-33, RR-35): that the line is
    billed by one exact charge at one exact amount despite differing from it (`adjustment`: charge_key and the charge's
    amount), or that the line, at its exact amount, bills no tracked charge (`not_a_charge`), with the document it
    rests on. Only a designated finance approver (users.finance_approver, set by the owner) can approve, and a
    resolution can rely on it only if someone else resolves. Such resolutions are labelled manual, never verified."""
    if kind not in APPROVAL_KINDS:
        raise Unverified(f"An approval is one of: {', '.join(APPROVAL_KINDS)}.")
    if len(document_reference.strip()) < 5 or len(note.strip()) < 10:
        raise Unverified("An approval needs the document it rests on and a note of what it approves.")
    if not await db.users.find_one({"id": by, "finance_approver": True}, {"_id": 1}):
        raise Unverified("Only a designated finance approver can approve a ledger exception.")
    f = await db[FINDINGS].find_one({"id": finding_id}, {"_id": 0})
    if not f:
        raise Unverified("No such finding.")
    if amount_cents is None or (kind == "adjustment" and not charge_key):
        raise Unverified("An approval names exactly what it approves: the amount, and for an adjustment the charge.")
    if kind == "not_a_charge" and int(amount_cents) != int(f.get("amount_cents") or 0):
        raise Unverified("A not_a_charge approval must be for the line's exact amount.")
    doc = {"_id": f"approval:{finding_id}:{kind}", "finding_id": finding_id, "kind": kind,
           "charge_key": charge_key if kind == "adjustment" else None, "amount_cents": int(amount_cents),
           "document_reference": document_reference.strip(), "note": note.strip(), "by": by, "at": now}
    try:
        await db[APPROVALS].insert_one(doc)
    except DuplicateKeyError:
        raise Unverified("This finding already has that approval; approvals are not changed.") from None
    return doc


class Unverified(ValueError):
    """A resolution the records don't support."""


async def _refund_left(db, refund: dict, finding_id: str) -> int:
    used = 0
    async for f in db[FINDINGS].find({"resolution.refund_id": refund["id"]}, {"_id": 0, "id": 1, "billed_cents": 1}):
        used += 0 if f["id"] == finding_id else int(f.get("billed_cents") or 0)
    return int(refund.get("amount_cents") or 0) - used


async def _approval(db, f: dict, kind: str, how: dict, charge: dict | None = None) -> None:
    """The finance approval this resolution relies on must exist for this finding and kind, approve exactly this
    charge and amount (#37 RR-35), come from a designated finance approver, and be someone else's."""
    a = await db[APPROVALS].find_one({"_id": f"approval:{f['id']}:{kind}"})
    if not a:
        raise Unverified(f"This needs a finance approval ({kind}) for the finding, recorded with "
                         f"POST /api/admin/billing/ledger/findings/{f['id']}/approvals.")
    if kind == "adjustment" and (a.get("charge_key") != how.get("charge_key")
                                 or int(a.get("amount_cents", -1)) != int((charge or {}).get("billing_charge_cents") or 0)):
        raise Unverified("The approval is for a different charge or amount.")
    if kind == "not_a_charge" and int(a.get("amount_cents", -1)) != int(f.get("amount_cents") or 0):
        raise Unverified("The approval is for a different amount.")
    if not await db.users.find_one({"id": a.get("by"), "finance_approver": True}, {"_id": 1}):
        raise Unverified("The approver is no longer a designated finance approver.")
    if a.get("by") == how.get("by"):
        raise Unverified("The approval must be someone else's: one person can't approve and apply an exception.")


async def _verify_allocation(db, f: dict, how: dict, recheck: bool) -> None:
    ctype, _, source = (how.get("charge_key") or "").partition(":")
    if ctype not in SOURCES:
        raise Unverified(f"{how.get('charge_key')} is not a charge key.")
    coll, when = SOURCES[ctype]
    charge = await db[coll].find_one({"id": source}, {"_id": 0})
    if not charge or charge.get("dealership_id") != f["dealership_id"] or not int(charge.get("billing_charge_cents") or 0) \
            or charge.get("retracted") is True:
        raise Unverified(f"{how.get('charge_key')} is not a charge of this dealership.")
    canonical = _kind_of(coll, charge)
    if canonical != ctype:  # e.g. a cover fee claimed as a report: one row, one key (#37 RR-30)
        raise Unverified(f"That row is a {canonical} charge: use {canonical}:{source}.")
    claimed = await db[FINDINGS].find_one({"resolution.charge_key": how["charge_key"], "id": {"$ne": f["id"]}}, {"_id": 0, "id": 1})
    if claimed:
        raise Unverified(f"{how['charge_key']} already resolves finding {claimed['id']}.")
    held = await db[ALLOCATIONS].find_one({"charge_key": how["charge_key"]}, {"_id": 0, "invoice_id": 1})
    if held and not (recheck and held.get("invoice_id") == f["invoice_id"]):
        raise Unverified(f"{how['charge_key']} is already billed on an invoice.")  # even this one: not twice
    mismatch = [what for what, ok in (
        ("amount", int(charge["billing_charge_cents"]) == int(f.get("amount_cents") or -1)),
        ("month", _sast_month(charge.get(when)) == f.get("period")),
        ("kind", f.get("line_type") in (None, ctype))) if not ok]
    if mismatch:
        try:
            await _approval(db, f, "adjustment", how, charge)
        except Unverified as e:
            raise Unverified(f"The charge doesn't match the line ({', '.join(mismatch)}). {e}") from None


async def _verify(db, f: dict, how: dict, recheck: bool = False) -> None:
    """Raise Unverified unless the records show the finding is dealt with (#37 RR-24, RR-30). `recheck`: at sign-off,
    when the allocation this resolution wrote is expected to be there."""
    kind = how.get("resolution")
    if f["kind"] == "unresolved" and kind == "allocated":
        await _verify_allocation(db, f, how, recheck)
    elif f["kind"] == "unresolved" and kind == "not_a_charge":
        await _approval(db, f, "not_a_charge", how)  # an assertion alone isn't enough
    elif f["kind"] == "doubled" and kind == "credited":
        refund = await db.deposit_refunds.find_one({"id": how.get("refund_id"), "dealership_id": f["dealership_id"]},
                                                   {"_id": 0, "id": 1, "amount_cents": 1, "recorded_at": 1})
        if not refund:
            raise Unverified("No refund with that id for this dealership.")
        if str(refund.get("recorded_at") or "") < str(f.get("found_at") or ""):
            raise Unverified("The refund was recorded before this finding, so it can't be the correction for it.")
        if await _refund_left(db, refund, f["id"]) < int(f.get("billed_cents") or 0):
            raise Unverified("The refund does not cover the duplicated amount (less what other findings already use).")
    else:
        raise Unverified(f"A {f['kind']} finding can't be resolved as {kind}.")


async def resolve(db, finding_id: str, how: dict, *, by: str, now: str) -> dict:
    """Resolve one finding, once, after checking the records support it. Serialised with every other resolution
    and the sign-off by one lock, with the checks inside the same transaction as the writes, so two findings can't
    claim one charge or one refund (#37 RR-30). An allocation is written to the ledger, so that charge can never be
    billed again. Resolutions are not edited afterwards."""
    import docstore
    async with docstore.transaction(db):
        await docstore.lock(LEDGER_LOCK)
        f = next(iter(await db[FINDINGS].find_locked({"id": finding_id})), None)
        if not f:
            raise Unverified("No such finding.")
        if f.get("resolution"):
            raise Unverified("This finding is already resolved.")
        how = {**how, "by": by, "at": now}
        await _verify(db, f, how)
        approved = await db[APPROVALS].count_documents({"finding_id": finding_id})
        # What the resolution rests on: the records alone, or a manual finance approval (#37 RR-33).
        how["basis"] = "manual approval" if (how["resolution"] == "not_a_charge" or (
            how["resolution"] == "allocated" and approved)) else "records"
        if how["resolution"] == "allocated":
            inv = await db.dealer_invoices.find_one({"id": f["invoice_id"]}, {"_id": 0})
            ctype, _, source = how["charge_key"].partition(":")
            await db[ALLOCATIONS].insert_one(allocation_rows(inv, [{"type": ctype, "source_id": source}], now,
                                                             [f["line_index"]])[0])
        await db[FINDINGS].update_one({"id": finding_id}, {"$set": {"resolution": how}})
    return await db[FINDINGS].find_one({"id": finding_id}, {"_id": 0})


async def mark_reconciled(db, *, by: str, note: str, now: str) -> list[str]:
    """Lift the pause, but only once every finding the backfill reported has a record, is resolved, and its
    resolution still checks out (a refund since removed, or an allocation since moved, fails it). Done under the
    ledger lock in one transaction, so nothing changes between the checks and the sign-off (#37 RR-30). Returns what
    is outstanding; empty when lifted."""
    import docstore
    async with docstore.transaction(db):
        await docstore.lock(LEDGER_LOCK)
        marker = await db.migrations.find_one({"_id": BACKFILL_MARKER, "reconciled": False})
        if not marker:
            return ["There is nothing to reconcile."]
        outstanding = []
        reported = len(marker.get("doubled") or []) + len(marker.get("unresolved") or [])
        findings = await db[FINDINGS].find({}, {"_id": 0}).sort("id", 1).to_list(None)
        if len(findings) < reported:
            outstanding.append(f"Only {len(findings)} of the {reported} findings are recorded: the missing ones must be "
                               "recorded and resolved before invoicing can resume.")
        for f in findings:
            if not f.get("resolution"):
                outstanding.append(f"{f['id']}: not resolved")
                continue
            try:
                await _verify(db, f, f["resolution"], recheck=True)
                if f["resolution"]["resolution"] == "allocated" and not await db[ALLOCATIONS].find_one(
                        {"charge_key": f["resolution"]["charge_key"], "invoice_id": f["invoice_id"]}):
                    raise Unverified("its allocation is missing")
            except Unverified as e:
                outstanding.append(f"{f['id']}: {e}")
        if outstanding:
            return outstanding
        await db.migrations.update_one({"_id": BACKFILL_MARKER, "reconciled": False}, {"$set": {
            "reconciled": True, "reconciled_by": by, "reconciled_at": now, "reconciliation_note": note}})
    return []
