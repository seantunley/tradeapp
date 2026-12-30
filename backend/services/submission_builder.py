"""Turns a validated submission form into the stored submission document (photo uploads, catalogue codes, references)."""
from __future__ import annotations

import asyncio
import hashlib
import json
import math
import time
from collections import Counter
from typing import Optional

from fastapi import HTTPException

from models.submission import Inspection, VehicleSubmission

from core.config import COVER_FEED_DAYS, logger
from core.cover_view import ADMIN_ONLY
from core.db import db
from core.dealerships import _get_user_dealership_id, live_names
from core.photo_store import UPLOAD_PREFIX
from core.media_execution import images as image_pool
from core.storage import _looks_like_base64_image, store_image, store_photos, thumbnail
from core.util import now_utc
from core import report_carry, request_admission, save_runs
from core.vin import typed_vin, vin_unknown


# What one try to send a car may change without it being another car or an edit: its photos and recordings (sent by
# reference or as they are), the lookup the value came from, how the last VIN check ended and where the device was.
_NOT_DETAILS = {"photos", "panel_photos", "license_disk_photo", "license_disk_data", "inspection_recording_ids",
                "inspection_recording_draft_id", "tu_quote_id", "vin_warning_skipped", "vin_check_unavailable",
                "variant_manufacture_range", "registered_after_discontinued", "loaded_location"}


def details_mark(payload: VehicleSubmission, days: int = COVER_FEED_DAYS) -> str:
    """A short fingerprint of the vehicle's details as sent, kept beside the Idempotency-Key (#1499): the same key with
    other details is not a repeat. Fields left at their default don't count, so adding one later changes no mark.
    `days` is how long the car is listed when the form doesn't say: the usual number for a new car, the original's own
    for an edit. It stands in front of the fingerprint, so a repeat is compared without reading the original again."""
    sent = payload.model_dump(exclude=_NOT_DETAILS, exclude_defaults=True)
    sent["feed_days"] = payload.feed_days or days
    if payload.province is None and "province" in payload.model_fields_set:
        sent["province"] = None  # set back to the dealership's: an edit that leaves it out keeps the car's own (#1558)
    sent["reconditioning_items"] = [{k: v for k, v in row.items() if k not in ("photos", "photo")}
                                    for row in payload.reconditioning_items]
    return f"{days}:{hashlib.sha256(json.dumps(sent, sort_keys=True, default=str).encode()).hexdigest()}"


def named(payload: VehicleSubmission) -> dict:
    """What tells the car sent from another one, as a saved car and a draft's form name it."""
    return {"vin": payload.vin, "license_number": payload.license_number, "make_name": payload.make, "model_name": payload.model}


def other_vehicle(one: dict, two: dict) -> bool:
    """Whether these are certainly two cars. A VIN corrected on the same registration is the same car, and so is one of
    which too little is known to tell."""
    def plate(car) -> str:
        return "".join(c for c in str(car.get("license_number") or "").upper() if c.isalnum())
    held, sent = plate(one), plate(two)
    if held and held == sent:
        return False
    if not vin_unknown(one.get("vin")) and not vin_unknown(two.get("vin")):
        return typed_vin(one["vin"]) != typed_vin(two["vin"])
    models = [(car.get("make_name"), car.get("model_name")) for car in (one, two)]
    return bool(held and sent) or (all(map(all, models)) and models[0] != models[1])


