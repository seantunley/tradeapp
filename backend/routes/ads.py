"""Home advertising slot routes.

Extracted from `backend/server.py` on 2026-08-09 as the first
proof-of-concept for splitting the monolithic route file into
per-domain modules.

Ten fixed slots (1..10). Admin uploads an image per slot, assigns a
dealership and a duration in months. Slots aren't charged (billing was
removed in Dec 2026).

The module owns its own `APIRouter` (no prefix — matches the previous
`@api_router.get("/admin/ads")` style routes). It's included in the
parent `api_router` at the bottom of `server.py`.
"""

from __future__ import annotations

import base64
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

from core import ad_images, photo_store
from core.auth import current_session, get_user_flexible, require_admin, sign_photo_grant
from core.db import db
from core.util import parse_iso


router = APIRouter()


# ---- Constants --------------------------------------------------------
AD_SLOT_COUNT = 10
AD_MAX_IMAGE_BYTES = 3 * 1024 * 1024
AD_RECOMMENDED_WIDTH = 1600
AD_RECOMMENDED_HEIGHT = 1000
AD_ASPECT_LABEL = "16:10 landscape"


# ---- Request models ---------------------------------------------------
class AdvertisingSlotUpsert(BaseModel):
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
# A list names each image by its own content-hashed route instead of carrying it (light=1, the current apps); an older
# app's list (no light) still gets a data URL. The route's answer may be kept by the viewer's own browser (`private`,
# never a shared cache) but is revalidated on every view (`no-cache`, as #561's car photos): each time the route checks
# the sign-in (or grant) and that the ad is still running before answering 304 without the bytes. The list signs a
# photo grant into each URL (an <img> can't send the sign-in header): #561's, stable for a 12-hour period and capped at
# the session's end, so the same image keeps the same URL all period (the browser's copy is reused, revalidated) and
# a home page left open keeps loading its rotating images; it ends at once on sign-out or a password change.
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


def _active(slot: dict, now: datetime) -> bool:
    ends_at = parse_iso(slot.get("ends_at"))
    return bool(ends_at and ends_at > now)


