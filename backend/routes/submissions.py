"""Dealer submissions: create, edit and resubmit, the dealer's list and history, one submission, and the live ticker."""
from __future__ import annotations

import logging
import asyncio
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

import trash
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import Response
from pymongo.errors import DuplicateKeyError
from routes.cover import _sanitise_sub_for_pricing_agent
from routes.kredo import _ensure_market_values

from core import business_events, photo_store, user_photos
from core.auth import get_current_user, get_user_flexible, is_cover_agent
from core.config import logger
from core.cover_view import without_vendor_report
from core.db import db
from core.dealerships import _can_access_submission, _get_user_dealership_id, next_reference_number
from core.tenancy import dealership_scope, owns, visible_dealerships, write_guard
from core.deals import _compute_deal_profit, _enrich_submissions_with_covers, compute_bucket, listed_now
from core.storage import _looks_like_base64_image, store_image, store_photos
from core.util import now_utc
from models.submission import VehicleSubmission
from services import tu_valuation
from services.submission_builder import _build_submission_doc, next_version_reference

router = APIRouter()


@router.post("/submissions")
async def create_submission(
    payload: VehicleSubmission,
    current: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key", max_length=100),
):
    if current["role"] != "dealer":
        raise HTTPException(403, "Only dealers can submit vehicles")
    # The app sends one key per submit attempt: a repeat (double click, retry after a timeout) returns the
    # submission already created instead of creating a second one (APP-4).
    if idempotency_key:
        prior = await db.submissions.find_one({"idempotency_key": idempotency_key, "dealer_id": current["id"]}, {"_id": 0, "photos": 0})
        if prior:
            return {"submission": prior, "id": prior["id"], "duplicate": True}
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeAPP.",
        )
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
        doc["idempotency_key"] = idempotency_key
    # Valued at once at its TransUnion trade value, or none: never pending, straight to cover (#331).
    doc.update(await _valued(doc, payload.tu_quote_id, current))
    media = await _prepared_media(doc, current)  # the photos live beside the record, not in it (#546, #591)
    import docstore
    from core import notify_outbox, saved_searches  # noqa: F401  (saved_searches registers the alert senders)
    await docstore.prepare(db, [notify_outbox.COLL])
    try:
        async with write_guard(dealership_id, current):  # the right to act for the dealership, checked again under lock
            await db.submissions.insert_one(doc)
            await photo_store.put(sub_id, media)
            await business_events.emit("submission.created", f"{doc.get('reference') or sub_id} submitted", "submissions", sub_id,
                                       dealership_id=dealership_id, vin_present=bool(doc.get("vin")))
            # The saved-search alerts for this car, queued with it so a crash can't lose them (#235).
            await notify_outbox.enqueue(f"saved-search-scan:{sub_id}", "saved_search_scan", sub_id, {})
            await tu_valuation.queue_reward(doc)  # the rewards point for a valued car, queued with it (#331)
    except DuplicateKeyError:
        if not idempotency_key:
            raise
        prior = await db.submissions.find_one({"idempotency_key": idempotency_key, "dealer_id": current["id"]}, {"_id": 0, "photos": 0})
        return {"submission": prior, "id": prior["id"], "duplicate": True}
    except photo_store.UploadRefused as e:  # an upload used or expired since it was checked: nothing was saved
        raise HTTPException(400, str(e)) from None
    doc.pop("_id", None)
    notify_outbox.kick()
    return {"submission": {k: v for k, v in doc.items() if k != "photos"}, "id": sub_id}


async def _media(doc: dict, current: dict) -> dict:
    """The photo fields prepared for core.photo_store (#546): taken off the new record, or, in the compatible phase
    of the cutover (photo_store.off_record unset, #552 review), also left on it, as servers from before #546 read
    them. A photo sent as an `upload:<id>` reference (#565: uploaded while the dealer worked, processed then) must be
    this user's, for this dealership, and not used yet; the list thumbnail is the one made on its upload, and in the
    compatible phase the record holds the uploaded photo itself, never the reference."""
    off = photo_store.off_record()
    media = {f: doc.pop(f) if off else doc[f] for f in photo_store.FIELDS if f in doc}
    try:
        uploads = await photo_store.uploaded(media, current["id"], doc.get("dealership_id"))
    except photo_store.UploadRefused as e:
        raise HTTPException(400, str(e)) from None
    if uploads and not doc.get("thumbnail"):
        doc["thumbnail"] = await photo_store.upload_thumbnail(media.get("photos"), uploads)
    if uploads and not off:
        doc["photos"] = await photo_store.upload_originals(media["photos"], uploads)
    return await photo_store.prepare(media, uploads)


