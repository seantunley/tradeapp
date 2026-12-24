"""Support's "Send feedback" (#211 step 8; owner's decision): emailed to TradeAPP's support address with who sent it and
from which page. The message is not stored. Signed-in dealers only, PER_DAY a day each, counted in the database (one
row per dealer per UTC day, taken under a lock, so restarts and replicas share it; rows older than KEEP_DAYS go)."""
from __future__ import annotations

import html
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core.auth import get_current_user
from core.config import SUPPORT_EMAIL
from core.db import db
from core.dealerships import live_names
import docstore
from routes import helpdesk, helpdesk_issues, helpdesk_staff

router = APIRouter()
router.include_router(helpdesk.router)
router.include_router(helpdesk_staff.router)
router.include_router(helpdesk_issues.router)
PER_DAY = 10
KEEP_DAYS = 2
TOO_MANY = "Thanks, we've had a lot from you today. Please try again tomorrow."


async def _take_quota(user_id: str) -> None:
    """Count one send against today's quota, or refuse (429). The lock makes simultaneous sends queue, so the
    check and the count can't interleave."""
    today = datetime.now(timezone.utc).date()
    key = f"{user_id}:{today.isoformat()}"
    async with docstore.transaction(db):
        await docstore.lock("support-feedback:" + user_id)
        row = await db.support_feedback_quota.find_one({"id": key}, {"_id": 0, "count": 1}) or {}
        if (row.get("count") or 0) >= PER_DAY:
            raise HTTPException(429, TOO_MANY)
        await db.support_feedback_quota.update_one(
            {"id": key}, {"$inc": {"count": 1}, "$set": {"user_id": user_id, "day": today.isoformat()}}, upsert=True)
    await db.support_feedback_quota.delete_many({"day": {"$lt": (today - timedelta(days=KEEP_DAYS)).isoformat()}})


class FeedbackIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    message: str = Field(min_length=3, max_length=2000)
    page: str = Field(default="", max_length=80)
    vehicle_reference: str | None = Field(default=None, max_length=40, pattern=r"^[A-Za-z0-9][A-Za-z0-9 _-]*$")


@router.post("/support/feedback")
async def send_feedback(body: FeedbackIn, current: dict = Depends(get_current_user)):
    if current.get("role") != "dealer":  # the Support page offers feedback to signed-in dealers only
        raise HTTPException(403, "Feedback is for signed-in dealers.")
    await _take_quota(current["id"])
    info = current.get("dealer_info") or {}
    who = " ".join(x for x in (info.get("first_name"), info.get("last_name")) if x) or current.get("name") or current.get("email", "")
    acting = current.get("dealership_id")
    dealership = (await live_names([acting])).get(acting) or (current.get("company_info") or {}).get("company_name") or "—"
    rows = [("From", who), ("Email", current.get("email", "")), ("Dealership", dealership), ("Page", body.page or "—")]
    if body.vehicle_reference:
        rows.append(("Vehicle reference", body.vehicle_reference))
    table = "".join(f"<tr><td><b>{html.escape(k)}</b></td><td>{html.escape(str(v))}</td></tr>" for k, v in rows)
    from core.util import send_email
    ok = await send_email(to=SUPPORT_EMAIL, subject=f"App feedback from {who}"[:120],
                          html=f"<table>{table}</table><p>{html.escape(body.message).replace(chr(10), '<br>')}</p>")
    if not ok:
        raise HTTPException(502, "Couldn't send your feedback just now. Please try again, or email us.")
    return {"ok": True}