@router.get("/ads/images/{image_hash}")
async def ad_image(image_hash: str, current: dict = Depends(get_user_flexible),
                   if_none_match: Optional[str] = Header(None)):
    """One advertising image's display copy (WebP), by its content hash: only an image a slot names (never any other
    photo store bytes, nor one a slot names only by a stale reference), a running ad's to anyone signed in, as
    /ads/active lists it, any slot's to an admin. The same image may be in several slots: allowed if any of them is.
    The sign-in header or a download grant for this path, checked on every request, a revalidation too. ETag = the
    hash: a revalidation answers 304 without the bytes."""
    if not re.fullmatch(r"[0-9a-f]{40}", image_hash):
        raise HTTPException(404, "Image not found")
    now = datetime.now(timezone.utc)
    fields = {"_id": 0, "ends_at": 1, **{f: 1 for f in ad_images.REF_FIELDS}}
    slots = [s for s in await db.advertising_slots.find({}, fields).to_list(50) if ad_images.display_hash(s) == image_hash]
    if not slots or not (current.get("role") == "admin" or any(_active(s, now) for s in slots)):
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
    """List all 10 advertising slots (fills in empty placeholders).

    `light=1` (the current admin cockpit): each populated slot names its image by link (`image_url`), so the grid
    carries no image bytes; the editor reads the slot itself (with the original) when it opens. Without it (older
    apps), each slot carries `image_base64` as before. (`session`: the claims each link's grant is bound to.)
    """
    docs = {
        d["slot_number"]: d
        async for d in db.advertising_slots.find({}, LIGHT if light else {"_id": 0})
    }
    out = []
    for n in range(1, AD_SLOT_COUNT + 1):
        raw = docs.get(n)
        out.append({**_ad_public(raw), **await _with_image(raw, light, session)} if raw
                   else _ad_public({"slot_number": n}))
    return {
        "slots": out,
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
    if slot_number < 1 or slot_number > AD_SLOT_COUNT:
        raise HTTPException(400, f"slot_number must be 1..{AD_SLOT_COUNT}")
    d = await db.advertising_slots.find_one({"slot_number": slot_number}, {"_id": 0})
    return {"slot": await _ad_public_full(d) if d else _ad_public({"slot_number": slot_number})}


@router.put("/admin/ads/{slot_number}")
async def admin_upsert_ad(
    slot_number: int,
    payload: AdvertisingSlotUpsert,
    current: dict = Depends(require_admin),
):
    """Assign an advertiser to a slot for a given number of months. Editing an existing ACTIVE slot for the
    SAME dealership extends the run by the months given; with 0 months only the picture changes. Saving another
    dealership over an ACTIVE slot moves that booking to the trash first, as Clear does, so it can be restored (#1614)."""
    if slot_number < 1 or slot_number > AD_SLOT_COUNT:
        raise HTTPException(400, f"slot_number must be 1..{AD_SLOT_COUNT}")

    raw = (payload.image_base64 or "").strip()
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
        img_bytes = base64.b64decode(b64, validate=False)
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

    dship = await db.dealerships.find_one({"id": payload.dealership_id}, {"_id": 0})
    if not dship:
        raise HTTPException(404, "Dealership not found")

    # The image goes to the photo store with its display copy, made here, off the event loop (#592), once stage 2 is
    # recorded (photo_store.refs_on: every running sweep knows ad slots); before that the slot is saved as before.
    on = photo_store.refs_on()
    image = await ad_images.prepare(image_data_url) if on else {"ref": None, "blobs": {}}

    now = datetime.now(timezone.utc)
    import docstore
    import trash
    await docstore.prepare(db, ["advertising_slots", trash.TRASH, docstore.AUDIT_COLLECTION])
    async with docstore.transaction(db):  # the row first (its lock), then the bytes under the sweep lock
        await docstore.lock(f"ad-slot:{slot_number}")  # an empty slot has no row to lock: a restore takes this too
        existing = await db.advertising_slots.find_one({"slot_number": slot_number},
                                                       {"_id": 0, "image_base64": 0, "image_ref": 0})
        running = bool(existing and existing.get("dealership_id") and _active(existing, now))
        same_active_dealer = running and existing["dealership_id"] == payload.dealership_id
        if not (payload.duration_months or same_active_dealer):
            raise HTTPException(400, "This slot has no running booking for that dealership. Choose at least one month.")
        replaced = None
        if running and not same_active_dealer:  # kept whole in the trash, its picture included (#1614)
            replaced = await trash.move_to_trash(
                db, "advertising_slots", {"slot_number": slot_number},
                label=f"Advertising slot {slot_number} · {existing.get('dealership_name') or 'earlier booking'}",
                reason="Replaced by another dealership's booking")
            existing = None
        starts_at, new_total_months = now, payload.duration_months
        if same_active_dealer:
            starts_at = parse_iso(existing["starts_at"]) or now
            new_total_months += int(existing.get("duration_months") or 0)
        ends_at = starts_at + timedelta(days=30 * new_total_months)

        doc = {
            "slot_number": slot_number,
            "dealership_id": payload.dealership_id,
            "dealership_name": dship.get("name"),
            "image_content_type": ctype,
            "image_bytes": len(img_bytes),
            "duration_months": new_total_months,
            "starts_at": starts_at.isoformat(),
            "ends_at": ends_at.isoformat() if payload.duration_months else existing["ends_at"],
            "created_at": (existing or {}).get("created_at") or now.isoformat(),
            "updated_at": now.isoformat(),
            "updated_by": current["id"],
        }
        # The reference is stamped with this save's updated_at (ad_images.ref). In the compatible phase the row keeps the
        # image too, as older servers read it (photo_store.off_record); before stage 2 it keeps only the image.
        off = on and photo_store.off_record()
        unset = {"image_base64": ""} if off else {}
        if on:
            doc |= {"image_ref": image["ref"], "image_ref_at": doc["updated_at"]}
        else:
            unset = {"image_ref": "", "image_ref_at": ""}
        if not off:
            doc["image_base64"] = image_data_url
        await db.advertising_slots.update_one(
            {"slot_number": slot_number},
            {"$set": doc, **({"$unset": unset} if unset else {})},
            upsert=True,
        )
        await photo_store.store_blobs(image["blobs"])

    return {
        "slot": _ad_public(doc),  # no image bytes back: the editor has them
        "added_months": payload.duration_months,
        "extended_from_active": same_active_dealer,
        "replaced": bool(replaced),  # the earlier booking is in the trash
    }


@router.delete("/admin/ads/{slot_number}")
async def admin_clear_ad(slot_number: int, current: dict = Depends(require_admin)):
    """Clear a slot. Does NOT refund the dealer — advertising is a
    pre-paid placement; the slot simply drops out of the home rotation."""
    if slot_number < 1 or slot_number > AD_SLOT_COUNT:
        raise HTTPException(400, f"slot_number must be 1..{AD_SLOT_COUNT}")
    import trash
    await trash.move_to_trash(db, "advertising_slots", {"slot_number": slot_number},
                              label=f"Advertising slot {slot_number}", reason="Cleared by an admin")
    return {"ok": True, "slot_number": slot_number}


@router.get("/ads/active")
async def list_active_ads(session: tuple = Depends(current_session), light: bool = False):
    """Currently-active ads for the Home advertising tile. Any logged-in user can call this. `light=1` (the current
    app): each ad names its image by link (`image_url`), so the list carries no image bytes (#592); without it (older
    apps) each carries `image_base64` as before."""
    now = datetime.now(timezone.utc)
    fields = {"_id": 0, "slot_number": 1, "dealership_name": 1, "ends_at": 1, "image_bytes": 1,
              **{f: 1 for f in ad_images.REF_FIELDS}}
    docs = await db.advertising_slots.find({}, fields if light else {"_id": 0}).sort("slot_number", 1).to_list(50)
    out = []
    for d in docs:
        if not _has_image(d) or not _active(d, now):
            continue
        out.append({
            "slot_number": d.get("slot_number"),
            **await _with_image(d, light, session),
            "dealership_name": d.get("dealership_name"),
            "ends_at": d.get("ends_at"),
        })
    return {"ads": out}


__all__ = ["router"]
