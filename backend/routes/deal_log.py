"""GET /api/submissions/{id}/deal-log: the car's deal log (core/deal_log, #829), for the managers of the
dealership that owns it (dealership managers, and group managers for their dealerships). Read on demand when the
popup opens; never polled."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from core.auth import get_current_user, is_manager
from core.db import db
from core.deal_log import deal_log
from core.tenancy import owns

router = APIRouter()


@router.get("/submissions/{sub_id}/deal-log")
async def get_deal_log(sub_id: str, current: dict = Depends(get_current_user)):
    if current.get("role") != "dealer" or not (is_manager(current) or current.get("dealer_group_id")):
        raise HTTPException(403, "Only your dealership's managers can see the deal log.")
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "dealership_id": 1, "dealer_id": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await owns(current, sub, write=False):
        raise HTTPException(403, "Only your dealership's managers can see the deal log.")
    return await deal_log(sub)
