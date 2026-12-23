"""Prepaid credits (#1479, owner, 23 Dec 2026).

Credits belong to a payer (clients.payer_for: a dealer group or a dealership, per client). They pay reports and the Trust
Report fee, never the subscription, and never expire.

- **Balance.** One `billing_credits` row per payer ({id: payer, balance}). Every change is a conditional update of that
  one row (docstore locks it and checks the condition again under the lock), so two charges at once can never take it
  below zero.
- **Ledger.** One `billing_credit_ledger` row per movement, keyed by its idempotency key: `use:<charge key>`,
  `purchase:<invoice id>`, `adjust:<admin's key>`. Each row has the change (`delta`) and the balance after it, so a
  balance can be rebuilt and audited from the ledger alone, and a movement repeated is a movement once.
- **Use.** capture.record pays with credits first, in the charge's own transaction, when the item's credit price is
  above 0 and the balance covers all of it; otherwise the charge goes to Lago in rands as before. No part payments.
- **Bundles.** An admin's list (name, credits, rand price excluding VAT, on or off) in `billing_settings` ("credit_bundles").
- **Requests.** A manager asks for a bundle: one `billing_credit_requests` row. The billing jobs loop turns it into a Lago
  one-off invoice off the request path (dunning.issue_credit_invoices); the invoice is then kept, drawn, sealed and
  emailed like every other invoice. Credits are added only when that invoice is paid in full, once: as it is paid
  (invoices._paid), or as the request is linked to it when the payment came first (dunning._link).
  An unpaid credit invoice has no reminders and never puts anyone on hold: nothing was granted for it.

Everything here runs inside the caller's transaction; prepare TABLES first."""
from __future__ import annotations

import hashlib
import uuid

from pymongo.errors import DuplicateKeyError

import docstore
from core.db import db
from core.util import now_utc

from billing import items

BALANCES, LEDGER, REQUESTS = "billing_credits", "billing_credit_ledger", "billing_credit_requests"
TABLES = (BALANCES, LEDGER, REQUESTS)
BUNDLES = "credit_bundles"  # the billing_settings row holding the admin's bundles
ADDON, ADDON_NAME = "tradeapp_credits", "TradeAPP credits"  # the Lago add-on every credit invoice's one fee is on
MAX_BUNDLES = 20
MAX_OPEN = 3  # credit invoices a payer may have waiting (asked for, or issued and unpaid) at once
WAITING = ("requested", "issuing")  # a request not yet invoiced


class Short(Exception):
    """An adjustment would take the balance below zero."""


async def balance(payer: str) -> int:
    row = await db[BALANCES].find_one({"id": payer}, {"_id": 0, "balance": 1})
    return int((row or {}).get("balance") or 0)


async def use(payer: str, n: int, key: str, item: str, actor_id: str | None) -> bool:
    """Take `n` credits for the charge `key`, only if the balance covers all of them. True when taken."""
    row = await db[BALANCES].find_one_and_update({"id": payer, "balance": {"$gte": n}},
                                                 {"$inc": {"balance": -n}, "$set": {"updated_at": now_utc()}},
                                                 projection={"_id": 0, "balance": 1}, return_document=True)
    if not row:
        return False
    await db[LEDGER].insert_one({"_id": f"use:{key}", "id": f"use:{key}", "payer": payer, "kind": "use", "delta": -n,
                                 "balance": int(row["balance"]), "item": item, "ref": key, "by": actor_id, "at": now_utc()})
    return True


async def add(payer: str, n: int, key: str, kind: str, by: str | None, **extra) -> int | None:
    """Add `n` credits (negative only for an admin's adjustment) under the idempotency `key`. Returns the new balance,
    or None when `key` was applied before. Raises Short when a negative adjustment is more than the balance."""
    try:
        async with docstore.transaction(db):  # a savepoint: a repeat or a shortfall changes nothing
            flt = {"id": payer} if n >= 0 else {"id": payer, "balance": {"$gte": -n}}
            row = await db[BALANCES].find_one_and_update(flt, {"$inc": {"balance": n}, "$set": {"updated_at": now_utc()}},
                                                         projection={"_id": 0, "balance": 1}, upsert=n >= 0,
                                                         return_document=True)
            if not row:
                raise Short()
            await db[LEDGER].insert_one({"_id": key, "id": key, "payer": payer, "kind": kind, "delta": n,
                                         "balance": int(row["balance"]), "by": by, "at": now_utc(), **extra})
    except DuplicateKeyError:
        return None
    return int(row["balance"])


