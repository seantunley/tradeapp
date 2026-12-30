"""Invoice records, manual payments and the month-end check (#872).

**Records.** Lago's invoice webhooks keep one small `billing_invoices` row per finalised invoice (id = Lago's id): number,
payer, period, the lines (name, units, amount), subtotal, VAT, total, due date, state, paid amount and the issued, paid,
overdue and voided times. Nothing else of Lago's payload is kept, and no PDF: the dealer screens read only these rows,
never Lago. `finalised()` is the one place a new invoice arrives (the sealed PDF, #864, is wired in there).

**Due date.** Issued on the 1st, due on the 7th: the issuing date plus config.NET_PAYMENT_TERM_DAYS, the term Lago is
given on every customer (clients._payer), so Lago and TradeAPP agree.

**Month-end check.** Lago v1.57.0 bills an event only into the period still open when it arrives: once a period is
invoiced, a late event is kept but never billed. Lago's grace period (draft invoices that still take events) would fix
that, but it is a licensed feature: every path that sets `invoice_grace_period` checks `License.premium?`
(Customers::UpsertFromApiService#assign_premium_attributes, upsert_from_api_service.rb:210-214; CreateService:186-190;
BillingEntities::UpdateInvoiceIssuingDateSettingsService:42; Organizations::UpdateService:64). So after each invoice
TradeAPP counts its own charges for that payer and period, item by item, against the invoice's units. Any that are missing
are sent again as new events (`<key>:late`, dated now), which Lago bills on the payer's next invoice at the payer's own
prices; the invoice is marked and the owner told. A charge is never dropped silently.

**Payments.** An admin records a payment (cents, date, reference). TradeAPP keeps it and the invoice's paid amount; paid
in full, the invoice is paid and a hold for it lifted at once. Lago is told off the request path (dunning.py): unlicensed,
v1.57.0 can only mark an invoice paid, by `PUT /invoices/:id {payment_status: "succeeded"}` (Api::V1::InvoicesController
#update_params, invoices_controller.rb:342-351; Invoices::UpdateService has no licence check). Its payments API (POST
/payments) answers 403 without a licence (Payments::ManualCreateService#check_preconditions, manual_create_service.rb:80),
so a part payment lives in TradeAPP only. Xero matching later records payments through record_payment().

**Reversals (#1615).** A payment recorded by mistake is taken off with reverse_payment(), which undoes all that recording
it did: the amount, the paid state (here and in Lago, by the same PUT with "pending"), the credits and the lifted hold.
It leaves `billing_payments` and is kept on its invoice (`reversed_payments`), so nothing that adds payments up has to
know about reversals. Lago's messages arrive late, out of order and while it is being asked, so "paid" on an invoice
reopened here counts only once Lago is known to have shown it unpaid (`lago_unpaid_at`) before that; see _settle()."""
from __future__ import annotations

import logging
import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException

import docstore
import governance
from core import notify_outbox
from core.db import db
from core.util import now_utc

from billing import capture, config, credits, items, notices, suspension

logger = logging.getLogger(__name__)

COLL, PAYMENTS, PDFS = "billing_invoices", "billing_payments", "billing_invoice_pdfs"  # PDFS: {id, pdf}, read only to serve one
# Everything read or written inside these transactions (the notices read the payer's client, dealerships and managers; a
# paid credit invoice adds its credits, #1479).
TABLES = (COLL, PAYMENTS, PDFS, suspension.COLL, capture.CHARGES, notify_outbox.COLL, "billing_state", "billing_clients",
          "dealer_groups", "dealerships", "users", governance.TRASH_COLLECTION, *credits.TABLES)
# A credit invoice (#1479) carries `credit_request` and `credits`. It is never reminded of and never puts its payer on
# hold: its credits are only added once it is paid, so an unpaid one owes nothing that was received.
NOT_CREDITS = {"credit_request": None}
WAKE = {"fn": None}  # set by the dunning loop: Lago has something to be told
LIST_FIELDS = {"_id": 0, "lines": 0, "lago_updated_at": 0, "lago_mark": 0, "lago_mark_until": 0,
               "paid_by": 0, "reversed_payments": 0, "reversals": 0, "credits_back": 0, "lago_unpaid_at": 0, "lago_from": 0,
               "lago_rev": 0, "chase_from": 0}