@router.post("/photo-uploads")
async def upload_photo(request: Request, current: dict = Depends(get_current_user)):
    """One vehicle photo, uploaded as soon as the dealer takes or picks it (#565): the image bytes as the request
    body (not base64 in JSON). Processed once, off the event loop (core/photo_store.accept_upload); the answer's
    `ref` is what the submission names the photo by. Kept UPLOAD_HOURS for this dealer and dealership only."""
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers can add vehicle photos")
    if current.get("active") is False:
        raise HTTPException(403, "Your account has been suspended. Please contact TradeAPP.")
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


async def _prepared_media(doc: dict, current: dict) -> dict:
    """_media, and the new record's recon lines' photos (#591), prepared for core.photo_store before the write's
    transaction. Recon photos go to the store only once stage 2 is recorded (photo_store.refs_on: every running sweep
    knows them); the lines keep them too in the compatible phase, as _media's fields do."""
    media = await _media(doc, current)
    if photo_store.refs_on() and any(photo_store.recon_photos(doc.get(photo_store.RECON))):
        recon = await photo_store.prepare_recon(doc[photo_store.RECON])
        if photo_store.off_record():
            doc[photo_store.RECON] = photo_store.recon_without_photos(doc[photo_store.RECON])
        media = {**media, "set": {**media["set"], **recon["set"]}, "blobs": {**media["blobs"], **recon["blobs"]}}
    return media


async def _valued(doc: dict, quote_id: Optional[str], current: dict) -> dict:
    """The TransUnion valuation fields (services/tu_valuation), or 409 when the quote the dealer accepted can't be
    used for this car: they were shown a value, so the car is never saved without one behind their back."""
    try:
        return await tu_valuation.value(doc, quote_id, current["id"])
    except tu_valuation.QuoteRefused as e:
        raise HTTPException(409, str(e))


# ---------------------------------------------------------------------------
# Edit & Re-submit  (Aug 2026)
# ---------------------------------------------------------------------------
# Dealers can retract a priced valuation within 14 days of the price date
# and immediately re-submit with edited details. The original record is
# marked `retracted=True` (still visible in History with a badge) and the
# new submission gets a `-vN` reference chained off the original (e.g.
# FB-000156 → FB-000156-v2 → FB-000156-v3).
# ---------------------------------------------------------------------------
RESUBMIT_WINDOW_DAYS = 14


@router.post("/submissions/{sub_id}/resubmit")
async def resubmit_submission(
    sub_id: str,
    payload: VehicleSubmission,
    current: dict = Depends(get_current_user),
):
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only dealers can re-submit vehicles")
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeAPP.",
        )
    original = await db.submissions.find_one({"id": sub_id})
    if not original:
        raise HTTPException(404, "Submission not found")
    if not await owns(current, original):
        raise HTTPException(403, "Not authorized")
    if original.get("retracted") is True:
        raise HTTPException(409, "This submission has already been retracted")
    if original.get("status") != "priced":
        raise HTTPException(
            409,
            "Only priced valuations can be re-submitted. Please wait for TradeAPP to price the original first.",
        )
    priced_at_raw = original.get("priced_at")
    if not priced_at_raw:
        raise HTTPException(409, "Original submission is missing a priced-at timestamp")
    try:
        priced_at = datetime.fromisoformat(priced_at_raw)
        if priced_at.tzinfo is None:
            priced_at = priced_at.replace(tzinfo=timezone.utc)
    except Exception:
        raise HTTPException(409, "Original submission has an invalid priced-at timestamp")
    if datetime.now(timezone.utc) - priced_at > timedelta(days=RESUBMIT_WINDOW_DAYS):
        raise HTTPException(
            409,
            f"Re-submit window expired — you can only re-submit within {RESUBMIT_WINDOW_DAYS} days of the price date.",
        )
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
        raise HTTPException(500, "Original submission missing reference")
    # Claim the original first (CORE-6): only the request that flips `retracted` goes on, so a double tap
    # can't create two -vN versions. Released again if anything below fails.
    # Under the car's cover lock, so a cover placed or an outcome recorded at the same moment is ordered with it (#231).
    import docstore
    from routes.submission_edits import cover_state_lock
    async with docstore.transaction(db):
        await docstore.lock(cover_state_lock(original["id"]))
        claim = await db.submissions.update_one(
            {"id": original["id"], "retracted": {"$ne": True}},
            {"$set": {"retracted": True, "retracted_at": now_utc(), "retracted_by": current["id"], "resubmit_in_progress": new_id}},
        )
    if claim.matched_count == 0:
        raise HTTPException(409, "This submission is already being re-submitted.")
    try:
        return await _complete_resubmit(original, payload, current, new_id, base_ref, stock_item_id)
    except BaseException:
        await db.submissions.update_one(
            {"id": original["id"], "resubmit_in_progress": new_id},
            {"$set": {"retracted": False}, "$unset": {"retracted_at": "", "retracted_by": "", "resubmit_in_progress": ""}},
        )
        raise