async def repeated(key: str, payload: VehicleSubmission, current: dict, replaces_id: Optional[str] = None) -> Optional[dict]:
    """The car this dealer already sent with this Idempotency-Key, or None. A repeat (a double tap, a retry after a lost
    answer) gets the first answer. A key used for other details, another dealership or another edited car is refused
    (409, #1499): answering it with the first car told the dealer that a car nobody saved was in."""
    def car(**which):
        return db.submissions.find_one({**which, "dealer_id": current["id"]}, {
            "_id": 0, "photos": 0, **dict.fromkeys((*ADMIN_ONLY, *report_carry.FIELDS), 0)})  # the reports an edit carries: as the first answer
    # As it is kept now, or as it was sent: kept so until save_runs.submit_key.
    keys = list(dict.fromkeys((save_runs.submit_key(current["id"], key), key)))
    prior = await car(idempotency_key={"$in": keys})
    if not prior and key.startswith("draft-") and await older_keys_left():
        if older := await kept_as_sent(key, current["id"]):
            prior = await car(id=older)
    if not prior:
        return None
    mark = prior.get("idempotency_details")  # none on a car saved before #1499: answered as then
    if mark and (mark != details_mark(payload, int(mark.split(":")[0])) or prior.get("replaces_id") != replaces_id
                 or prior.get("dealership_id") != await _get_user_dealership_id(current)):
        other, ref = other_vehicle(prior, named(payload)), prior.get("reference") or ""
        raise HTTPException(409, {
            "code": "already_submitted", "id": prior["id"], "reference": ref, "other_vehicle": other,
            # The app sends another vehicle again on its own; an older one shows this.
            "detail": (f"{ref} was already submitted from this form, and this vehicle has not been sent yet. Save it as a "
                       "draft, close and reopen TradeApp, then submit it from Saved drafts.") if other else
                      (f"This vehicle was already submitted as {ref}. What you changed after that is not on it. "
                       "To change it, open it in My Valuations."),
        })
    answer = {"submission": prior, "id": prior["id"], "reference": prior.get("reference"), "duplicate": True}
    if replaces_id:  # said again, as the dealer may not have seen it: another VIN leaves the reports with the old version
        answer["reports_left"] = [] if prior.get("report_car_id") else await report_carry.left_behind(replaces_id)
    return answer


BY_DRAFT = "submit-keys-by-draft"  # its row in `migrations`: every car is kept under its draft's key
_by_draft = False  # this process has seen that row
# How long the server being replaced may go on once this one gets requests: twice the 45 seconds that the hosting gives it in
# development (its draining time, with no overlap; checked on 25 December 2026). The release steps check it again.
OUTGOING_S = 90.0
outgoing_s = 0.0  # set at start-up while cars under older keys may be left


async def older_keys_left() -> bool:
    """Whether a car may still be, or be put, under the key as its form sent it: while a server from before
    `save_runs.submit_key` can still save cars, and until `keep_by_draft` is through. Asked for a car not found under its
    own key only, and never again once it is over."""
    global _by_draft
    _by_draft = _by_draft or bool(await db.migrations.find_one({"id": BY_DRAFT}, {"_id": 0, "id": 1}))
    return not _by_draft


def outgoing_left() -> int:
    """Seconds until the server being replaced can't save a car any more; 0 once it has stopped. Until then it may still
    hold a car's first try, whose answer was lost, and keep it under a key that no index ties to this server's. Saved
    here before that, the car would be in twice. So no new car is saved here until then, and one sent after that is
    looked for when everything the older server saved is there to be found."""
    if not outgoing_s:
        return 0
    now = time.monotonic()
    return max(0, math.ceil((request_admission.first_request_at or now) + outgoing_s - now))


async def _as_sent(**which):
    """Cars kept under the key as their form sent it, read 200 at a time. Only cars with `idempotency_details`: before
    those, a key was never a draft's."""
    last = ""
    while rows := await db.submissions.find(
            {**which, "id": {"$gt": last}, "idempotency_details": {"$exists": True},
             "idempotency_key": {"$type": "string", "$not": {"$regex": "^draft-"}}},
            {"_id": 0, "id": 1, "idempotency_key": 1}).sort("id", 1).limit(200).to_list(200):
        last = rows[-1]["id"]
        for row in rows:
            yield row


async def kept_as_sent(key: str, dealer_id: str) -> Optional[str]:
    """The id of this dealer's car that comes from the draft `key` names, but is still under the key as its form sent
    it. A draft's key can't be turned back into its form's, so the dealer's few such cars are compared."""
    async for row in _as_sent(dealer_id=dealer_id):
        if save_runs.submit_key(dealer_id, row["idempotency_key"]) == key:
            return row["id"]
    return None


