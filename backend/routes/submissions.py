"""Dealer submissions: create, edit and resubmit, the dealer's list and history, one submission, and the live ticker."""
from __future__ import annotations

import asyncio
import importlib
import logging
import time
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal, Optional

import trash
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import Field
from pymongo.errors import DuplicateKeyError
from routes.cover import _sanitise_sub_for_pricing_agent
from routes.kredo import _ensure_market_values
from routes import inspection_recordings

from core import business_events, live_changes, photo_store, save_runs, user_photos, vin_match
from core.auth import get_current_user, get_user_flexible, is_cover_agent
from core.config import logger
from core.cover_view import ADMIN_ONLY, without_vendor_report
from core.db import db
from core.dealerships import _can_access_submission, _get_user_dealership_id, name_cars, next_reference_number
from core.dealer_worklist import WORKLIST_SIZE, Outcome, worklist_page
from core.list_thumbnails import reuse_thumbnails
from core.media_safety import listed_photo
from core.report_catalog import SHOWN_FIELDS, shown_orders
from core.vehicle_page import VehiclePage, vehicle_ids
from core.regional import counted
from core.tenancy import dealership_scope, is_regional, owns, visible_dealerships, write_guard
from core.deals import _enrich_submissions_with_covers, compute_bucket, deal_open, feed_days, listed_now
from core.util import SAST, now_utc
from models.submission import VehicleSubmission
from services import tu_valuation
from services.submission_builder import (
    _build_submission_doc, details_mark, named, next_version_reference, other_vehicle, outgoing_left, repeated)

router = APIRouter()
router.include_router(inspection_recordings.router)


@router.post("/submissions")
async def create_submission(
    payload: VehicleSubmission,
    current: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key", max_length=100),
):
    if current["role"] != "dealer":
        raise HTTPException(403, "Only dealers can submit vehicles")
    # The app sends one key per vehicle: a repeat (double click, retry after a timeout) returns the submission
    # already created instead of creating a second one (APP-4); other details under the same key are refused (#1499).
    closed = outgoing_left() if idempotency_key else 0  # asked before the look: what is saved by then is found
    if idempotency_key and (first := await repeated(idempotency_key, payload, current)):
        return first
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeApp.",
        )
    if closed:  # the server before this one may still be saving this very car, under another key (#1499)
        raise HTTPException(503, f"TradeApp was just updated and is finishing the cars sent before that. Nothing is lost: keep this "
                                 f"form open and submit again in {closed} seconds.", headers={"Retry-After": str(closed)})
    dealership_id = await _get_user_dealership_id(current)
    # Guardrail — every 1-10 rating we actually care about. Skipped when
    # the submission is flagged as `unseen` (dealer hasn't inspected).
    if not payload.unseen:
        for rating, name in [
            (payload.mechanical_condition, "mechanical"),
            (payload.cosmetic_condition, "cosmetic"),
            (payload.interior_condition, "interior"),
            (payload.history_condition, "history"),
        ]:
            if not (1 <= rating <= 10):
                raise HTTPException(400, f"{name.title()} condition must be 1-10")
        if not payload.service_history:
            raise HTTPException(400, "Service history is required")
        # NOTE: windscreen is no longer a required condition field. If the
        # windscreen is damaged the dealer records it as a reconditioning
        # line item ("Windscreen" category) instead.
    if not payload.manual_entry:  # the vehicle comes from the catalogue: only while it is verified (#37 RR-20)
        from core.startup import require_verified_catalogue
        await require_verified_catalogue("Picking a vehicle from the catalogue")
    total_recon = sum((r.get("amount_zar", 0) or 0) for r in payload.reconditioning_items)
    sub_id = str(uuid.uuid4())
    reference = await next_reference_number()
    doc = await _build_submission_doc(
        payload, current, sub_id=sub_id, reference=reference, total_recon=total_recon,
    )
    if idempotency_key:
        doc.update(idempotency_key=save_runs.submit_key(current["id"], idempotency_key),
                   idempotency_details=details_mark(payload))
        # Where its draft was first saved, before where the device is now (owner, 28 December 2026, #1563): only from a
        # draft this dealer could open here, and only while the position is this car's. A form left open on a draft
        # that another one gave to another car, or the next car sent after a lost answer, has its own.
        if not (payload.loaded_location and payload.loaded_location.another_car):
            draft_id = doc["idempotency_key"].removeprefix("draft-").partition(".")[0]
            draft = await db.submission_drafts.find_one({"id": draft_id, **inspection_recordings.draft_scope(current)},
                                                        {"_id": 0, "loaded_location": 1})
            if place := (draft or {}).get("loaded_location"):
                car = place.pop("car", {})
                if not other_vehicle(car, named(payload)):
                    doc["loaded_location"] = place
    # Valued at once at its TransUnion trade value, or none: never pending, straight to cover (#331).
    valuing = time.monotonic()
    doc.update(await _valued(doc, payload.tu_quote_id, current))
    # A car the VIN doesn't fit (#1044).
    await vin_match.note(doc, payload.vin_warning_skipped, current["id"], payload.vin_check_unavailable)
    preparing = time.monotonic()
    media = await _prepared_media(doc, current, payload.panel_photos)  # the photos live beside the record (#546, #591)
    prepared = time.monotonic()
    import docstore
    from core import notify_outbox
    importlib.import_module("core.saved_searches")  # registers the alert senders
    await docstore.prepare(db, [notify_outbox.COLL])
    if payload.inspection_recording_ids:
        await docstore.prepare(db, ["submission_drafts"])
    timings = {}
    # New photo files (inline, inspection, recon) are stored now, with no lock or transaction held (#923).
    await photo_store.stage(media, timings=timings)
    writing = time.monotonic()
    try:
        async with write_guard(dealership_id, current):  # the right to act for the dealership, checked again under lock
            await db.submissions.insert_one(doc)
            await inspection_recordings.bind(payload, media, current, dealership_id)
            await photo_store.put(sub_id, media, timings=timings)
            await business_events.emit("submission.created", f"{doc.get('reference') or sub_id} submitted", "submissions", sub_id,
                                       dealership_id=dealership_id, vin_present=bool(doc.get("vin")))
            await vin_match.log(doc)
            # The saved-search alerts for this car, queued with it so a crash can't lose them (#235).
            await notify_outbox.enqueue(f"saved-search-scan:{sub_id}", "saved_search_scan", sub_id, {})
            await tu_valuation.queue_reward(doc)  # the rewards point for a valued car, queued with it (#331)
    except BaseException as e:  # silent-ok: a duplicate with its idempotency key is a replay answered with the first submission; every other path re-raises
        await photo_store.release(media)  # nothing names the staged files: the sweep may take them
        if not isinstance(e, (DuplicateKeyError, photo_store.UploadRefused)):
            raise
        if isinstance(e, photo_store.UploadRefused):  # an upload used or expired since it was checked: nothing was saved
            raise HTTPException(400, str(e)) from None
        if not idempotency_key or not (first := await repeated(idempotency_key, payload, current)):
            raise
        return first
    committed = time.monotonic()
    # Only counts, flags and elapsed times. The sweep lock lasts through the outer write_guard commit.
    logger.info("submission saved manual=%s uploads=%d blobs=%d blob_bytes=%d panels=%s recon=%s "
                "valuation_ms=%.1f prepare_ms=%.1f stage_hold_ms=%.1f stage_store_ms=%.1f write_ms=%.1f "
                "sweep_wait_ms=%.1f sweep_hold_ms=%.1f store_ms=%.1f",
                bool(payload.manual_entry), len(media.get("uploads") or []), len(media["blobs"]),
                sum(len(data) for data, _ in media["blobs"].values()), bool(payload.panel_photos),
                photo_store.RECON in media["set"], (preparing - valuing) * 1000, (prepared - preparing) * 1000,
                timings.get("hold", 0) * 1000, timings.get("staged", 0) * 1000,
                (committed - writing) * 1000, timings.get("wait", 0) * 1000,
                (committed - timings.get("locked", committed)) * 1000, timings.get("storage", 0) * 1000)
    doc.pop("_id", None)
    notify_outbox.kick()
    return {"submission": {k: v for k, v in doc.items() if k != "photos" and k not in ADMIN_ONLY}, "id": sub_id}


async def _media(doc: dict, current: dict, panel_photos: dict, take_on: bool) -> tuple[dict, dict]:
    """The photo fields prepared for core.photo_store (#546): taken off the new record, or, in the compatible phase
    of the cutover (photo_store.off_record unset, #552 review), also left on it, as servers from before #546 read
    them. A photo sent as an `upload:<id>` reference (#565: uploaded while the dealer worked, processed then) must be
    this user's, for this dealership, and not used yet; the list thumbnail is the one made on its upload, and in the
    compatible phase the record holds the uploaded photo itself, never the reference. Also answers the uploads the
    record names, its recon lines' included (#1029): checked together here, and used once together by `put`."""
    off = photo_store.off_record()
    media = {f: doc.pop(f) if off else doc[f] for f in photo_store.FIELDS if f in doc}
    if panel_photos:
        media[photo_store.PANEL_PHOTOS] = panel_photos
    try:
        uploads = await photo_store.uploaded({**media, photo_store.RECON: doc.get(photo_store.RECON)},
                                             current["id"], doc.get("dealership_id"))
    except photo_store.UploadRefused as e:
        raise HTTPException(400, str(e)) from None
    if uploads and not doc.get("thumbnail"):
        doc["thumbnail"] = await photo_store.upload_thumbnail(media.get("photos"), uploads)
    if uploads and not off:
        main = {ref: uploads[ref] for ref in (media.get("photos") or {}).values() if isinstance(ref, str) and ref in uploads}
        if main:
            doc["photos"] = await photo_store.upload_originals(media["photos"], main)
    prepared = await photo_store.prepare(media, uploads)
    if panel_photos:
        slots = await photo_store.stamp_panel_photos(
            prepared, current["id"], take_on=take_on, replaces_id=doc.get("replaces_id"),
        )
        doc["panel_photo_ids"] = sorted(slots)
    return prepared, uploads


