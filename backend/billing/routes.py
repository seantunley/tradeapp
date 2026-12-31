"""The billing admin API, registered only when billing is on (install in __init__.py). Admins only; none of it is cached.

    GET   /api/admin/billing/items                      the items (on or off, rand and credit price) and the monthly subscription
    PUT   /api/admin/billing/items                      change them; the sync job pushes on/off and rand prices to Lago
    GET   /api/admin/billing/clients                    every client with its billing fields
    PATCH /api/admin/billing/clients/{id}               who pays, billing email, VAT number, a group's address, own prices
    POST  /api/admin/billing/clients/{id}/start|stop    start or stop billing a client (stop works for any that is on)
    GET   /api/admin/billing/status                     the sync's state and counts, never a secret
    POST  /api/admin/billing/sync                       send what is waiting now

Amounts are whole cents, excluding VAT. A client id is `grp-<group id>` or `dlr-<dealership id>` (a dealership that is
in no group)."""
from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

import docstore
import governance
from core.auth import require_admin
from core.db import db
from core.read_pair import read_pair
from core.util import now_utc
from models.registration import AddressLines

from billing import capture, clients, config, credits, items, suspension, sync

router = APIRouter(prefix="/api", tags=["billing"])


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _cents(v: int) -> int:
    if not 0 <= v <= items.MAX_CENTS:
        raise HTTPException(400, "An amount is whole cents, from 0 up to R1,000,000.")
    return v


class ItemChange(BaseModel):
    code: str
    enabled: Optional[bool] = None
    price_cents: Optional[int] = None
    credit_price: Optional[int] = Field(default=None, ge=0, le=items.MAX_CREDITS)  # whole credits; 0: not paid with credits


class ItemsIn(BaseModel):
    subscription_cents: Optional[int] = None
    items: list[ItemChange] = Field(default_factory=list, max_length=len(items.ITEMS))


class ClientIn(BaseModel):
    payer_mode: Optional[Literal["group", "dealership"]] = None
    billing_email: Optional[str] = Field(default=None, max_length=200)  # "" clears it
    vat_no: Optional[str] = Field(default=None, max_length=50)
    address_lines: Optional[AddressLines] = None  # a group's; a dealership's is on its own record
    overrides: Optional[dict[str, Optional[int]]] = None  # item code or "subscription" -> cents; null removes one