async def _complete_resubmit(original: dict, payload: "VehicleSubmission", current: dict, new_id: str, base_ref: str,
                             stock_item_id: Optional[str]) -> dict:
    new_ref = await next_version_reference(base_ref)
    doc = await _build_submission_doc(
        payload, current, sub_id=new_id, reference=new_ref,
    )
    # Chain metadata so admin/dealer UIs can render "Replaces FB-000156"
    # / "Replaced by FB-000156-v2" pills without extra lookups.
    doc["original_ref"] = base_ref
    doc["original_id"] = original.get("original_id") or original["id"]
    doc["replaces_ref"] = original["reference"]
    doc["replaces_id"] = original["id"]
    # `version` starts at 1 for the base and increments per re-submit.
    doc["version"] = (original.get("version") or 1) + 1
    doc.update(await _valued(doc, payload.tu_quote_id, current))  # as a new car (#331); no rewards point
    media = await _prepared_media(doc, current)
    try:
        async with write_guard(doc.get("dealership_id"), current):  # the right to act for the dealership, checked again
            await db.submissions.insert_one(doc)
            await photo_store.put(new_id, media)
            await business_events.emit("submission.resubmitted", f"{base_ref} withdrawn and submitted again as {doc.get('reference') or new_id}",
                                       "submissions", new_id, dealership_id=doc.get("dealership_id"), replaces=original.get("id"),
                                       version=doc.get("version"))
    except photo_store.UploadRefused as e:  # used or expired since it was checked: nothing saved; the claim is released
        raise HTTPException(400, str(e)) from None

    # Backfill `original_ref` on the retracted record so subsequent
    # -vN lookups (see `next_version_reference`) can find the whole
    # chain even if the base was created before this feature shipped.
    # Also strip any stock link — the vehicle is being re-issued as a
    # new pending submission so it must exit the active Stock list.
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
        # Delete the (non-sold — checked above) stock item so it no
        # longer clutters the dealer's active Stock report.
        await trash.move_to_trash(db, "stock_items", {"id": stock_item_id}, label=f"Stock item {stock_item_id}",
                                  reason=f"Vehicle re-submitted as {new_ref}")
        retract_unset.update({
            "stock_item_id": "",
            "stock_number": "",
            "transferred_to_stock_at": "",
            "transferred_to_stock_by": "",
        })
        logging.info(
            "resubmit: auto-untransferred stock %s (submission %s → %s)",
            stock_item_id, original["id"], new_id,
        )
    update_doc: dict = {"$set": retract_set}
    if retract_unset:
        update_doc["$unset"] = retract_unset
    await db.submissions.update_one({"id": original["id"]}, update_doc)
    doc.pop("_id", None)
    return {
        "submission": {k: v for k, v in doc.items() if k != "photos"},
        "id": new_id,
        "reference": new_ref,
        "retracted_ref": original["reference"],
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
    "created_at", "submitted_at", "priced_at", "declined_at", "updated_at",
    "price", "price_source", "price_notes", "dealer_offer_zar", "dealer_offer_at", "tu_values_trade",
    "tu_values_retail", "reconditioning_total_zar",
    "dealer_id", "dealership_id", "dealer_name", "dealer_email", "dealer_phone", "dealer_first_name", "company_name",
    "submitted_by_user_id", "submitted_by_name", "submitted_by_job_title", "thumbnail"), 1)}


# What compute_bucket reads: a first, small read of every car in a list's scope decides which cars are read in full
# (#556, review of #574). Exact by construction, whatever form a stored date is in.
_BUCKET_FIELDS = {"_id": 0, **dict.fromkeys(("id", "status", "retracted", "created_at", "submitted_at", "priced_at",
                                             "declined_at"), 1)}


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


# Core-only projection: do not read VIN, contact details, reports, reconditioning or vendor payloads for Home.
_HOME_FIELDS = {**_BUCKET_FIELDS, **dict.fromkeys((
    "reference", "year", "year_registered", "make_name", "model_name", "derivative_name",
    "mileage", "deal", "resubmit_in_progress", "thumbnail"), 1)}


