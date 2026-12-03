"""Support's "Send feedback" (#211 step 8; owner's decision): emailed to TradeAPP's support address with who sent it and
from which page. Nothing is stored. Signed-in dealers only, a few a day each."""
from __future__ import annotations

import html
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core.auth import get_current_user
from core.config import SUPPORT_EMAIL

router = APIRouter()
PER_DAY = 10
_sent: dict[tuple[str, date], int] = {}  # ponytail: per-process count, resets on restart; store it if abuse shows up


class FeedbackIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    message: str = Field(min_length=3, max_length=2000)
    page: str = Field(default="", max_length=80)


@router.post("/support/feedback")
async def send_feedback(body: FeedbackIn, current: dict = Depends(get_current_user)):
    key = (current["id"], date.today())
    if _sent.get(key, 0) >= PER_DAY:
        raise HTTPException(429, "Thanks, we've had a lot from you today. Please try again tomorrow.")
    _sent[key] = _sent.get(key, 0) + 1
    if len(_sent) > 10_000:
        _sent.clear()
    info = current.get("dealer_info") or {}
    who = " ".join(x for x in (info.get("first_name"), info.get("last_name")) if x) or current.get("name") or current.get("email", "")
    dealership = (current.get("dealership") or {}).get("name") or (current.get("company_info") or {}).get("company_name") or "—"
    rows = [("From", who), ("Email", current.get("email", "")), ("Dealership", dealership), ("Page", body.page or "—")]
    table = "".join(f"<tr><td><b>{html.escape(k)}</b></td><td>{html.escape(str(v))}</td></tr>" for k, v in rows)
    from core.util import send_email
    ok = await send_email(to=SUPPORT_EMAIL, subject=f"App feedback from {who}"[:120],
                          html=f"<table>{table}</table><p>{html.escape(body.message).replace(chr(10), '<br>')}</p>")
    if not ok:
        raise HTTPException(502, "Couldn't send your feedback just now. Please try again, or email us.")
    return {"ok": True}
