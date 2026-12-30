"""Admin advertising studio. Legacy bookings and beta plans are never delivered to dealers."""

from __future__ import annotations

import base64
import io
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

from core import ad_campaigns as studio
from core.ad_campaigns import CampaignSave, Decision, ProfileSave, RateSave, Trial
from core import ad_images, media_execution, photo_store
from core.auth import current_session, get_user_flexible, require_admin, sign_photo_grant
from core.db import db
from core.util import parse_iso


router = APIRouter()


# ---- Constants --------------------------------------------------------
AD_SLOT_COUNT = 10  # original bookings retain their numbers, dates and media
PLAN_LIMIT = 50  # separate bounded planning inventory, never a Home position
LAST_NUMBER = AD_SLOT_COUNT + PLAN_LIMIT
AD_MAX_IMAGE_BYTES = 3 * 1024 * 1024
AD_RECOMMENDED_WIDTH = 1600
AD_RECOMMENDED_HEIGHT = 1000
AD_ASPECT_LABEL = "16:10 landscape"


# ---- Request models ---------------------------------------------------
class AdvertisingSlotUpsert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dealership_id: str
    image_base64: str
    duration_months: int = Field(..., ge=0, le=60)  # 0: change a running booking's picture and keep its dates (#1614)


# ---- Serializers ------------------------------------------------------
def _ad_public(slot: dict) -> dict:
    """Serialize an advertising slot for API list output (no image bytes)."""
    now = datetime.now(timezone.utc)
    ends_at = parse_iso(slot.get("ends_at"))
    active = bool(slot.get("dealership_id")) and (ends_at is not None) and (ends_at > now)
    return {
        "slot_number": slot.get("slot_number"),
        **{key: slot[key] for key in ("campaign", "profile", "rate", "review", "booking") if slot.get(key)},
        "dealership_id": slot.get("dealership_id"),
        "dealership_name": slot.get("dealership_name"),
        "duration_months": slot.get("duration_months"),
        "starts_at": slot.get("starts_at"),
        "ends_at": slot.get("ends_at"),
        "active": active,
        "has_image": _has_image(slot),
        "image_content_type": slot.get("image_content_type"),
        "created_at": slot.get("created_at"),
        "updated_at": slot.get("updated_at"),
    }


async def _ad_public_full(slot: dict) -> dict:
    """With the image exactly as uploaded (the admin's editor sends it back on save)."""
    out = _ad_public(slot)
    out["image_base64"] = await ad_images.original(slot)
    return out


# ---- Images (#592) ------------------------------------------------------
# Only the admin cockpit receives grants. Recheck the role and reference before even a 304.
AD_CACHE_CONTROL = "private, no-cache"
AD_IMAGE_PATH = re.compile(r"/api/ads/images/[0-9a-f]{40}")
LIGHT = {"_id": 0, "image_base64": 0, "metrics": 0, "trial": 0}  # a light list reads the rows without the image bytes, trimmed in Postgres


def _has_image(slot: dict) -> bool:
    """The slot has an image (on the row, in the store, or, read light, as its recorded size)."""
    return bool(slot.get("image_base64") or slot.get("image_ref") or slot.get("image_bytes"))


async def _with_image(slot: dict, light: bool, session: tuple) -> dict:
    """A light list's image link (`image_url`), or an older app's data URL (`image_base64`: the row's own copy, else
    the display copy). A row without a current reference (saved before stage 2, or by an older server since) has no
    link: its own copy is read and sent."""
    h = ad_images.display_hash(slot)
    if light and h:
        user, claims = session
        path = f"/api/ads/images/{h}"
        return {"image_url": f"{path}?access_token={sign_photo_grant(path, claims, user)}"}
    if "image_base64" not in slot:  # read light: its own copy, if it has one
        slot = {**slot, **(await db.advertising_slots.find_one({"slot_number": slot.get("slot_number")},
                                                               {"_id": 0, "image_base64": 1}) or {})}
    return {"image_base64": await ad_images.shown(slot)}