@router.post("/photo-uploads")
async def upload_photo(request: Request, current: dict = Depends(get_current_user)):
    """One vehicle photo, uploaded as soon as the dealer takes or picks it (#565): the image bytes as the request
    body (not base64 in JSON). Processed once, off the event loop (core/photo_store.accept_upload); the answer's
    `ref` is what the submission names the photo by. Kept UPLOAD_HOURS for this dealer and dealership only."""
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers can add vehicle photos")
    if current.get("active") is False:
        raise HTTPException(403, "Your account has been suspended. Please contact TradeApp.")
    return await photo_store.accept_upload(await _body_within(request, photo_store.UPLOAD_MAX_BYTES), current["id"],
                                           await _get_user_dealership_id(current))


async def _body_within(request: Request, limit: int) -> bytes:
    """The request body, refused (413) as soon as it passes `limit` bytes: a declared length over it is refused before
    anything is read, and a body without one is read in chunks and dropped the moment it is too long (#570 review)."""
    too_large = HTTPException(413, "That photo is too large. Please use a smaller one.")
    try:
        if int(request.headers.get("content-length") or 0) > limit:
            raise too_large
    except ValueError:
        raise HTTPException(400, "Invalid Content-Length") from None
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > limit:
            raise too_large
    return bytes(body)


async def _prepared_media(doc: dict, current: dict, panel_photos: dict, *, take_on: bool = True) -> dict:
    """_media, and the new record's recon lines' photos (#591), prepared for core.photo_store before the write's
    transaction. Recon photos go to the store only once stage 2 is recorded (photo_store.refs_on: every running sweep
    knows them); the lines keep them too in the compatible phase, as _media's fields do: the photos themselves, never
    an upload's reference (#1029). `take_on`: whether the panel photos came with the car."""
    media, uploads = await _media(doc, current, panel_photos, take_on)
    stored = photo_store.refs_on() and any(photo_store.recon_photos(doc.get(photo_store.RECON)))
    if stored:
        recon = await photo_store.prepare_recon(doc[photo_store.RECON], uploads)
        media = {**media, "set": {**media["set"], **recon["set"]}, "blobs": {**media["blobs"], **recon["blobs"]}}
    if stored and photo_store.off_record():
        doc[photo_store.RECON] = photo_store.recon_without_photos(doc[photo_store.RECON])
    elif uploads:
        try:
            doc[photo_store.RECON] = await photo_store.recon_originals(doc.get(photo_store.RECON), uploads)
        except photo_store.UploadRefused as e:
            raise HTTPException(400, str(e)) from None
    return media


async def _valued(doc: dict, quote_id: Optional[str], current: dict) -> dict:
    """The TransUnion valuation fields (services/tu_valuation), or 409 when the quote the dealer accepted can't be
    used for this car: they were shown a value, so the car is never saved without one behind their back."""
    try:
        return await tu_valuation.value(doc, quote_id, current["id"])
    except tu_valuation.QuoteRefused as e:
        raise HTTPException(409, str(e))


# ---------------------------------------------------------------------------
# Edit & Re-submit  (Aug 2026; the vehicle edit since #1117)
# ---------------------------------------------------------------------------
# A dealer edits a car whose deal is still open by loading it again: the original is marked `retracted=True` (still
# visible in History with a badge) and the new submission gets a `-vN` reference chained off the original (e.g.
# FB-000156 → FB-000156-v2 → FB-000156-v3). Its active covers are cancelled as a condition change cancels them
# (#873, #1117): the dealer confirms the exact covers first, and the covering dealers are told after the new version
# is saved.
# ---------------------------------------------------------------------------


@router.post("/submissions/{sub_id}/resubmit")
async def resubmit_submission(
    sub_id: str,
    payload: VehicleSubmission,
    current: dict = Depends(get_current_user),
    confirm_covers: Optional[str] = Query(None, min_length=64, max_length=64),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key", max_length=100),
):
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers can re-submit vehicles")
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeApp.",
        )
    # As a new car (#1499): the answer to this same edit was lost, so it is answered with the version it already made.
    if idempotency_key and (first := await repeated(idempotency_key, payload, current, sub_id)):
        return first
    original = await db.submissions.find_one({"id": sub_id})
    if not original:
        raise HTTPException(404, "Valuation not found")
    if not await owns(current, original):
        raise HTTPException(403, "Not authorized")
    if original.get("resubmit_in_progress") and await _release_stale_claim(original):
        original = await db.submissions.find_one({"id": sub_id})
    if original.get("resubmit_in_progress"):
        raise HTTPException(409, "This vehicle is already being saved as a new version. Try again in a few minutes.")
    if original.get("retracted") is True:
        raise HTTPException(409, "This valuation has already been withdrawn")
    # Editing the vehicle (#1117): any car whose deal is still open, priced or still waiting for its value, while it
    # is not archived. It replaced the 14 days from pricing. A car with an outcome recorded is never replaced.
    if not deal_open(original):
        raise HTTPException(409, "This vehicle can't be edited: it has an outcome recorded or has been archived.")
    if original.get("dealership_id") and await _get_user_dealership_id(current) != original["dealership_id"]:
        raise HTTPException(409, "Switch to the dealership that loaded this vehicle to edit it.")
    # If the vehicle was already transferred to Stock we auto-untransfer
    # it on retract, so the retracted record isn't left dangling
    # against an active stock item. Sold stock is a hard-stop.
    stock_item_id = original.get("stock_item_id")
    if stock_item_id:
        stock_item = await db.stock_items.find_one({"id": stock_item_id}, {"_id": 0})
        if stock_item and stock_item.get("sold") is True:
            raise HTTPException(
                409,
                "This vehicle has been sold from stock and cannot be re-submitted.",
            )
    if not payload.unseen:
        for rating, name in [
            (payload.mechanical_condition, "mechanical"),
            (payload.cosmetic_condition, "cosmetic"),
            (payload.interior_condition, "interior"),
            (payload.history_condition, "history"),
        ]:
            if not (1 <= rating <= 10):
                raise HTTPException(400, f"{name.title()} condition must be 1-10")
        if not payload.service_history:
            raise HTTPException(400, "Service history is required")
    if not payload.manual_entry:  # the vehicle comes from the catalogue: only while it is verified (#37 RR-20)
        from core.startup import require_verified_catalogue
        await require_verified_catalogue("Picking a vehicle from the catalogue")

    new_id = str(uuid.uuid4())
    base_ref = original.get("original_ref") or (original.get("reference") or "").split("-v")[0]
    if not base_ref:
        raise HTTPException(500, "The original valuation has no reference number")
    # Claim the original first (CORE-6): only the request that flips `retracted` goes on, so a double tap
    # can't create two -vN versions. Released again if anything below fails.
    # Under the car's cover lock, so a cover placed or an outcome recorded at the same moment is ordered with it (#231).
    import docstore
    from core import condition_covers, notify_outbox, report_carry
    from core.car_fields import DEAL, TITLE, car_fields
    from routes.submission_edits import cover_state_lock
    import notifications
    # The covering dealers' emails join this transaction (#1130), so their tables are made before it opens.
    await docstore.prepare(db, [docstore.AUDIT_COLLECTION, "cover_offers", notify_outbox.COLL, *notifications.TABLES,
                                *report_carry.TABLES])
    async with docstore.transaction(db):
        await docstore.lock(cover_state_lock(original["id"]))
        # Read again under the lock: an outcome or a cover recorded since the first read counts (#1117).
        held = await db.submissions.find_one({"id": original["id"]}, car_fields(*DEAL, *TITLE, "condition_revision", "year_registered"))
        if not deal_open(held):
            raise HTTPException(409, "This vehicle can't be edited: it has an outcome recorded or has been archived.")
        # The covers the dealer confirmed, exactly, or a 409 that names how many (as the condition editor, #873).
        await condition_covers.check_covers(held, confirm_covers)
        claim = await db.submissions.update_one(
            {"id": original["id"], "retracted": {"$ne": True}},
            {"$set": {"retracted": True, "retracted_at": now_utc(), "retracted_by": current["id"], "resubmit_in_progress": new_id}},
        )
        # Its paid reports move with it (#1499), so not while one is being fetched for this version. From here on it
        # orders nothing.
        if claim.matched_count and report_carry.same_car(original, {"vin": payload.vin}):
            await report_carry.refuse_while_fetching(original["id"])
    if claim.matched_count == 0:
        raise HTTPException(409, "This vehicle is already being sent for cover again.")
    try:
        return await _complete_resubmit(original, payload, current, new_id, base_ref, stock_item_id, held, confirm_covers,
                                        idempotency_key)
    except BaseException:
        await db.submissions.update_one(
            {"id": original["id"], "resubmit_in_progress": new_id},
            {"$set": {"retracted": False}, "$unset": {"retracted_at": "", "retracted_by": "", "resubmit_in_progress": ""}},
        )
        raise


STALE_CLAIM_MINUTES = 15


