"""Share a car's valuation details with another dealer by link (#1092, owner's decisions of 15 Dec 2026).

The dealership that loaded a car makes a link and sends it by WhatsApp or email. Anyone holding the link reads the
car's valuation details as a read-only web page (mobile/app/share.tsx), with no account and no sign-in. Giving cover
still needs a TradeAPP account: the page sends the visitor to sign in (then straight to the car's Give cover page) or
to request access.

Rules:
- Only the car's own dealership shares it, and only while it is in the live feed (core.deals.open_for_cover). While
  that dealership is switched off, its links show nothing (core.tenancy.off_dealerships).
- A link belongs to one stay of the car in the feed and to the dealership that shared it. It lasts LINK_HOURS from
  sharing, or until that stay ends, whichever comes first. Every read checks again: a car sold, withdrawn, moved to
  another dealership or out of the feed stops showing at once, and a car relisted later (a new stay, a new feed end)
  never reopens an older link.
- What the page shows is an allowlist of the fields it renders (core.cover_view.for_share): never ownership (owner or
  title-holder names, dates, the count or last change), covers, offers, the plate, the licence disc, ID numbers,
  supplier names or results. Photos come only as display copies through this module's photo route, checked against
  the link on every view; older image-host links are left out.
- The link's secret is a bearer capability: anyone holding it can read that car while the link lives, so it is kept
  out of logs. The page's address carries it after `#` (`/share#<token>`), which browsers never send to a server, a
  CDN or analytics, nor in a Referer. The API takes it as `token=`, which the access log prints redacted
  (core.auth._NoGrantsInAccessLog), and API answers are no-store (server middleware). Only its SHA-256 is stored.
- Copies a visitor already made (a photo of the screen) cannot be revoked; the page's guards are deterrents.
- Sharing charges nothing and is no billing event. Expired rows are deleted by the docstore TTL on purge_at.
"""
from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from core import cover_view
from core.auth import get_current_user
from core.car_fields import DEAL, car_fields
from core.db import db
from core.dealerships import live_names, name_cars
from core.deals import feed_until, open_for_cover
from core.tenancy import off_dealerships, owns
from routes.scan_links import base_url