def _wake() -> None:
    if WAKE["fn"]:
        WAKE["fn"]()


async def lock(invoice_id: str) -> None:
    """One change to an invoice at a time, until the transaction ends: a webhook, a recorded payment and a credit
    request being linked to it (#1479) each see what the one before did, even before the invoice's row exists."""
    await docstore.lock(f"billing-invoice:{invoice_id}")


async def lock_payer(payer: str) -> None:
    """One change to a payer's hold for an unpaid invoice at a time, until the transaction ends. Always after lock()."""
    await docstore.lock(f"billing-payer:{payer}")


def _int(v) -> int:
    try:
        return int(round(float(v or 0)))
    except (TypeError, ValueError):
        return 0


def trim(inv: dict) -> dict:
    """The fields TradeAPP keeps of Lago's invoice (V1::InvoiceSerializer with fees and billing_periods)."""
    period = next(iter(inv.get("billing_periods") or []), {}) or {}
    lines = []
    for f in inv.get("fees") or []:
        item = f.get("item") or {}
        units, amount = float(f.get("units") or 0), _int(f.get("amount_cents"))
        if not units and not amount:
            continue
        lines.append({"type": str(item.get("type") or "")[:20], "code": str(item.get("code") or "")[:60],
                      "name": str(item.get("invoice_display_name") or item.get("name") or "")[:120],
                      "units": units, "amount_cents": amount, "vat_cents": _int(f.get("taxes_amount_cents"))})
    issued = str(inv.get("issuing_date") or "")[:10]
    row = {
        "id": str(inv["lago_id"]), "number": str(inv.get("number") or "")[:40],
        "payer": str((inv.get("customer") or {}).get("external_id") or "")[:60],
        "type": str(inv.get("invoice_type") or "")[:20], "currency": str(inv.get("currency") or config.CURRENCY)[:3],
        "period_from": period.get("charges_from_datetime") or period.get("subscription_from_datetime"),
        "period_to": period.get("charges_to_datetime") or period.get("subscription_to_datetime"),
        "issuing_date": issued,
        "due_date": (date.fromisoformat(issued) + timedelta(days=config.NET_PAYMENT_TERM_DAYS)).isoformat() if issued else None,
        "lines": lines[:200], "subtotal_cents": _int(inv.get("fees_amount_cents")),
        "vat_cents": _int(inv.get("taxes_amount_cents")), "total_cents": _int(inv.get("total_amount_cents")),
        "lago_status": str(inv.get("status") or "")[:20], "lago_payment_status": str(inv.get("payment_status") or "")[:20],
        "lago_updated_at": str(inv.get("updated_at") or ""),
    }
    # Not every webhook carries everything (invoice.payment_status_updated has no billing_periods): what a payload leaves
    # out is left out here too, so the stored copy keeps it.
    if "billing_periods" not in inv:
        row.pop("period_from"), row.pop("period_to")
    if "fees" not in inv:
        row.pop("lines")
    return row