async def purchased(inv: dict, by: str) -> int | None:
    """A credit invoice has just been paid in full: its credits are added, once (`purchase:<invoice id>`)."""
    if not inv.get("credit_request") or not int(inv.get("credits") or 0):
        return None
    got = await add(inv["payer"], int(inv["credits"]), f"purchase:{inv['id']}", "purchase", by, ref=inv["id"])
    await db[REQUESTS].update_one({"id": inv["credit_request"]}, {"$set": {"state": "paid", "paid_at": now_utc()}})
    return got


async def history(payer: str, limit: int = 20) -> list[dict]:
    """The payer's latest movements, newest first, without who made them."""
    rows = await db[LEDGER].find({"payer": payer}, {"_id": 0, "kind": 1, "delta": 1, "balance": 1, "item": 1, "at": 1}) \
        .sort("at", -1).to_list(limit)
    return [{**r, "name": items.ITEMS.get(r.get("item") or "")} for r in rows]


# ---------------------------------------------------------------- bundles and requests

async def bundles(enabled_only: bool = False) -> list[dict]:
    row = await db[items.SETTINGS].find_one({"id": BUNDLES}, {"_id": 0, "bundles": 1}) or {}
    return [b for b in row.get("bundles") or [] if b.get("enabled") or not enabled_only]


async def save_bundles(given: list[dict]) -> list[dict]:
    """Replace the admin's bundles (validated by the route); a new one gets an id. A request keeps its own copy of the
    bundle it asked for, so a later change never alters it."""
    out = [{"id": b.get("id") or f"b-{uuid.uuid4().hex[:8]}", "name": b["name"], "credits": b["credits"],
            "price_cents": b["price_cents"], "enabled": b["enabled"]} for b in given]
    await db[items.SETTINGS].update_one({"id": BUNDLES}, {"$set": {"bundles": out, "updated_at": now_utc()}}, upsert=True)
    return out


async def open_count(payer: str, invoices_coll: str) -> int:
    """Credit invoices this payer has waiting: requests not yet invoiced, and issued ones not yet paid."""
    asked = await db[REQUESTS].count_documents({"payer": payer, "state": {"$in": list(WAITING)}})
    unpaid = await db[invoices_coll].count_documents({"payer": payer, "state": "open", "credit_request": {"$exists": True}})
    return asked + unpaid


def request_id(payer: str, bundle_id: str, by: str | None, key: str | None) -> str:
    """The same ask sent again (the same Idempotency-Key) has the same id, so it can't become a second invoice."""
    seed = "|".join((payer, bundle_id, by or "", key)) if key else uuid.uuid4().hex
    return f"cr-{hashlib.sha256(seed.encode()).hexdigest()[:16]}"


async def asked(rid: str) -> dict | None:
    row = await db[REQUESTS].find_one({"id": rid}, {"_id": 0})
    return row and public(row)


async def request(payer: str, bundle: dict, by: str | None, rid: str | None = None) -> dict:
    rid = rid or request_id(payer, bundle["id"], by, None)
    row = {"_id": rid, "id": rid, "payer": payer, "bundle_id": bundle["id"], "name": bundle["name"],
           "credits": bundle["credits"], "price_cents": bundle["price_cents"], "by": by, "at": now_utc(), "state": "requested",
           "tried_at": ""}  # dunning.issue_credit_invoices takes the longest untried first
    try:
        await db[REQUESTS].insert_one(row)
    except DuplicateKeyError:  # the same ask arrived twice at once
        return await asked(rid)
    return public(row)


def public(r: dict) -> dict:
    return {k: r.get(k) for k in ("id", "name", "credits", "price_cents", "at", "state")}