async def _release_stale_claim(original: dict) -> bool:
    """Reopen a car whose edit was claimed but never finished, e.g. the process died mid-save (#1117 review).

    The new version, its covers and the original's finalisation commit in one transaction, so a claim with no new
    version behind it saved nothing. Released only when it is older than STALE_CLAIM_MINUTES (a request still running
    then would find its claim gone at the final check and save nothing), under the car's cover lock, and only if it is
    still that same claim. True when it was released."""
    import docstore
    from routes.submission_edits import cover_state_lock
    claimed, at = original.get("resubmit_in_progress"), original.get("retracted_at")
    try:
        when = datetime.fromisoformat(at) if at else None
    except (TypeError, ValueError):
        when = None
    if when is not None and when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    if not claimed or (when and datetime.now(timezone.utc) - when < timedelta(minutes=STALE_CLAIM_MINUTES)):
        return False
    async with docstore.transaction(db):
        await docstore.lock(cover_state_lock(original["id"]))
        if await db.submissions.find_one({"id": claimed}, {"_id": 0, "id": 1}):
            return False  # finished after all: the original was finalised with it
        released = await db.submissions.update_one(
            {"id": original["id"], "resubmit_in_progress": claimed},
            {"$set": {"retracted": False}, "$unset": {"retracted_at": "", "retracted_by": "", "resubmit_in_progress": ""}},
        )
    if released.modified_count:
        logging.warning("resubmit: released a stale edit claim on %s (claim %s)", original["id"], claimed)
    return bool(released.modified_count)


async def _cancel_replaced_covers(held: dict, covers: list[dict], new_id: str, current: dict) -> None:
    """In the new version's transaction: the confirmed covers of the withdrawn car are cancelled, each logged on it, and
    each covering dealer is told once and pointed at the new version in Give cover (#1117, as #873). The withdrawn car
    takes no covers or re-prices since its claim, so these are all of them."""
    from core import condition_covers
    from routes.submission_edits import cover_state_lock
    import docstore
    async with business_events.change():  # a savepoint in the caller's transaction: the writes and their events together
        await docstore.lock(cover_state_lock(held["id"]))
        await condition_covers.cancel_covers(held, covers, (held.get("condition_revision") or 0) + 1, now_utc(),
                                             what="details", link_id=new_id)
        for cover in covers:
            await business_events.emit(
                "cover.cancelled", "Cover cancelled because the vehicle details changed",
                "cover_offers", cover["id"], dealership_id=cover.get("agent_dealership_id"),
                submission_id=held["id"], price_zar=cover.get("price_zar"), reason="vehicle details changed",
                replaced_by=new_id, changed_by=current["id"],
            )


async def _complete_resubmit(original: dict, payload: "VehicleSubmission", current: dict, new_id: str, base_ref: str,
                             stock_item_id: Optional[str], held: dict, confirm_covers: Optional[str],
                             idempotency_key: Optional[str] = None) -> dict:
    new_ref = await next_version_reference(base_ref)
    doc = await _build_submission_doc(
        payload, current, sub_id=new_id, reference=new_ref,
    )
    days = feed_days(original)
    if idempotency_key:
        doc.update(idempotency_key=save_runs.submit_key(current["id"], idempotency_key),
                   idempotency_details=details_mark(payload, days))
    doc["feed_days"] = payload.feed_days or days  # not sent: as the original was loaded (#1063)
    doc["loaded_location"] = original.get("loaded_location")  # where the car was loaded, not where it was edited (#1563)
    if "province" not in payload.model_fields_set:  # an app from before #1558: the car keeps the one it has
        doc["province"] = original.get("province")
    # Chain metadata so admin/dealer UIs can render "Replaces FB-000156"
    # / "Replaced by FB-000156-v2" pills without extra lookups.
    doc["original_ref"] = base_ref
    doc["original_id"] = original.get("original_id") or original["id"]
    doc["replaces_ref"] = original["reference"]
    doc["replaces_id"] = original["id"]
    # `version` starts at 1 for the base and increments per re-submit.
    doc["version"] = (original.get("version") or 1) + 1
    doc.update(await _valued(doc, payload.tu_quote_id, current))  # as a new car (#331); no rewards point
    await vin_match.note(doc, payload.vin_warning_skipped, current["id"], payload.vin_check_unavailable)
    media = await _prepared_media(doc, current, payload.panel_photos)
    import docstore
    from core import condition_covers, notify_outbox, report_carry
    importlib.import_module("core.saved_searches")  # registers the alert senders
    from routes.submission_edits import cover_state_lock
    from core.car_fields import DEAL, TITLE, car_fields
    await docstore.prepare(db, ["stock_items", trash.TRASH, notify_outbox.COLL, *report_carry.TABLES])  # before the transaction takes its connection
    if payload.inspection_recording_ids:
        await docstore.prepare(db, ["submission_drafts"])
    await photo_store.stage(media)  # new photo files stored before the transaction and its locks (#923)
    try:
        # One transaction (#1117 review): the new version, its photos, the cancelled covers and the old version's
        # finalisation commit together or not at all. Until it commits, the claim is the only change to the original,
        # and the caller releases it on any failure.
        async with write_guard(doc.get("dealership_id"), current):  # the right to act for the dealership, checked again
            await docstore.lock(cover_state_lock(original["id"]))
            # Everything the claim relied on, checked again after the supplier and media work: still this request's
            # claim, the same dealership, no outcome, the same covers at the same prices and versions, stock unsold.
            now = await db.submissions.find_one({"id": original["id"]}, car_fields(*DEAL, *TITLE, "condition_revision",
                                                                                   "year_registered", "stock_item_id"))
            if not now or now.get("resubmit_in_progress") != new_id:
                raise HTTPException(409, "This vehicle changed while it was being saved. Open it again to edit it.")
            if now.get("dealership_id") != original.get("dealership_id") or (now.get("deal") or {}).get("done") is not None:
                raise HTTPException(409, "This vehicle changed while it was being saved. Open it again to edit it.")
            # The token binds the confirmed covers' ids, prices and versions and the car's revision; with none confirmed,
            # no cover may have appeared. Any difference is a 409 (asking again) and nothing is saved.
            covers = await condition_covers.check_covers(now, confirm_covers)
            # The car's stock link as it is now, never the one read before the wait. Stock sale, transfer and untransfer
            # take this same lock (routes/stock._car_stock_lock), so the row is locked here and can't change before the
            # trash below; one that is sold, or no longer this car's, stops the edit.
            stock_item_id = now.get("stock_item_id")
            stock_rows = await db.stock_items.find_locked({"id": stock_item_id}) if stock_item_id else []
            stock_item = stock_rows[0] if stock_rows else None
            if stock_item and stock_item.get("sold") is True:
                raise HTTPException(409, "This vehicle has been sold from stock and cannot be re-submitted.")
            if stock_item and stock_item.get("submission_id") != original["id"]:
                raise HTTPException(409, "This vehicle changed while it was being saved. Open it again to edit it.")

            reports_left = await report_carry.carry(original["id"], doc)  # the paid reports move to it (#1499)
            await db.submissions.insert_one(doc)
            await inspection_recordings.bind(payload, media, current, doc.get("dealership_id"), original["id"])
            await photo_store.put(new_id, media)
            await business_events.emit("submission.resubmitted", f"{base_ref} withdrawn and submitted again as {doc.get('reference') or new_id}",
                                       "submissions", new_id, dealership_id=doc.get("dealership_id"), replaces=original.get("id"),
                                       version=doc.get("version"))
            await vin_match.log(doc)
            # Matched with the saved searches again, as it is now (#1499); a dealer alerted before isn't alerted again.
            await notify_outbox.enqueue(f"saved-search-scan:{new_id}", "saved_search_scan", new_id, {})
            if covers:
                await _cancel_replaced_covers(now, covers, new_id, current)

            # Backfill `original_ref` on the retracted record so -vN lookups (next_version_reference) find the whole
            # chain, and strip any stock link: the vehicle is re-issued as a new submission and leaves the Stock list.
            retract_set = {
                "retracted": True,
                "retracted_at": now_utc(),
                "retracted_by": current["id"],
                "replaced_by_ref": new_ref,
                "replaced_by_id": new_id,
                "original_ref": base_ref,
            }
            retract_unset: dict = {"resubmit_in_progress": ""}
            if stock_item_id:
                # Delete the (unsold, checked above) stock item so it no longer clutters the active Stock report: only
                # the unsold row this car links, and the edit stops unless exactly that row went. A link to a row
                # that no longer exists is simply cleared.
                if stock_item:
                    moved = await trash.move_to_trash(
                        db, "stock_items", {"id": stock_item_id, "submission_id": original["id"], "sold": {"$ne": True}},
                        label=f"Stock item {stock_item_id}", reason=f"Vehicle re-submitted as {new_ref}")
                    if not moved or (moved.get("counts") or {}).get("stock_items") != 1:
                        raise HTTPException(409, "This vehicle changed while it was being saved. Open it again to edit it.")
                retract_unset.update({"stock_item_id": "", "stock_number": "", "transferred_to_stock_at": "",
                                      "transferred_to_stock_by": ""})
                logging.info("resubmit: auto-untransferred stock %s (submission %s → %s)", stock_item_id, original["id"], new_id)
            done = await db.submissions.update_one({"id": original["id"], "resubmit_in_progress": new_id},
                                                   {"$set": retract_set, "$unset": retract_unset})
            if done.matched_count != 1:
                raise HTTPException(409, "This vehicle changed while it was being saved. Open it again to edit it.")
    except BaseException as e:
        await photo_store.release(media)  # nothing names the staged files: the sweep may take them
        if isinstance(e, photo_store.UploadRefused):  # used or expired since it was checked: nothing saved
            raise HTTPException(400, str(e)) from None
        raise
    doc.pop("_id", None)
    return {
        "submission": {k: v for k, v in doc.items() if k != "photos" and k not in report_carry.FIELDS
                       and k not in ADMIN_ONLY},
        "id": new_id,
        "reference": new_ref,
        "retracted_ref": original["reference"],
        "cancelled_covers": [c["id"] for c in covers],
        "reports_left": reports_left,  # another VIN: the paid reports that stay with the old version
    }


