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
- The TradeAPP Trust Report: once per car, the first time any of the three dealer versions is built for it for its own
  dealership (key `trust:<submission id>`). Later downloads, the other versions and the covering dealers' copy are free.
Items an admin has switched off, and dealerships whose client has not been started, are not charged: no row is written."""
from __future__ import annotations

import contextlib

from pymongo.errors import DuplicateKeyError

import docstore
from core.db import db
from core.util import now_utc

from billing import clients, config, items

CHARGES = "billing_charges"
TABLES = (CHARGES, items.COLL, items.SETTINGS, clients.COLL, "billing_state", "dealer_groups")
WAKE = {"fn": None}  # set by the sync loop: a charge was recorded, send soon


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
    try:
        await db[CHARGES].insert_one({"_id": key, "id": key, "item": item, "payer": payer, "dealership_id": dealership_id,
                                      "actor_id": (actor or {}).get("id"), "at": now_utc(), "status": "pending"})
    except DuplicateKeyError:  # a concurrent request got there first
        return False
    docstore.after_commit(_wake)
    return True


def _wake() -> None:
    if WAKE["fn"]:
        WAKE["fn"]()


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