# Exact dealer board projection: VIN is needed for own-vehicle search; buyer identity,
# contacts, financial breakdowns, reports and recon payloads are not.
_BOARD_FIELDS = {**_BUCKET_FIELDS, **dict.fromkeys((
    "reference", "year", "year_registered", "make_name", "model_name", "derivative_name",
    "mileage", "vin", "thumbnail", "deal.done", "deal.buyer.kind", "deal.sold_at",
    "deal.purchased_at", "deal.updated_at", "deal.sale_price_zar"), 1)}


@router.get("/submissions/board")
async def get_submission_board(response: Response, current: dict = Depends(get_current_user)):
    """Compact dealer board cards in the same scope and order as My Submissions."""
    response.headers["Cache-Control"] = "private, no-store"
    return await _read_my_submissions(current, board_core=True)


@router.get("/submissions/my")
async def get_my_submissions(current: dict = Depends(get_current_user)):
    return await _read_my_submissions(current)


async def _read_my_submissions(current: dict, home_core: bool = False, as_of: Optional[datetime] = None,
                               board_core: bool = False):
    # Fetch full docs so we can pluck just the front photo for the list card,
    # then drop the rest of the base64 payload to keep the response small.
    # Scope by dealership so ALL users of a dealership see the same list.
    dealership_id = await _get_user_dealership_id(current)
    query: dict
    if dealership_id:
        # Include legacy submissions that pre-date dealership_id but were
        # authored by this user, so nothing goes missing during migration.
        query = {"$or": [
            {"dealership_id": await visible_dealerships(current)},
            {"dealer_id": current["id"], "dealership_id": {"$in": [None, ""]}},
        ]}
    else:
        query = {"dealer_id": current["id"]}
    # Archived and retracted cars are never shown here (#556). A car stores when it leaves the list (list_until, worked
    # out by every write through docstore and used only while the read finds it still matches the car's fields), so
    # Postgres leaves out the archived ones: they are not read at all. The rest have their dates read and compute_bucket
    # decides (a car whose list_until can't be used is judged by its dates), then the cars it shows are read in full;
    # the recon items only for the total's fallback.
    # The existing narrow active-membership scan is already necessary to choose the cards.
    # Reuse it for monthly counts before the display cap, without fetching full deals or a
    # second history scan. Unrecognized legacy timestamps make the relevant count unknown.
    at = as_of or datetime.now(timezone.utc)
    membership_fields = ({**_BUCKET_FIELDS, **dict.fromkeys(
        ("deal.done", "deal.sold_at", "deal.purchased_at", "deal.updated_at"), 1)}
        if home_core else _BUCKET_FIELDS)
    dates = await db.submissions.find({"$and": [query, listed_now(as_of=at)]}, membership_fields).to_list(None)
    active = [d for d in dates if d.get("id") and compute_bucket(d, as_of=at) not in ("archived", "retracted")]
    month_summary = _active_home_month(active, at) if home_core else None
    # The narrow membership scan already provides ordering fields. For the Home
    # projection, limit the second query's IDs BEFORE binding the $in parameters.
    # Preserve docstore's exact descending order, including legacy types/ties.
    compact = home_core or board_core
    # The exact canonical ID path is bounded before the second query. If a
    # legacy row has an unusual/duplicate ID, retain the original membership
    # and sorting contract rather than silently omit a candidate.
    bounded = compact and all(isinstance(d["id"], str) for d in active) and len({d["id"] for d in active}) == len(active)
    if bounded:
        from docstore.updates import _sorted
        active = _sorted(active, [("created_at", -1)])
    total_active = len(active)
    shown = [d["id"] for d in (active[:MY_CAP + 1] if bounded else active)]
    projection = _HOME_FIELDS if home_core else _BOARD_FIELDS if board_core else {**_LIST_FIELDS, "reconditioning_items": 1}
    cursor = db.submissions.find({"$and": [query, {"id": {"$in": shown}}]}, projection).sort("created_at", -1)
    if compact:
        cursor.limit(MY_CAP + 1)
    subs = await cursor.to_list(MY_CAP + 1) if shown else []
    truncated = len(subs) > MY_CAP or (bounded and total_active > MY_CAP)  # display coverage, not monthly totals
    subs = subs[:MY_CAP]
    _warn_if_capped(subs, MY_CAP, "My Evaluations")
    # Hide archived + retracted submissions from the dealer's active My
    # Evaluations list. Retracted ones are the originals of an Edit &
    # Re-submit chain — they still exist for audit trail in /history but
    # must not clutter the active workflow.
    visible = []
    for s in subs:
        without_vendor_report(s)  # the ownership report as the app shows it (#390 review)
        bucket = compute_bucket(s, as_of=at)
        s["bucket"] = bucket
        s["front_photo"] = s.pop("thumbnail", None)  # small JPEG of the first real photo (#160)
        if home_core:
            # Home counts and status need outcome and its dates, not sale amounts or buyer identity.
            deal = s.get("deal")
            if isinstance(deal, dict):
                s["deal"] = {k: deal[k] for k in ("done", "sold_at", "purchased_at", "updated_at") if k in deal}
            else:
                s.pop("deal", None)
            if bucket not in ("archived", "retracted"):
                visible.append(s)
            continue
        if board_core:
            if bucket not in ("archived", "retracted"):
                visible.append(s)
            continue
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
        if bucket not in ("archived", "retracted"):
            visible.append(s)
    # Enrich with the highest cover offer + total count so the list UI
    # can render the three-offer summary (TradeAPP / Highest cover / My
    # offer) without a follow-up round-trip per row.
    if home_core:
        from core.deals import enrich_home_cover_summary
        await enrich_home_cover_summary(visible)
    elif board_core:
        from core.deals import enrich_board_cover_summary
        await enrich_board_cover_summary(visible)
    else:
        await _enrich_submissions_with_covers(visible)
    result = {"submissions": visible, "truncated": truncated, "limit": MY_CAP}
    if home_core:
        result["month_summary"] = month_summary
    return result