@router.get("/admin/billing/items")
async def get_items(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    plan = await db[items.SETTINGS].find_one({"id": "plan"}, {"_id": 0, "synced_at": 1, "catalogue_dirty": 1}) or {}
    return {**await items.current(), "currency": config.CURRENCY, "vat_percent": config.VAT_PERCENT,
            "lago_synced_at": plan.get("synced_at"), "lago_pending": bool(plan.get("catalogue_dirty") or not plan.get("synced_at"))}


@router.put("/admin/billing/items")
async def put_items(payload: ItemsIn, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    changes: dict[str, dict] = {}
    for c in payload.items:
        if c.code not in items.ITEMS:
            raise HTTPException(400, f"Unknown item: {c.code[:40]}")
        change = {k: v for k, v in (("enabled", c.enabled), ("price_cents", c.price_cents), ("credit_price", c.credit_price))
                  if v is not None}
        if "price_cents" in change:
            _cents(change["price_cents"])
        changes[c.code] = change
    if payload.subscription_cents is not None:
        _cents(payload.subscription_cents)
    await items.save(payload.subscription_cents, changes)
    capture._wake()
    return await get_items(response, current)


async def _known(client_id: str) -> dict:
    """The group or lone dealership behind a client id, or 404 (and 400 for a dealership that is in a group)."""
    if client_id.startswith("grp-"):
        g = await db.dealer_groups.find_one({"id": client_id[4:]}, {"_id": 0, "id": 1, "name": 1})
        if g:
            return g
    elif client_id.startswith("dlr-"):
        d = await db.dealerships.find_one({"id": client_id[4:]}, {"_id": 0, "id": 1, "name": 1})
        if d:
            if await clients.client_of(d["id"]) != client_id:
                raise HTTPException(400, "This dealership is in a group: bill the group.")
            return d
    raise HTTPException(404, "Client not found")


async def _left_over(recs: dict, listed: set, names: dict) -> list:
    """Started clients that are no longer a group or a lone dealership (the dealership is in a group now, or the group
    was deleted, while billing was off or before a group change reached billing): shown so they can be stopped."""
    rows = []
    for cid, r in recs.items():
        if r.get("active") and cid not in listed:
            if cid.startswith("grp-"):
                group = await clients.group_of(cid)
                rows.append((cid, "group", group.get("name") or cid,
                             [{"id": i, "name": names.get(i)} for i in group.get("dealership_ids") or []]))
            else:
                rows.append((cid, "dealership", names.get(cid[4:]) or cid, []))
    return rows


@router.get("/admin/billing/clients")
async def list_clients(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    groups, dealerships, recs, holds = await docstore.read_together(
        db, [("dealer_groups", {}), ("dealerships", {}), (clients.COLL, {}), (suspension.COLL, {"active": True})],
        projections=[{"_id": 0, "id": 1, "name": 1, "dealership_ids": 1, "address_lines": 1}, {"_id": 0, "id": 1, "name": 1},
                     {"_id": 0, "lago_prices": 0}, {"_id": 0, "id": 1, "active": 1}],
        pages={0: ([("name", 1)], 1000), 1: ([("name", 1)], 5000), 2: (None, 6000), 3: (None, 6000)})
    held = {h["id"] for h in holds}
    addresses = {"grp-" + g["id"]: g.get("address_lines") for g in groups}
    recs = {r["id"]: r for r in recs}
    names = {d["id"]: d.get("name") for d in dealerships}
    grouped = {i for g in groups for i in g.get("dealership_ids") or []}
    rows = [("grp-" + g["id"], "group", g.get("name"), [{"id": i, "name": names.get(i)} for i in g.get("dealership_ids") or []])
            for g in groups]
    rows += [("dlr-" + d["id"], "dealership", d.get("name"), []) for d in dealerships if d["id"] not in grouped]
    listed = {row[0] for row in rows}
    out = []
    for cid, kind, name, members in [*await _left_over(recs, listed, names), *rows]:
        r = recs.get(cid, {})
        out.append({"id": cid, "kind": kind, "name": name, "dealerships": members,
                    "payer_mode": clients.mode_of(cid, r),
                    "billing_email": r.get("billing_email"), "vat_no": r.get("vat_no"), "overrides": r.get("overrides") or {},
                    "address_lines": addresses.get(cid),
                    "active": bool(r.get("active")), "started_at": r.get("started_at"), "stopped_at": r.get("stopped_at"),
                    "on_hold": [p for p in (cid, *(f"dlr-{m['id']}" for m in members)) if p in held],
                    "left_over": cid not in listed, "payers": r.get("synced") or [], "lago_error": r.get("lago_error")})
    return {"clients": out}


@router.patch("/admin/billing/clients/{client_id}")
async def patch_client(client_id: str, payload: ClientIn, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    async with clients.changing():
        await _patch(client_id, payload)
    clients.forget()
    capture._wake()
    if payload.payer_mode is None or not client_id.startswith("grp-"):
        return {"ok": True, "notes": []}
    members = (await clients.group_of(client_id)).get("dealership_ids") or []
    return {"ok": True, "notes": await credits.notes([client_id, *(f"dlr-{i}" for i in members)])}


async def _patch(client_id: str, payload: ClientIn) -> None:
    await _known(client_id)
    rec = await db[clients.COLL].find_one({"id": client_id}, {"_id": 0}) or {}
    sets: dict = {}
    if payload.payer_mode is not None:
        if client_id.startswith("dlr-") and payload.payer_mode == "group":
            raise HTTPException(400, "A dealership that is in no group pays for itself.")
        if rec.get("active") and payload.payer_mode != clients.mode_of(client_id, rec):
            raise HTTPException(409, "Stop billing this client before changing who pays.")
        sets["payer_mode"] = payload.payer_mode
    for field in ("billing_email", "vat_no"):
        v = getattr(payload, field)
        if v is not None:
            sets[field] = v.strip() or None
    if payload.overrides is not None:
        own = dict(rec.get("overrides") or {})
        for code, cents in payload.overrides.items():
            if code != "subscription" and code not in items.ITEMS:
                raise HTTPException(400, f"Unknown item: {code[:40]}")
            if cents is None:
                own.pop(code, None)
            else:
                own[code] = _cents(cents)
        sets["overrides"] = own
    if payload.address_lines is not None:  # on the group itself, in the shape a dealership's address has (#834)
        if not client_id.startswith("grp-"):
            raise HTTPException(400, "Change a dealership's address with its other details, under Accounts.")
        await db.dealer_groups.update_one({"id": client_id[4:]}, {"$set": {
            "address_lines": payload.address_lines.cleaned(), "address": payload.address_lines.joined(), "updated_at": now_utc()}})
        if rec.get("active"):
            sets["sync_pending"] = True
    if sets:
        if rec.get("active"):
            sets["sync_pending"] = True  # its customer and its own prices are set in Lago again
        await db[clients.COLL].update_one({"id": client_id}, {"$set": {**sets, "updated_at": now_utc()}}, upsert=True)


async def _no_member_billed(client_id: str) -> None:
    """A group never starts while one of its dealerships is still billed on its own (it would pay twice)."""
    if not client_id.startswith("grp-"):
        return
    members = (await clients.group_of(client_id)).get("dealership_ids") or []
    own = await db[clients.COLL].find_one({"id": {"$in": [f"dlr-{i}" for i in members]}, "active": True}, {"_id": 0, "id": 1})
    if own:
        d = await db.dealerships.find_one({"id": own["id"][4:]}, {"_id": 0, "name": 1}) or {}
        raise HTTPException(409, f"{d.get('name') or own['id']} is still billed on its own. Stop billing it first.")


@router.post("/admin/billing/clients/{client_id}/start")
async def start_client(client_id: str, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    async with clients.changing():
        await _known(client_id)
        rec = await db[clients.COLL].find_one({"id": client_id}, {"_id": 0, "active": 1}) or {}
        if rec.get("active"):
            raise HTTPException(409, "Billing has already started for this client.")
        await _no_member_billed(client_id)
        await db[clients.COLL].update_one({"id": client_id}, {
            "$set": {"id": client_id, "active": True, "started_at": now_utc(), "sync_pending": True, "lago_error": None},
            "$unset": {"stopped_at": ""}}, upsert=True)
    clients.forget()
    capture._wake()
    return {"ok": True}


@router.post("/admin/billing/clients/{client_id}/stop")
async def stop_client(client_id: str, response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    async with clients.changing():
        rec = await db[clients.COLL].find_one({"id": client_id}, {"_id": 0, "active": 1}) or {}
        if not rec.get("active"):
            await _known(client_id)
            raise HTTPException(409, "Billing is not running for this client.")
        await clients.stop(client_id)  # whatever became of its group or dealership: a started client can always be stopped
    clients.forget()
    capture._wake()
    return {"ok": True}


@router.get("/admin/billing/status")
async def status(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    charges = db[capture.CHARGES].count_documents

    async def state():
        return await db[sync.STATE].find_one({"id": "reconcile"}, {"_id": 0, "at": 1}) or {}, await sync.counters()

    async def waiting():
        return await charges({"status": "pending"}), await charges({"status": "rejected"})
    (reconcile, counters), (pending, rejected) = await read_pair(db, state, waiting)
    return {"enabled": config.enabled(), **sync.STATUS, **counters, "pending": pending, "rejected_now": rejected,
            "last_reconciled_at": reconcile.get("at")}


@router.post("/admin/billing/sync")
async def sync_now(response: Response, current: dict = Depends(require_admin)):
    _no_store(response)
    sync.request_now()  # a pass at once, whatever the day (#1253); a charge or change waits for 15:00 SAST
    # The screen polls /status until a pass that started after this time has finished (sync.STATUS).
    return {"ok": True, "requested_at": governance.now_iso()}