# The fields the list screens show or the lists work out (#556): the dealer's Submissions, Home, Get cover and History,
# and the admin cockpit and history. Only these are read, trimmed in SQL, so a list never loads photos, stored reports,
# supplier payloads or write-ups (CORE-11, #160). Rows show the small `thumbnail`. The detail endpoint has the rest.
_LIST_FIELDS = {"_id": 0, **dict.fromkeys((
    "id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name",
    "mileage", "colour", "vin", "fuel_type", "transmission", "body_type", "mm_code", "tu_values_mm_code",
    "license_number", "unseen", "license_disk_status", "condition", "overall_condition", "mechanical_condition",
    "cosmetic_condition", "interior_condition", "exterior_condition", "history_condition", "service_history",
    "status", "deal", "retracted", "retracted_at", "replaced_by_ref", "replaces_ref", "version", "resubmit_in_progress",
    "created_at", "submitted_at", "priced_at", "declined_at", "updated_at", "cover_relisted_at", "feed_days",
    "price", "price_source", "price_notes", "dealer_offer_zar", "dealer_offer_at", "tu_values_trade",
    "tu_values_retail", "reconditioning_total_zar",
    "dealer_id", "dealership_id", "dealer_name", "dealer_email", "dealer_phone", "dealer_first_name", "company_name",
    "submitted_by_user_id", "submitted_by_name", "submitted_by_job_title", "thumbnail", "thumbnail_rev"), 1)}

# The stored figures and freshness checks used by value_estimate. The guide is only used server-side.
_LIST_VALUE_FIELDS = dict.fromkeys((
    "tu_values_fetched_at", "tu_values_last_attempt_at", "tu_values_attempt.at", "tu_values_attempt.trade",
    "tu_values_attempt.retail", "tu_values_attempt.list_price", "market_values.status", "market_values.inputs",
    "market_values.mm_code", "market_values.resolved_year", "market_values.input_mileage",
    "market_values.trade_price_zar", "market_values.retail_price_zar", "market_values.fetched_at",
), 1)


# What compute_bucket reads: a first, small read of every car in a list's scope decides which cars are read in full
# (#556, review of #574). Exact by construction, whatever form a stored date is in.
_BUCKET_FIELDS = {"_id": 0, **dict.fromkeys(("id", "status", "retracted", "created_at", "submitted_at", "priced_at", "cover_relisted_at",
                                             "feed_days", "declined_at"), 1)}


def _when(value) -> Optional[datetime]:
    """A stored date as compute_bucket reads it (ISO; no time zone means UTC), or None when it can't be read."""
    try:
        at = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def _warn_if_capped(rows: list, cap: int, what: str) -> None:
    if len(rows) >= cap:
        logger.warning("%s hit its %s-record cap; older records were not returned (add paging)", what, cap)


# My submissions reads at most this many newest records and says `truncated` when there were more.
MY_CAP = 1000
HISTORY_CAP = 4000
_FACET_FIELDS = {**_BUCKET_FIELDS, "deal.done": 1}

# Text-only Home rows. Keep the inputs to eligibility, search, follow-ups and the
# deal breakdown, including legacy dates. The plate inputs are removed before returning.
_DASHBOARD_FIELDS = {**_BUCKET_FIELDS, **dict.fromkeys((
    "reference", "year", "year_registered", "make_name", "model_name", "derivative_name", "mileage", "vin",
    "resubmit_in_progress", "dealer_offer_zar", "deal.done", "deal.dealer_offer_zar", "deal.buyer.kind",
    "deal.sold_at", "deal.purchased_at", "deal.updated_at"), 1)}
# What Home's worklist shows besides (`pictures=0`): a sale's price, and which photo to ask for.
_WORKLIST_FIELDS = dict.fromkeys(("year_of_production", "updated_at", "thumbnail_rev", "deal.sale_price_zar"), 1)


async def my_submissions_scope(current: dict) -> dict:
    dealership_id = await _get_user_dealership_id(current)
    if not dealership_id:
        return {"dealer_id": current["id"]}
    return {"$or": [
        {"dealership_id": await visible_dealerships(current)},
        {"dealer_id": current["id"], "dealership_id": {"$in": [None, ""]}},
    ]}


@router.get("/submissions/my")
async def get_my_submissions(current: dict = Depends(get_current_user),
                             cover_activity: bool = False,
                             limit: Optional[int] = Query(None, ge=1, le=200),
                             offset: int = Query(0, ge=0, le=10000),
                             worklist: bool = False,
                             outcome: Outcome = "all",
                             accept: Optional[str] = Header(None),
                             dashboard: bool = False, totals: bool = False, pictures: bool = True):
    """The dealership's own current cars. `pictures=0` (#1444): rows say `thumbnail_pending`, and the app asks for the
    photos on screen (/submissions/photos)."""
    from services.kredo_support import PLATE_INPUT_FIELDS
    # Scope by dealership so ALL users of a dealership see the same list.
    version = await live_changes.read_version(current)
    query = await my_submissions_scope(current)
    # Only Home's complete, unfiltered request can use the smaller contract.
    compact = dashboard and not (worklist or cover_activity or offset) and limit is None and outcome == "all"
    summary = found = None
    if compact and totals:
        from services.home_analytics import owner_totals
        summary = await owner_totals(db, query, datetime.now(SAST))
        if summary is not None:
            counts, ids, found = summary
            # Reauthorise preview keys. Never expose a car that changed scope during a read.
            query = {"$and": [query, {"id": {"$in": ids}, "deal.done": None}]}
    # Archived and retracted cars are never shown here (#556). A car stores when it leaves the list (list_until, worked
    # out by every write through docstore and used only while the read finds it still matches the car's fields), so
    # Postgres leaves out the archived ones: they are not read at all. The rest have their dates read and compute_bucket
    # decides (a car whose list_until can't be used is judged by its dates), then reads the list fields for those cars;
    # the recon items only for the total's fallback.
    match = {"$and": [query, listed_now()]}
    scan = MY_CAP + 1
    plate_fields = dict.fromkeys(PLATE_INPUT_FIELDS, 1)
    # Home can use the scoped, sorted rows directly. Other clients still fetch
    # their expensive fields only after deciding which cars belong to this page.
    fields = _FACET_FIELDS if worklist else _BUCKET_FIELDS
    if compact:
        fields = {**_DASHBOARD_FIELDS, **plate_fields, **({} if pictures else _WORKLIST_FIELDS)}
    order = [("created_at", -1), ("id", 1)]
    while True:
        candidates = db.submissions.find(match, fields)
        if worklist or compact:
            candidates = candidates.sort(order).limit(scan)
        dates = await candidates.to_text_page() if worklist or compact else await candidates.to_list(None)
        listed = [d for d in dates if d.get("id") and compute_bucket(d) not in ("archived", "retracted")]
        if not (worklist or compact) or len(listed) > MY_CAP or len(dates) < scan:
            break
        # Unclassified legacy dates can leave gaps. Widen only until there are enough eligible cars.
        scan *= 2
    page_size = limit if limit is not None else MY_CAP
    page = {}
    if compact:
        subs = listed
    else:
        if worklist:
            shown, page = worklist_page(listed, MY_CAP, outcome, offset)
            page_size = WORKLIST_SIZE
        else:
            shown = [d["id"] for d in listed]
        # Retain the scope on the second read and limit the SQL cursor, not just the buffered results.
        within = {"$and": [query, {"id": {"$in": shown}}]}
        fields = {**_LIST_FIELDS, **_LIST_VALUE_FIELDS, "reconditioning_items": 1, **plate_fields}
        if not pictures:
            del fields["thumbnail"]
        if shown and len(shown) <= page_size and (worklist or not offset):  # one page: its covers come with it
            subs, found = await _rows_and_covers(within, fields, shown, order, activity=cover_activity)
        else:
            subs = await db.submissions.find(within, fields).sort(order).skip(0 if worklist else offset).limit(
                page_size + 1).to_text_page() if shown else []
    truncated = len(subs) > page_size
    subs = subs[:page_size]
    if limit is None and not worklist:
        _warn_if_capped(subs, page_size, "My Evaluations")
    visible = await _my_rows(subs, current, compact, cover_activity, accept, found)
    for row in () if pictures else visible:
        row["thumbnail_pending"] = True
    if summary is not None:
        stable = len(visible) == len(ids) and {s["id"] for s in visible} == set(ids)
        return {"submissions": visible, "change_version": version, "truncated": not stable or counts["mine"] > len(ids),
                "totals": counts if stable else None}
    if worklist:
        return {"submissions": visible, "change_version": version, **page}
    return {"submissions": visible, "truncated": truncated, "limit": page_size, "change_version": version,
            "offset": offset, "has_more": truncated, "next_offset": offset + page_size if truncated else None}


async def _rows_and_covers(query: dict, fields: dict, ids: list, order=None, *, activity=False) -> tuple[list, list]:
    """The cars of a list whose ids are known, and in the same statement the covers on them and who gave those (for
    _enrich_submissions_with_covers). `query` still holds the caller's scope: a car outside it brings no covers."""
    import docstore
    from core.deals import cover_reads
    reads, shown = cover_reads(ids, activity=activity, at=1)
    rows, *found = await docstore.read_together(db, [("submissions", query), *reads], projections=[fields, *shown])
    return docstore._sorted(rows, order) if order else rows, found


