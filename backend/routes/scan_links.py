"""Scan with your phone (Get cover, #211 step 7): a short-lived link sent by SMS through BulkSMS (owner's decision).

The desktop asks for a link; the dealer opens it on their phone (signed in as themselves), scans the licence disc,
and the phone posts the decoded disc to the link; the desktop, polling, sees it scanned, reads the disc into the
Submit form and consumes the link. Until BULKSMS_TOKEN_ID and BULKSMS_TOKEN_SECRET are set (the owner's BulkSMS
account), or when APP_BASE_URL is not an absolute http(s) address, no SMS is sent and the link is returned for the
screen to show instead.

Rules (#238):
- A link belongs to the dealer who asked for it AND the dealership they were acting for: a group manager's link is
  bound to that dealership, and is refused once they no longer act for it.
- One disc per link: waiting -> scanned is a single atomic update whose predicate holds the owner, the dealership,
  the status and the expiry, so parallel or repeated posts can't overwrite a scanned link.
- Retention: a link lasts LINK_MINUTES. Consuming it (the desktop has filled the form) clears the disc at once; an
  expired link is deleted by the TTL index on expires_at, disc and all. The disc is redacted from the audit trail
  (governance.SENSITIVE_KEY) and never logged.
- Each link may cost an SMS: one per user per COOLDOWN_SECONDS, and at most USER_QUOTA live links per user and
  DEALERSHIP_QUOTA per dealership (a link is live for LINK_MINUTES, so these are rolling 30-minute quotas).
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

import docstore
from core.auth import get_current_user
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.tenancy import dealership_scope

router = APIRouter()
logger = logging.getLogger(__name__)
LINK_MINUTES = 30
COOLDOWN_SECONDS = 60
USER_QUOTA = 5
DEALERSHIP_QUOTA = 20
SMS_TIMEOUT_SECONDS = 8
GONE = "This scan link has expired or was already used. Send a new one from Get cover."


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


def base_url() -> str:
    """APP_BASE_URL when it is an absolute http(s) address (a phone can open it), else "" (no SMS is sent)."""
    base = (os.environ.get("APP_BASE_URL") or "").strip().rstrip("/")
    return base if re.fullmatch(r"https?://[^/\s?#]+(/[^\s?#]*)?", base) else ""


async def _sms(phone: str, text: str) -> bool:
    """True when BulkSMS accepted it. Never raises: a timeout or network error leaves the link on screen instead."""
    tid, secret = os.environ.get("BULKSMS_TOKEN_ID"), os.environ.get("BULKSMS_TOKEN_SECRET")
    if not (tid and secret):
        logger.info("Scan link SMS skipped: BULKSMS_TOKEN_ID / BULKSMS_TOKEN_SECRET not set")
        return False
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("0"):
        digits = "27" + digits[1:]
    import httpx
    try:
        async with httpx.AsyncClient(timeout=SMS_TIMEOUT_SECONDS) as client:
            r = await client.post("https://api.bulksms.com/v1/messages", auth=(tid, secret), json={"to": "+" + digits, "body": text})
    except Exception as e:  # timeout, DNS, refused: the link was made, the screen shows it
        logger.warning("Scan link SMS failed: %s", type(e).__name__)
        return False
    if r.status_code >= 300:
        logger.warning("Scan link SMS failed: HTTP %s", r.status_code)
        return False
    return True


async def _ttl() -> None:
    await db.scan_links.create_index("expires_at", expireAfterSeconds=0)  # in-process registration; no DB work


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _mine(link_id: str, current: dict) -> dict:
    """The caller's live link for the dealership they act for now (404 otherwise; 410 once expired)."""
    await _ttl()
    link = await db.scan_links.find_one({"id": link_id, "user_id": current["id"],
                                         "dealership_id": await _get_user_dealership_id(current)}, {"_id": 0})
    if not link:
        raise HTTPException(404, "Scan link not found")
    if link["expires_at"] <= _now().isoformat():
        raise HTTPException(410, GONE)
    return link


