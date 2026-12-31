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
- **Who pays changed.** A balance stays with its payer. One that no longer pays for any dealership can't use its credits:
  the admin is told as it happens and under Billing, Credits (left_behind), and moves them to who pays now (move).
  Nothing is ever moved by itself.
- **Bundles.** An admin's list (name, credits, rand price excluding VAT, on or off) in `billing_settings` ("credit_bundles").
- **Reversed payments (#1615).** Credits a reversed payment added are taken back as far as the balance still has them
  (take_back). Those already used stay used: the invoice is owed again, and paying it adds only what was taken back.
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

from billing import clients, items

BALANCES, LEDGER, REQUESTS = "billing_credits", "billing_credit_ledger", "billing_credit_requests"
TABLES = (BALANCES, LEDGER, REQUESTS)
BUNDLES = "credit_bundles"  # the billing_settings row holding the admin's bundles
ADDON, ADDON_NAME = "tradeapp_credits", "TradeApp credits"  # the Lago add-on every credit invoice's one fee is on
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


async def left_behind(payers: list[str] | None = None) -> list[dict]:
    """The balances (of these payers, or of any) whose payer no longer pays for any dealership, with who pays now."""
    held = {b["id"]: int(b["balance"]) for b in await db[BALANCES].find(
        {"balance": {"$gt": 0}, **({} if payers is None else {"id": {"$in": payers}})}, {"_id": 0, "id": 1, "balance": 1}).to_list(5000)}
    now = await clients.replaced(list(held))
    names = await clients.names({*now, *(p for to in now.values() for p in to)}) if now else {}
    return [{"payer": p, "name": names.get(p) or p, "balance": held[p],
             "move_to": [{"payer": t, "name": names.get(t) or t} for t in to]} for p, to in now.items()]


async def notes(payers: list[str]) -> list[str]:
    """What the admin is told when a change leaves credits behind at one of these payers."""
    return [f"{r['name']}: {r['balance']} {'credit' if r['balance'] == 1 else 'credits'} can't be used now, because it no "
            f"longer pays. To move them to {' or '.join(t['name'] for t in r['move_to'][:5])}, open Billing, Credits."
            for r in await left_behind(payers)]


async def move(payer: str, to: str, n: int, key: str, by: str) -> tuple | None:
    """An admin moves `n` credits a payer can no longer use to who pays now: two ledger rows, both or neither. Returns both
    balances. The same move sent again (after a lost answer) moves nothing and returns what it left; None when `key` was
    used for another one. Raises Short when the balance is less than `n`. Under clients.changing(), one at a time."""
    ids = f"move:{key}:out", f"move:{key}:in"
    done = {r["id"]: r for r in await db[LEDGER].find({"id": {"$in": list(ids)}}, {"_id": 0}).to_list(2)}
    if done:
        out, into = done[ids[0]], done[ids[1]]
        same = (out["payer"], into["payer"], into["delta"]) == (payer, to, n)
        return (int(out["balance"]), int(into["balance"])) if same else None
    async with docstore.transaction(db):
        return (await add(payer, -n, ids[0], "adjust", by, moved_to=to),
                await add(to, n, ids[1], "adjust", by, moved_from=payer))


def granted(inv: dict) -> int | None:
    """How many credits the invoice's payment adds, or added: all of them the first time, and after a reversal only what
    that took back. None when it is not a credit invoice."""
    if not inv.get("credit_request") or not int(inv.get("credits") or 0):
        return None
    back = inv.get("credits_back")
    return int(inv["credits"] if back is None else back)


async def purchased(inv: dict, by: str) -> int | None:
    """A credit invoice has just been paid in full: its credits are added, once (`purchase:<invoice id>`). Paid again
    after a reversal, it adds what the reversal took back, once per reversal."""
    again, n = int(inv.get("reversals") or 0), granted(inv)
    if n is None:
        return None
    got = await add(inv["payer"], n, f"purchase:{inv['id']}" + (f":{again}" if again else ""), "purchase", by,
                    ref=inv["id"]) if n else None
    await db[REQUESTS].update_one({"id": inv["credit_request"]}, {"$set": {"state": "paid", "paid_at": now_utc()}})
    return got


async def take_back(inv: dict, key: str, by: str, reason: str) -> int | None:
    """The payment that added this credit invoice's credits was reversed (#1615): take them back, as many as the balance
    still has and never more than that payment added, and wait for its payment again. Returns how many, or None when it is
    not a credit invoice."""
    most = granted(inv)
    if most is None:
        return None
    row = (await db[BALANCES].find_locked({"id": inv["payer"]}) or [{}])[0]  # locked: a charge can't use them meanwhile
    n = min(int(row.get("balance") or 0), most)
    if n:
        await add(inv["payer"], -n, key, "adjust", by, ref=inv["id"], reason=reason)
    await db[REQUESTS].update_one({"id": inv["credit_request"]}, {"$set": {"state": "invoiced", "paid_at": None}})
    return n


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


def cancellable(r: dict) -> bool:
    """A request that was never sent to Lago, or that was refused, so nothing will invoice it any more (#1615)."""
    return r["state"] == "refused" or (r["state"] == "requested" and not r.get("attempted_at"))


async def cancel(r: dict, by: str) -> bool:
    """False when the billing jobs took it to Lago meanwhile (dunning._credit_invoice): only one of the two can happen."""
    done = await db[REQUESTS].update_one({"id": r["id"], "$or": [{"state": "requested", "attempted_at": None}, {"state": "refused"}]},
                                         {"$set": {"state": "cancelled", "cancelled_at": now_utc(), "cancelled_by": by}})
    return bool(done.matched_count)


def public(r: dict) -> dict:
    return {k: r.get(k) for k in ("id", "name", "credits", "price_cents", "at", "state")}