@router.get("/ads/images/{image_hash}")
async def ad_image(image_hash: str, current: dict = Depends(get_user_flexible),
                   if_none_match: Optional[str] = Header(None)):
    """Admin preview only. Recheck the signed-in admin or path grant and current image reference before a 304."""
    if current.get("role") != "admin" or not re.fullmatch(r"[0-9a-f]{40}", image_hash):
        raise HTTPException(404, "Image not found")
    fields = {"_id": 0, **{f: 1 for f in ad_images.REF_FIELDS}}
    slots = await db.advertising_slots.find({}, fields).to_list(studio.LAST_RECORD)
    if not any(ad_images.display_hash(s) == image_hash for s in slots):
        raise HTTPException(404, "Image not found")
    headers = {"Cache-Control": AD_CACHE_CONTROL, "ETag": f'"{image_hash}"'}
    if if_none_match and headers["ETag"] in [tag.strip().removeprefix("W/") for tag in if_none_match.split(",")]:
        return Response(status_code=304, headers=headers)
    got = await ad_images.display_bytes(f"display/{image_hash}")
    if not got:
        raise HTTPException(404, "Image not found")
    return Response(content=got[0], media_type=got[1], headers=headers)


# ---- Routes -----------------------------------------------------------
@router.get("/admin/ads")
async def admin_list_ads(current: dict = Depends(require_admin), session: tuple = Depends(current_session),
                         light: bool = False):
    """List legacy bookings and beta campaign summaries. Dealer delivery is always off."""
    rows = await db.advertising_slots.find({}, LIGHT).to_list(studio.LAST_RECORD)
    if not light:
        # A legacy client only needs the original ten. Never load all campaign images.
        originals = await db.advertising_slots.find({"slot_number": {"$lte": AD_SLOT_COUNT}},
                                                      {"_id": 0, "slot_number": 1, "image_base64": 1}).to_list(AD_SLOT_COUNT)
        images = {s["slot_number"]: s.get("image_base64") for s in originals}
        for slot in rows:
            if slot["slot_number"] in images:
                slot["image_base64"] = images[slot["slot_number"]]
    docs = {d["slot_number"]: d for d in rows}
    # No inline originals or per-plan fallback reads, including before the media cutover.
    plans, profiles = [], []
    for slot in rows:
        if slot.get("campaign") or slot.get("profile"):
            link = await _with_image(slot, True, session) if ad_images.display_hash(slot) else {}
            target = profiles if slot.get("profile") else plans
            target.append({**_ad_public(slot), **link})
    out = []
    for n in range(1, AD_SLOT_COUNT + 1):
        raw = docs.get(n)
        out.append({**_ad_public(raw), **await _with_image(raw, light, session)} if raw
                   else _ad_public({"slot_number": n}))
    groups = await db.dealer_groups.find({}, {"_id": 0, "id": 1, "name": 1}).sort("name", 1).to_list(501)
    return {
        "profiles": profiles,
        "groups": groups[:500],
        "more_groups": len(groups) > 500,
        "provinces": studio.PROVINCES,
        "rates": [_ad_public(r) for r in rows if r.get("rate")],
        "slots": out,
        "campaigns": plans,
        "campaign_limit": PLAN_LIMIT,
        "delivery_enabled": False,
        "total_slots": AD_SLOT_COUNT,
        "spec": {
            "aspect_ratio": AD_ASPECT_LABEL,
            "recommended_width": AD_RECOMMENDED_WIDTH,
            "recommended_height": AD_RECOMMENDED_HEIGHT,
            "max_bytes": AD_MAX_IMAGE_BYTES,
            "formats": ["JPG", "PNG", "WebP"],
        },
    }


@router.get("/admin/ads/{slot_number}")
async def admin_get_ad(slot_number: int, current: dict = Depends(require_admin)):
    if slot_number < 1 or slot_number >= studio.FIRST_RATE:
        raise HTTPException(400, f"slot_number must be 1..{studio.FIRST_RATE - 1}")
    d = await db.advertising_slots.find_one({"slot_number": slot_number}, {"_id": 0})
    return {"slot": await _ad_public_full(d) if d else _ad_public({"slot_number": slot_number})}


def _check_creative(data: bytes, content_type: str):
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as image:
            if Image.MIME[image.format] != content_type.lower().replace("image/jpg", "image/jpeg"):
                raise HTTPException(400, "The file does not match its image type.")
            if image.width * image.height > photo_store.MAX_PIXELS or getattr(image, "is_animated", False):
                raise HTTPException(400, f"Use a still image up to {photo_store.MAX_PIXELS / 1_000_000:g} megapixels.")
            image.load()
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError, KeyError):
        raise HTTPException(400, "Use a valid JPG, PNG or WebP image.")