def _settle(old: dict, row: dict, sure: bool) -> tuple[bool, dict]:
    """An open invoice whose payment was reversed here (#1615), and a copy of it from Lago: whether that copy pays it, and the
    marks to keep. A "paid" copy may only be the payment that was taken back, so it counts only once Lago is known to have
    shown the invoice unpaid after that payment, and later than then.
    `lago_unpaid_at`: when Lago showed it unpaid; "" until that is known, "unknown" when it is but not from when.
    `lago_from`: the time of Lago's copy that still had the reversed payment (dunning._tell_unpaid). Any later "unpaid" is
    the reversal, or the owner's correction after Lago refused it, however late or out of order it arrives.
    `lago_rev`: counts the copies seen, so an answer from Lago that a webhook overtook is not used.
    What the times can't settle is asked of Lago (`lago_mark` "verify", dunning.verify). `sure`: this is its answer."""
    told, since, at = old["lago_unpaid_at"], old.get("lago_from"), row["lago_updated_at"]
    paid, mark, newest = row["lago_payment_status"] == "succeeded", old.get("lago_mark"), old.get("lago_updated_at", "")
    marks: dict = {"lago_rev": int(old.get("lago_rev") or 0) + 1}
    if sure:
        if paid and not told:  # still the reversed payment, for all that is known: the owner has been asked to correct it
            return False, {**marks, "lago_mark": "refused"}
        return paid, {**marks, "lago_mark": "done", "lago_mark_error": None, **({} if paid else {"lago_unpaid_at": at or "unknown"})}
    if not paid:
        if not told and since and at > since:
            marks["lago_unpaid_at"] = at
        if not told and mark == "refused" and (not at or at >= (since or "")):
            marks["lago_mark"] = "verify"  # corrected by hand, it seems, and perhaps paid since
        return False, marks
    dated = at and told != "unknown"
    if not told or (dated and at < told):
        return False, marks
    if dated and at > told and at >= newest:
        return True, {**marks, "lago_mark": "done"}
    if mark in ("done", "verify"):  # else mark_paid is still asking, and sees that lago_rev moved
        marks["lago_mark"] = "verify"
    return False, marks


async def apply(webhook_type: str, inv: dict, asked: int | None = None) -> None:
    """One invoice webhook, inside the receiver's transaction: a small upsert, and its consequences (notices, a hold
    lifted). Drafts and other customers' invoices are ignored; an older copy never overwrites a newer one. `asked`: the
    invoice's `lago_rev` when the jobs loop asked Lago for this copy, to settle a doubt (_settle)."""
    if not isinstance(inv, dict) or not inv.get("lago_id"):
        return
    row = trim(inv)
    if not row["payer"].startswith(("grp-", "dlr-")) or row["lago_status"] not in ("finalized", "voided"):
        return
    await lock(row["id"])
    old = await db[COLL].find_one({"id": row["id"]}, {"_id": 0, "lago_updated_at": 1, "state": 1, "paid_cents": 1, "check": 1,
                                                      "period_from": 1, "period_to": 1, "lines": 1, "credit_request": 1,
                                                      "credits": 1, "credits_back": 1, "reversals": 1, "lago_mark": 1,
                                                      "lago_unpaid_at": 1, "lago_from": 1, "lago_rev": 1})
    reopened, sure = bool(old) and old.get("state") == "open" and old.get("lago_unpaid_at") is not None, asked is not None
    if sure and not (reopened and old.get("lago_mark") == "verify" and int(old.get("lago_rev") or 0) == asked):
        return  # settled, or overtaken by a webhook, while Lago answered: still marked, it is asked again
    paid, marks = _settle(old, row, sure) if reopened else (row["lago_payment_status"] == "succeeded", {})
    if marks.get("lago_mark") == "verify":
        docstore.after_commit(_wake)
    # A payload without billing_periods (payment status) leaves the invoice incomplete: no month-end check or PDF until
    # the period arrives, from invoice.created (Lago may deliver it later) or a fetch by the jobs loop (dunning.py).
    complete = "period_from" in row
    if old and not sure and old.get("lago_updated_at", "") > row["lago_updated_at"]:
        await _backfill(old, row, marks)  # an older copy: its state is stale, but what the stored one lacks is still true
        return
    now = now_utc()
    if row["lago_status"] == "voided":
        row.update(state="void", voided_at=now, **({"lago_mark": "done"} if (old or {}).get("lago_mark") == "verify" else {}))  # nothing to settle
    elif (old or {}).get("state") == "paid":
        row["state"] = "paid"
    else:
        row.update(marks, state="paid" if paid else "open")
    row["lago_updated_at"] = max(row["lago_updated_at"], (old or {}).get("lago_updated_at", ""))
    if webhook_type == "invoice.payment_overdue":
        row["overdue_at"] = now
    sets = {k: v for k, v in row.items()}
    if not old:
        sets.update(issued_at=now, paid_cents=0, check="pending" if complete else "incomplete")
    elif complete and old.get("check") == "incomplete":
        sets["check"] = "pending"
        docstore.after_commit(_wake)
    await db[COLL].update_one({"id": row["id"]}, {"$set": sets}, upsert=True)
    if row["state"] == "paid" and (old or {}).get("state") != "paid":
        await db[COLL].update_one({"id": row["id"], "paid_at": None}, {"$set": {"paid_at": now, "paid_by": "lago"}})
        inv_now = {**row, "paid_cents": (old or {}).get("paid_cents", 0),
                   **{k: (old or {}).get(k) for k in ("credit_request", "credits", "credits_back", "reversals")}}
        await _paid(inv_now, row["total_cents"] - inv_now["paid_cents"], "lago")
    elif row["state"] == "void":
        await _release(row, "lago")  # nothing is owed on it any more
    if not old:
        await finalised(row)


