"""External covers (#1478): what outside dealers agreed to pay for a car, recorded before its deal is done.

Kept apart from TradeAPP covers (#645): never in the feed, the counts, the highest cover, ratings or billing. Managers
of the car's dealership only. The request to confirm is the outside sale's own (core.outside_sales), so contacts stay
sealed and nothing here returns a link or a code."""
from __future__ import annotations

import secrets
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

import docstore
from core import notify_outbox, outside_sales as sales, tenancy
from core.auth import get_current_user
from core.db import db
from core.read_pair import read_pair
from routes.outside_dealers import Contact, contact_details, contact_view, failed_jobs, progress, store_contact

router = APIRouter()
MAX_PER_CAR = 20
CLOSED = "This vehicle’s deal is no longer open. Refresh the vehicle."
CONTACT_CHANGED = "This dealer’s details changed. Refresh and check them first."
CHANGED = "This cover changed. Refresh and check it again."
# The vehicle page's words for a cover's phase (mobile/src/redesign/vehicle/useExternalCovers.ts), as the Dealer File prints them.
PHASES = {"matched": "Confirmed", "review": "Needs review", "changed": "Vehicle changed",
          "dealer_changed": "Dealer details changed", "archived": "Dealer archived", "queued": "Sending request",
          "sent": "Awaiting reply", "opened": "Awaiting reply", "verified": "Awaiting reply", "retrying": "Retrying email",
          "failed": "Delivery failed", "withdrawn": "Request stopped", "expired": "Request expired"}


class NewCover(BaseModel):
    """A saved dealer (contact_id and its version) or a new one's details (contact), never both."""
    model_config = ConfigDict(extra="forbid")
    amount: StrictInt = Field(gt=0, le=10**12)
    send: StrictBool
    contact_id: str | None = Field(None, max_length=32)
    contact_version: str | None = Field(None, max_length=32)
    contact: Contact | None = None


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["amount", "send", "remove"]
    revision: str = Field(max_length=32)
    amount: StrictInt | None = Field(None, gt=0, le=10**12)
    send: StrictBool = False
    # The directory entry the manager was shown: a request never goes to details they haven't seen.
    contact_version: str | None = Field(None, max_length=32)


async def _car(sub_id, owner):
    sub = await db.submissions.find_one({"id": sub_id, "dealership_id": owner}, sales.COVER_FIELDS)
    if not sub or sub.get("deleted_at"):
        raise HTTPException(404, "Vehicle unavailable.")
    return sub


async def _rows(sub_id, owner):
    return await db.outside_sales.find(
        {"submission_id": sub_id, "tenant": owner, "kind": "cover", "active": True},
        {k: 1 for k in ("id", "kind", "amount", "state", "expires", "delivery", "request_id", "opened_at", "verified_at",
                        "reason", "revision", "binding", "contact_id", "contact_version", "buyer_enc", "created_at", "answered")},
    ).to_list(None)


async def _items(sub, owner, rows):
    sub_id = sub["id"]
    failed = await failed_jobs(rows)
    # The directory entry as it is now. A cover belongs to the entry it was given under: once that is edited or archived
    # the dealer can't be picked with its amount, nor count as confirmed, until the manager takes the new details.
    contacts = {c["id"]: contact_view(c) for c in await db.outside_contacts.find(
        {"tenant": owner, "id": {"$in": [r["contact_id"] for r in rows]}, "active": True},
        {"id": 1, "version": 1, "contact_enc": 1, "active": 1}).to_list(None)} if rows else {}
    bought = None
    if rows and sales.active(sub.get("deal") or {}):
        sale = await db.outside_sales.find_one({"_id": sub_id, "tenant": owner, "active": True}, {"contact_id": 1, "contact_version": 1})
        bought = sale and (sale.get("contact_id"), sale.get("contact_version"))
    items = []
    for row in rows:
        moved = row["binding"] != sales.cover_binding(sub, row["amount"])
        person = sales.read(row, "buyer_enc")
        now = contacts.get(row["contact_id"])
        same = bool(now) and now["version"] == row["contact_version"]
        phase = "archived" if not now else "dealer_changed" if not same else "changed" if moved else progress(row, failed)
        items.append({
            "id": row["id"], "amount": row["amount"], "dealer": person["name"], "person": person["person"],
            "email": person["email"], "mobile": person["mobile"], "buyer": now if same else None,
            "contact": now, "phase": phase, "reason": row.get("reason"),
            "expires": row.get("expires"), "answered": row.get("answered"), "created_at": row["created_at"],
            "revision": row["revision"], "bought": bought == (row["contact_id"], row["contact_version"]),
        })
    items.sort(key=lambda r: (-r["amount"], r["created_at"]))
    return items


async def report_covers(sub):
    """The car's external covers as its dealership's Dealer File prints them (#1635): no contact details. The caller has
    checked that the reader manages the car's dealership."""
    owner = sub.get("dealership_id")
    items = await _items(sub, owner, await _rows(sub["id"], owner)) if owner else []
    return [{"dealership": i["dealer"], "person": i["person"], "price_zar": i["amount"], "placed_at": i["created_at"],
             "status": "Bought" if i["bought"] else PHASES.get(i["phase"], "Not confirmed")} for i in items]