@router.put("/admin/ads/{slot_number}")
async def admin_upsert_ad(
    slot_number: int,
    payload: AdvertisingSlotUpsert | CampaignSave | ProfileSave | RateSave,
    current: dict = Depends(require_admin),
):
    """Manage campaign plans, advertiser profiles, rates and original bookings."""
    plan = not isinstance(payload, AdvertisingSlotUpsert)
    valid = (isinstance(payload, AdvertisingSlotUpsert) and 1 <= slot_number <= AD_SLOT_COUNT
             or isinstance(payload, CampaignSave) and AD_SLOT_COUNT < slot_number <= LAST_NUMBER
             or isinstance(payload, ProfileSave) and studio.FIRST_PROFILE <= slot_number < studio.FIRST_RATE
             or isinstance(payload, RateSave) and slot_number == studio.rate_number(payload.rate.placement))
    studio.require(valid, "Choose the correct advertising record number.", 400)
    raw = "" if isinstance(payload, RateSave) else payload.image_base64.strip()
    if plan and not raw:
        return await _save_record(slot_number, payload, current, {})
    ctype = "image/jpeg"
    if raw.startswith("data:"):
        try:
            head, b64 = raw.split(",", 1)
            ctype = (head.split(";")[0] or "data:image/jpeg").split(":", 1)[1] or "image/jpeg"
        except Exception:
            raise HTTPException(400, "Malformed image data URL")
    else:
        b64 = raw
    try:
        img_bytes = base64.b64decode(b64, validate=True)
    except Exception:
        raise HTTPException(400, "Image is not valid base64")
    if not img_bytes:
        raise HTTPException(400, "Image is required")
    if len(img_bytes) > AD_MAX_IMAGE_BYTES:
        raise HTTPException(
            413,
            f"Image is {len(img_bytes) // 1024} KB; max is {AD_MAX_IMAGE_BYTES // (1024 * 1024)} MB.",
        )
    if ctype.lower() not in ("image/jpeg", "image/png", "image/webp", "image/jpg"):
        raise HTTPException(400, f"Unsupported image type: {ctype}. Use JPG, PNG or WebP.")

    # Canonical base64 of the bytes checked above, so the photo store keeps it as an image, not as text (#592).
    image_data_url = f"data:{ctype};base64,{base64.b64encode(img_bytes).decode('ascii')}"

    await media_execution.images.run(_check_creative, img_bytes, ctype)

    # The image goes to the photo store with its display copy, made here, off the event loop (#592), once stage 2 is
    # recorded (photo_store.refs_on: every running sweep knows ad slots); before that the slot is saved as before.
    on = photo_store.refs_on()
    image = await ad_images.prepare(image_data_url) if on else {"ref": None, "blobs": {}}

    media = {"image_content_type": ctype, "image_bytes": len(img_bytes), "image": image,
             "image_base64": image_data_url, "on": on}
    if plan:
        return await _save_record(slot_number, payload, current, media)

    dship = await db.dealerships.find_one({"id": payload.dealership_id}, {"_id": 0, "name": 1})
    if not dship:
        raise HTTPException(404, "Dealership not found")
    import docstore
    import trash
    await docstore.prepare(db, ["advertising_slots", trash.TRASH, docstore.AUDIT_COLLECTION])
    async with docstore.transaction(db):
        await docstore.lock(f"ad-slot:{slot_number}")
        existing = await db.advertising_slots.find_one({"slot_number": slot_number}, LIGHT)
        return await _save_booking(slot_number, payload, current, media, existing, dship)


async def _audit(number, action, details):
    import governance
    await governance.record("advertising." + action, "Advertising " + action.replace("_", " "),
                            entity_type="advertising_slots", entity_id=str(number), details=details,
                            db=db, must_commit_with_change=True)