async def _backfill(old: dict, row: dict, marks: dict) -> None:
    """Fields the stored invoice lacks, from a copy that is older but has them (invoice.created delivered after a
    payment-status update), and what it settles about a reversal (_settle). Its state, amounts and dates are never taken:
    the stored copy is newer."""
    fills = {**marks, **{k: row[k] for k in ("period_from", "period_to", "lines") if k in row and not old.get(k)}}
    if not fills:
        return
    if "period_from" in fills and old.get("check") == "incomplete":
        fills["check"] = "pending"
        docstore.after_commit(_wake)
    await db[COLL].update_one({"id": row["id"]}, {"$set": fills})


async def finalised(inv: dict) -> None:
    """A new invoice from Lago. The month-end check runs off the request path (dunning.py); the sealed invoice PDF and its
    email (#864) are added here."""
    docstore.after_commit(_wake)


def ref(inv: dict, start: str | None = None) -> str:
    """A notice's once-only reference: the invoice's id (or `start`), and a new one after each reversal, so a client is
    told again when the invoice is paid, or put on hold, again."""
    n = int(inv.get("reversals") or 0)
    return f"{start or inv['id']}:r{n}" if n else start or inv["id"]


async def _paid(inv: dict, paid_now: int, by: str) -> None:
    """An invoice has just been paid in full: the client and the owner are told, and the payer's hold is lifted
    (_release). A credit invoice adds its credits now, once (#1479). An invoice for nothing (Lago issues one already
    paid) had no payment, so nobody is thanked for one."""
    await credits.purchased(inv, by)
    if paid_now > 0:
        await notices.to_client("paid", inv["payer"], {**inv, "state": "paid", "_paid_now": paid_now}, f"{ref(inv)}:full")
        await notices.to_owner("paid", f"{ref(inv)}:full", f"Invoice {inv.get('number')} paid in full",
                               [f"{inv['payer']} paid invoice {inv.get('number')}: {notices.rands(inv.get('total_cents'))} in all."])
    await _release(inv, by)


async def _release(inv: dict, by: str) -> None:
    """An invoice is no longer owed (paid, or voided in Lago): the payer's hold for an unpaid invoice is lifted, unless
    another invoice of theirs would put them on hold today: past its hold date, not waived by an admin, and not reopened
    since the last daily run (`chase_from`). A hold an admin set stays. One of the payer's invoices at a
    time: of two settled at the same moment, the second sees the first's as settled and lifts the hold (#1499)."""
    await lock_payer(inv["payer"])
    hold = await suspension.state(inv["payer"])
    if not hold or hold.get("reason") != "unpaid":
        return
    from billing.dunning import today_sast
    today = today_sast()
    late = {f"dun:hold:{r['id']}" for r in await overdue_for_hold(inv["payer"], exclude=inv["id"], today=today)
            if (r.get("chase_from") or "") <= today}
    if late:
        late -= {r["id"] for r in await db["billing_state"].find({"id": {"$in": sorted(late)}, "waived": True}, {"_id": 0, "id": 1}).to_list(None)}
    if not late and await suspension.lift(inv["payer"], by):
        await notices.to_client("reinstated", inv["payer"], None, hold["since"])


