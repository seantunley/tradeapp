"""Share a car's valuation details with another dealer by link (#1092, owner's decisions of 15 Dec 2026).

The dealership that loaded a car makes a link and sends it by WhatsApp or email. Anyone holding the link reads the
car's valuation details as a read-only web page (mobile/app/share/[token].tsx), with no account and no sign-in.
Giving cover still needs a TradeAPP account: the page sends the visitor to sign in (then straight to the car's Give
cover page) or to request access.

Rules:
- Only the car's own dealership shares it, and only while it is in the live feed (core.deals.open_for_cover).
- A link lasts LINK_HOURS from sharing or until the car leaves the live feed, whichever comes first. Every read
  checks both again, so a car sold, withdrawn or out of the feed early stops showing at once.
- What the page shows is the covering dealer's allowlisted view (core.cover_view.for_share): never ownership (owner or
  title-holder names, dates, the count or last change), covers, offers, the plate, the licence disc, ID numbers or
  supplier names. Photos come through this module's own photo route, checked against the link on every view.
- The link's secret is never stored: the row's id is its SHA-256. It travels as `token=` in the API's query string,
  which the access log prints redacted (core.auth._NoGrantsInAccessLog).
- Sharing charges nothing and is no billing event. Expired rows are deleted by the docstore TTL on purge_at.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from core import cover_view
from core.auth import get_current_user
from core.car_fields import DEAL, car_fields
from core.db import db
from core.deals import feed_until, open_for_cover
from core.tenancy import owns
from routes.scan_links import base_url

router = APIRouter()
LINK_HOURS = 24
USER_QUOTA = 200  # live links one dealer may hold at once (a day's sharing); more is refused, not queued
GONE = "This link has expired. Shared links last 24 hours, or until the car leaves the live feed."
TOKEN = Query(..., min_length=20, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _key(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


async def _ttl() -> None:
    await db.share_links.create_index("purge_at", expireAfterSeconds=0)  # in-process registration; no DB work


def _ends(sub: dict, now: datetime) -> datetime:
    """When a link made now stops working: LINK_HOURS from now, or the car's last moment in the live feed."""
    until = feed_until(sub)
    end = now + timedelta(hours=LINK_HOURS)
    return min(end, datetime.fromisoformat(until)) if until else end


@router.post("/submissions/{sub_id}/share")
async def create_share(sub_id: str, current: dict = Depends(get_current_user)):
    """A link to this car's valuation details, for the dealership that loaded it, while it is in the live feed."""
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers share cars.")
    sub = await db.submissions.find_one({"id": sub_id}, car_fields(*DEAL, "company_name"))
    if not sub or not await owns(current, sub):
        raise HTTPException(404, "Valuation not found")
    if not open_for_cover(sub):
        raise HTTPException(409, "Only a car in the live feed can be shared.")
    await _ttl()
    now = _now()
    if await db.share_links.count_documents({"user_id": current["id"], "expires_at": {"$gt": now.isoformat()}}) >= USER_QUOTA:
        raise HTTPException(429, "You have shared a lot of cars today. Try again tomorrow.")
    ends = _ends(sub, now)
    info = current.get("dealer_info") or {}
    name = " ".join(x for x in (info.get("first_name"), info.get("last_name")) if x) or current.get("name") or ""
    token = secrets.token_urlsafe(24)
    await db.share_links.insert_one({
        "id": _key(token), "submission_id": sub_id, "dealership_id": sub.get("dealership_id"), "user_id": current["id"],
        "shared_by": {"name": name[:80], "company": (sub.get("company_name") or "")[:80],
                      "phone": (info.get("phone") or "")[:20]},
        "created_at": now.isoformat(), "expires_at": ends.isoformat(), "purge_at": ends})
    return {"url": f"{base_url()}/share/{token}", "expires_at": ends.isoformat()}


async def _live(token: str, projection: dict) -> tuple[dict, dict]:
    """The link and its car, both still live (410 otherwise: an unknown, expired or ended link reads the same)."""
    await _ttl()
    now = _now()
    link = await db.share_links.find_one({"id": _key(token), "expires_at": {"$gt": now.isoformat()}}, {"_id": 0})
    sub = link and await db.submissions.find_one({"id": link["submission_id"]}, projection)
    if not link or not sub or not open_for_cover(sub):
        raise HTTPException(410, GONE)
    return link, sub


@router.get("/share")
async def read_share(token: str = TOKEN):
    """The shared car's valuation details: public, read only, checked against the link and the live feed each time."""
    # ponytail: the whole record, as the Give cover page reads it; the allowlist below keeps only what may show.
    link, sub = await _live(token, {"_id": 0})
    from routes.submission_ai import current_ai_results
    from core import photo_store
    sub = await current_ai_results(sub)
    reports = await db.report_orders.find({"submission_id": sub["id"]}, {"_id": 0}).to_list(50)
    car = cover_view.for_share(sub, reports)
    stored = await photo_store.links(sub["id"], lambda _path: "", ("photos",), agent=True)
    if stored:  # display copies through the share's photo route; an older image-host link as the allowlist cleaned it
        photos = {k: v for k, v in (stored.get("photos") or {}).items() if v.startswith("https://")}
        for d in stored.get("photo_details") or []:
            photos[d["slot"]] = f"/api/share/photos/{d['hash']}?token={token}"
        car["photos"] = photos
    ends = min(link["expires_at"], feed_until(sub) or link["expires_at"])
    return {"car": car, "shared_by": link.get("shared_by") or {}, "expires_at": ends, "shared_at": link["created_at"]}


@router.get("/share/photos/{digest}")
async def share_photo(digest: str, request: Request, token: str = TOKEN):
    """One of the shared car's photos (the six a covering dealer sees, never the disc), while the link is live."""
    import re
    from core import photo_store
    from routes.submissions import _kept_photo
    if not re.fullmatch(r"[0-9a-f]{16,64}", digest):
        raise HTTPException(404, "Photo not found")
    _, sub = await _live(token, car_fields(*DEAL))
    ref = await photo_store.display_ref(sub["id"], digest, agent=True)
    if not ref or ref.get("field") != "photos":
        raise HTTPException(404, "Photo not found")
    return await _kept_photo(request, ref["key"], digest)