async def _my_rows(subs, current, compact, cover_activity, accept, found=None):
    from core.value_estimate import estimate
    from services.kredo_support import PLATE_INPUT_FIELDS, _extract_plate_from_license_disk
    # Hide archived + retracted submissions from the dealer's active My
    # Evaluations list. Retracted ones are the originals of an Edit &
    # Re-submit chain — they still exist for audit trail in /history but
    # must not clutter the active workflow.
    visible = []
    for s in subs:
        plate = _extract_plate_from_license_disk(s)
        for key in PLATE_INPUT_FIELDS:
            if key != "license_number":
                s.pop(key, None)
        if plate and not s.get("license_number"):
            s["license_number"] = plate
        bucket = compute_bucket(s)
        if bucket in ("archived", "retracted"):
            continue
        visible.append(s)
        if compact:
            continue
        s["value_estimate"] = estimate(s)
        s.pop("market_values", None)
        s.pop("tu_values_last_attempt_at", None)
        without_vendor_report(s)  # the ownership report as the app shows it (#390 review)
        s["bucket"] = bucket
        s["front_photo"] = s.pop("thumbnail", None)  # small JPEG of the first real photo (#160)
        # Rev C (Feb 2026) — additive alias fields so the new web
        # dealer-desktop submissions table can render recon totals +
        # condition component tiles without a per-row fetch. All five
        # fields are read-only mirrors of existing Mongo fields; the
        # legacy field names remain intact for backward compatibility.
        recon_total = s.get("reconditioning_total_zar")
        if recon_total is None:
            # Fallback for legacy docs that stored recon items without
            # pre-computing the total — compute on the fly, same formula
            # as the submit pipeline (sum of amount_zar across items).
            items = s.get("reconditioning_items") or []
            if items:
                try:
                    recon_total = round(
                        float(sum((r.get("amount_zar") or 0) for r in items)), 2
                    )
                except Exception:
                    logger.warning("get_my_submissions: handled failure, continuing with: recon_total = None", exc_info=True)
                    recon_total = None
        s["recon_total_zar"] = recon_total if recon_total else None
        s["condition_mechanical"] = s.get("mechanical_condition")
        s["condition_cosmetic"] = s.get("cosmetic_condition")
        s["condition_interior"] = s.get("interior_condition")
        s["condition_general"] = s.get("exterior_condition")
    # Enrich with the highest cover offer + total count so the list UI
    # can render the three-offer summary (TradeAPP / Highest cover / My
    # offer) without a follow-up round-trip per row.
    if compact:
        await _enrich_submissions_with_covers(visible, dashboard=True, found=found)
    else:
        await _enrich_submissions_with_covers(visible, activity=cover_activity, found=found)
        reuse_thumbnails(visible, "front_photo", accept, current["id"])
    return visible


@router.post("/vehicle-page")
async def dealer_vehicle_page(payload: VehiclePage, request: Request, current: dict = Depends(get_current_user),
                              accept: Optional[str] = Header(None)):
    """Read a filtered page of My Valuations or History. Search terms belong in the body only."""
    from services.kredo_support import PLATE_INPUT_FIELDS, _extract_plate_from_license_disk
    if current["role"] != "dealer":
        raise HTTPException(403, "Only dealers can view these lists")
    if payload.history and payload.export:
        request.scope["_vehicle_export"] = True  # retain the export trail without logging search terms
    version = await live_changes.read_version(current, dealer_only=payload.history)
    query = await my_submissions_scope(current)
    ids, page = await vehicle_ids(db, query, payload, _LIST_VALUE_FIELDS)
    # Avoid a second round trip for a short opening list. Decide before projection so a full
    # page never reads forty photos just to discard them. The scoped row query still runs below.
    inline = (payload.inline_small_page and not payload.pictures and not payload.history and not payload.export
              and not payload.offset and not payload.q and payload.outcome == "progress" and len(ids) <= 2)
    if payload.history and payload.export:
        fields = dict.fromkeys(("id", "reference", "vin", "mileage", "created_at", "year", "year_registered",
                                "make_name", "model_name", "derivative_name", "status", "price", "dealer_offer_zar",
                                "deal.done", "deal.dealer_offer_zar",
                                "deal.sold_at", "deal.purchased_at", "deal.updated_at"), 1)
    else:
        fields = {**_LIST_FIELDS, **dict.fromkeys(PLATE_INPUT_FIELDS, 1)}
        if not payload.history:
            fields.update(_LIST_VALUE_FIELDS)
        if not (payload.pictures or inline):
            fields.pop("thumbnail")
    # Check membership again. Sorting the returned page in memory avoids a second database sort.
    flt = {"$and": [query, {"id": {"$in": ids}}, {"retracted": {"$ne": True}}]}
    rows, found = await _rows_and_covers(flt, {**fields, "_id": 0}, ids, activity=not payload.history) if ids else ([], None)
    by_id = {row["id"]: row for row in rows}
    selected = [by_id[sid] for sid in ids if sid in by_id]
    if inline:
        for row in selected:
            photo = listed_photo(row.get("thumbnail"))
            if photo and len(photo) > 64 * 1024:
                photo = None
                row["thumbnail_pending"] = True
            row["thumbnail"] = photo
    if not payload.history:
        selected = await _my_rows(selected, current, False, True, accept, found)
    else:
        for row in selected:
            if not payload.export:
                without_vendor_report(row)
                row["license_number"] = row.get("license_number") or _extract_plate_from_license_disk(row)
                for key in PLATE_INPUT_FIELDS:
                    if key != "license_number":
                        row.pop(key, None)
                row["front_photo"] = row.pop("thumbnail", None)
        await _enrich_submissions_with_covers(selected, found=found)
        if payload.export:
            selected = [{k: v for k, v in row.items() if k in fields or k in ("deal", "highest_cover_zar")}
                        for row in selected]
        else:
            reuse_thumbnails(selected, "front_photo", accept, current["id"])
    if not (payload.pictures or payload.export or inline):
        for row in selected:
            row["thumbnail_pending"] = True
    return {"submissions": selected, "change_version": version, **page}


@router.get("/submissions/photos")
async def my_submission_photos(ids: Annotated[list[Annotated[str, Field(min_length=1, max_length=128)]],
                                              Query(min_length=1, max_length=12)],
                               current: dict = Depends(get_current_user), accept: Optional[str] = Header(None)):
    """The small photos of a dealership's own cars on screen, for list rows sent without them (#1459)."""
    if current["role"] != "dealer":
        raise HTTPException(403, "Only dealers can view these lists")
    rows = await db.submissions.find({"$and": [await my_submissions_scope(current), {"id": {"$in": ids}}]},
                                     {"_id": 0, "id": 1, "thumbnail": 1}).to_list(len(ids))
    for row in rows:
        row["thumbnail"] = listed_photo(row.get("thumbnail"))
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows}


def _match_search(sub: dict, q: str) -> bool:
    """Case-insensitive contains-match across reference, make, model, VIN."""
    q = q.lower()
    for field in ("reference", "make_name", "model_name", "vin"):
        v = sub.get(field)
        if v and q in str(v).lower():
            return True
    return False


@router.get("/dealer/home-analytics")
async def home_analytics(months_back: int = Query(0, ge=0, le=5), current: dict = Depends(get_current_user)):
    """Dealer-only Home summary. The client cannot choose a dealership or supply a list of vehicle IDs."""
    from services.home_analytics import dashboard_summary
    if current.get("role") != "dealer":
        raise HTTPException(403, "Dealer access required.")
    version = await live_changes.read_version(current, dealer_only=True)
    summary = await dashboard_summary(db, await my_submissions_scope(current), datetime.now(SAST), months_back)
    return {**summary, "change_version": version}


# Cache the bounded input only. Each request authenticates and applies its own dealership visibility.
_activity_cache = {}
_activity_lock = asyncio.Lock()


async def _activity_rows(now, start, limit, today):
    from core.read_pair import read_pair

    window = {"$gte": start.astimezone(timezone.utc).isoformat(), "$lte": now.isoformat()}
    date_filter = {"created_at": window} if today else {}

    # Dealer-authored submissions — exclude drafts and retracted
    # Edit & Re-submit originals.
    dealer_fields = {
        "_id": 0,
        "id": 1,
        "dealership_id": 1,
        "dealer_first_name": 1,
        "company_name": 1,
        "year": 1,
        "year_registered": 1,
        "make_name": 1,
        "model_name": 1,
        "derivative_name": 1,
        "seeking_cover": 1,
        "created_at": 1,
        "submitted_at": 1,
    }
    dealers = {"retracted": {"$ne": True}, "status": {"$ne": "draft"}}
    dealer_cursor = (
        db.submissions.find({**dealers, **date_filter}, dealer_fields)
        .sort("created_at", -1)
        .limit(limit)
    )
    async def dealer_rows():
        dealer_docs = await dealer_cursor.to_list(limit)
        if today:
            # Legacy rows have only submitted_at. Apply the same window and limit before merging.
            legacy = db.submissions.find({**dealers, "created_at": None, "submitted_at": window}, dealer_fields)
            dealer_docs.extend(await legacy.sort("submitted_at", -1).limit(limit).to_list(limit))
        await name_cars(dealer_docs)
        return dealer_docs

    # Public (non-dealer) valuation requests — exclude soft-deleted.
    public_cursor = (
        db.public_submissions.find(
            {"deleted_at": None, **date_filter},
            {
                "_id": 0,
                "id": 1,
                "vehicle.year_registered": 1, "vehicle.year": 1, "vehicle.year_of_production": 1,
                "vehicle.make": 1, "vehicle.model": 1, "vehicle.derivative": 1,
                "created_at": 1,
            },
        )
        .sort("created_at", -1)
        .limit(limit)
    )
    async def public_rows_and_count():
        public_docs = await public_cursor.to_list(limit)
        covers = await db.cover_offers.count_documents({"created_at": window}) if today else 0
        return public_docs, covers

    dealer_docs, (public_docs, covers) = await read_pair(db, dealer_rows, public_rows_and_count)
    return dealer_docs, public_docs, covers