async def _save_record(number, payload, current, media):
    import docstore
    import governance
    await docstore.prepare(db, ["advertising_slots", "dealerships", "dealer_groups", governance.AUDIT_COLLECTION])
    async with docstore.transaction(db):
        await docstore.lock("ad-studio")
        await docstore.lock(f"ad-slot:{number}")
        prior = await db.advertising_slots.find_one({"slot_number": number}, LIGHT)
        studio.check_revision(prior, payload.revision)
        now = datetime.now(timezone.utc).isoformat()
        doc = {"slot_number": number, "created_at": (prior or {}).get("created_at", now),
               "updated_at": now, "updated_by": current["id"]}
        rows = await studio.inventory(db)
        if isinstance(payload, CampaignSave):
            studio.require(not (prior or {}).get("booking"), "Release this booking before editing.")
            await studio.validate_plan(db, payload.campaign, rows)
            doc.update(campaign=payload.campaign.model_dump(mode="json"), review={}, metrics={})
            action = "plan_saved"
            details = {"placement": payload.campaign.placement, "state": payload.campaign.state}
        elif isinstance(payload, ProfileSave):
            studio.require(not any(r.get("booking") and r["campaign"]["profile_id"] == number for r in rows),
                           "Release this advertiser's reservations before editing.")
            if payload.profile.dealership_id:
                site = await db.dealerships.find_one({"id": payload.profile.dealership_id}, studio.ACTIVE_FIELDS)
                studio.require(studio.active(site) or payload.profile.status == "archived", "Choose an active dealership.")
            doc["profile"] = payload.profile.model_dump()
            action, details = "advertiser_saved", {"kind": payload.profile.kind, "status": payload.profile.status}
        else:
            windows = studio.booked(rows, payload.rate.placement)
            studio.require(studio.peak(windows) <= payload.rate.capacity, "Capacity is below reserved inventory.")
            doc["rate"] = payload.rate.model_dump()
            action, details = "rate_saved", doc["rate"]
        if not media and prior and ad_images.ref(prior):
            doc["image_ref_at"] = now
        await _write(doc, media)
        await _audit(number, action, details)
        return {"slot": _ad_public({**(prior or {}), **doc})}


@router.post("/admin/ads/{slot_number}/review")
async def review_campaign(slot_number: int, payload: Decision, current: dict = Depends(require_admin)):
    """Reserve beta inventory only. Pricing is frozen at approval and never billed."""
    import docstore
    import governance
    await docstore.prepare(db, ["advertising_slots", "dealerships", "dealer_groups", governance.AUDIT_COLLECTION])
    async with docstore.transaction(db):
        await docstore.lock("ad-studio")
        await docstore.lock(f"ad-slot:{slot_number}")
        where = {"slot_number": slot_number, "updated_at": payload.revision}
        record = await db.advertising_slots.find_one(where, LIGHT)
        studio.require(record and record.get("campaign"), "Refresh to review the current campaign.")
        change = await studio.review(db, record, payload, current["id"], datetime.now(timezone.utc).isoformat())
        result = await db.advertising_slots.update_one(where, {"$set": change})
        studio.require(result.matched_count, "Campaign changed during review.")
        await _audit(slot_number, payload.decision, {"status": change["review"]["status"]})
        return {"slot": _ad_public({**record, **change})}


@router.post("/admin/ads/tools/preview")
async def simulate(payload: Trial, current: dict = Depends(require_admin)):
    """Simulate today's rotation or record an ordered test event for this admin only."""
    import docstore
    await docstore.prepare(db, ["advertising_slots", "dealerships", "dealer_groups"])
    async with docstore.transaction(db):
        await docstore.lock("ad-studio")
        return await studio.trial(db, payload, current["id"])


@router.get("/admin/ads/tools/reports")
async def preview_reports(current: dict = Depends(require_admin)):
    """Return daily test aggregates, excluding viewer identities and preview tickets."""
    fields = {"_id": 0, "slot_number": 1, "metrics": 1, "campaign": 1}
    rows = await db.advertising_slots.find({"slot_number": {"$gt": AD_SLOT_COUNT, "$lte": LAST_NUMBER}},
                                           fields).to_list(PLAN_LIMIT)
    return {"reports": rows, "delivery_enabled": False}