@router.get("/submissions/{sub_id}/external-covers")
async def external_covers(sub_id: str, current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    sub, rows = await read_pair(db, lambda: _car(sub_id, owner), lambda: _rows(sub_id, owner))
    items = await _items(sub, owner, rows)
    return {"items": items, "enabled": await sales.ready(), "open": sales.cover_open(sub)}


def _fresh(sub, amount, current):
    """The parts of a cover's row that start again with a new amount or a changed car."""
    return dict(actor=current["id"], actor_name=sales.person_name(current), vehicle=sales.vehicle(sub), amount=amount,
                binding=sales.cover_binding(sub, amount), state="unrequested", delivery=None, access={}, request_id=None,
                opened_at=None, verified_at=None, answered=None, reason=None, issued=None, expires=None, sending_at=None,
                declaration=None, grant_hash=None, grant_until=None, revision=secrets.token_hex(16))


@router.post("/submissions/{sub_id}/external-covers")
async def add_external_cover(sub_id: str, body: NewCover, current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    await _car(sub_id, owner)
    if bool(body.contact) == bool(body.contact_id):
        raise HTTPException(400, "Choose a saved dealer or enter a new one.")
    person = contact_details(body.contact) if body.contact else None
    await docstore.prepare(db, sales.COLLECTIONS)
    async with tenancy.write_guard(owner, current):
        await sales.recheck(current)
        await docstore.lock("cover-state:" + sub_id)
        sub = await _car(sub_id, owner)
        if not sales.cover_open(sub):
            raise HTTPException(409, CLOSED)
        if body.contact:
            contact = await store_contact(body.contact, person, "", owner, current)
        else:
            contact = await db.outside_contacts.find_one({"tenant": owner, "id": body.contact_id, "active": True,
                                                          "version": body.contact_version})
            if not contact:
                raise HTTPException(409, "The selected contact is unavailable or changed. Choose again.")
        standing = await db.outside_sales.find({"submission_id": sub_id, "tenant": owner, "kind": "cover", "active": True},
                                               {"contact_id": 1}).to_list(None)
        if any(r["contact_id"] == contact["id"] for r in standing):
            raise HTTPException(409, "This dealer already has a cover on this vehicle. Change its amount instead.")
        if len(standing) >= MAX_PER_CAR:
            raise HTTPException(409, f"A vehicle can have up to {MAX_PER_CAR} external covers. Remove one first.")
        cover_id = secrets.token_hex(16)
        row = dict(_fresh(sub, body.amount, current), id=cover_id, kind="cover", submission_id=sub_id, tenant=owner,
                   contact_id=contact["id"], contact_version=contact["version"], active=True, history=[], sold_at=None,
                   application_id=None, converted_at=None, created_at=sales.now().isoformat(),
                   buyer_enc=sales.seal(sales.read(contact, "contact_enc"), "buyer_enc/" + cover_id))
        if body.send:
            await sales.issue(row, current)
        await db.outside_sales.insert_one({"_id": cover_id, **row})
    notify_outbox.kick()
    return {"ok": True, "id": cover_id}


@router.post("/submissions/{sub_id}/external-covers/{cover_id}")
async def change_external_cover(sub_id: str, cover_id: str, body: Change, current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    await docstore.prepare(db, sales.COLLECTIONS)
    async with tenancy.write_guard(owner, current):
        await sales.recheck(current)
        await docstore.lock("cover-state:" + sub_id)
        row = await db.outside_sales.find_one({"_id": cover_id, "submission_id": sub_id, "tenant": owner, "kind": "cover",
                                               "active": True, "revision": body.revision})
        if not row:
            raise HTTPException(409, CHANGED)
        sub = await _car(sub_id, owner)
        if not sales.cover_open(sub):
            raise HTTPException(409, CLOSED)
        if body.action == "remove":
            row.update(active=False, state="withdrawn", delivery="stopped", access={}, grant_hash=None,
                       revision=secrets.token_hex(16))
        else:
            amount = body.amount if body.action == "amount" else row["amount"]
            if amount is None:
                raise HTTPException(400, "Enter the cover amount.")
            # The directory's details as they are now, so a corrected email or mobile is the one used.
            contact = await db.outside_contacts.find_one({"tenant": owner, "id": row["contact_id"], "active": True})
            if not contact:
                raise HTTPException(409, "This dealer is archived. Restore the dealer or remove the cover.")
            if contact["version"] != body.contact_version:
                raise HTTPException(409, CONTACT_CHANGED)
            unchanged = row["binding"] == sales.cover_binding(sub, amount) and row["contact_version"] == contact["version"]
            if unchanged and (body.action == "amount" or sales.state(row) == "matched"):
                raise HTTPException(409, "Nothing changed on this cover.")
            row.update(_fresh(sub, amount, current), history=sales.history(row, current),
                       contact_version=contact["version"],
                       buyer_enc=sales.seal(sales.read(contact, "contact_enc"), "buyer_enc/" + cover_id))
            if body.action == "send" or body.send:
                await sales.issue(row, current)
        await db.outside_sales.update_one({"_id": cover_id}, {"$set": {k: v for k, v in row.items() if k != "_id"}})
    notify_outbox.kick()
    return {"ok": True}