async def _today_rows(now, start):
    async with _activity_lock:
        signal = await live_changes.read_activity()
        if signal is None:
            return signal, await _activity_rows(now, start, 50, True)
        key = (start.date(), signal)
        if _activity_cache.get("key") != key or time.monotonic() >= _activity_cache.get("expires", 0):
            rows = await _activity_rows(now, start, 50, True)
            _activity_cache.update(key=key, rows=rows, expires=time.monotonic() + 60)
        return signal, _activity_cache["rows"]


@router.get("/dealer/recent-submissions-ticker")
async def recent_submissions_ticker(
    limit: int = 20,
    current: dict = Depends(get_current_user),
    today: bool = False,
):
    """Cross-dealer recent-submissions feed for the dealer-home ticker. Other dealerships' entries are anonymous
    (no name, dealership or id): the feed shows market activity, never who is trading what (tenancy)."""
    limit = max(1, min(int(limit or 20), 50))
    mine_ids = await dealership_scope(current) or frozenset()  # a group manager's own dealerships
    now = datetime.now(timezone.utc)
    start = now.astimezone(SAST).replace(hour=0, minute=0, second=0, microsecond=0)
    if today:
        signal, (dealer_docs, public_docs, covers) = await _today_rows(now, start)
    else:
        dealer_docs, public_docs, covers = await _activity_rows(now, start, limit, False)
    merged: list[dict] = []

    for s in dealer_docs:
        year = s.get("year") or s.get("year_registered")
        make = s.get("make_name")
        model = s.get("model_name")
        created = s.get("created_at") or s.get("submitted_at")
        if not (year and make and model and created):
            continue
        mine = current.get("role") == "admin" or s.get("dealership_id") in mine_ids
        merged.append({
            "id": (s.get("id") or "") if mine else f"t{len(merged)}",
            "first_name": (s.get("dealer_first_name") or "").strip() if mine else "A dealer",
            "dealership_name": (s.get("company_name") or "").strip() if mine else "",
            "year": int(year),
            "make": str(make),
            "model": str(model),
            "derivative": str(s.get("derivative_name") or ""),  # every dealer sees it (owner, #1552)
            "action": "cover" if s.get("seeking_cover") else "trade",
            **({"submission_id": s["id"]} if today and mine and s.get("id") else {}),
            "created_at": str(created), "_private_time": not mine,
        })

    for p in public_docs:
        v = p.get("vehicle") or {}
        year = v.get("year_registered") or v.get("year") or v.get("year_of_production")
        make = v.get("make")
        model = v.get("model")
        created = p.get("created_at")
        if not (year and make and model and created):
            continue
        merged.append({
            "id": f"t{len(merged)}",  # a public lead's id is admin-only
            "first_name": "Someone",
            "dealership_name": "",
            "year": int(year),
            "make": str(make),
            "model": str(model),
            "derivative": str(v.get("derivative") or ""),
            "action": "evaluation",
            "created_at": str(created), "_private_time": True,
        })

    merged.sort(key=lambda e: e["created_at"], reverse=True)
    # Order by actual arrival, then disclose only an hour for anonymous cars and public enquiries.
    for item in merged:
        if item.pop("_private_time"):
            at = _when(item["created_at"])
            item["created_at"] = at.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0).isoformat() if at else ""
    if today:
        return {"entries": merged[:limit], "day": start.date().isoformat(), "covers_today": covers,
                "change_version": signal, "server_time": now.isoformat()}
    return {"entries": merged[:limit]}


@router.get("/history")
async def submission_history(
    q: Optional[str] = None,
    status: Optional[Literal["all", "pending", "priced", "declined"]] = "all",
    since: Optional[datetime] = None,
    current: dict = Depends(get_current_user),
    worklist: bool = False,
    outcome: Outcome = "all",
    offset: int = Query(0, ge=0, le=4000),
    omit_images: bool = False,
    accept: Optional[str] = Header(None),
):
    """Full submission history including archived records.

    - Dealers see only their own submissions.
    - Admins see submissions from every dealer.
    - `q` searches (case-insensitive contains) across reference, make, model, VIN.
    - `status` filters by workflow status (all|pending|priced|declined).
    - `since` (#556): only cars loaded from then on (a day earlier, for any time zone), for a screen showing a
      timeframe; `oldest` then says when the first car of all was loaded, for choosing other months.
    """
    version = await live_changes.read_version(current)
    if current["role"] == "admin":
        query: dict = {}
    else:
        dealership_id = await _get_user_dealership_id(current)
        if dealership_id:
            query = {"$or": [
                {"dealership_id": await visible_dealerships(current)},
                {"dealer_id": current["id"], "dealership_id": {"$in": [None, ""]}},
            ]}
        else:
            query = {"dealer_id": current["id"]}
    if status and status != "all":
        query["status"] = status
    if worklist and (q or since):
        raise HTTPException(422, "Choose all time without a search to page history.")
    oldest = None
    if since:
        # Every car's date is read first (small); a car whose date can't be read, or is missing, is always kept, so the
        # app decides on it as before: nothing goes missing for a date in an odd form (review of #574).
        at = since if since.tzinfo else since.replace(tzinfo=timezone.utc)
        at = max(at, datetime(1970, 1, 1, tzinfo=timezone.utc)) - timedelta(days=1)  # year 1 has no day before it
        dates = [(d, _when(d.get("created_at")))
                 for d in await db.submissions.find(query, {"_id": 0, "id": 1, "created_at": 1}).to_list(None)]
        known = [w for _, w in dates if w]
        oldest = min(known).isoformat() if known else None  # the first car with a readable date, as a valid date
        ids = [d["id"] for d, w in dates if d.get("id") and (w is None or w >= at)]
        query = {"$and": [query, {"id": {"$in": ids}}]} if ids else None  # still the scope; none: nothing to read

    page = {}
    fields = {k: v for k, v in _LIST_FIELDS.items() if k != "thumbnail"} if omit_images else _LIST_FIELDS
    # Preserve History's insertion order on equal timestamps and use docstore's indexed date sort.
    order = [("created_at", -1)]
    if worklist:
        dates = await db.submissions.find(query, _FACET_FIELDS).sort(order).limit(HISTORY_CAP + 1).to_list(HISTORY_CAP + 1)
        ids, page = worklist_page(dates, HISTORY_CAP, outcome, offset)
        query = {"$and": [query, {"id": {"$in": ids}}]} if ids else None
    found = None
    if worklist:
        subs, found = await _rows_and_covers(query, fields, ids, order) if ids else ([], None)
    else:
        subs = await db.submissions.find(query, fields).sort(order).limit(HISTORY_CAP).to_list(HISTORY_CAP) if query is not None else []
        _warn_if_capped(subs, HISTORY_CAP, "History")

    results = []
    for s in subs:
        if current["role"] != "admin":
            without_vendor_report(s)  # the ownership report as the app shows it (#390 review)
        s["bucket"] = compute_bucket(s)
        s["front_photo"] = s.pop("thumbnail", None)
        if q and not _match_search(s, q):
            continue
        results.append(s)

    # For admins, attach dealer email / name in each row for the search results.
    if current["role"] == "admin" and results:
        dealer_ids = list({s["dealer_id"] for s in results if s.get("dealer_id")})
        dealers = await db.users.find(
            {"id": {"$in": dealer_ids}},
            {"_id": 0, "id": 1, "email": 1, "dealer_info": 1},
        ).to_list(2000)
        dmap = {d["id"]: d for d in dealers}
        for s in results:
            d = dmap.get(s.get("dealer_id"), {})
            info = d.get("dealer_info") or {}
            s["dealer_email"] = d.get("email")
            s["dealer_name"] = f"{info.get('first_name', '')} {info.get('last_name', '')}".strip()
        await name_cars(results)

    await _enrich_submissions_with_covers(results, found=found)
    reuse_thumbnails(results, "front_photo", accept, current["id"])
    return {"submissions": results, "total": len(results), "change_version": version,
            **({"oldest": oldest} if since else {}), **page}


# The heavy parts of a car (#513): its photos, licence disc photo and the submitter's pictures. The record never carries
# them (the photos live in core/photo_store, #546): a car page reads the record, then its display copies from
# /submissions/{id}/media. _STORED_MEDIA is left out of record reads all the same, for a record not moved yet.
_MEDIA = ("photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo")
_STORED_MEDIA = {"photos": 0, "license_disk_photo": 0}


async def _readable(sub_id: str, current: dict, projection: dict) -> dict:
    """The submission (under `projection`) if this user may read it: 404 when it doesn't exist, 403 otherwise."""
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **projection})
    return await _require_readable(sub, current)


async def _require_readable(sub: Optional[dict], current: dict) -> dict:
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if not await _can_access_submission(sub, current):
        raise HTTPException(403, "Not authorized")
    return sub


def _submitter(sub: dict) -> Optional[str]:
    return sub.get("submitted_by_user_id") or sub.get("dealer_id")


async def _submitter_pictures(sub: dict, sign, agent: bool) -> tuple[dict, dict]:
    """The submitter's profile pic and cover photo, shown to every viewer (SD-7): (links to their display copies in
    core/user_photos (#585), the values still on the user's record if not moved yet, which win). A cover agent's
    links are only for real images; the record's values go through the record's allowlist (the caller's)."""
    uid = _submitter(sub)
    if not uid:
        return {}, {}
    u = await db.users.find_one({"id": uid}, {"_id": 0, "profile_pic": 1, "cover_photo": 1}) or {}
    linked = await user_photos.links(uid, sub["id"], sign, agent=agent)
    return ({f"submitter_{k}": v for k, v in linked.items()},
            {f"submitter_{k}": u[k] for k in user_photos.FIELDS if u.get(k)})