async def _save_booking(slot_number, payload, current, media, existing, dship):
    now = datetime.now(timezone.utc)
    prior_ends_at = parse_iso((existing or {}).get("ends_at"))
    running = bool(existing and existing.get("dealership_id") and prior_ends_at and prior_ends_at > now)
    same_active_dealer = running and existing["dealership_id"] == payload.dealership_id
    if not payload.duration_months and not same_active_dealer:
        raise HTTPException(400, "This slot has no running booking for that dealership. Choose at least one month.")
    replaced = None
    if running and not same_active_dealer:
        import trash
        # The slot lock and transaction cover both the recoverable copy and its replacement (#1614).
        replaced = await trash.move_to_trash(
            db, "advertising_slots", {"slot_number": slot_number},
            label=f"Advertising slot {slot_number} · {existing.get('dealership_name') or 'earlier booking'}",
            reason="Replaced by another dealership's booking")
        studio.require(replaced, "The previous booking changed. Refresh and try again.")
        existing = None

    starts_at = (parse_iso(existing["starts_at"]) or now) if same_active_dealer else now
    prior_months = int(existing.get("duration_months") or 0) if same_active_dealer else 0
    new_total_months = prior_months + payload.duration_months
    # Honour the stored end even for older bookings with adjusted dates.
    ends_at = (prior_ends_at if same_active_dealer else now) + timedelta(days=30 * payload.duration_months)

    doc = {
        "slot_number": slot_number,
        "dealership_id": payload.dealership_id,
        "dealership_name": dship.get("name"),
        "duration_months": new_total_months,
        "starts_at": starts_at.isoformat(),
        "ends_at": ends_at.isoformat(),
        "created_at": (existing or {}).get("created_at") or now.isoformat(),
        "updated_at": now.isoformat(),
        "updated_by": current["id"],
    }
    await _write(doc, media)
    return {
        "slot": _ad_public(doc),  # no image bytes back: the editor has them
        "added_months": payload.duration_months,
        "replaced": bool(replaced),
        "extended_from_active": same_active_dealer,
    }


async def _write(doc, media):
    """Caller holds the number lock. Save the row before the sweep lock, as in the media cutover."""
    unset = {}
    if media:
        doc.update(image_content_type=media["image_content_type"], image_bytes=media["image_bytes"])
        if media["on"]:
            doc.update(image_ref=media["image"]["ref"], image_ref_at=doc["updated_at"])
        else:
            unset.update(image_ref="", image_ref_at="")
        if media["on"] and photo_store.off_record():
            unset["image_base64"] = ""
        else:
            doc["image_base64"] = media["image_base64"]
    await db.advertising_slots.update_one(
        {"slot_number": doc["slot_number"]},
        {"$set": doc, **({"$unset": unset} if unset else {})}, upsert=True)
    if media:
        await photo_store.store_blobs(media["image"]["blobs"])


@router.delete("/admin/ads/{slot_number}")
async def admin_clear_ad(slot_number: int, current: dict = Depends(require_admin), revision: str | None = None):
    """Move a campaign or legacy booking to recoverable trash."""
    if slot_number < 1 or slot_number > LAST_NUMBER:
        raise HTTPException(400, f"slot_number must be 1..{LAST_NUMBER}")
    import trash
    where = {"slot_number": slot_number}
    if slot_number > AD_SLOT_COUNT:
        if not revision:
            raise HTTPException(409, "Refresh the campaign before moving it to Trash.")
        where["updated_at"] = revision
        where["booking"] = None
    import docstore
    await docstore.prepare(db, ["advertising_slots", trash.TRASH])
    async with docstore.transaction(db):
        if slot_number > AD_SLOT_COUNT:
            await docstore.lock("ad-studio")
        await docstore.lock(f"ad-slot:{slot_number}")
        moved = await trash.move_to_trash(db, "advertising_slots", where,
                                          label=f"Advertising slot {slot_number}", reason="Cleared by an admin")
    if slot_number > AD_SLOT_COUNT and not moved:
        raise HTTPException(409, "This campaign changed. Refresh before moving it to Trash.")
    return {"ok": True, "slot_number": slot_number}


@router.get("/ads/active")
async def list_active_ads(session: tuple = Depends(current_session), light: bool = False):
    """Compatibility endpoint. Advertising is off for every client, including older Home tiles."""
    return {"ads": []}


__all__ = ["router"]
