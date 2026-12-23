"""Charge capture: what the app calls when a billable action has succeeded.

Each call writes one `billing_charges` row (an outbox entry the sync job sends to Lago, sync.py), keyed by an idempotency
key, so the same action recorded twice is one charge. Callers open `atomic()` around the action and record inside it: the
action and its charge then commit together or not at all. With billing off, `atomic()` does nothing and every call here
returns False at once, so the app behaves exactly as it did before.

What is charged, and when (the rule is: only what the dealer received, and only once):
- A history report, a factory-options report or a VIN decode, when the order is *delivered* by the dealer (never an
  admin's order): at the write that marks it delivered/completed (so a failed order, or a supplier answer with nothing in
  it, which those routes already turn into a failed order, is never charged). The ownership report is delivered later, by
  the supplier's callback, so it is charged there, at completion, when the callback holds a report and the report is not
  an authoritative "no record found".
- The Trust Report fee: once per car, the first time any of the three dealer versions is built for it for its own
  dealership (key `trust:<submission id>`). Later downloads, the other versions and the covering dealers' copy are free.
- Finance history and the tyres and recall analysis (#1479): `finance:<submission id>` and `tyres:<submission id>`,
  recorded through record() by the Trust Report's report picks.
Items an admin has switched off, and dealerships whose client has not been started, are not charged: no row is written.

**Credits first (#1479).** When the item's credit price is above 0 and the payer's credit balance covers all of it, the
charge is paid with credits: the row is `status: "credits"`, `paid_with: "credits"`, `credits: <n>`, written in the same
savepoint as the debit (credits.use), so both commit with the action or neither does. Such a row is never sent to Lago
(sync.py sends only "pending" rows) and never appears on the monthly invoice. Otherwise the charge is "pending" in rands,
as before. There is no part payment with credits."""
from __future__ import annotations

import contextlib

from pymongo.errors import DuplicateKeyError

import docstore
import governance
from core.db import db
from core.util import now_utc

from billing import clients, config, credits, items

CHARGES = "billing_charges"
TABLES = (CHARGES, items.COLL, items.SETTINGS, clients.COLL, "billing_state", "dealer_groups", credits.BALANCES, credits.LEDGER)
WAKE = {"fn": None}  # set by the sync loop: a charge was recorded, send soon
PAID_WITH_CREDITS = "credits"  # the charge row's status when credits paid it: never sent to Lago
BY_HAND = "by_hand"  # an admin invoiced it outside Lago (by_hand below): never sent, and out of the waiting and refused counts


class _NotCovered(Exception):
    """The balance doesn't cover the credit price: the savepoint is rolled back and the charge goes in rands."""


@contextlib.asynccontextmanager
async def _transaction():
    await docstore.prepare(db, TABLES)  # before the transaction takes its connection
    async with docstore.transaction(db):
        yield


def tables() -> tuple:
    """The collections a capture touches, for a caller that opens its own transaction to prepare first (none while off)."""
    return TABLES if config.enabled() else ()


def atomic():
    """`async with capture.atomic():` around a billable write and its charge. A plain no-op while billing is off."""
    return _transaction() if config.enabled() else contextlib.nullcontext()


async def record(key: str, item: str, dealership_id: str | None, actor: dict | None) -> bool:
    """Write the charge, unless the item is off, the dealership isn't billed, or the key was recorded already. True when a
    new charge row was written."""
    if not await items.is_on(item):
        return False
    payer = await clients.payer_for(dealership_id)
    if not payer:
        return False
    if await db[CHARGES].find_one({"_id": key}, {"_id": 1}):  # one indexed lookup: a repeat costs nothing more
        return False
    actor_id = (actor or {}).get("id")
    row = {"_id": key, "id": key, "item": item, "payer": payer, "dealership_id": dealership_id, "actor_id": actor_id,
           "at": now_utc(), "status": "pending"}
    price = await items.credit_price(item)  # from the same cached read as is_on: no extra query
    try:
        # The balance read is only a cheap first look (no savepoint for a payer without credits); the conditional
        # debit inside the savepoint is what decides, under the row's lock.
        if price > 0 and await credits.balance(payer) >= price:
            # Warm already when the caller prepared tables() for its transaction; else before this one takes its connection.
            await docstore.prepare(db, (CHARGES, credits.BALANCES, credits.LEDGER))
            try:
                async with docstore.transaction(db):  # a savepoint (a transaction of its own if the caller has none)
                    await db[CHARGES].insert_one({**row, "status": PAID_WITH_CREDITS, "paid_with": "credits", "credits": price})
                    if not await credits.use(payer, price, key, item, actor_id):
                        raise _NotCovered()
                return True  # paid: nothing for Lago, so the sync loop isn't woken
            except _NotCovered:
                pass
        await db[CHARGES].insert_one(row)
    except DuplicateKeyError:  # a concurrent request got there first
        return False
    docstore.after_commit(_wake)
    return True


def _wake() -> None:
    if WAKE["fn"]:
        WAKE["fn"]()


async def by_hand(payer: str, ids: set[str], reference: str, by: str) -> bool:
    """An admin has invoiced these charges by hand: all of them leave the waiting and refused counts, or none does (False).
    Only charges nothing will send any more: the ones the owner was told to invoice by hand (dunning.send_late). One the
    sync or a next invoice still takes would be billed twice. In the caller's transaction, with its audit event."""
    mine = {"_id": {"$in": sorted(ids)}, "payer": payer, "late.state": "refused"}
    rows = await db[CHARGES].find_locked(mine, {"_id": 0, "id": 1, "status": 1})
    if {r["id"] for r in rows} != ids:
        return False
    await db[CHARGES].update_many(mine, {"$set": {"late.state": BY_HAND, "by_hand": {"by": by, "at": now_utc(), "reference": reference}}})
    # One that had reached Lago, too late for its invoice, stays `sent`.
    await db[CHARGES].update_many({"_id": {"$in": sorted(ids)}, "status": "rejected"}, {"$set": {"status": BY_HAND}})
    await governance.record("billing.charges_by_hand", f"{len(ids)} charge(s) of {payer} marked as invoiced by hand",
                            entity_type=CHARGES, entity_id=payer, details={"charges": sorted(ids), "reference": reference},
                            db=db, must_commit_with_change=True)
    return True


async def report(report_type: str | None, order_id: str, dealership_id: str | None, actor: dict | None) -> bool:
    """A delivered report order (`report:<order id>`). Never an admin's."""
    if not config.enabled() or (actor or {}).get("role") == "admin":
        return False
    return await record(f"report:{order_id}", items.item_for_report(report_type), dealership_id, actor)


async def trust_report(sub: dict, actor: dict | None) -> bool:
    """The Trust Report built for a car's own dealership (`trust:<submission id>`): charged the first time only."""
    if not config.enabled() or (actor or {}).get("role") == "admin":
        return False
    return await record(f"trust:{sub['id']}", "trust_report", sub.get("dealership_id"), actor)
