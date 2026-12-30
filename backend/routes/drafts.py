"""Saved submission drafts: list, open, save and delete. A draft's photos live in the photo store (core/draft_photos,
#590): the list carries none, opening a draft gives them back as saved."""
from __future__ import annotations

import uuid
from typing import Optional

import trash
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field, field_validator

from core import draft_photos, photo_store, save_runs, tenancy
from core.auth import get_current_user
from core.db import db
from core.util import now_utc
from models.submission import SentLocation, clean_extras, clean_extras_other, clean_panel_photos, clean_panels, recording_ids
from routes import inspection_recordings
from services.submission_builder import other_vehicle

router = APIRouter()


# ============ Submission drafts ============
class SubmissionDraft(BaseModel):
    id: Optional[str] = None
    label: Optional[str] = None
    data: dict  # arbitrary partial form-state; validated when finalised
    # Where the device was (#1563). Kept beside `data`, so no answer to the dealer holds it. The first
    # position stays (owner, 28 December 2026): one marked `another_car`, or saved with what is clearly another car,
    # replaces it, and null, or one that can't be read, takes it off. No value, or a reason there is none, leaves it as
    # it is. The car it was read for is kept with it, so no other car is given it at submit.
    loaded_location: SentLocation = None

    @field_validator("data")
    @classmethod
    def _extras_and_panels(cls, data: dict) -> dict:
        """Extras fitted and marked panels (#631) keep the submission's shape in a draft too: an unknown extra or
        panel is refused here, not only at submit."""
        for key, clean in (("extras_fitted", clean_extras), ("extras_other", clean_extras_other),
                           ("inspection_recording_ids", recording_ids),
                           ("marked_panels", lambda value: clean_panels(value, draft=True))):
            if key in data:
                data[key] = clean(data[key])
        if cls is not Checkpoint and draft_photos.spots(data, reuse=True):
            raise ValueError("Photo reuse requires a draft checkpoint")
        if "panel_photos" in data:
            data["panel_photos"] = clean_panel_photos(
                data["panel_photos"], data.get("marked_panels", []), allow_keep=cls is Checkpoint)
        return data


class Checkpoint(SubmissionDraft):
    revision: Optional[str] = None
    create_key: str = Field(min_length=8, max_length=100)


def draft_label(data: dict) -> str:
    vehicle = " ".join(str(x).strip() for x in (
        data.get("year_registered") or data.get("year_of_production") or data.get("year"),
        data.get("make_name"), data.get("model_name")) if x).strip()
    plate = str(data.get("license_number") or "").strip().upper()
    vin = str(data.get("vin") or "").strip().upper()
    identity = plate if plate and plate != "TBC" else f"VIN …{vin[-6:]}" if len(vin) > 6 else ""
    return " · ".join(part for part in (vehicle, identity) if part) or "Untitled draft"


def _label(row: dict) -> str:
    if row.get("generated_label", row.get("label") in (None, "", "Untitled draft")):
        return draft_label(row["data"])
    return row["label"]


@router.get("/drafts")
async def list_drafts(current: dict = Depends(get_current_user), before: Optional[str] = None,
                      before_id: Optional[str] = None):
    """The dealer's drafts, newest first, without their photos, disc or recon lines (#590): the lists show a label and
    a date, and opening a draft reads it whole. Trimmed inside Postgres, so the photos never leave the database."""
    if current.get("role") == "admin":
        # Admins do not have their own drafts to submit vehicles.
        return {"drafts": []}
    query = inspection_recordings.draft_scope(current)
    if before and before_id:
        query["$or"] = [{"updated_at": {"$lt": before}}, {"updated_at": before, "id": {"$lt": before_id}}]
    drafts = await db.submission_drafts.find(query, draft_photos.LIST_PROJECTION).sort(
        [("updated_at", -1), ("id", -1)]).limit(201).to_list(201)
    for row in drafts[:200]:
        row["label"] = _label(row)
    return {"drafts": drafts[:200], "has_more": len(drafts) > 200}