async def _agent_view(current: dict, sub: dict) -> bool:
    """A cover agent from another dealership, or a regional manager (#1054): cover_view's allowlist."""
    return is_regional(current) or (
        current.get("role") != "admin" and is_cover_agent(current) and not await owns(current, sub))


@dataclass
class _Detail:
    submission: dict
    gallery: Optional[dict]
    home: dict  # its dealership: name and province
    no_orders: bool
    no_covers: bool
    no_recordings: bool


async def _dealer_detail(sub_id: str, current: dict) -> Optional[_Detail]:
    """One current home-dealership snapshot. Use normal readers for other scopes, ambiguous
    IDs and populated lists, so sorting, limits and the cover rules remain in one place."""
    import docstore

    did = current.get("dealership_id")
    if (current.get("role") != "dealer" or current.get("dealership_ids") or db is not photo_store.db
            or not isinstance(did, str) or not did or "\x00" in did or "\x00" in sub_id):
        return None
    gallery = photo_store.GalleryAccess(sub_id)
    tables = (*gallery.tables, "users", "dealerships", "report_orders", "cover_offers")
    async with docstore.read_connection(db, tables, overlap_reset=True) as reader:
        cars = db.submissions
        where = cars._where()
        match = cars._filter_sql(where, {"id": sub_id})
        home = where.filter({"id": did})
        related = where.filter({"submission_id": sub_id})
        if not match or not home or not related:
            return None
        fields = {"_id": 0, **_STORED_MEDIA}
        record = docstore._read_col(fields, {"id": sub_id}, None, where.args, cars._flags_tbl, left_out=cars._light)
        home_fields = docstore._read_col({"_id": 0, "name": 1, "province": 1}, {"id": did}, None,
                                         where.args, db.dealerships._flags_tbl)
        columns = gallery.columns(where)
        if not columns:
            return None
        where.args.append(did)
        row = await reader.fetchrow(f"""
            SELECT u.raw,
                (SELECT {home_fields} FROM {db.dealerships._tbl} WHERE {home} ORDER BY seq + 0 LIMIT 1) AS home,
                NOT EXISTS (SELECT 1 FROM {db.report_orders._tbl} WHERE {related}) AS no_orders,
                NOT EXISTS (SELECT 1 FROM {db.cover_offers._tbl} WHERE {related}) AS no_covers
                {columns}
            FROM (SELECT {record}, 'dealer' AS role, to_jsonb(${len(where.args)}::text) AS did,
                         doc->'dealership_id' AS owner
                  FROM {cars._light_tbl} WHERE {match} ORDER BY seq + 0 LIMIT 1) u
            WHERE u.owner = u.did""", *where.args)
    if not row:
        return None
    sub = docstore._project(docstore._load(row["raw"]), fields)
    dealer = docstore._load(row["home"]) if row["home"] else {}
    if sub.get("id") != sub_id or sub.get("dealership_id") != did or dealer.get("id") != did:
        return None
    await _require_readable(sub, current)
    gallery.collect(row)
    rows = None
    if gallery.rows:
        vehicle, manifest = gallery.rows
        if vehicle.get("dealership_id") == did and _submitter(vehicle) == _submitter(sub):
            rows = manifest
    return _Detail(sub, rows, dealer, row["no_orders"], row["no_covers"],
                   bool(rows and gallery.no_recordings))


async def _beside_the_car(sub: dict, detail: Optional[_Detail]) -> tuple[list, list, Optional[list]]:
    """(its photo manifest, its dealership, its covers and who gave them) in one statement: what the car's page shows
    beside the record. What the dealer's snapshot has already answered isn't asked again."""
    import docstore
    from core.deals import cover_reads

    recon = photo_store._needs_recon(sub.get(photo_store.RECON))
    media = recon or not (detail and detail.no_recordings)
    reads = [(photo_store.MEDIA, {"id": sub["id"]})] if media else []
    fields = [{"_id": 0, "recordings": 1, **({photo_store.RECON: 1} if recon else {})}] if media else []
    if home := not detail and bool(sub.get("dealership_id")):
        reads.append(("dealerships", {"id": sub["dealership_id"]}))
        fields.append({"_id": 0, "name": 1, "province": 1})
    if covers := not (detail and detail.no_covers):
        more = cover_reads([sub["id"]], at=len(reads))
        reads, fields = reads + more[0], fields + more[1]
    found = await docstore.read_together(db, reads, projections=fields)
    return found.pop(0) if media else [], found.pop(0) if home else [], found if covers else [[], []]


@router.get("/submissions/{sub_id}")
async def get_submission(sub_id: str, current: dict = Depends(get_current_user), light: Optional[bool] = None,
                         recon_links: bool = False, gallery: bool = False):
    # The photos come from /media (#513, #546). In the compatible phase of the cutover (photo_store.off_record unset,
    # #552 review) a read without light=1, as older apps make it, still gets the photos the record holds, exactly as
    # before; once the photos are off the records it is light whatever is asked.
    detail = await _dealer_detail(sub_id, current) if gallery and light else None
    sub = detail.submission if detail else await _readable(
        sub_id, current, {} if light is not True and not photo_store.off_record() else _STORED_MEDIA)
    # Older apps still need data URLs. Only a link-aware owner or admin opts in. A cover agent's copies
    # continue through the image allowlist below, never through a signed recon link (#609).
    sign = _photo_signer(current) if light and recon_links and await owns(current, sub) else None
    stored = dict(sub)  # as read: what follows adds to `sub`
    manifests, home, covers = await _beside_the_car(sub, detail)
    sub = await photo_store.with_recon(sub, sign=sign, manifests=manifests)
    # Archived submissions stay readable by their own dealership (History links to them); `bucket` tells the
    # app it is archived so it shows the record read-only. (CORE-4: this used to return 404 to the owner.)
    sub["bucket"] = compute_bucket(sub)
    # Lazy-fetch + cache Kredo market values (new list / retail / trade /
    # M&M code) — this only calls Kredo the FIRST time an admin or dealer
    # opens the submission; subsequent GETs are instant. Errors are
    # captured on the submission document so the UI can render them.
    try:
        # A vendor lookup that writes to the record: only for its own dealership acting as itself (never a cover
        # agent, nor a group manager reading another of their dealerships' cars or viewing "all").
        if await owns(current, sub, write=True) and await _ensure_market_values(sub) is not stored.get("market_values"):
            stored = None  # they are being fetched: the check below reads the record again
    except Exception as e:  # ultra-defensive; helper already swallows errors
        stored = None
        logging.warning("market_values lookup crashed for %s: %s", sub_id, e)
    # After the market values are filled in (they are AI inputs): never show an AI result whose inputs changed.
    from routes.submission_ai import current_ai_results
    sub = await current_ai_results(sub, stored=stored)
    # Attach report orders (dealer-visible list of ordered VIN reports).
    reports = [] if detail and detail.no_orders else await db.report_orders.find(
        shown_orders(sub_id), SHOWN_FIELDS
    ).sort("ordered_at", -1).to_list(50)
    sub["report_orders"] = reports
    if light is not True and not photo_store.off_record():  # an older app, in the compatible phase: as before (#552)
        sub.update((await _submitter_pictures(sub, _photo_signer(current), False))[1])  # on the record: checked below
    # The car's province: the one picked on Submit (#1558), or its dealership's (#211). Every viewer may see it.
    if detail or sub.get("dealership_id"):
        dship = detail.home if detail else home[0] if home else {}
        sub["dealership_province"] = sub.get("province") or dship.get("province")
        sub["company_name"] = dship.get("name") or sub.get("company_name")  # as it is called now (#1499)
    # A valuation holds until the car archives (core.deals.open_until).
    from core.deals import open_until
    sub["valuation_valid_until"] = open_until(sub)
    # If a pricing agent (from a different dealership) is reading the
    # submission via the standard endpoint, strip the TradeAPP admin
    # offer/pricing so their cover isn't anchored by our number.
    # Estimated trade and retail when TransUnion has none (#704): its own field, never the TransUnion ones; a cover
    # agent's view gets the same from cover_view (and no superseded TransUnion price).
    from core.value_estimate import estimate
    sub["value_estimate"] = estimate(sub)
    if await _agent_view(current, sub):
        sub = _sanitise_sub_for_pricing_agent(sub, current.get("id"))  # price, owner's data, other covers
    else:
        # Non-pricing-agent path (owner dealership member OR admin).
        # Enrich with the aggregate cover metrics + hoist
        # deal.dealer_offer_zar to top level so the single-sub view is
        # consistent with /submissions/my and /admin/submissions. Without
        # this call `sub.highest_cover_zar` was None on the vehicle
        # detail response even when other dealers had placed binding
        # covers — the reason FB-000143 wasn't showing Zelda's R450 000
        # highest-cover chip in the submission view.
        await _enrich_submissions_with_covers([sub], found=covers)
        if current.get("role") != "admin":  # never the vendor's PDF or payload (#390 review)
            sub = without_vendor_report(sub)
        elif not sub.get("tu_values_adjusted"):  # a car looked up before they were kept (#1595)
            from services import tu_supplier
            sub["tu_values_adjusted"] = tu_supplier.kept_adjusted(sub)
        if current.get("role") == "admin" and isinstance((sub.get("reports") or {}).get("kredo_cartrust"), dict):
            # The admin cockpit offers Kredo's original only when one is stored (#469 review).
            # On the record or in the store (#588).
            from services import cartrust_files
            kct = sub["reports"]["kredo_cartrust"]
            kct["has_original_pdf"] = cartrust_files.stored(kct, "pdf_b64")
            kct["has_certificate"] = cartrust_files.stored(kct, "certificate_b64")  # and the certificate (#471)

        if detail and detail.gallery and await owns(current, sub):
            photos, linked, _ = await photo_store.vehicle_links(
                sub_id, _submitter(sub), _photo_signer(current), agent=False, rows=detail.gallery)
            # A validated photo manifest can prove there is no audio. For an
            # attached recording keep the owner's private summary check.
            if not detail.no_recordings:
                await inspection_recordings.add_summaries(sub, current, manifests)
            return {"submission": sub, "media": {**photos, **{f"submitter_{k}": v for k, v in linked.items()}}}
    await inspection_recordings.add_summaries(sub, current, manifests)
    return {"submission": sub}