router = APIRouter()
LINK_HOURS = 24
# ponytail: a soft cap (count then insert, not serialised): two shares at the same instant may pass 200 by one.
# It only bounds abuse; serialise per user if it ever has to be exact.
USER_QUOTA = 200
GONE = "This link has expired. Shared links last 24 hours, or until the car closes for covers."
# Optional, so a request without one is the same "gone" as a wrong one (and the tenancy sweep reaches the check).
TOKEN = Query(None, min_length=20, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _key(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


async def _ttl() -> None:
    await db.share_links.create_index("purge_at", expireAfterSeconds=0)  # in-process registration; no DB work


def _ends(feed_end: Optional[str], now: datetime) -> datetime:
    """When a link made now stops working: LINK_HOURS from now, or the car's last moment in the live feed."""
    end = now + timedelta(hours=LINK_HOURS)
    return min(end, datetime.fromisoformat(feed_end)) if feed_end else end


@router.post("/submissions/{sub_id}/share")
async def create_share(sub_id: str, current: dict = Depends(get_current_user)):
    """A link to this car's valuation details, for the dealership that loaded it, while it is in the live feed."""
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers share cars.")
    sub = await db.submissions.find_one({"id": sub_id}, car_fields(*DEAL, "company_name"))
    if not sub or not await owns(current, sub):
        raise HTTPException(404, "Valuation not found")
    if not open_for_cover(sub):
        raise HTTPException(409, "Only a car open for covers can be shared.")
    await _ttl()
    now = _now()
    if await db.share_links.count_documents({"user_id": current["id"], "expires_at": {"$gt": now.isoformat()}}) >= USER_QUOTA:
        raise HTTPException(429, "You have shared a lot of cars today. Try again tomorrow.")
    feed_end = feed_until(sub)
    ends = _ends(feed_end, now)
    await name_cars([sub])
    info = current.get("dealer_info") or {}
    name = " ".join(x for x in (info.get("first_name"), info.get("last_name")) if x) or current.get("name") or ""
    token = secrets.token_urlsafe(24)
    await db.share_links.insert_one({
        "id": _key(token), "submission_id": sub_id, "dealership_id": sub.get("dealership_id"), "user_id": current["id"],
        "feed_end": feed_end,
        "shared_by": {"name": name[:80], "company": (sub.get("company_name") or "")[:80],
                      "phone": (info.get("phone") or "")[:20]},
        "created_at": now.isoformat(), "expires_at": ends.isoformat(), "purge_at": ends})
    return {"url": f"{base_url()}/share#{token}", "expires_at": ends.isoformat()}


async def _live(token: Optional[str], projection: dict) -> tuple[dict, dict]:
    """The link and its car, both still live (410 otherwise: no, an unknown, an expired or an ended link reads the
    same). Ended: the car left the feed, or is on a later stay in it, or belongs to another dealership now."""
    if not token:
        raise HTTPException(410, GONE)
    await _ttl()
    now = _now()
    link = await db.share_links.find_one({"id": _key(token), "expires_at": {"$gt": now.isoformat()}}, {"_id": 0})
    sub = link and await db.submissions.find_one({"id": link["submission_id"]}, projection)
    if (not link or not sub or not open_for_cover(sub) or feed_until(sub) != link.get("feed_end")
            or sub.get("dealership_id") != link.get("dealership_id")
            or await off_dealerships([sub.get("dealership_id")])):  # nobody there can answer until it's on again
        raise HTTPException(410, GONE)
    return link, sub


@router.get("/share/status")
async def share_status(token: Optional[str] = TOKEN):
    """Whether a link still works, and until when: the small read the open page repeats, never the whole car."""
    link, _ = await _live(token, car_fields(*DEAL))
    return {"expires_at": link["expires_at"]}


@router.get("/share")
async def read_share(token: Optional[str] = TOKEN):
    """The shared car's valuation details: public, read only, checked against the link and the live feed each time."""
    # The link's own feed checks still run on every open. Photos arrive by independently checked links.
    link, sub = await _live(token, car_fields(*DEAL, *cover_view.SHARE_INPUTS))
    from routes.submission_ai import current_ai_results
    from core import photo_store
    sub = await current_ai_results(sub)
    reports = await db.report_orders.find({"submission_id": sub["id"]}, {"_id": 0, "type": 1, "status": 1}).to_list(50)
    car = cover_view.for_share(sub, reports)
    stored = await photo_store.links(sub["id"], lambda _path: "", ("photos",), agent=True)
    car["photos"] = {d["slot"]: f"/api/share/photos/{d['hash']}?token={token}"
                     for d in (stored or {}).get("photo_details") or [] if d.get("slot") and d.get("hash")}
    company = (await live_names([sub.get("dealership_id")])).get(sub.get("dealership_id"))
    return {"car": car, "shared_by": {**(link.get("shared_by") or {}), **({"company": company[:80]} if company else {})},
            "expires_at": link["expires_at"],
            "shared_at": link["created_at"]}


@router.get("/share/photos/{digest}")
async def share_photo(digest: str, request: Request, token: Optional[str] = TOKEN):
    """One of the shared car's photos (the six a covering dealer sees, never the disc), while the link is live."""
    from core import photo_store
    from routes.submissions import _kept_photo
    _, sub = await _live(token, car_fields(*DEAL))
    if not re.fullmatch(r"[0-9a-f]{16,64}", digest):
        raise HTTPException(404, "Photo not found")
    ref = await photo_store.display_ref(sub["id"], digest, agent=True)
    if not ref or ref.get("field") != "photos":
        raise HTTPException(404, "Photo not found")
    return await _kept_photo(request, ref["key"], digest)