async def keep_by_draft() -> Counter:
    """Cars kept under the key as their form sent it, from before `save_runs.submit_key`: kept under their draft's from
    here on, so one whose answer was lost is known again when it comes from Saved drafts (#1499). Until this is through,
    `kept_as_sent` finds them. Each is changed on its locked row, and what was made from it stays current. One already
    loaded twice is left as it is. Safe to run again. Returns how many were changed (`cars`) and left (`twice`)."""
    import docstore
    from services import cartrust_files
    await docstore.prepare(db, ["submissions", "report_orders", "vin_report_orders"])
    done = Counter(cars=0, twice=0)
    async for row in _as_sent():
        try:
            async with docstore.transaction(db):
                car = (await db.submissions.find_locked({"id": row["id"]}) or [None])[0]
                key = (car or {}).get("idempotency_key")
                if not key or not car.get("dealer_id") or (kept := save_runs.submit_key(car["dealer_id"], key)) == key:
                    continue
                sets = await cartrust_files._restamped(car, {**car, "idempotency_key": kept})
                await db.submissions.update_one({"id": car["id"]}, {"$set": {"idempotency_key": kept, **sets}})
                done["cars"] += 1
        except docstore.DuplicateKeyError:
            done["twice"] += 1
            logger.warning("submit keys: %s was loaded twice; both stay as they are", row["id"])
    return done


async def next_version_reference(base_ref: str) -> str:
    """Return the next `-vN` reference for a chain of re-submitted
    valuations (Aug 2026 Edit & Re-submit feature).

    The original submission keeps its bare `FB-000156` reference. Each
    subsequent edit-and-resubmit gets `FB-000156-v2`, `-v3`, `-v4`, …
    We resolve the next number by looking at every submission whose
    `original_ref` matches the base — that includes the base record itself
    (which we tag with `original_ref` on retract so the query is symmetric).
    """
    highest = 1
    cursor = db.submissions.find(
        {"$or": [
            {"original_ref": base_ref},
            {"reference": base_ref},
            {"reference": {"$regex": f"^{base_ref}-v[0-9]+$"}},
        ]},
        {"_id": 0, "reference": 1, "version": 1},
    )
    async for doc in cursor:
        v = doc.get("version")
        if isinstance(v, int) and v > highest:
            highest = v
        ref = doc.get("reference") or ""
        if ref.startswith(base_ref + "-v"):
            try:
                n = int(ref.rsplit("-v", 1)[1])
                if n > highest:
                    highest = n
            except (ValueError, IndexError):
                pass
    return f"{base_ref}-v{highest + 1}"


# ============ Submissions ============
async def _resolve_catalogue_mm_code(
    make: Optional[str],
    model: Optional[str],
    derivative: Optional[str],
    year_of_production: Optional[int],
) -> Optional[str]:
    """Look up the authoritative M&M code for a catalogue submission.

    Reads the existing `vehicle_specs` collection (seeded from the
    Kredo flatfile). Falls back to a derivative-only match when the
    year row is missing (same derivative name shares one mm_code
    across years). Returns None on any miss so the submit path can
    still create the submission; downstream UI treats a null mm_code
    gracefully.
    """
    if not (make and model and derivative):
        return None
    try:
        q: dict = {"make": make, "model": model, "derivative": derivative}
        if year_of_production is not None:
            q["year_of_production"] = year_of_production
        row = await db.vehicle_specs.find_one(q, {"_id": 0, "mm_code": 1})
        if not row and year_of_production is not None:
            # Year-row miss (e.g. registered year outside flatfile range) —
            # try derivative-only; mm_code is stable across years.
            row = await db.vehicle_specs.find_one(
                {"make": make, "model": model, "derivative": derivative},
                {"_id": 0, "mm_code": 1},
            )
        if row and row.get("mm_code"):
            return str(row["mm_code"]).strip() or None
    except Exception as exc:  # pragma: no cover — defensive
        logger.warning("mm_code catalogue lookup failed: %s", exc)
    return None


