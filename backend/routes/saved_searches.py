"""Saved Give cover searches (#211 step 4c): list, save, switch alerts on or off, change channels, delete. Own only."""
from __future__ import annotations

import uuid
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

import docstore
from core.db import db
from core.saved_searches import MAX_PER_USER, channels_of, whatsapp_off
from core.util import now_utc
from routes.cover import require_pricing_agent

router = APIRouter()
Channel = Literal["Push", "Email", "WhatsApp"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class Filters(BaseModel):
    model_config = ConfigDict(extra="ignore")
    q: str = Field(default="", max_length=80)
    make: list[str] = Field(default_factory=list, max_length=40)
    body: Optional[Literal["Hatchback", "Sedan", "SUV", "Bakkie"]] = None
    trans: Optional[Literal["Manual", "Automatic"]] = None
    fuel: Optional[Literal["Petrol", "Diesel", "Hybrid", "Electric"]] = None
    cond: Optional[Literal["Excellent", "Very good", "Good", "Fair"]] = None
    mil: list[int] = Field(default_factory=list, max_length=5)
    prov: Optional[str] = Field(default=None, max_length=40)
    reports: Optional[Literal["with", "without"]] = None
    y0: Optional[int] = Field(default=None, ge=1950, le=2100)
    y1: Optional[int] = Field(default=None, ge=1950, le=2100)


class SavedIn(BaseModel):
    name: Name
    filters: Filters
    channels: list[Channel] = Field(default_factory=lambda: ["Push"], max_length=3)


class SavedPatch(BaseModel):
    name: Optional[Name] = None
    alerts: Optional[bool] = None
    channels: Optional[list[Channel]] = Field(default=None, max_length=3)


def _shown(row: dict) -> dict:
    """A saved search as every answer gives it. One saved before channels existed goes by Push (channels_of), so the app
    shows and edits it as that (#1613); an empty list the dealer chose stays empty."""
    return {**{k: v for k, v in row.items() if k not in ("_id", "user_id")}, "channels": channels_of(row)}


@router.get("/cover/saved-searches")
async def list_saved(current: dict = Depends(require_pricing_agent)):
    rows = await db.saved_searches.find({"user_id": current["id"]}, {"_id": 0, "user_id": 0}).sort("created_at", 1).to_list(MAX_PER_USER)
    return {"saved_searches": [_shown(row) for row in rows],
            "whatsapp_off": whatsapp_off(current)}  # null: it can be chosen. Otherwise why not, for the dealer to read.


def _same(filters: dict) -> dict:
    """What makes two searches the same one, as the app decides it (useSaved.ts `key`): the order makes were picked in doesn't."""
    full = {**Filters().model_dump(), **filters}
    return {**full, "q": full["q"].strip(), "make": sorted(full["make"]), "mil": sorted(full["mil"])}


@router.post("/cover/saved-searches")
async def save(payload: SavedIn, current: dict = Depends(require_pricing_agent)):
    chosen = {"name": payload.name, "channels": list(dict.fromkeys(payload.channels)),  # [] chosen: no alerts (#235)
              "alerts": True}
    row = {"id": str(uuid.uuid4()), "user_id": current["id"], "filters": payload.filters.model_dump(), **chosen, "created_at": now_utc()}
    # The read and the insert under one per-dealer lock, so saves at the same moment can't pass the cap (#235) or store
    # one search twice: a double tap, or a second try after a lost answer, gets the search already saved (#1499).
    await docstore.prepare(db, ["saved_searches"])
    async with docstore.transaction(db):
        await docstore.lock(f"saved-searches:{current['id']}")
        saved = await db.saved_searches.find({"user_id": current["id"]}, {"_id": 0}).to_list(MAX_PER_USER)
        same = next((s for s in saved if _same(s.get("filters") or {}) == _same(row["filters"])), None)
        if same:
            row = {**same, **chosen}
            if row != same:
                await db.saved_searches.update_one({"id": same["id"], "user_id": current["id"]}, {"$set": chosen})
        elif len(saved) >= MAX_PER_USER:
            raise HTTPException(400, f"You can keep up to {MAX_PER_USER} saved searches. Delete one first.")
        else:
            await db.saved_searches.insert_one(row)
    return {"saved_search": _shown(row)}


@router.patch("/cover/saved-searches/{sid}")
async def update(sid: str, payload: SavedPatch, current: dict = Depends(require_pricing_agent)):
    changes = payload.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(400, "Nothing to change")
    if "channels" in changes:
        changes["channels"] = list(dict.fromkeys(changes["channels"]))
    res = await db.saved_searches.update_one({"id": sid, "user_id": current["id"]}, {"$set": changes})
    if not res.matched_count:
        raise HTTPException(404, "Saved search not found")
    row = await db.saved_searches.find_one({"id": sid, "user_id": current["id"]}, {"_id": 0, "user_id": 0})
    if not row:  # deleted at the same moment
        raise HTTPException(404, "Saved search not found")
    return {"saved_search": _shown(row)}


@router.delete("/cover/saved-searches/{sid}")
async def delete(sid: str, current: dict = Depends(require_pricing_agent)):
    res = await db.saved_searches.delete_one({"id": sid, "user_id": current["id"]})
    if not res.deleted_count:
        raise HTTPException(404, "Saved search not found")
    return {"ok": True}