@router.get("/drafts/{draft_id}")
async def get_draft(draft_id: str, current: dict = Depends(get_current_user)):
    """One draft, its data exactly as saved: photos (and the disc) rebuilt from the store, for the dealer who drafted
    it only. Every app reads it as before."""
    d = await db.submission_drafts.find_one(
        {"id": draft_id, **inspection_recordings.draft_scope(current)}, {"_id": 0, "loaded_location": 0}
    )
    if not d:
        raise HTTPException(404, "Draft not found")
    return {"draft": await draft_photos.with_photos(d)}


@router.post("/drafts/checkpoint")
async def checkpoint(payload: Checkpoint, current: dict = Depends(get_current_user),
                     save: Optional[str] = Header(None, alias=save_runs.HEADER, max_length=100)):
    """A separate route so a server predating checkpoints can never store photo markers as data. The Idempotency-Key
    header numbers the save (core/save_runs), so one whose answer was lost doesn't block the next (#1499)."""
    return await _save(payload, current, save)


@router.post("/drafts")
async def upsert_draft(payload: SubmissionDraft, current: dict = Depends(get_current_user)):
    """Save a whole draft, as apps from before checkpoints do. See _save."""
    return await _save(payload, current)


async def _save(payload: SubmissionDraft, current: dict, save: Optional[str] = None) -> dict:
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
    # Ownership first, before anything is stored: an id the caller doesn't own is refused outright.
    existing = None
    checkpoint = isinstance(payload, Checkpoint)
    conflict = HTTPException(409, "This draft changed. Reopen it from Saved drafts.")
    if payload.id:
        projection = {k: v for k, v in draft_photos.LIST_PROJECTION.items() if k != "loaded_location"}
        if checkpoint:
            projection = {"updated_at": 1, "label": 1, "generated_label": 1, "save_mark": 1, "loaded_location": 1}
            # Read only media groups with requested same-slot reuse, never unrelated form fields.
            reuse = draft_photos.spots(payload.data, reuse=True)
            if reuse:
                projection.update({"media": 1, "media_at": 1})
                projection.update({f"data.{path[0]}": 1 for path, _ in reuse})
        # Read by id and user only to keep the narrow checkpoint projection in Postgres. The write
        # below checks the draft's recording dealership atomically against the selected one.
        existing = await db.submission_drafts.find_one({"id": payload.id, "dealer_id": current["id"]}, projection)
        if not existing:
            raise HTTPException(404, "Draft not found")
        if checkpoint and (not payload.revision or existing.get("updated_at") != payload.revision) \
                and not save_runs.continues(existing.get("save_mark"), save):
            raise conflict
    draft_id = payload.id or str(uuid.uuid4())
    if checkpoint and not payload.id:
        draft_id = save_runs.created_id(current["id"], payload.create_key)
    data = dict(payload.data or {})
    on = photo_store.refs_on()
    media = await draft_photos.prepare(data) if on else {"media": [], "blobs": {}}  # off the event loop, before the tx
    if checkpoint:
        try:
            data, retained = draft_photos.keep_photos(data, existing or {})
        except ValueError:
            raise conflict
        if retained and not on:
            raise conflict
        media["media"].extend(retained)
    kept = draft_photos.stripped(data, media["media"]) if on and photo_store.off_record() else data
    import docstore
    audio_ids = data.get("inspection_recording_ids")
    if audio_ids:
        await photo_store.tables()
    await docstore.prepare(db, ["users", "submission_drafts", "trash"] if checkpoint and not payload.id else ["users", "submission_drafts"])
    # New photo files are stored first, with no transaction or photo lock held (#923, #1499).
    async with photo_store.staged(media), docstore.transaction(db):
        # The person may have been moved while the photos were stored (#1612). A move ends their sessions under this same
        # row lock and then takes their drafts, so this save is either swept with them or refused here.
        await tenancy.locked_self(current)
        if checkpoint and not payload.id:
            # The first reply may have been lost. Accept a retry only against the original, untouched revision, or
            # after another lost try of the same run.
            await docstore.lock(f"draft:{draft_id}")
            existing = await db.submission_drafts.find_one(
                {"id": draft_id}, {"dealer_id": 1, "created_at": 1, "updated_at": 1, "label": 1, "generated_label": 1,
                                   "save_mark": 1, "loaded_location": 1})
            if existing and (existing.get("dealer_id") != current["id"] or not existing.get("created_at")
                             or existing.get("updated_at") != existing["created_at"]
                             and not save_runs.continues(existing.get("save_mark"), save)):
                raise conflict
            if await db.trash.find_one({"collection": "submission_drafts", "entity_id": draft_id}, {"id": 1}):
                raise conflict
        now = now_utc()
        generated = not existing or existing.get("generated_label", existing.get("label") in (None, "", "Untitled draft"))
        fields = {
            "data": kept,
            "label": payload.label or (draft_label(data) if generated else existing["label"]),
            "generated_label": bool(generated and not payload.label),
            "updated_at": now,
            "save_mark": save_runs.mark(save),
        }
        place = payload.loaded_location
        if place is None and "loaded_location" in payload.model_fields_set:
            fields["loaded_location"] = None
        elif place and place.status == "ok":
            car = {k: str(data.get(k) or "")[:100] for k in ("vin", "license_number", "make_name", "model_name")}
            held = (existing or {}).get("loaded_location")
            if place.another_car or not held or other_vehicle(held.get("car") or {}, car):
                fields["loaded_location"] = {**place.model_dump(mode="json"), "car": car}
        if audio_ids:
            media["media"].extend(await inspection_recordings.keep_draft(audio_ids, draft_id, current))
        refs = {"media": media["media"], "media_at": now} if on or audio_ids else {}
        if audio_ids:
            refs["recording_dealership_id"] = current["dealership_id"]
        if existing:
            match = {"id": draft_id, **inspection_recordings.draft_scope(current)}
            if checkpoint:
                match["updated_at"] = existing["updated_at"]
            unset = {} if refs else {"media": "", "media_at": ""}
            if not audio_ids:
                unset["recording_dealership_id"] = ""
            r = await db.submission_drafts.update_one(
                match, {"$set": {**fields, **refs}, **({"$unset": unset} if unset else {})}, join_transaction=True)
            if not r.matched_count:
                if checkpoint:
                    raise conflict
                raise HTTPException(404, "Draft not found")
            doc = {**existing, **fields}
        else:
            doc = {"id": draft_id, "dealer_id": current["id"], "created_at": now, **fields}
            await db.submission_drafts.insert_one({**doc, **refs}, join_transaction=True)
        await photo_store.store_blobs(media["blobs"], media.get("hold"))
    if checkpoint:
        return {"draft": {"id": draft_id, "updated_at": now}}
    for kept_back in ("save_mark", "loaded_location"):
        doc.pop(kept_back, None)
    return {"draft": {**doc, "data": draft_photos.without_photos(data)}}