def _active_home_month(rows: list, as_of: datetime) -> dict:
    """Count the same active membership as the historical Home, not all archived history.
    Canonical ISO dates and epoch milliseconds follow the app's SAST parser. Unsupported
    legacy date forms are explicitly unknown rather than silently counted as zero.
    """
    sast = timezone(timedelta(hours=2))
    month = as_of.astimezone(sast).strftime("%Y-%m")
    iso = re.compile(r"^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$")

    def belongs(value):
        if value is None or value == "":
            return False  # same missing-date semantics as the original Home
        try:
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                parsed = datetime.fromtimestamp(value / 1000, timezone.utc)
            elif isinstance(value, str) and iso.fullmatch(value.strip()):
                parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=timezone.utc)
            else:
                return None
            return parsed <= as_of and parsed.astimezone(sast).strftime("%Y-%m") == month
        except (ValueError, OverflowError, OSError):
            return None

    submitted, done = 0, 0
    for row in rows:
        made = belongs(row.get("created_at"))
        submitted = None if made is None or submitted is None else submitted + int(made)
        deal = row.get("deal")
        if isinstance(deal, dict) and deal.get("done") is True:
            stamp = next((deal[k] for k in ("sold_at", "purchased_at", "updated_at")
                          if deal.get(k) is not None), None)
            completed = belongs(stamp)
            done = None if completed is None or done is None else done + int(completed)
    return {"month": month, "as_of": as_of.isoformat(), "submitted": submitted, "done": done}


@router.get("/dashboard/home")
async def dashboard_home(response: Response, current: dict = Depends(get_current_user)):
    """Read the authorized Home core lists without waiting for cover history or detailed offers."""
    from routes.cover import _read_cover_submissions, require_pricing_agent
    response.headers["Cache-Control"] = "private, no-store"
    as_of = datetime.now(timezone.utc)
    if is_cover_agent(current):
        agent = await require_pricing_agent(current)
        mine, queue = await asyncio.gather(
            _read_my_submissions(current, home_core=True, as_of=as_of),
            _read_cover_submissions(agent, home_core=True),
        )
    else:
        mine, queue = await _read_my_submissions(current, home_core=True, as_of=as_of), None
    return {"as_of": as_of.isoformat(), "mine": mine, "queue": queue,
            "coverage": {"submissions_truncated": mine["truncated"],
                         "queue_truncated": queue["truncated"] if queue is not None else None,
                         "cover_details_pending": True, "history_complete": False}}


def _match_search(sub: dict, q: str) -> bool:
    """Case-insensitive contains-match across reference, make, model, VIN."""
    q = q.lower()
    for field in ("reference", "make_name", "model_name", "vin"):
        v = sub.get(field)
        if v and q in str(v).lower():
            return True
    return False