def hold_date(inv: dict) -> str | None:
    """The SAST date from which an unpaid invoice puts its payer on hold."""
    if not inv.get("due_date"):
        return None
    return (date.fromisoformat(inv["due_date"]) + timedelta(days=config.SUSPEND_AFTER_DUE_DAYS)).isoformat()


async def overdue_for_hold(payer: str, exclude: str | None = None, today: str | None = None) -> list[dict]:
    from billing.dunning import today_sast
    today = today or today_sast()
    rows = await db[COLL].find({"payer": payer, "state": "open", **NOT_CREDITS}, {"_id": 0, "id": 1, "due_date": 1, "chase_from": 1}).to_list(500)
    return [r for r in rows if r["id"] != exclude and (hold_date(r) or "9999") <= today]


async def waive_holds(payer: str) -> None:
    """An admin lifted the payer's hold: the invoices past their hold date now never put it on hold again, whatever is paid
    and reversed on them later. Kept apart from a hold the daily run placed and a payment lifted, which can come back."""
    for r in await overdue_for_hold(payer):
        key = f"dun:hold:{r['id']}"
        await db["billing_state"].update_one({"_id": key}, {"$set": {"id": key, "waived": True, "at": now_utc()}}, upsert=True)


async def if_reversed(inv: dict) -> dict:
    """What reversing a payment on this invoice undoes besides its amount, for the admin's screen and reverse_payment:
    `reopens` (only an invoice paid by what is recorded here; one Lago itself reported paid stays paid), `credits` (how
    many that payment added, None when it isn't a credit invoice) and `hold` (whether the payer goes on hold at the next
    daily run if the invoice is still unpaid)."""
    from billing.dunning import next_daily
    if inv.get("state") != "paid" or int(inv.get("paid_cents") or 0) < inv["total_cents"]:
        return {"reopens": False, "credits": None, "hold": False}
    hold = not inv.get("credit_request") and (hold_date(inv) or "9999") <= next_daily() and not await db["billing_state"].find_one(
        {"id": f"dun:hold:{inv['id']}", "waived": True}, {"_id": 0, "id": 1})
    return {"reopens": True, "credits": credits.granted(inv), "hold": hold}


async def record_payment(invoice_id: str, amount_cents: int, paid_on: str, reference: str, by: dict) -> dict:
    """An admin's payment against an invoice (also where a bank-feed match will record one). One transaction: the
    payment, the invoice's paid amount and state, the notices and, paid in full, the hold lifted. Each recording has its own
    id, so a reversal asked for on an old screen never takes back a payment recorded since."""
    pid = f"pay-{uuid.uuid4().hex[:20]}"
    await docstore.prepare(db, TABLES)
    async with docstore.transaction(db):
        await lock(invoice_id)
        inv = (await db[COLL].find_locked({"id": invoice_id}) or [None])[0]
        if not inv:
            raise HTTPException(404, "Invoice not found")
        if inv.get("state") != "open":
            raise HTTPException(409, "This invoice is not open for payment.")
        due = inv["total_cents"] - int(inv.get("paid_cents") or 0)
        if amount_cents > due:
            raise HTTPException(400, f"That is more than the {notices.rands(due)} still due.")
        same = await db[PAYMENTS].find({"invoice_id": invoice_id, "amount_cents": amount_cents, "paid_on": paid_on},
                                       {"_id": 0, "reference": 1}).to_list(None)
        if any(str(p.get("reference") or "").lower() == reference.lower() for p in same):
            raise HTTPException(409, "This payment is already recorded.")
        await db[PAYMENTS].insert_one({"_id": pid, "id": pid, "invoice_id": invoice_id, "payer": inv["payer"],
                                       "amount_cents": amount_cents, "paid_on": paid_on, "reference": reference,
                                       "by": by.get("id"), "at": now_utc()})
        paid = int(inv.get("paid_cents") or 0) + amount_cents
        sets = {"paid_cents": paid}
        if paid >= inv["total_cents"]:
            sets.update(state="paid", paid_at=now_utc(), paid_by=by.get("id") or "admin", lago_mark="pending")
        await db[COLL].update_one({"id": invoice_id}, {"$set": sets})
        inv.update(sets)
        to = config.admin_email()
        if sets.get("state") == "paid":
            await _paid(inv, amount_cents, sets["paid_by"])
            docstore.after_commit(_wake)
        else:
            await notices.to_client("paid", inv["payer"], {**inv, "_paid_now": amount_cents}, ref(inv, pid))
            if to:
                await notices.to_owner("payment", ref(inv, pid), f"Payment recorded on invoice {inv.get('number')}",
                                       [f"{notices.rands(amount_cents)} from {inv['payer']} ({reference}); "
                                        f"{notices.rands(inv['total_cents'] - paid)} still due."])
    return {"id": pid, "invoice": {k: v for k, v in inv.items() if k in ("id", "state", "paid_cents", "total_cents")}}


