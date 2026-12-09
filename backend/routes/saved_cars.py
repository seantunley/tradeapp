"""Cars a covering dealer saved for later in Give cover (owner, 9 Dec 2026, #687; the prototype's Save on each car).

Own only, ids only (no car data is kept here). The list itself comes back inside GET /cover/submissions (`saved_ids`),
with the cars it already loads, so Give cover has one scoped load; there is no separate list route.

- PUT    /cover/saved-cars/{id}: save a car, only one this agent may see as the cover page shows it (routes.cover.
         coverable_car: someone else's car still taking covers, or one they covered). Anything else is the same plain
         404, whether the car doesn't exist, is their own stock, or is out of the live feed: it says nothing about the
         record. At most MAX_SAVED_CARS, counted and written under the agent's lock, so saves at the same moment can't
         pass it or save a car twice.
- DELETE /cover/saved-cars/{id}: remove the caller's own saved row, whatever the car is now. It never reads the car,
         so it can't reveal it: the same answer for a car never saved, gone, or someone else's (nothing of theirs is
         touched: the delete is by this user's id too). Idempotent."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException

import docstore
from core.db import db
from core.util import now_utc
from routes.cover import MAX_SAVED_CARS as MAX_SAVED, coverable_car, require_pricing_agent

router = APIRouter()
NOT_FOUND = "Car not found"


@router.put("/cover/saved-cars/{sub_id}")
async def save(sub_id: str, current: dict = Depends(require_pricing_agent)):
    if await coverable_car(current, sub_id) is None:
        raise HTTPException(404, NOT_FOUND)
    await docstore.prepare(db, ["saved_cars"])
    async with docstore.transaction(db):
        await docstore.lock(f"saved-cars:{current['id']}")
        if not await db.saved_cars.find_one({"user_id": current["id"], "submission_id": sub_id}, {"_id": 0, "id": 1}):
            if await db.saved_cars.count_documents({"user_id": current["id"]}) >= MAX_SAVED:
                raise HTTPException(400, f"You can keep up to {MAX_SAVED} saved cars. Remove one first.")
            await db.saved_cars.insert_one({"id": str(uuid.uuid4()), "user_id": current["id"], "submission_id": sub_id,
                                            "saved_at": now_utc()})
    return {"saved": True}


@router.delete("/cover/saved-cars/{sub_id}")
async def remove(sub_id: str, current: dict = Depends(require_pricing_agent)):
    await db.saved_cars.delete_many({"user_id": current["id"], "submission_id": sub_id})
    return {"saved": False}