@router.get("/dealer/recent-submissions-ticker")
async def recent_submissions_ticker(
    limit: int = 20,
    current: dict = Depends(get_current_user),
):
    """Cross-dealer recent-submissions feed for the dealer-home ticker. Other dealerships' entries are anonymous
    (no name, dealership or id): the feed shows market activity, never who is trading what (tenancy)."""
    limit = max(1, min(int(limit or 20), 50))
    mine_ids = await dealership_scope(current) or frozenset()  # a group manager's own dealerships

    # Dealer-authored submissions — exclude drafts and retracted
    # Edit & Re-submit originals.
    dealer_cursor = (
        db.submissions.find(
            {
                "retracted": {"$ne": True},
            },
            {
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
            },
        )
        .sort("created_at", -1)
        .limit(limit)
    )
    dealer_docs = await dealer_cursor.to_list(limit)

    # Public (non-dealer) valuation requests — exclude soft-deleted.
    public_cursor = (
        db.public_submissions.find(
            {"deleted_at": {"$in": [None]}},
            {
                "_id": 0,
                "id": 1,
                "vehicle": 1,
                "created_at": 1,
            },
        )
        .sort("created_at", -1)
        .limit(limit)
    )
    public_docs = await public_cursor.to_list(limit)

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
            "derivative": str(s.get("derivative_name") or ""),
            "action": "cover" if s.get("seeking_cover") else "trade",
            # Another dealership's entry shows only the hour, so it can't be matched to a car by its exact time.
            "created_at": str(created) if mine else str(created)[:13] + ":00:00+00:00",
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
            "created_at": str(created),
        })

    merged.sort(key=lambda e: e["created_at"], reverse=True)
    return {"entries": merged[:limit]}


@router.get("/history")
async def submission_history(
    q: Optional[str] = None,
    status: Optional[Literal["all", "pending", "priced", "declined"]] = "all",
    since: Optional[datetime] = None,
    current: dict = Depends(get_current_user),
):
    """Full submission history including archived records.

    - Dealers see only their own submissions.
    - Admins see submissions from every dealer.
    - `q` searches (case-insensitive contains) across reference, make, model, VIN.
    - `status` filters by workflow status (all|pending|priced|declined).
    - `since` (#556): only cars loaded from then on (a day earlier, for any time zone), for a screen showing a
      timeframe; `oldest` then says when the first car of all was loaded, for choosing other months.
    """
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
    oldest = None
    if since:
        # Every car's date is read first (small); a car whose date can't be read, or is missing, is always kept, so the
        # app decides on it as before: nothing goes missing for a date in an odd form (review of #574).
        at = (since if since.tzinfo else since.replace(tzinfo=timezone.utc)) - timedelta(days=1)
        dates = [(d, _when(d.get("created_at")))
                 for d in await db.submissions.find(query, {"_id": 0, "id": 1, "created_at": 1}).to_list(None)]
        known = [w for _, w in dates if w]
        oldest = min(known).isoformat() if known else None  # the first car with a readable date, as a valid date
        ids = [d["id"] for d, w in dates if d.get("id") and (w is None or w >= at)]
        query = {"$and": [query, {"id": {"$in": ids}}]} if ids else None  # still the scope; none: nothing to read

    subs = await db.submissions.find(query, _LIST_FIELDS).sort("created_at", -1).to_list(4000) if query is not None else []
    _warn_if_capped(subs, 4000, "History")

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
            {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "company_info": 1},
        ).to_list(2000)
        dmap = {d["id"]: d for d in dealers}
        for s in results:
            d = dmap.get(s.get("dealer_id"), {})
            info = d.get("dealer_info") or {}
            co = d.get("company_info") or {}
            s["dealer_email"] = d.get("email")
            s["dealer_name"] = f"{info.get('first_name', '')} {info.get('last_name', '')}".strip()
            s["company_name"] = co.get("company_name") or ""

    await _enrich_submissions_with_covers(results)
    return {"submissions": results, "total": len(results), **({"oldest": oldest} if since else {})}


# The heavy parts of a car (#513): its photos, licence disc photo and the submitter's pictures. The record never carries
# them (the photos live in core/photo_store, #546): a car page reads the record, then its display copies from
# /submissions/{id}/media. _STORED_MEDIA is left out of record reads all the same, for a record not moved yet.
_MEDIA = ("photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo")
_STORED_MEDIA = {"photos": 0, "license_disk_photo": 0}


async def _readable(sub_id: str, current: dict, projection: dict) -> dict:
    """The submission (under `projection`) if this user may read it: 404 when it doesn't exist, 403 otherwise."""
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **projection})
    if not sub:
        raise HTTPException(404, "Submission not found")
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
    """A cover agent from another dealership: they see the record through cover_view's allowlist."""
    return current.get("role") != "admin" and is_cover_agent(current) and not await owns(current, sub)


# The speculative owner/admin projection never reads the full document or calls a vendor.
_OWNER_PREVIEW_FIELDS = ("id", "reference", "make_name", "model_name", "derivative_name",
                         "year_registered", "year_of_production", "mileage")