async def reverse_payment(invoice_id: str, payment_id: str, reason: str, by: dict) -> dict:
    """Take back a payment recorded by mistake (#1615), in one transaction under the invoice's lock. When it is what paid
    the invoice in full, the invoice is open again, Lago is told (dunning.mark_paid), the credits it added are taken back
    as far as they are still there (credits.take_back), and the daily run treats the invoice as unpaid again, its hold
    included, but only from its next scheduled time (`chase_from`): the admin is usually about to record the right payment.
    An invoice Lago itself reported paid stays paid. if_reversed() decides all of that.
    The same payment can be recorded again afterwards."""
    await docstore.prepare(db, TABLES)
    async with docstore.transaction(db):
        await lock(invoice_id)
        inv = (await db[COLL].find_locked({"id": invoice_id}) or [None])[0]
        if not inv:
            raise HTTPException(404, "Invoice not found")
        pay = await db[PAYMENTS].find_one({"id": payment_id, "invoice_id": invoice_id}, {"_id": 0})
        if not pay:
            raise HTTPException(404, "This payment is no longer on the invoice. It may have been reversed already.")
        await db[PAYMENTS].delete_one({"id": payment_id})
        who, before = by.get("id") or "admin", int(inv.get("paid_cents") or 0)
        kept = {**pay, "reversed_at": now_utc(), "reversed_by": who, "reason": reason}
        sets = {"paid_cents": before - pay["amount_cents"], "reversals": int(inv.get("reversals") or 0) + 1,
                "reversed_payments": [*(inv.get("reversed_payments") or []), kept]}
        taken, undo = None, await if_reversed(inv)
        if undo["reopens"]:
            from billing.dunning import next_daily
            sets.update(state="open", paid_at=None, paid_by=None, lago_mark="pending", lago_unpaid_at="", lago_from=None,
                        lago_rev=int(inv.get("lago_rev") or 0) + 1, chase_from=next_daily())
            await db["billing_state"].delete_one({"id": f"dun:hold:{invoice_id}", "waived": {"$ne": True}})
            taken = await credits.take_back(inv, f"reverse:{invoice_id}:{sets['reversals']}", who, reason)
            if taken is not None:
                sets["credits_back"] = taken
            docstore.after_commit(_wake)
        await db[COLL].update_one({"id": invoice_id}, {"$set": sets})
        inv.update(sets)
        await notices.to_client("reversed", inv["payer"], {**inv, "_payment": pay, "_credits": taken}, ref(inv))
        lines = [f"{notices.rands(pay['amount_cents'])} from {inv['payer']} ({pay['reference']}) was taken off invoice "
                 f"{inv.get('number')}. Reason: {reason}"]
        if inv["state"] == "open":
            lines.append(f"{notices.rands(inv['total_cents'] - inv['paid_cents'])} is due on it.")
        if undo["credits"]:
            used = undo["credits"] - taken
            lines.append(f"{taken} of the {undo['credits']} credits it added were taken back."
                         + (f" The other {used} had been used or moved." if used else ""))
        await notices.to_owner("reversed", ref(inv), f"Payment reversed on invoice {inv.get('number')}", lines)
    return {"id": payment_id, "invoice": {k: inv.get(k) for k in ("id", "state", "paid_cents", "total_cents")},
            "credits_taken": taken}


