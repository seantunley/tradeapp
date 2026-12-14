"""Private manager directory, outside-sale drill-down and invitation management (#991)."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, EmailStr, Field

import docstore
from core import field_crypto, outside_sales as sales, tenancy
from core.auth import get_current_user
from core.db import db

router = APIRouter()
SAST = timezone(timedelta(hours=2))


class Contact(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=2, max_length=100)
    person: str = Field(min_length=2, max_length=80)
    email: EmailStr
    mobile: str = Field(max_length=23)
    permission: Literal[True]
    version: str | None = None
    active: bool = True


def contact_view(row):
    return {**sales.read(row, "contact_enc"), "id": row["id"], "version": row["version"], "active": row["active"]}


@router.get("/external-dealers")
async def directory(q: str = Query("", max_length=80), offset: int = Query(0, ge=0), archived: bool = False,
                    current: dict = Depends(get_current_user)):
    query = {"tenant": sales.tenant(current), "active": not archived}
    if q.strip():
        query["name"] = {"$regex": re.escape(q.strip()), "$options": "i"}
    rows = await db.outside_contacts.find(query, {"id": 1, "version": 1, "contact_enc": 1, "active": 1}) \
        .sort("name", 1).skip(offset).limit(21).to_list(21)
    return {"items": [contact_view(r) for r in rows[:20]], "more": len(rows) > 20, "enabled": sales.enabled()}


@router.post("/external-dealers")
async def add_contact(body: Contact, current: dict = Depends(get_current_user)):
    return await save_contact(body, "", current)


@router.put("/external-dealers/{contact_id}")
async def save_contact(body: Contact, contact_id: str, current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    mobile = re.sub(r"[\s()-]", "", body.mobile)
    if not re.fullmatch(r"(?:0|\+?27)[6-8]\d{8}", mobile):
        raise HTTPException(400, "Enter a South African mobile number.")
    person = dict(name=body.name, person=body.person, email=str(body.email).casefold(), mobile="+27" + mobile[-9:])
    if any(ord(c) < 32 for c in body.name + body.person):
        raise HTTPException(400, "Use a single line for each name.")
    await docstore.prepare(db, sales.COLLECTIONS)
    async with tenancy.write_guard(owner, current):
        await sales.recheck(current)
        if contact_id:
            prior = await db.outside_contacts.find_one({"tenant": owner, "id": contact_id})
            if not prior or prior["version"] != body.version:
                raise HTTPException(409, "Buyer unavailable or changed. Refresh the list.")
        else:
            contact_id = secrets.token_hex(16)
        material = (owner + "/" + person["email"] + "/" + person["mobile"]).encode()
        fingerprints = [hmac.new(k, material, hashlib.sha256).hexdigest() for k in field_crypto.KEYS]
        if await db.outside_contacts.find_one({"tenant": owner, "fingerprint": {"$in": fingerprints},
                                                "id": {"$ne": contact_id}}, {"id": 1}):
            raise HTTPException(409, "This buyer is already in your active or archived directory.")
        row = dict(id=contact_id, tenant=owner, name=body.name, version=secrets.token_hex(16),
                   contact_enc=sales.seal(person, "contact_enc/" + contact_id), fingerprint=fingerprints[0],
                   active=body.active, updated_by=current["id"], permission_at=sales.now().isoformat())
        await db.outside_contacts.update_one({"_id": contact_id}, {"$set": row}, upsert=True)
        # Never silently retarget a link, including on restore from archive.
        await db.outside_sales.update_many({"tenant": owner, "contact_id": contact_id, "state": "pending"},
            {"$set": {"state": "withdrawn", "access": {}, "delivery": "stopped"}})
    return contact_view(row)


@router.get("/outside-sales")
async def report(month: str = Query("", max_length=7), current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    try:
        start = datetime.strptime(month, "%Y-%m").replace(tzinfo=SAST) if month else \
            sales.now().astimezone(SAST).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        end = (start + timedelta(days=32)).replace(day=1)
    except (ValueError, OverflowError):
        raise HTTPException(400, "Choose a valid month.") from None
    # Include legacy sales without a directory entry. Never add an invitation as another sale.
    window = {"$gte": start.astimezone(timezone.utc).isoformat(), "$lt": end.astimezone(timezone.utc).isoformat()}
    query = {"dealership_id": owner, "deal.done": True, "deal.sold": True, "deal.buyer.kind": "outside",
             "$or": [{"deal.sold_at": window}, {"deal.sold_at": None, "deal.purchased_at": window},
                     {"deal.sold_at": None, "deal.purchased_at": None, "deal.updated_at": window}]}
    cars = await db.submissions.find(query, sales.FIELDS).sort("deal.sold_at", -1).to_list(None)
    records = await db.outside_sales.find({"tenant": owner, "id": {"$in": [s["id"] for s in cars]}, "active": True},
        {"id": 1, "state": 1, "expires": 1, "buyer_enc": 1, "best": 1, "binding": 1}).to_list(None) if cars else []
    by_id = {r["id"]: r for r in records}
    items = []
    for car in cars:
        deal = car["deal"]
        row = by_id.get(car["id"])
        if row and row["binding"] != sales.binding(car, deal):
            row = None
        items.append({"id": car["id"], "vehicle": sales.vehicle(car), "date": deal.get("sold_at") or
                      deal.get("purchased_at") or deal.get("updated_at"),
                      "buyer": sales.read(row, "buyer_enc")["name"] if row else None,
                      "amount": deal.get("sale_price_zar"), "best": row and row.get("best"), "state": sales.state(row)})
    return {"month": start.strftime("%Y-%m"), "items": items}


@router.get("/submissions/{sub_id}/outside-confirmation")
async def status(sub_id: str, current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    sub = await db.submissions.find_one({"id": sub_id, "dealership_id": owner}, sales.FIELDS)
    if not sub or not sales.active(sub.get("deal") or {}):
        raise HTTPException(404, "Outside sale unavailable.")
    row = await db.outside_sales.find_one({"_id": sub_id, "tenant": owner, "active": True})
    if not row or row["binding"] != sales.binding(sub, sub["deal"]):
        return {"state": "unrequested", "enabled": sales.enabled()}
    delivery = row["delivery"]
    if delivery == "retrying":
        job = await db.notify_outbox.find_one({"id": "outside:" + row["request_id"]}, {"status": 1})
        if job and job.get("status") in ("failed", "dead"):
            delivery = "failed"
    return {"state": sales.state(row), "enabled": sales.enabled(), "delivery": delivery,
            "buyer": sales.read(row, "buyer_enc"), "revision": row["revision"], "request_id": row["request_id"],
            "expires": row["expires"], "answered": row["answered"], "reason": row["reason"]}


class Action(BaseModel):
    action: Literal["send", "withdraw"]
    revision: str
    request_id: str | None


@router.post("/submissions/{sub_id}/outside-confirmation")
async def manage(sub_id: str, body: Action, current: dict = Depends(get_current_user)):
    owner = sales.tenant(current)
    await docstore.prepare(db, sales.COLLECTIONS)
    async with tenancy.write_guard(owner, current):
        await sales.recheck(current)
        await docstore.lock("cover-state:" + sub_id)
        row = await db.outside_sales.find_one({"_id": sub_id, "tenant": owner, "active": True,
                                             "revision": body.revision, "request_id": body.request_id})
        if not row or sales.state(row) in ("matched", "review"):
            raise HTTPException(409, "The request changed. Refresh the sale.")
        if body.action == "withdraw":
            row.update(state="withdrawn", access={}, delivery="stopped")
        else:
            if not await sales.current(row):
                raise HTTPException(409, "The vehicle or contact changed. Select the buyer again.")
            await sales.issue(row, current)
        row["revision"] = secrets.token_hex(16)
        await db.outside_sales.update_one({"_id": sub_id}, {"$set": {k: v for k, v in row.items() if k != "_id"}})
    return {"ok": True}
