"""Saved submission drafts: list, open, save and delete. A draft's photos live in the photo store (core/draft_photos,
#590): the list carries none, opening a draft gives them back as saved."""
from __future__ import annotations

import uuid
from typing import Optional

import trash
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator

from core import draft_photos, photo_store
from core.auth import get_current_user
from core.db import db
from core.util import now_utc
from models.submission import clean_extras, clean_extras_other, clean_panel_photos, clean_panels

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
                           ("marked_panels", lambda value: clean_panels(value, draft=True))):
            if key in data:
                data[key] = clean(data[key])
        if "panel_photos" in data:
            data["panel_photos"] = clean_panel_photos(data["panel_photos"], data.get("marked_panels", []))
        return data


@router.get("/drafts")
async def list_drafts(current: dict = Depends(get_current_user)):
    """The dealer's drafts, newest first, without their photos, disc or recon lines (#590): the lists show a label and
    a date, and opening a draft reads it whole. Trimmed inside Postgres, so the photos never leave the database."""
    if current.get("role") == "admin":
        # Admins do not have their own drafts to submit vehicles.
        return {"drafts": []}
    drafts = await db.submission_drafts.find(
        {"dealer_id": current["id"]}, draft_photos.LIST_PROJECTION
    ).sort("updated_at", -1).to_list(200)
    return {"drafts": drafts}


@router.get("/drafts/{draft_id}")
async def get_draft(draft_id: str, current: dict = Depends(get_current_user)):
    """One draft, its data exactly as saved: photos (and the disc) rebuilt from the store, for the dealer who drafted
    it only. Every app reads it as before."""
    d = await db.submission_drafts.find_one(
        {"id": draft_id, "dealer_id": current["id"]}, {"_id": 0}
    )
    if not d:
        raise HTTPException(404, "Draft not found")
    return {"draft": await draft_photos.with_photos(d)}


@router.post("/drafts")
async def upsert_draft(payload: SubmissionDraft, current: dict = Depends(get_current_user)):
    """Create or update a submission draft for the current dealer.

    Drafts store the raw form state (partial fields, any subset of the final
    SubmissionCreate schema plus a friendly label). They are NEVER exposed to
    admins. Deleting a draft moves it to the trash.

    The photos go to the photo store (core/draft_photos, #590), each stored once however often the draft is saved;
    the row names them, once stage 2 is recorded (photo_store.refs_on: every running sweep knows drafts); before that
    a draft is saved exactly as before. In the compatible phase they stay in `data` too, as older servers read them.
    The answer carries the draft without its photos (the app doesn't read them back; it has them)."""
    if current.get("role") == "admin":
        raise HTTPException(403, "Drafts are dealer-only")
    now = now_utc()
    # Ownership first, before anything is stored: an id the caller doesn't own is refused outright.
    existing = None
    if payload.id:
        existing = await db.submission_drafts.find_one({"id": payload.id, "dealer_id": current["id"]},
                                                       draft_photos.LIST_PROJECTION)
        if not existing:
            raise HTTPException(404, "Draft not found")
    draft_id = payload.id or str(uuid.uuid4())
    data = dict(payload.data or {})
    on = photo_store.refs_on()
    media = await draft_photos.prepare(data) if on else {"media": [], "blobs": {}}  # off the event loop, before the tx
    kept = draft_photos.stripped(data, media["media"]) if on and photo_store.off_record() else data
    refs = {"$set": {"media": media["media"], "media_at": now}} if on else {"$unset": {"media": "", "media_at": ""}}
    import docstore
    await docstore.prepare(db, ["submission_drafts"])
    if existing:
        update = {
            "data": kept,
            "label": payload.label or existing.get("label"),
            "updated_at": now,
        }
        async with docstore.transaction(db):  # the row first (its lock), then the bytes under the sweep lock
            r = await db.submission_drafts.update_one(
                {"id": payload.id, "dealer_id": current["id"]},
                {"$set": {**update, **refs.get("$set", {})}, **({"$unset": refs["$unset"]} if "$unset" in refs else {})}
            )
            if not r.matched_count:  # deleted meanwhile
                raise HTTPException(404, "Draft not found")
            await photo_store.store_blobs(media["blobs"])
        return {"draft": {**existing, **update, "data": draft_photos.without_photos(data)}}
    # New draft — synthesize a friendly label from the vehicle bits if the
    # client didn't provide one.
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
        "data": kept,
        "label": label,
        "created_at": now,
        "updated_at": now,
    }
    async with docstore.transaction(db):
        await db.submission_drafts.insert_one({**doc, **refs.get("$set", {})})
        await photo_store.store_blobs(media["blobs"])
    return {"draft": {**doc, "data": draft_photos.without_photos(data)}}


@router.delete("/drafts/{draft_id}")
async def delete_draft(draft_id: str, current: dict = Depends(get_current_user)):
    draft = await db.submission_drafts.find_one({"id": draft_id, "dealer_id": current["id"]}, {"_id": 0, "label": 1})
    if not draft:
        raise HTTPException(404, "Draft not found")
    # The row and the photos it names go to the trash together (trash.py holds the photo sweep's lock for it).
    await trash.move_to_trash(db, "submission_drafts", {"id": draft_id, "dealer_id": current["id"]},
                              label=f"Draft {draft.get('label') or draft_id}", reason="Discarded by the dealer")
    return {"status": "deleted"}