@router.get("/submissions/{sub_id}/media")
async def get_submission_media(sub_id: str, current: dict = Depends(get_current_user), original: bool = False,
                               request: Request = None):
    """A car page's photos (#513): the display copies of its photos and disc photo (core/photo_store), and the
    submitter's pictures (shown to every viewer, SD-7), with get_submission's access check. A cover agent from another
    dealership gets them through the same allowlist as the record (real images only, never the disc). `original=1`
    gives the photos as uploaded, for Edit & Re-submit: never to a cover agent; with the recon lines, their photos as
    uploaded too (#591). Nothing is enriched or written."""
    gallery = getattr(request.state, "gallery_access", None) if request else None
    rows = None
    if (gallery and gallery.sub_id == sub_id and not original and current.get("role") == "dealer"
            and current.get("dealership_id") == gallery.rows[0].get("dealership_id")):
        sub, rows = gallery.rows
        sub = await _require_readable(sub, current)
    else:
        sub = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1, "submitted_by_user_id": 1,
                                                **({photo_store.RECON: 1, "panel_photo_ids": 1} if original else {}),
                                                **{k: 1 for k in _STORED_MEDIA}})
    agent = await _agent_view(current, sub)
    inline = {k: sub[k] for k in _STORED_MEDIA if k in sub}  # a record whose photos haven't moved yet
    sign = _photo_signer(current)
    if original and not agent:
        linked, pictures = await _submitter_pictures(sub, sign, agent)
        stored = await photo_store.originals(sub_id)
        if sub.get("panel_photo_ids") and await owns(current, sub):
            try:
                panels = await photo_store.panel_originals(sub_id)
                if any(not panels.get(panel) for panel in sub["panel_photo_ids"]):
                    raise photo_store.Incomplete("A marked panel has no stored original")
            except photo_store.Incomplete:
                raise HTTPException(503, "The original panel photos are unavailable. Please try again shortly.") from None
            stored[photo_store.PANEL_PHOTOS] = panels
        if isinstance(sub.get(photo_store.RECON), list):  # the recon lines with their photos as uploaded (#591)
            stored[photo_store.RECON] = (await photo_store.with_recon(sub, original=True))[photo_store.RECON]
        return {"media": {**stored, **inline, **linked, **pictures}}
    # Photo links (#546, #585): each display copy is its own file at a hashed URL, cached by the viewer's browser; a
    # cover agent's links are made for the allowlisted photos only (photo_store.links, user_photos.links), and the
    # photo routes serve them only those.
    stored, person_links, person = await photo_store.vehicle_links(sub_id, _submitter(sub), sign, agent=agent, rows=rows)
    linked = {f"submitter_{k}": v for k, v in person_links.items()}
    pictures = {f"submitter_{k}": person[k] for k in user_photos.FIELDS if person.get(k)}
    if agent:  # the rest (a record not moved yet, pictures still on the user's record) through the record's allowlist;
        # the car's stored photo links win over its record (main), a picture on the user's record over its link (#585)
        return {"media": {**linked, **_sanitise_sub_for_pricing_agent({**inline, **pictures}, current.get("id")),
                          **stored}}
    return {"media": {**stored, **inline, **linked, **pictures}}


def _photo_signer(current: dict):
    from core.auth import sign_photo_grant
    return lambda path: sign_photo_grant(path, current.get("_session") or {}, current)


@router.get("/submissions/{sub_id}/panel-photos")
async def get_panel_photos(sub_id: str, current: dict = Depends(get_current_user)):
    """Private links to inspection photos, keyed by body panel, for the submitting dealership and admins."""
    sub = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1, "panel_photo_ids": 1})
    if not await owns(current, sub):
        raise HTTPException(403, "Only the submitting dealership can view panel photos.")
    photos = await photo_store.links(sub_id, _photo_signer(current), (photo_store.PANEL_PHOTOS,)) if sub.get("panel_photo_ids") else None
    return {photo_store.PANEL_PHOTOS: (photos or {}).get(photo_store.PANEL_PHOTOS, {}),
            **({"panel_captures": photos["panel_captures"]} if photos and photos.get("panel_captures") else {})}


@router.get("/submissions/{sub_id}/photos/{digest}")
async def get_submission_photo(sub_id: str, digest: str, request: Request,
                               current: dict = Depends(get_user_flexible)):
    """One display copy (#546), for an <img> with a photo grant (/media signs the link). The same access check as the
    record, on every request; a cover agent from another dealership gets only an allowlisted photo, never the disc.
    A car photo may be kept by the viewer's browser but is checked here on every view (#561 review): a revalidation
    that passes the access check is answered 304 with no bytes and without reading the photo; a sign-out or lost
    access is refused at once. The licence disc is never kept by a browser (no-store, server.py's default)."""
    row, manifest = await photo_store.photo_access_rows(sub_id, digest, getattr(request.state, "photo_access", None))
    sub = await _require_readable(row, current)
    if not re.fullmatch(r"[0-9a-f]{16,64}", digest):
        raise HTTPException(404, "Photo not found")
    if is_regional(current) and not counted(sub):  # a link handed out before the car was replaced or deleted stops working (#1054)
        raise HTTPException(404, "Photo not found")
    agent = await _agent_view(current, sub)
    ref = photo_store.match_display(manifest, digest, ("photos",), agent=agent)
    if not ref and not agent:
        # Owners can also have legacy positions and a private licence disc.
        ref = await photo_store.display_ref(sub_id, digest)
    if not ref and not agent and sub.get("panel_photo_ids") and await owns(current, sub):
        ref = await photo_store.display_ref(sub_id, digest, panel_photos=True)
    if not ref and not agent and photo_store.refs_on() and photo_store.off_record():
        # Read recon only for a candidate outside the main and panel slots. Recheck the owner and
        # current line binding before even a 304. A replacement or an older inline edit revokes the old link.
        car = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1, photo_store.RECON: 1})
        if await owns(current, car) and (key := await photo_store.recon_display_key(car, digest)):
            return await _kept_photo(request, key, digest)
    if not ref:
        raise HTTPException(404, "Photo not found")
    if ref["field"] == "license_disk_photo":
        got = await photo_store.display_bytes(ref["key"])
        return Response(content=got[0], media_type=got[1]) if got else Response(status_code=404)
    return await _kept_photo(request, ref["key"], digest)


async def _kept_photo(request: Request, key: str, digest: str) -> Response:
    """A photo the viewer's browser may keep but revalidates on every view: 304 without reading it when it has it."""
    etag = f'"{digest}"'  # the content hash: a changed photo has another
    kept = {"Cache-Control": PHOTO_CACHE_CONTROL, "ETag": etag}
    if etag in [t.strip().removeprefix("W/") for t in request.headers.get("if-none-match", "").split(",")]:
        return Response(status_code=304, headers=kept)
    got = await photo_store.display_bytes(key)
    if not got:
        raise HTTPException(404, "Photo not found")
    return Response(content=got[0], media_type=got[1], headers=kept)


@router.get("/submissions/{sub_id}/people/{user_id}/photos/{digest}")
async def get_person_photo(sub_id: str, user_id: str, digest: str, request: Request,
                           current: dict = Depends(get_user_flexible)):
    """A person's picture shown with a car (#585): its submitter's profile picture and cover photo (to every viewer
    of the car, SD-7), or the profile picture of a dealer who covered it (to the car's owner and admins, as the cover
    list shows them). The car's access check runs on every request; a cover agent from another dealership gets the
    submitter's real images only, as the record's allowlist gives them. Revalidated on every view, like car photos."""
    sub = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1, "submitted_by_user_id": 1})
    agent = await _agent_view(current, sub)
    if user_id == _submitter(sub):
        fields = user_photos.FIELDS
    elif not agent and await db.cover_offers.find_one({"submission_id": sub_id, "agent_user_id": user_id},
                                                      {"_id": 0, "id": 1}):
        fields = ("profile_pic",)
    else:
        fields = ()
    ref = fields and re.fullmatch(r"[0-9a-f]{16,64}", digest) and await user_photos.display_ref(
        user_id, digest, fields, agent=agent)
    if not ref:
        raise HTTPException(404, "Photo not found")
    return await _kept_photo(request, ref["key"], digest)


# Kept by the viewer's browser only, and revalidated on every view (#561 review). A longer, unchecked cache
# (max-age) would save the revalidation round trip but serve the photo after a sign-out: an owner decision.
PHOTO_CACHE_CONTROL = "private, no-cache"


@router.get("/submissions/{sub_id}/market-values")
async def get_submission_market_values(sub_id: str, current: dict = Depends(get_current_user)):
    """Only the car's market values, for the "Fetching" card's poll (#551): a few hundred bytes instead of the whole
    record every 3 s. get_submission's access check and cover-agent allowlist; it never calls the supplier."""
    sub = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1, "submitted_by_user_id": 1,
                                            "market_values": 1})
    view = {"market_values": sub.get("market_values")}
    if await _agent_view(current, sub):
        view = _sanitise_sub_for_pricing_agent(view, current.get("id"))
    return {"market_values": view.get("market_values")}
