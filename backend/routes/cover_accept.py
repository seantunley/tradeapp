"""Accepting a cover, declining them all, and undoing either (#193, the trade-flow redesign's Get cover 4b / 4c).

    POST /api/submissions/{sub_id}/covers/{cover_id}/accept   deal done, sold to that cover's dealer at its price
    POST /api/submissions/{sub_id}/covers/decline-all         no deal: covers too low
    POST /api/submissions/{sub_id}/covers/undo                the outcome cleared, the covers open again

The outcome goes through the deal endpoint itself (routes/submission_edits.update_submission_deal), so the same rules
hold: managers on the owning dealership only, the buyer snapshot, and refusing a save over someone else's (409). The
deal and the covers' statuses change in one transaction. Then the cover dealers are told (preference cover_outcome):
the accepted one that their cover was taken, the others that the car has gone, never with anyone else's price. Covers
don't expire (owner's decision, 3 December 2026).
"""
from __future__ import annotations

import docstore
from fastapi import APIRouter, Depends, HTTPException

from core.auth import get_current_user
from core.config import logger
from core.db import db
from core.notifications import send_push_gated
from routes.submission_edits import update_submission_deal

router = APIRouter()
OPEN, ACCEPTED, NOT_TAKEN, DECLINED = "active", "accepted", "not_taken", "declined"


async def _covers(sub_id: str) -> list[dict]:
    return await db.cover_offers.find({"submission_id": sub_id}, {"_id": 0}).to_list(500)


async def _tell(user_ids: list, title: str, message: str, sub_id: str) -> None:
    """A push to cover dealers; a failure is logged and never undoes the outcome."""
    ids = sorted({u for u in user_ids if u})
    if not ids:
        return
    try:
        await send_push_gated(ids, "cover_outcome", {"title": title, "message": message, "action_url": f"/cover/{sub_id}"})
    except Exception:
        logger.warning("Cover outcome push failed (non-blocking)", exc_info=True)


async def _record(sub_id: str, payload: dict, current: dict, statuses: dict) -> dict:
    """The outcome and the covers' new statuses ({cover_id: status}), together or not at all."""
    await docstore.prepare(db, ["submissions", "cover_offers"])
    async with docstore.transaction(db):
        out = await update_submission_deal(sub_id, payload, current)
        for cover_id, status in statuses.items():
            await db.cover_offers.update_one({"id": cover_id, "submission_id": sub_id}, {"$set": {"status": status}})
    return out


async def _open_sub(sub_id: str) -> dict:
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "reference": 1, "deal": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if (sub.get("deal") or {}).get("done") is not None:
        raise HTTPException(409, "An outcome is already recorded for this vehicle. Undo it first.")
    return sub


@router.post("/submissions/{sub_id}/covers/{cover_id}/accept")
async def accept_cover(sub_id: str, cover_id: str, current: dict = Depends(get_current_user)):
    sub = await _open_sub(sub_id)
    covers = await _covers(sub_id)
    chosen = next((c for c in covers if c.get("id") == cover_id), None)
    if not chosen:
        raise HTTPException(404, "That cover isn't on this vehicle.")
    statuses = {c["id"]: (ACCEPTED if c["id"] == cover_id else NOT_TAKEN) for c in covers}
    out = await _record(sub_id, {"done": True, "buyer": {"kind": "cover", "cover_id": cover_id},
                                 "final_price_zar": chosen.get("price_zar")}, current, statuses)
    ref = sub.get("reference") or "the vehicle"
    await _tell([chosen.get("agent_user_id")], "Cover accepted",
                f"Your cover of R{chosen.get('price_zar') or 0:,} on {ref} was accepted. Contact the dealer to arrange it.", sub_id)
    await _tell([c.get("agent_user_id") for c in covers if c["id"] != cover_id and c.get("agent_user_id") != chosen.get("agent_user_id")],
                "Vehicle no longer available", f"{ref} has gone to another dealer.", sub_id)
    return out


@router.post("/submissions/{sub_id}/covers/decline-all")
async def decline_all_covers(sub_id: str, current: dict = Depends(get_current_user)):
    sub = await _open_sub(sub_id)
    covers = await _covers(sub_id)
    out = await _record(sub_id, {"done": False, "no_deal_reason": "Covers too low"}, current,
                        {c["id"]: DECLINED for c in covers})
    await _tell([c.get("agent_user_id") for c in covers], "Cover not taken",
                f"The owner of {sub.get('reference') or 'the vehicle'} declined the covers.", sub_id)
    return out


@router.post("/submissions/{sub_id}/covers/undo")
async def undo_cover_outcome(sub_id: str, current: dict = Depends(get_current_user)):
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "reference": 1, "deal": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    covers = await _covers(sub_id)
    touched = [c for c in covers if c.get("status") in (ACCEPTED, NOT_TAKEN, DECLINED)]
    out = await _record(sub_id, {"done": None}, current, {c["id"]: OPEN for c in touched})
    ref = sub.get("reference") or "the vehicle"
    accepted = [c.get("agent_user_id") for c in touched if c.get("status") == ACCEPTED]
    await _tell(accepted, "Cover acceptance undone", f"The owner undid accepting your cover on {ref}.", sub_id)
    await _tell([c.get("agent_user_id") for c in touched if c.get("agent_user_id") not in accepted],
                "Vehicle open again", f"{ref} is open for cover again.", sub_id)
    return out