# ---------------------------------------------------------------- the month-end check

CARRY_PAGE = 500  # charges marked late at a time, each page in its own transaction


async def _carry(mine: dict, want: int, invoice_id: str) -> int:
    """Mark up to `want` of an invoice's own charges as late, a page at most; returns how many. Over the whole period,
    those Lago never took come first, then the newest of the others. Only for check_missed, which holds the invoice's
    lock and has just counted."""
    unsent = {"$nin": ["sent", capture.PAID_WITH_CREDITS]}
    want, done = min(want, CARRY_PAGE), 0
    for status, sets in ((unsent, {"status": "rejected"}), ("sent", {})):
        left = {**mine, "status": status}
        rows = await db[capture.CHARGES].find(left, {"_id": 0, "id": 1}).sort("at", -1).limit(want - done).to_list(None)
        late = {"state": "pending", "from_invoice": invoice_id, "at": None}
        changed = (await db[capture.CHARGES].update_many({**left, "_id": {"$in": [r["id"] for r in rows]}},
                                                         {"$set": {"late": late, **sets}})).modified_count if rows else 0
        done += changed
        if done == want or changed < len(rows):  # one was changed meanwhile (the sync): counted again before any other
            break
    return done


async def check_missed(invoice_id: str) -> dict:
    """Compare TradeAPP's charges for this invoice's payer and period with the invoice's units, item by item; mark any
    missing as late (dunning.py sends them, dated now, so the next invoice carries them). Returns {item: missing}. A
    charge Lago refused is missing too: sent again under its own date it would be accepted, and never billed, since its
    month is invoiced. One marked before it reached Lago is `rejected` until it goes, so only the late event is sent.
    The invoice stays to be checked while any of its own charges that should be carried is not.

    Two workers can be here at once: the loop's lease can run out under a slow one (dunning._lease). So each page is one
    transaction under the invoice's lock, which reads the invoice and counts its charges again before it marks any. A
    worker that comes second, or back, goes on from what the other did, and stops once the check is done: marking from
    an older count billed a charge again that this invoice already had."""
    await docstore.prepare(db, TABLES)
    while True:
        async with docstore.transaction(db):
            await lock(invoice_id)
            inv = await db[COLL].find_one({"id": invoice_id, "check": "pending"}, {
                "_id": 0, "id": 1, "number": 1, "payer": 1, "type": 1, "state": 1, "period_from": 1, "period_to": 1, "lines": 1})
            if not inv:
                return {}
            missed, lost, marked, left = await _count_and_carry(inv)
            if not left:
                await _check_done(inv, missed, lost)
                return missed
        if not marked:
            logger.warning("billing: %d charge(s) of invoice %s not carried yet; checked again", left, invoice_id)
            return missed