@router.delete("/drafts/{draft_id}")
async def delete_draft(draft_id: str, current: dict = Depends(get_current_user), revision: Optional[str] = None,
                       created: bool = False,
                       save: Optional[str] = Header(None, alias=save_runs.HEADER, max_length=100)):
    """Discard a draft. With `revision`, only as the app last knew it, or as its own saves with lost answers left it
    (core/save_runs, #1499). `created`: `draft_id` is the create key of a draft whose first answer never arrived."""
    if created:
        draft_id = save_runs.created_id(current["id"], draft_id)
    match = {"id": draft_id, **inspection_recordings.draft_scope(current)}
    draft = await db.submission_drafts.find_one(match, {"id": 1, "updated_at": 1, "save_mark": 1})
    if not draft:
        raise HTTPException(404, "Draft not found")
    # The row and the photos it names go to the trash together (trash.py holds the photo sweep's lock for it).
    if revision or created:
        match["updated_at"] = draft.get("updated_at") if save_runs.continues(draft.get("save_mark"), save) else revision or ""
    moved = await trash.move_to_trash(db, "submission_drafts", match,
                                      label=f"Draft {draft_id}", reason="Discarded by the dealer",
                                      dealership_id=current.get("dealership_id"),  # a restore opens it only there (#1612)
                                      drop=("loaded_location",))  # it goes with the draft: the trash is kept for good
    if not moved:
        raise HTTPException(409, "This draft changed. Refresh Saved drafts.")
    return {"status": "deleted"}