@router.get("/submissions/{sub_id}/preview")
async def owner_submission_preview(sub_id: str, response: Response, current: dict = Depends(get_current_user)):
    """Display-only identity for an owned/admin car. The full record remains the only action-bearing read."""
    from core.cover_view import for_cover_agent
    response.headers["Cache-Control"] = "private, no-store"
    sub = await db.submissions.find_one({"id": sub_id}, {
        "_id": 0, "dealership_id": 1, "dealer_id": 1, **dict.fromkeys(_OWNER_PREVIEW_FIELDS, 1),
    })
    if not sub or not await owns(current, sub):
        raise HTTPException(404, "Submission not found")
    card = for_cover_agent({k: sub[k] for k in _OWNER_PREVIEW_FIELDS if k in sub})
    if card.get("id") != sub_id:
        raise HTTPException(404, "Submission not found")
    return {"submission": {k: card[k] for k in _OWNER_PREVIEW_FIELDS if k in card}}


@router.get("/submissions/{sub_id}")
async def get_submission(sub_id: str, current: dict = Depends(get_current_user), light: Optional[bool] = None,
                         revalidate: bool = False):
    # Focused, already-open detail refresh: the canonical light record but no paid lookup or vendor claim.
    if revalidate:
        light = True
    # The photos come from /media (#513, #546). In the compatible phase of the cutover (photo_store.off_record unset,
    # #552 review) a read without light=1, as older apps make it, still gets the photos the record holds, exactly as
    # before; once the photos are off the records it is light whatever is asked.
    sub = await _readable(sub_id, current, {} if light is not True and not photo_store.off_record() else _STORED_MEDIA)
    # Recon lines whose photos moved to the store show their display copies, to every app, old and new (#591); a cover
    # agent's allowlist below checks each one.
    sub = await photo_store.with_recon(sub)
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
        if not revalidate and await owns(current, sub, write=True):
            await _ensure_market_values(sub)
    except Exception as e:  # ultra-defensive; helper already swallows errors
        logging.warning("market_values lookup crashed for %s: %s", sub_id, e)
    # After the market values are filled in (they are AI inputs): never show an AI result whose inputs changed.
    from routes.submission_ai import current_ai_results
    sub = await current_ai_results(sub)
    # Attach report orders (dealer-visible list of ordered VIN reports).
    reports = await db.report_orders.find(
        {"submission_id": sub_id}, {"_id": 0}
    ).sort("ordered_at", -1).to_list(50)
    sub["report_orders"] = reports
    if light is not True and not photo_store.off_record():  # an older app, in the compatible phase: as before (#552)
        sub.update((await _submitter_pictures(sub, _photo_signer(current), False))[1])  # on the record: checked below
    # The car's province is its dealership's (dealer portal redesign #211); every viewer may see it.
    if sub.get("dealership_id"):
        dship = await db.dealerships.find_one({"id": sub["dealership_id"]}, {"_id": 0, "province": 1})
        sub["dealership_province"] = (dship or {}).get("province")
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
        # Attach a derived profit block so the client can render the P&L
        # without re-computing on every field change.
        if isinstance(sub.get("deal"), dict):
            sub["deal_profit"] = _compute_deal_profit(sub["deal"])
        # Also enrich with the aggregate cover metrics + hoist
        # deal.dealer_offer_zar to top level so the single-sub view is
        # consistent with /submissions/my and /admin/submissions. Without
        # this call `sub.highest_cover_zar` was None on the vehicle
        # detail response even when other dealers had placed binding
        # covers — the reason FB-000143 wasn't showing Zelda's R450 000
        # highest-cover chip in the submission view.
        await _enrich_submissions_with_covers([sub])
        if current.get("role") != "admin":  # never the vendor's PDF or payload (#390 review)
            sub = without_vendor_report(sub)
        elif isinstance((sub.get("reports") or {}).get("kredo_cartrust"), dict):
            # The admin cockpit offers Kredo's original only when one is stored (#469 review).
            # On the record or in the store (#588).
            from services import cartrust_files
            kct = sub["reports"]["kredo_cartrust"]
            kct["has_original_pdf"] = cartrust_files.stored(kct, "pdf_b64")
            kct["has_certificate"] = cartrust_files.stored(kct, "certificate_b64")  # and the certificate (#471)

    return {"submission": sub}