async def _count_and_carry(inv: dict) -> tuple[dict, dict, int, int]:
    """One page of the check: ({item: marked late for this invoice so far}, {item: carried here from an earlier invoice,
    and not on this one either}, how many were marked now, how many of its own are still to be marked)."""
    missed: dict[str, int] = {}
    lost: dict[str, int] = {}
    marked = left = 0
    if inv.get("type") != "subscription" or not inv.get("period_from") or not inv.get("period_to") or inv.get("state") == "void":
        return missed, lost, marked, left
    # Lago's period ends on its last second (…T21:59:59Z): everything before the next second is in it.
    span = {"$gte": _utc(inv["period_from"]), "$lt": _utc(inv["period_to"], 1)}
    billed: dict[str, float] = {}
    for line in inv.get("lines") or []:
        if line.get("type") == "charge":
            billed[line["code"]] = billed.get(line["code"], 0) + float(line.get("units") or 0)
    for code in items.ITEMS:
        base = {"payer": inv["payer"], "item": code}
        # A charge paid with credits never went to Lago, so the invoice doesn't carry it (#1479).
        mine = {**base, "at": span, "status": {"$ne": capture.PAID_WITH_CREDITS}, "late": None}
        own = await db[capture.CHARGES].count_documents(mine)
        carried = await db[capture.CHARGES].count_documents({**base, "late.at": span})
        short = own + carried - int(round(billed.get(code, 0)))
        if (want := min(own, short)) > 0:
            now = await _carry(mine, want, inv["id"])
            marked, left = marked + now, left + want - now
        if short > own:
            lost[code] = short - own
        if n := await db[capture.CHARGES].count_documents({**base, "late.from_invoice": inv["id"]}):
            missed[code] = n  # with those an earlier page or pass marked
    return missed, lost, marked, left


async def _check_done(inv: dict, missed: dict, lost: dict) -> None:
    """Close the check and tell the owner what was carried, and what has to be invoiced by hand."""
    def named(counts: dict) -> str:
        return ", ".join(f"{n} x {items.ITEMS[c]}" for c, n in counts.items())

    await db[COLL].update_one({"id": inv["id"]}, {"$set": {"check": "done", "missed": missed or None}})
    if lost:
        await notices.to_owner("missed", f"{inv['id']}:lost", f"Charges to invoice by hand ({inv['payer']})",
                               [f"Invoice {inv.get('number')} for {inv['payer']} should also have carried {named(lost)} "
                                "from an earlier month, and does not. They are not sent again: check them in the "
                                "billing system, then invoice them by hand."])
    if missed:
        await notices.to_owner("missed", inv["id"], f"Charges carried to the next invoice ({inv['payer']})",
                               [f"Invoice {inv.get('number')} for {inv['payer']} did not include {named(missed)}: the "
                                "billing system refused them, or got them after the month was invoiced.",
                                "They are being billed on this client's next invoice. Check the client is still "
                                "billed; if not, they have to be invoiced by hand."])


def _utc(ts: str, plus_s: int = 0) -> str:
    """Lago's time as the ISO form the charge rows use (UTC, +00:00), so the store compares like with like."""
    t = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc) + timedelta(seconds=plus_s)
    return t.isoformat()


# ---------------------------------------------------------------- the period as Lago billed it

def lago_zone(period_to: str) -> timezone:
    """The zone Lago bills a period in, read off the period itself: a calendar period ends on the last second of a day
    there. Lago without a licence ignores the customer's SAST zone and bills UTC months (#1206, #1207); a licensed one
    would bill SAST ones. Reading it off the period keeps the dates Lago's own either way."""
    nxt = datetime.fromisoformat(_utc(period_to, 1))
    past = nxt - nxt.replace(hour=0, minute=0, second=0, microsecond=0)  # Lago's midnight, as a time of day in UTC
    return timezone(-past if past <= timedelta(hours=12) else timedelta(days=1) - past)


def dated(inv: dict) -> dict:
    """The invoice with its period as the dates Lago billed (YYYY-MM-DD), for screens and the tax invoice. A December
    period that ends at 2026-12-31T23:59:59Z ends on 31 December, not on 1 January as its SAST time would say."""
    try:
        zone = lago_zone(inv["period_to"])
        days = {k: datetime.fromisoformat(_utc(inv[k])).astimezone(zone).date().isoformat() for k in ("period_from", "period_to")}
    except (KeyError, TypeError, ValueError, AttributeError):
        return inv  # no period (yet): as it is
    return {**inv, **days}
