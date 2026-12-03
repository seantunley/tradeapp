"""Scan with your phone (Get cover, #211 step 7): a short-lived link sent by SMS through BulkSMS (owner's decision).

The desktop asks for a link; the dealer opens it on their phone (signed in as themselves), scans the licence disc,
and the phone posts the decoded disc to the link; the desktop, polling, fills the vehicle details. A link belongs to
the dealer who asked for it and lasts 30 minutes. Until BULKSMS_TOKEN_ID and BULKSMS_TOKEN_SECRET are set (the
owner's BulkSMS account), no SMS is sent and the link is returned for the screen to show instead.
"""
from __future__ import annotations

import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core.auth import get_current_user
from core.db import db

router = APIRouter()
logger = logging.getLogger(__name__)
LINK_MINUTES = 30


class DiscIn(BaseModel):
    """What the phone decoded: the licence disc's fields, as short strings (default deny on anything else)."""
    model_config = ConfigDict(extra="ignore")
    license_number: Optional[str] = Field(default=None, max_length=20)
    vin: Optional[str] = Field(default=None, max_length=20)
    engine_number: Optional[str] = Field(default=None, max_length=30)
    register_number: Optional[str] = Field(default=None, max_length=20)
    disc_expiry: Optional[str] = Field(default=None, max_length=20)
    make: Optional[str] = Field(default=None, max_length=60)
    model: Optional[str] = Field(default=None, max_length=80)
    colour: Optional[str] = Field(default=None, max_length=40)
    license_disk_data: Optional[str] = Field(default=None, max_length=4000)


def masked(phone: str) -> str:
    """082 ••• 0142"""
    d = re.sub(r"\D", "", phone or "")
    return f"{d[:3]} ••• {d[-4:]}" if len(d) >= 7 else ""


async def _sms(phone: str, text: str) -> bool:
    tid, secret = os.environ.get("BULKSMS_TOKEN_ID"), os.environ.get("BULKSMS_TOKEN_SECRET")
    if not (tid and secret):
        logger.info("Scan link SMS skipped: BULKSMS_TOKEN_ID / BULKSMS_TOKEN_SECRET not set")
        return False
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("0"):
        digits = "27" + digits[1:]
    import httpx
    async with httpx.AsyncClient(timeout=10) as client:
        r = await client.post("https://api.bulksms.com/v1/messages", auth=(tid, secret), json={"to": "+" + digits, "body": text})
    if r.status_code >= 300:
        logger.warning("Scan link SMS failed: HTTP %s", r.status_code)
        return False
    return True


async def _own(link_id: str, user: dict) -> dict:
    link = await db.scan_links.find_one({"id": link_id}, {"_id": 0})
    if not link or link.get("user_id") != user["id"]:
        raise HTTPException(404, "Scan link not found")
    if datetime.fromisoformat(link["expires_at"]) < datetime.now(timezone.utc):
        raise HTTPException(410, "This scan link has expired. Send a new one from Get cover.")
    return link


@router.post("/scan-links")
async def create_link(current: dict = Depends(get_current_user)):
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers scan licence discs")
    now = datetime.now(timezone.utc)
    link = {"id": uuid.uuid4().hex, "user_id": current["id"], "status": "waiting", "disc": None,
            "created_at": now.isoformat(), "expires_at": (now + timedelta(minutes=LINK_MINUTES)).isoformat()}
    await db.scan_links.insert_one(link)
    base = (os.environ.get("APP_BASE_URL") or "").rstrip("/")
    url = f"{base}/scan?link={link['id']}"
    phone = (current.get("dealer_info") or {}).get("phone", "")
    sent = bool(phone) and await _sms(phone, f"TradeAPP: scan the licence disc here: {url}")
    return {"id": link["id"], "url": url, "sent": sent, "to": masked(phone), "expires_at": link["expires_at"]}


@router.get("/scan-links/{link_id}")
async def get_link(link_id: str, current: dict = Depends(get_current_user)):
    link = await _own(link_id, current)
    return {"status": link["status"], "disc": link.get("disc")}


@router.post("/scan-links/{link_id}/disc")
async def post_disc(link_id: str, disc: DiscIn, current: dict = Depends(get_current_user)):
    await _own(link_id, current)
    await db.scan_links.update_one({"id": link_id}, {"$set": {"status": "scanned", "disc": disc.model_dump(exclude_none=True)}})
    return {"ok": True}