@router.get("/submissions/{sub_id}/original-photo/{slot}")
async def inspect_original_photo(sub_id: str, slot: str, response: Response, current: dict = Depends(get_current_user)):
    """Explicit owner/admin inspection of one original vehicle photo, with no shared cache or download grant."""
    from core.cover_view import PHOTO_SLOTS
    response.headers["Cache-Control"] = "private, no-store"
    if slot not in (*PHOTO_SLOTS, "side_right", "side_left"):
        raise HTTPException(404, "Photo not found")
    # Do not load the other inline photos. Ownership is checked before accessing original media.
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "dealership_id": 1, "dealer_id": 1})
    if not sub or not await owns(current, sub):
        raise HTTPException(404, "Photo not found")
    # In the legacy/overlap phase the inline field wins, even if it has fewer slots than the old manifest.
    inline = await db.submissions.find_one({"id": sub_id, "photos": {"$exists": True}}, {"_id": 0, "id": 1, f"photos.{slot}": 1})
    if inline is not None:
        photo = (inline.get("photos") or {}).get(slot)
        if not isinstance(photo, str) or len(photo) > ((photo_store.ORIGINAL_INSPECT_BYTES + 2) // 3) * 4 + 64:
            raise HTTPException(404, "Photo not found")
        if not re.fullmatch(r"data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}", photo):
            raise HTTPException(404, "Photo not found")
    else:
        photo = await photo_store.original_slot(sub_id, slot)
    if not photo:
        raise HTTPException(404, "Photo not found")
    return {"photo": photo}


@router.get("/submissions/{sub_id}/media")
async def get_submission_media(sub_id: str, current: dict = Depends(get_current_user), original: bool = False):
    """A car page's photos (#513): the display copies of its photos and disc photo (core/photo_store), and the
    submitter's pictures (shown to every viewer, SD-7), with get_submission's access check. A cover agent from another
    dealership gets them through the same allowlist as the record (real images only, never the disc). `original=1`
    gives the photos as uploaded, for Edit & Re-submit: never to a cover agent; with the recon lines, their photos as
    uploaded too (#591). Nothing is enriched or written."""
    sub = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1, "submitted_by_user_id": 1,
                                            **({photo_store.RECON: 1} if original else {}),
                                            **{k: 1 for k in _STORED_MEDIA}})
    agent = await _agent_view(current, sub)
    inline = {k: sub[k] for k in _STORED_MEDIA if k in sub}  # a record whose photos haven't moved yet
    sign = _photo_signer(current)
    linked, pictures = await _submitter_pictures(sub, sign, agent)
    if original and not agent:
        stored = await photo_store.originals(sub_id)
        if isinstance(sub.get(photo_store.RECON), list):  # the recon lines with their photos as uploaded (#591)
            stored[photo_store.RECON] = (await photo_store.with_recon(sub, original=True))[photo_store.RECON]
        return {"media": {**stored, **inline, **linked, **pictures}}
    # Photo links (#546, #585): each display copy is its own file at a hashed URL, cached by the viewer's browser; a
    # cover agent's links are made for the allowlisted photos only (photo_store.links, user_photos.links), and the
    # photo routes serve them only those.
    stored = await photo_store.links(sub_id, sign, ("photos",) if agent else photo_store.FIELDS, agent=agent) or {}
    if agent:  # the rest (a record not moved yet, pictures still on the user's record) through the record's allowlist;
        # the car's stored photo links win over its record (main), a picture on the user's record over its link (#585)
        return {"media": {**linked, **_sanitise_sub_for_pricing_agent({**inline, **pictures}, current.get("id")),
                          **stored}}
    return {"media": {**stored, **inline, **linked, **pictures}}


def _photo_signer(current: dict):
    from core.auth import sign_photo_grant
    return lambda path: sign_photo_grant(path, current.get("_session") or {}, current)


@router.get("/submissions/{sub_id}/photos/{digest}")
async def get_submission_photo(sub_id: str, digest: str, request: Request,
                               current: dict = Depends(get_user_flexible)):
    """One display copy (#546), for an <img> with a photo grant (/media signs the link). The same access check as the
    record, on every request; a cover agent from another dealership gets only an allowlisted photo, never the disc.
    A car photo may be kept by the viewer's browser but is checked here on every view (#561 review): a revalidation
    that passes the access check is answered 304 with no bytes and without reading the photo; a sign-out or lost
    access is refused at once. The licence disc is never kept by a browser (no-store, server.py's default)."""
    sub = await _readable(sub_id, current, {"id": 1, "dealership_id": 1, "dealer_id": 1})
    ref = re.fullmatch(r"[0-9a-f]{16,64}", digest) and await photo_store.display_ref(
        sub_id, digest, agent=await _agent_view(current, sub))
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
