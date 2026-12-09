"""Cars a covering dealer saved for later in Give cover (owner, 9 Dec 2026, #687; the prototype's Save on each car).
Own only: the ids of the cars this user saved, save one, remove one. Only the car's id is kept, never any of its data."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from core.db import db
from core.util import now_utc
from routes.cover import require_pricing_agent

router = APIRouter()
MAX_SAVED = 300  # ponytail: a count before the write; two saves at once can pass it by one, which is harmless


@router.get("/cover/saved-cars")
async def list_saved(current: dict = Depends(require_pricing_agent)):
    rows = await db.saved_cars.find({"user_id": current["id"]}, {"_id": 0, "submission_id": 1}).sort("saved_at", -1).to_list(MAX_SAVED)
    return {"ids": [r["submission_id"] for r in rows]}


@router.put("/cover/saved-cars/{sub_id}")
async def save(sub_id: str, current: dict = Depends(require_pricing_agent)):
    if not await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1}):
        raise HTTPException(404, "Car not found")
    key = f"{current['id']}:{sub_id}"
    if not await db.saved_cars.find_one({"id": key}, {"_id": 0, "id": 1}):
        if await db.saved_cars.count_documents({"user_id": current["id"]}) >= MAX_SAVED:
            raise HTTPException(400, f"You can keep up to {MAX_SAVED} saved cars. Remove one first.")
        await db.saved_cars.update_one({"id": key}, {"$setOnInsert": {
            "id": key, "user_id": current["id"], "submission_id": sub_id, "saved_at": now_utc()}}, upsert=True)
    return {"saved": True}


@router.delete("/cover/saved-cars/{sub_id}")
async def remove(sub_id: str, current: dict = Depends(require_pricing_agent)):
    await db.saved_cars.delete_one({"id": f"{current['id']}:{sub_id}"})  # already gone: the same answer
    return {"saved": False}