@router.post("/scan-links")
async def create_link(current: dict = Depends(get_current_user)):
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers scan licence discs")
    await _ttl()
    dealership_id = await _get_user_dealership_id(current)  # a group manager names the dealership ("all" is refused)
    now = _now()
    link = {"id": uuid.uuid4().hex, "user_id": current["id"], "dealership_id": dealership_id, "status": "waiting",
            "disc": None, "created_at": now.isoformat(), "expires_at": (now + timedelta(minutes=LINK_MINUTES)).isoformat()}
    async with docstore.transaction(db):
        # Same order everywhere (user, then dealership), so two requests never wait on each other's second lock.
        await docstore.lock("scan-links-user:" + current["id"])
        await docstore.lock("scan-links-dealership:" + str(dealership_id))
        live = {"expires_at": {"$gt": now.isoformat()}}
        mine = await db.scan_links.find({**live, "user_id": current["id"]}, {"_id": 0, "created_at": 1}).to_list(None)
        if any(m["created_at"] > (now - timedelta(seconds=COOLDOWN_SECONDS)).isoformat() for m in mine):
            raise HTTPException(429, "A scan link was just sent. Wait a minute before sending another.")
        if len(mine) >= USER_QUOTA or await db.scan_links.count_documents({**live, "dealership_id": dealership_id}) >= DEALERSHIP_QUOTA:
            raise HTTPException(429, "Too many scan links in the last half hour. Use one you were sent, or enter the details yourself.")
        await db.scan_links.insert_one(dict(link))
    base = base_url()
    url = f"{base}/scan?link={link['id']}"
    phone = (current.get("dealer_info") or {}).get("phone", "")
    sent = bool(phone and base) and await _sms(phone, f"TradeAPP: scan the licence disc here: {url}")
    return {"id": link["id"], "url": url, "sent": sent, "to": masked(phone), "expires_at": link["expires_at"]}


@router.get("/scan-links/{link_id}")
async def get_link(link_id: str, current: dict = Depends(get_current_user)):
    link = await _mine(link_id, current)
    return {"status": link["status"], "disc": link.get("disc")}


@router.delete("/scan-links/{link_id}")
async def consume_link(link_id: str, current: dict = Depends(get_current_user)):
    """The desktop has read the disc into the form: clear it now rather than at expiry. Idempotent."""
    await _mine(link_id, current)
    await db.scan_links.update_one({"id": link_id, "user_id": current["id"]}, {"$set": {"status": "consumed", "disc": None}})
    return {"ok": True}


@router.post("/scan-links/{link_id}/disc")
async def post_disc(link_id: str, disc: DiscIn, current: dict = Depends(get_current_user)):
    fields = disc.model_dump(exclude_none=True)
    usable = bool(fields.get("vin", "").strip() or fields.get("license_number", "").strip())
    await _ttl()
    # The phone may act for another of a group manager's dealerships: it must still be one of theirs.
    scope = await dealership_scope(current)
    now = _now().isoformat()
    if usable:
        done = await db.scan_links.update_one(
            {"id": link_id, "user_id": current["id"], "dealership_id": {"$in": sorted(scope or [])},
             "status": "waiting", "expires_at": {"$gt": now}},
            {"$set": {"status": "scanned", "disc": fields, "scanned_at": now}})
        if done.matched_count:
            return {"ok": True}
    # Not taken: say why, the owner check first (someone else's link is "not found", whatever the body).
    link = await db.scan_links.find_one({"id": link_id, "user_id": current["id"]}, {"_id": 0, "dealership_id": 1})
    if not link or link.get("dealership_id") not in (scope or ()):
        raise HTTPException(404, "Scan link not found")
    if not usable:
        raise HTTPException(422, "Nothing usable was read from the disc (no VIN or registration). Scan it again.")
    raise HTTPException(410, GONE)  # expired, or a disc is already on it