def inspection_fields(payload: Inspection) -> dict:
    """What a look at the car gives (models.submission.Inspection) as the record stores it, but its recon lines
    (recon_rows): for a new car, and for one loaded unseen and completed after its deal (#1533)."""
    return {
        # Condition — 4 weighted pillars form the overall condition score:
        #   Mechanical 30% · Cosmetic 25% · Interior 25% · History 20%.
        "mechanical_condition": payload.mechanical_condition,
        "cosmetic_condition": payload.cosmetic_condition,
        "interior_condition": payload.interior_condition,
        "history_condition": payload.history_condition,
        # Legacy analytics alias — rounded weighted score.
        "condition": round(
            payload.mechanical_condition * 0.30
            + payload.cosmetic_condition * 0.25
            + payload.interior_condition * 0.25
            + payload.history_condition * 0.20
        ),
        # Service history
        "service_history": payload.service_history,
        "last_service_date": payload.last_service_date or "TBC",
        "last_service_mileage": payload.last_service_mileage,  # None → treated as TBC
        "service_record": (payload.service_record.model_dump(exclude_none=True) if payload.service_record and not payload.unseen
                           and payload.service_history != "No Service History" else None),  # #1569
        # Damage
        "paint_evidence": payload.paint_evidence,
        "paint_quality": payload.paint_quality if payload.paint_evidence else None,
        "accident_damage": payload.accident_damage,
        "accident_damage_types": payload.accident_damage_types if payload.accident_damage else [],
        # Warranty & Maintenance Plan (dealer-declared at valuation).
        # Legacy `factory_warranty` bool is mirrored from
        # `factory_warranty_status == "active"` so any downstream code
        # that still reads the bool keeps working. Not answered (or cleared again, #1613) is None: False reads as "Expired".
        "factory_warranty_status": payload.factory_warranty_status,
        "maintenance_plan_status": payload.maintenance_plan_status,
        "service_plan_status": payload.service_plan_status,
        "factory_warranty": payload.factory_warranty_status == "active" if payload.factory_warranty_status else None,
        "overall_condition": None if payload.unseen else payload.overall_condition,  # #211
        # #631: marked panels come from an inspection, so not when unseen
        "marked_panels": [] if payload.unseen else payload.marked_panels,
    }


async def recon_rows(items: list, sub_id: str) -> list[dict]:
    """The recon lines as the record stores them, their photos kept or named by their upload."""
    # Reconditioning items may carry EITHER a legacy single `photo` (old
    # clients) OR a `photos` list of up to 5 base64 data URLs (new clients).
    # We store every base64 photo (core.storage) and normalise storage so
    # downstream code (mobile, web admin, PDF) can just read `photos`.
    recon_folder = f"fourbuy/submissions/{sub_id}/recon"
    rows: list[dict] = []
    for idx, item in enumerate(items or []):
        clean = dict(item)

        # Collect every candidate photo — the new `photos` list first,
        # falling back to the legacy single `photo` slot.
        raw_photos: list = []
        if isinstance(clean.get("photos"), list):
            raw_photos.extend([p for p in clean["photos"] if p])
        if clean.get("photo"):
            raw_photos.append(clean["photo"])

        uploaded_photos: list[str] = []
        for pidx, ph in enumerate(raw_photos[:5]):
            if _looks_like_base64_image(ph):
                url = await asyncio.to_thread(store_image, 
                    ph, folder=recon_folder,
                    public_id=f"item_{idx}_photo_{pidx}",
                )
                if url:
                    uploaded_photos.append(url)
            elif isinstance(ph, str) and ph.startswith(("http", UPLOAD_PREFIX)):
                uploaded_photos.append(ph)  # an upload's reference is checked and replaced by _prepared_media (#1029)

        clean["photos"] = uploaded_photos
        # Keep legacy `photo` field pointing at the first image so any
        # unmigrated read-side code (older mobile/web build) still sees a
        # thumbnail.
        clean["photo"] = uploaded_photos[0] if uploaded_photos else None

        # If a category was supplied, mirror it into `label` for
        # backwards compatibility with the existing PDF / admin views
        # that render `label`. The frontend also allows a custom `note`
        # if the dealer wants to add detail (e.g. "left front tyre").
        cat = clean.get("category")
        if cat and not clean.get("label"):
            clean["label"] = cat
        elif cat and clean.get("label") and clean["label"] != cat:
            # keep both — label was set explicitly, category is separate.
            pass

        rows.append(clean)
    return rows


