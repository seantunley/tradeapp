"""Saved submission drafts: list, open, save and delete."""
from __future__ import annotations

import asyncio
import uuid
from typing import Optional

import trash
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator

from core.auth import get_current_user
from core.db import db
from core.storage import _looks_like_base64_image, store_image, store_photos
from core.util import now_utc
from models.submission import clean_extras, clean_extras_other, clean_panels

router = APIRouter()


# ============ Submission drafts ============
class SubmissionDraft(BaseModel):
    id: Optional[str] = None
    label: Optional[str] = None
    data: dict  # arbitrary partial form-state; validated when finalised

    @field_validator("data")
    @classmethod
    def _extras_and_panels(cls, data: dict) -> dict:
        """Extras fitted and marked panels (#631) keep the submission's shape in a draft too: an unknown extra or
        panel is refused here, not only at submit."""
        for key, clean in (("extras_fitted", clean_extras), ("extras_other", clean_extras_other),
                           ("marked_panels", clean_panels)):
            if key in data:
                data[key] = clean(data[key])
        return data


@router.get("/drafts")
async def list_drafts(current: dict = Depends(get_current_user)):
    if current.get("role") == "admin":
        # Admins do not have their own drafts to submit vehicles.
        return {"drafts": []}
    drafts = await db.submission_drafts.find(
        {"dealer_id": current["id"]}, {"_id": 0}
    ).sort("updated_at", -1).to_list(200)
    return {"drafts": drafts}


@router.get("/drafts/{draft_id}")
async def get_draft(draft_id: str, current: dict = Depends(get_current_user)):
    d = await db.submission_drafts.find_one(
        {"id": draft_id, "dealer_id": current["id"]}, {"_id": 0}
    )
    if not d:
        raise HTTPException(404, "Draft not found")
    return {"draft": d}


@router.post("/drafts")
async def upsert_draft(payload: SubmissionDraft, current: dict = Depends(get_current_user)):
    """Create or update a submission draft for the current dealer.

    Drafts store the raw form state (partial fields, any subset of the final
    SubmissionCreate schema plus a friendly label). They are NEVER exposed to
    admins. Deleting a draft is permanent.
    """
    if current.get("role") == "admin":
        raise HTTPException(403, "Drafts are dealer-only")
    now = now_utc()
    # Ownership first, before anything is uploaded: an id the caller doesn't own is refused outright.
    existing = None
    if payload.id:
        existing = await db.submission_drafts.find_one({"id": payload.id, "dealer_id": current["id"]}, {"_id": 0})
        if not existing:
            raise HTTPException(404, "Draft not found")
    # Upload any base64 photos so the draft document stays small. Drafts get their own folder per dealer,
    # never the live submissions folder, so a draft can't overwrite a real submission's photos (H-03).
    draft_id = payload.id or str(uuid.uuid4())
    draft_folder = f"fourbuy/drafts/{current['id']}/{draft_id}"
    data = dict(payload.data or {})
    if isinstance(data.get("photos"), dict):
        data["photos"] = await asyncio.to_thread(store_photos, data["photos"], draft_id, draft_folder) or {}
    if _looks_like_base64_image(data.get("license_disk_data")):
        data["license_disk_data"] = await asyncio.to_thread(store_image, 
            data["license_disk_data"],
            folder=draft_folder,
            public_id="license_disk",
        )
    # Recon items may carry an optional per-line base64 photo — upload them
    # so drafts stay small in Mongo too.
    if isinstance(data.get("recon_items"), list):
        recon_folder = f"{draft_folder}/recon"
        new_items: list[dict] = []
        for idx, item in enumerate(data["recon_items"] or []):
            if not isinstance(item, dict):
                new_items.append(item)
                continue
            clean = dict(item)
            photo_val = clean.get("photo")
            if _looks_like_base64_image(photo_val):
                clean["photo"] = await asyncio.to_thread(store_image, 
                    photo_val, folder=recon_folder, public_id=f"item_{idx}",
                )
            new_items.append(clean)
        data["recon_items"] = new_items
    payload_data = data
    if existing:
        update = {
            "data": payload_data,
            "label": payload.label or existing.get("label"),
            "updated_at": now,
        }
        await db.submission_drafts.update_one(
            {"id": payload.id, "dealer_id": current["id"]}, {"$set": update}
        )
        return {"draft": {**existing, **update}}
    # New draft — synthesize a friendly label from the vehicle bits if the
    # client didn't provide one.
    data = payload_data
    label = payload.label or " ".join(
        str(x) for x in [
            data.get("year_registered") or data.get("year_of_production") or data.get("year"),
            data.get("make_name"),
            data.get("model_name"),
        ] if x
    ) or "Untitled draft"
    doc = {
        "id": draft_id,
        "dealer_id": current["id"],
        "data": data,
        "label": label,
        "created_at": now,
        "updated_at": now,
    }
    await db.submission_drafts.insert_one(doc)
    doc.pop("_id", None)
    return {"draft": doc}


@router.delete("/drafts/{draft_id}")
async def delete_draft(draft_id: str, current: dict = Depends(get_current_user)):
    draft = await db.submission_drafts.find_one({"id": draft_id, "dealer_id": current["id"]}, {"_id": 0, "label": 1})
    if not draft:
        raise HTTPException(404, "Draft not found")
    await trash.move_to_trash(db, "submission_drafts", {"id": draft_id, "dealer_id": current["id"]},
                              label=f"Draft {draft.get('label') or draft_id}", reason="Discarded by the dealer")
    return {"status": "deleted"}
