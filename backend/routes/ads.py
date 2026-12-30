"""Admin advertising studio. Legacy bookings and beta plans are never delivered to dealers."""

from __future__ import annotations

import base64
import io
import re
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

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
class Campaign(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    advertiser: str = Field(min_length=1, max_length=50)
    headline: str = Field(min_length=1, max_length=64)
    detail: str = Field(default="", max_length=100)
    placement: Literal["recon_footer", "history_footer", "reports_footer"]
    action: Literal["", "Learn more", "View offer", "Get a quote"] = ""
    state: Literal["draft", "planned", "paused"] = "draft"
    start: date
    end: date

    @model_validator(mode="after")
    def check_window(self):
        if self.end < self.start or self.end - self.start > timedelta(days=365):
            raise ValueError("Choose an end date within 365 days of the start.")
        return self


class CampaignSave(BaseModel):
    model_config = ConfigDict(extra="forbid")

    campaign: Campaign
    # A null revision claims a free number. A stale tab cannot replace a different plan.
    revision: str | None
    image_base64: str = ""


class AdvertisingSlotUpsert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dealership_id: str
    image_base64: str
    duration_months: int = Field(..., ge=1, le=60)


# ---- Serializers ------------------------------------------------------
def _ad_public(slot: dict) -> dict:
    """Serialize an advertising slot for API list output (no image bytes)."""
    now = datetime.now(timezone.utc)
    ends_at = parse_iso(slot.get("ends_at"))
    active = bool(slot.get("dealership_id")) and (ends_at is not None) and (ends_at > now)
    return {
        "slot_number": slot.get("slot_number"),
        **({"campaign": slot["campaign"]} if slot.get("campaign") else {}),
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
LIGHT = {"_id": 0, "image_base64": 0}  # a light list reads the rows without the image bytes, trimmed in Postgres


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
    slots = await db.advertising_slots.find({}, fields).to_list(LAST_NUMBER)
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
    rows = await db.advertising_slots.find({}, LIGHT).to_list(LAST_NUMBER)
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
    plans = []
    for slot in rows:
        if slot.get("campaign"):
            link = await _with_image(slot, True, session) if ad_images.display_hash(slot) else {}
            plans.append({**_ad_public(slot), **link})
    out = []
    for n in range(1, AD_SLOT_COUNT + 1):
        raw = docs.get(n)
        out.append({**_ad_public(raw), **await _with_image(raw, light, session)} if raw
                   else _ad_public({"slot_number": n}))
    return {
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
    if slot_number < 1 or slot_number > LAST_NUMBER:
        raise HTTPException(400, f"slot_number must be 1..{LAST_NUMBER}")
    d = await db.advertising_slots.find_one({"slot_number": slot_number}, {"_id": 0})
    return {"slot": await _ad_public_full(d) if d else _ad_public({"slot_number": slot_number})}


def _check_creative(data: bytes, content_type: str):
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as image:
            if Image.MIME[image.format] != content_type.lower().replace("image/jpg", "image/jpeg"):
                raise HTTPException(400, "The file does not match its image type.")
            if image.width * image.height > 12_000_000 or getattr(image, "is_animated", False):
                raise HTTPException(400, "Use a still image up to 12 megapixels.")
            image.load()
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError, KeyError):
        raise HTTPException(400, "Use a valid JPG, PNG or WebP image.")


@router.put("/admin/ads/{slot_number}")
async def admin_upsert_ad(
    slot_number: int,
    payload: AdvertisingSlotUpsert | CampaignSave,
    current: dict = Depends(require_admin),
):
    """Save a beta campaign with revision checking, or maintain an original dealership booking."""
    plan = isinstance(payload, CampaignSave)
    if not 1 <= slot_number <= LAST_NUMBER or plan != (slot_number > AD_SLOT_COUNT):
        raise HTTPException(400, "Choose a valid campaign or legacy booking number.")

    raw = (payload.image_base64 or "").strip()
    if plan and not raw:
        return await _save_plan(slot_number, payload, current, {})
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
        return await _save_plan(slot_number, payload, current, media)

    dship = await db.dealerships.find_one({"id": payload.dealership_id}, {"_id": 0, "name": 1})
    if not dship:
        raise HTTPException(404, "Dealership not found")
    import docstore
    await docstore.prepare(db, ["advertising_slots"])
    async with docstore.transaction(db):
        await docstore.lock(f"ad-slot:{slot_number}")
        existing = await db.advertising_slots.find_one({"slot_number": slot_number}, LIGHT)
        return await _save_booking(slot_number, payload, current, media, existing, dship)


async def _save_plan(number, payload: CampaignSave, current, media):
    import docstore
    import governance
    await docstore.prepare(db, ["advertising_slots", governance.AUDIT_COLLECTION])
    async with docstore.transaction(db):
        await docstore.lock(f"ad-slot:{number}")
        prior = await db.advertising_slots.find_one({"slot_number": number}, LIGHT)
        if (prior is None) != (payload.revision is None) or (prior or {}).get("updated_at") != payload.revision:
            raise HTTPException(409, "This campaign changed. Close it and refresh before editing.")
        now = datetime.now(timezone.utc).isoformat()
        doc = {"slot_number": number, "campaign": payload.campaign.model_dump(mode="json"),
               "created_at": (prior or {}).get("created_at", now), "updated_at": now, "updated_by": current["id"]}
        if not media and prior:
            if ad_images.ref(prior):
                doc["image_ref_at"] = now
            if prior.get("image_bytes"):
                doc["image_bytes"] = prior["image_bytes"]
        await _write(doc, media)
        await governance.record("advertising.plan_saved", "Saved advertising plan", entity_type="advertising_slots",
                                entity_id=str(number), details={"placement": payload.campaign.placement,
                                                                "state": payload.campaign.state},
                                db=db, must_commit_with_change=True)
        return {"slot": _ad_public(doc)}


async def _save_booking(slot_number, payload, current, media, existing, dship):
    now = datetime.now(timezone.utc)
    prior_ends_at = parse_iso((existing or {}).get("ends_at"))
    same_active_dealer = bool(
        existing
        and existing.get("dealership_id") == payload.dealership_id
        and prior_ends_at
        and prior_ends_at > now
    )
    if same_active_dealer:
        starts_at = parse_iso(existing["starts_at"]) or now
        prior_months = int(existing.get("duration_months") or 0)
        new_total_months = prior_months + payload.duration_months
        delta_months = payload.duration_months
    else:
        starts_at = now
        new_total_months = payload.duration_months
        delta_months = payload.duration_months

    ends_at = starts_at + timedelta(days=30 * new_total_months)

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
        "added_months": delta_months,
        "extended_from_active": bool(same_active_dealer),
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