async def _build_submission_doc(
    payload: "VehicleSubmission",
    current: dict,
    *,
    sub_id: str,
    reference: str,
    total_recon: Optional[float] = None,
) -> dict:
    """Convert a validated VehicleSubmission + user into the full mongo
    document for the `submissions` collection.

    Shared by `POST /submissions` (new submission) and
    `POST /submissions/{id}/resubmit` (Edit & Re-submit — retracts the
    original and creates a `-vN` version with the edited data). Handles
    photo storage (main photos, licence disc, recon photos; core.storage) —
    existing HTTPS URLs are passed through untouched.

    Caller is responsible for inserting the returned doc into MongoDB
    and, for re-submits, appending the retract/version metadata.
    """
    if total_recon is None:
        total_recon = sum((r.get("amount_zar", 0) or 0) for r in payload.reconditioning_items)
    # Store photos (core.storage: in the database for now, R2 later).
    photos_uploaded = await asyncio.to_thread(store_photos, payload.photos, sub_id)
    list_thumbnail = await image_pool.run(thumbnail, payload.photos)  # what list rows show (#160)
    license_disk_uploaded = await asyncio.to_thread(store_image, 
        payload.license_disk_data,
        folder=f"fourbuy/submissions/{sub_id}",
        public_id="license_disk",
    )
    # Physical licence-disc photograph (camera capture or gallery upload).
    # Kept alongside the decoded PDF-417 blob so admins can visually
    # verify the disc if the decode ever looks off.
    license_disk_photo_uploaded = await asyncio.to_thread(store_image, 
        payload.license_disk_photo,
        folder=f"fourbuy/submissions/{sub_id}",
        public_id="license_disk_photo",
    )
    recon_items_uploaded = await recon_rows(payload.reconditioning_items, sub_id)
    dealership_id = await _get_user_dealership_id(current)
    dealer_first = current["dealer_info"].get("first_name", "")
    dealer_last = current["dealer_info"].get("last_name", "")
    submitted_by_job_title = current["dealer_info"].get("job_title") or None
    doc = {
        "id": sub_id,
        "reference": reference,
        # `dealer_id` historically = the submitting user's id. It now doubles
        # as `submitted_by_user_id` while `dealership_id` is the new
        # aggregate for multi-user dealerships.
        "dealer_id": current["id"],
        "dealership_id": dealership_id,
        "submitted_by_user_id": current["id"],
        "submitted_by_name": (dealer_first + " " + dealer_last).strip(),
        "submitted_by_job_title": submitted_by_job_title,
        "submitted_at": now_utc(),
        "dealer_email": current["email"],
        "dealer_name": f"{dealer_first} {dealer_last}",
        "dealer_first_name": dealer_first,
        "dealer_phone": current["dealer_info"].get("phone", ""),
        # The car's dealership, not the submitter's own copy: that one goes stale at a rename and, for a group
        # manager loading a car for another branch, names their home dealership (#1499).
        "company_name": (await live_names([dealership_id])).get(dealership_id)
        or (current.get("company_info") or {}).get("company_name"),
        # Vehicle spec (progressive filter)
        "make_name": payload.make,
        "model_name": payload.model,
        "derivative_name": payload.derivative,
        "fuel_type": payload.fuel_type,
        "year_of_production": payload.year_of_production,
        "transmission": payload.transmission,
        "year": payload.year_registered,  # keep legacy alias
        "year_registered": payload.year_registered,
        # Kredo manufacture-range context so admins can see the discrepancy
        # on the pricing screen without recomputing.
        "variant_manufacture_range": payload.variant_manufacture_range,
        "registered_after_discontinued": bool(payload.registered_after_discontinued),
        # Free-text / classic-vehicle path. When true, the dealer
        # bypassed the wheel-picker for a vehicle not in the M&M
        # catalogue (e.g. pre-1990 exotics). We stamp a sentinel
        # `FREETEXT` M&M code so downstream code paths that expect a
        # non-null `mm_code` don't crash, and mark the submission so
        # the pricing pipeline skips Kredo variant lookups.
        #
        # Catalogue path: resolve the authoritative mm_code from the
        # seeded `vehicle_specs` collection by (make, model, derivative,
        # year_of_production). Strictly populating the existing field
        # — no schema change. Falls back to None if the lookup misses
        # (e.g. flatfile gap) so legacy coercion still applies.
        "manual_entry": bool(payload.manual_entry),
        # Live Submissions Ticker discriminator — true iff the dealer
        # entered via the "Cover" entry point, false for the standard
        # Trade/Valuation path. Used only by
        # /api/dealer/recent-submissions-ticker to label each entry.
        "seeking_cover": bool(payload.seeking_cover),
        "mm_code": (
            "FREETEXT" if payload.manual_entry
            else await _resolve_catalogue_mm_code(
                payload.make,
                payload.model,
                payload.derivative,
                payload.year_of_production,
            )
        ),
        # Identity
        "vin": payload.vin or "TBC",
        "license_number": ("".join((payload.license_number or "").split()).upper() or None),  # #331 quote check
        "engine_number": payload.engine_number or "TBC",
        "colour": payload.colour,
        "license_disk_data": license_disk_uploaded,
        "license_disk_photo": license_disk_photo_uploaded,
        # Loud UI flag — set when the dealer is requesting a desktop
        # valuation without physically inspecting the vehicle. Downstream
        # renderers (PDF, admin dashboard, dealer detail, list views)
        # display a "Vehicle Unseen, Subject to View & Less to Spend"
        # banner and hide condition/recon-derived numbers.
        "unseen": bool(payload.unseen),
        **inspection_fields(payload),
        # exterior/tyre kept for legacy compatibility with older submissions.
        "exterior_condition": payload.exterior_condition,
        "tyre_condition": payload.tyre_condition,
        "windscreen_condition": payload.windscreen_condition,
        "rim_size": payload.rim_size,
        # Reconditioning
        "reconditioning_items": recon_items_uploaded,
        "reconditioning_total_zar": round(float(total_recon), 2),
        # Where the device was (#1563): admins only. Every answer to a dealer leaves it out (cover_view.ADMIN_ONLY).
        "loaded_location": payload.loaded_location.model_dump(mode="json") if payload.loaded_location else None,
        # Photos & mileage
        "mileage": payload.mileage,
        "body_type": payload.body_type,  # #211
        "province": payload.province,  # #1558: None keeps the dealership's
        "feed_days": payload.feed_days or COVER_FEED_DAYS,  # #1063
        # #631: extras are known without seeing the car; marked panels are in inspection_fields
        "extras_fitted": payload.extras_fitted,
        "extras_other": payload.extras_other,
        "photos": photos_uploaded,
        "thumbnail": list_thumbnail,
        "status": "pending",
        "price": None,
        "price_notes": None,
        "priced_at": None,
        "market_analysis": None,
        "market_analysis_at": None,
        "tyre_estimate": None,
        "tyre_estimate_at": None,
        # The Trust Report's bought report sections (core.trust_sections, #1479): none yet. A car from before has no
        # such field, and keeps every report it already had.
        "trust_report_sections": [],
        "created_at": now_utc(),
    }
    return doc
