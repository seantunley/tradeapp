"""Scan with your phone (Get cover, #211 step 7): a short-lived link sent by SMS through BulkSMS (owner's decision).

The desktop asks for a link; the dealer opens it on their phone (signed in as themselves), scans the licence disc,
and the phone posts the decoded disc to the link; the desktop polls the link's status (never the disc) and, once it
is scanned, takes the disc into the Submit form: one atomic step that hands the disc to exactly one request. Until BULKSMS_TOKEN_ID and BULKSMS_TOKEN_SECRET are set (the owner's BulkSMS
account), or when APP_BASE_URL is not an absolute http(s) address, no SMS is sent and the link is returned for the
screen to show instead.

Rules (#238):
- A link belongs to the dealer who asked for it AND the dealership they were acting for: a group manager's link is
  bound to that dealership, and is refused once they no longer act for it.
- One disc per link: waiting -> scanned is a single atomic update whose predicate holds the owner, the dealership,
  the status and the expiry, so parallel or repeated posts can't overwrite a scanned link.
- One take per disc: scanned -> consumed is a single atomic update (owner, dealership, status and expiry in the
  predicate) that returns the disc to the request that made it and clears it in the row; a second tab gets 410.
- Retention: a link lasts LINK_MINUTES. Taking it clears the disc at once. An expired link is deleted, disc and all,
  by purge(): every PURGE_EVERY_SECONDS from start-up (start()), whatever the scan traffic, and by the docstore TTL
  index on purge_at, a real datetime (the TTL only reads dates; expires_at stays an ISO string for the API and the
  indexed range queries). The disc is redacted from the audit trail (governance.SENSITIVE_KEY) and never logged.
- Each link may cost an SMS: one per user per COOLDOWN_SECONDS, and at most USER_QUOTA live links per user and
  DEALERSHIP_QUOTA per dealership (a link is live for LINK_MINUTES, so these are rolling 30-minute quotas).
"""
from __future__ import annotations

import asyncio

from core import economy  # the shared wake-up in economy mode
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
PURGE_EVERY_SECONDS = 300
GONE = "This scan link has expired or was already used. Send a new one from Get cover."
EXPIRED = "This scan link has expired. Send a new one from Get cover."
USED = "These disc details were already taken (in another tab or window). Send a new link from Get cover."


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
    await db.scan_links.create_index("purge_at", expireAfterSeconds=0)  # in-process registration; no DB work


async def purge() -> int:
    """Delete every expired link, disc and all. Returns how many. Rows from before purge_at existed (early dev data)
    go by their expires_at, so the TTL index never has to read them."""
    await _ttl()
    now = _now()
    return (await db.scan_links.delete_many({"$or": [
        {"purge_at": {"$lte": now}},
        {"purge_at": {"$exists": False}, "expires_at": {"$lte": now.isoformat()}},
    ]})).deleted_count


def start(background: set) -> None:
    """At start-up: register the TTL and purge expired links now and every PURGE_EVERY_SECONDS."""
    async def run():
        while True:
            try:
                gone = await purge()
                if gone:
                    logger.info("Scan links purged: %d", gone)
            except Exception:
                logger.exception("Scan link purge failed; it runs again shortly")
            await asyncio.sleep(economy.interval(PURGE_EVERY_SECONDS))
    task = asyncio.create_task(run(), name="scan-link-purge")
    background.add(task)
    task.add_done_callback(background.discard)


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
    ends = now + timedelta(minutes=LINK_MINUTES)
    link = {"id": uuid.uuid4().hex, "user_id": current["id"], "dealership_id": dealership_id, "status": "waiting",
            "disc": None, "created_at": now.isoformat(), "expires_at": ends.isoformat(), "purge_at": ends}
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
    """For polling: the status only. The disc is handed out by take, once."""
    link = await _mine(link_id, current)
    return {"status": link["status"], "expires_at": link["expires_at"]}


@router.post("/scan-links/{link_id}/take")
async def take_link(link_id: str, current: dict = Depends(get_current_user)):
    """The disc, to exactly one request: scanned -> consumed in one atomic update that clears it in the row. Also
    names the dealership the link is for, so the Submit it fills goes to that dealership."""
    await _ttl()
    dealership_id = await _get_user_dealership_id(current)
    now = _now().isoformat()
    before = await db.scan_links.find_one_and_update(
        {"id": link_id, "user_id": current["id"], "dealership_id": dealership_id, "status": "scanned", "expires_at": {"$gt": now}},
        {"$set": {"status": "consumed", "disc": None, "consumed_at": now}})
    if before:
        return {"disc": before.get("disc") or {}, "dealership_id": dealership_id}
    link = await db.scan_links.find_one({"id": link_id, "user_id": current["id"], "dealership_id": dealership_id},
                                        {"_id": 0, "status": 1, "expires_at": 1})
    if not link:
        raise HTTPException(404, "Scan link not found")
    if link["expires_at"] <= now:
        raise HTTPException(410, EXPIRED)
    if link["status"] == "consumed":
        raise HTTPException(410, USED)
    raise HTTPException(409, "The disc hasn't been scanned yet.")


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
