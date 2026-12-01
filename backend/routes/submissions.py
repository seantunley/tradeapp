"""Dealer submissions: create, edit and resubmit, the dealer's list and history, one submission, and the live ticker."""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

import trash
from fastapi import APIRouter, Depends, Header, HTTPException
from pymongo.errors import DuplicateKeyError
from routes.cover import _sanitise_sub_for_pricing_agent
from routes.kredo import _ensure_market_values

from core.auth import get_current_user, is_cover_agent
from core.config import BILLING_FEE_ZAR, logger
from core.db import db
from core.dealerships import _can_access_submission, _get_user_dealership_id, next_reference_number
from core.tenancy import dealership_scope, owns, visible_dealerships
from core.deals import _compute_deal_profit, _enrich_submissions_with_covers, compute_bucket
from core.storage import _looks_like_base64_image, _valid_front_photo, upload_image_to_cloudinary, upload_photos_dict_to_cloudinary
from core.util import agreement_is_current, is_billable, now_utc
from models.submission import VehicleSubmission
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
    # submission already created instead of creating, and billing, a second one (APP-4).
    if idempotency_key:
        prior = await db.submissions.find_one({"idempotency_key": idempotency_key, "dealer_id": current["id"]}, {"_id": 0, "photos": 0})
        if prior:
            return {"submission": prior, "id": prior["id"], "duplicate": True}
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeAPP to settle any outstanding balance.",
        )
    # Must have accepted the one-time master agreement.
    user_doc = await db.users.find_one({"id": current["id"]}, {"agreement_accepted_at": 1})
    if not user_doc or not agreement_is_current(user_doc.get("agreement_accepted_at")):
        raise HTTPException(
            409,
            "You must accept the TradeAPP Pricing Agreement before submitting vehicles.",
        )
    # Per-submission acceptance popup ("R50 incl. VAT per submission").
    if not payload.billing_accepted:
        raise HTTPException(400, "Billing acceptance is required for each submission")
    # Suspension guard — block new submissions when the dealership's
    # prepaid wallet is depleted. Read-side endpoints (list/detail) are
    # NOT gated so dealers can still see their existing valuations.
    from routes.billing import assert_dealership_active as _assert_active_billing
    dealership_for_billing = await _get_user_dealership_id(current)
    if dealership_for_billing:
        await _assert_active_billing(dealership_for_billing, feature="new submissions")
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
    # Aug 2026 billing rule: every submission is chargeable on
    # creation — the previous "24h SLA waiver" is gone. Stamp the
    # wallet-debit amount now so the billing summary reflects it
    # immediately and the wallet debit hits the ledger regardless
    # of whether TradeAPP ever prices the vehicle.
    doc["billing_charge_cents"] = int(round(BILLING_FEE_ZAR * 100))
    if idempotency_key:
        doc["idempotency_key"] = idempotency_key
    from routes.billing import spend_guard
    try:
        async with spend_guard(dealership_for_billing, "new submissions", current):  # checked again, then charged, as one step
            await db.submissions.insert_one(doc)
    except DuplicateKeyError:
        if not idempotency_key:
            raise
        prior = await db.submissions.find_one({"idempotency_key": idempotency_key, "dealer_id": current["id"]}, {"_id": 0, "photos": 0})
        return {"submission": prior, "id": prior["id"], "duplicate": True}
    # Refresh the dealership's wallet cache so the new debit is visible
    # right away in the admin billing overview.
    try:
        if doc.get("dealership_id"):
            from routes.billing import _recompute_wallet as _bill_recompute
            await _bill_recompute(doc["dealership_id"])
    except Exception as e:
        logger.warning("Wallet debit stamp on submit failed (non-blocking): %s", e)
    doc.pop("_id", None)
    return {"submission": {k: v for k, v in doc.items() if k != "photos"}, "id": sub_id}


# ---------------------------------------------------------------------------
# Edit & Re-submit  (Aug 2026)
# ---------------------------------------------------------------------------
# Dealers can retract a priced valuation within 14 days of the price date
# and immediately re-submit with edited details. The original record is
# marked `retracted=True` (still visible in History with a badge) and the
# new submission gets a `-vN` reference chained off the original (e.g.
# FB-000156 → FB-000156-v2 → FB-000156-v3). Billing rule per the client:
# the original R50 stays invoiced AND the new submission is chargeable
# once TradeAPP prices it — no waiver.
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
            "Your account has been suspended. Please contact TradeAPP to settle any outstanding balance.",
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
    # Same billing acceptance rule as a new submission — the dealer will
    # be charged R50 for the new pricing (if TradeAPP prices within 24h),
    # on TOP of any R50 already invoiced against the retracted original.
    if not payload.billing_accepted:
        raise HTTPException(400, "Billing acceptance is required for each submission")
    # Suspension guard — same rule as new submissions.
    from routes.billing import assert_dealership_active as _assert_active_billing
    dealership_for_billing = await _get_user_dealership_id(current)
    if dealership_for_billing:
        await _assert_active_billing(dealership_for_billing, feature="Edit & Re-submit")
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
    # Aug 2026: every re-submit is a fresh R50 charge (same rule as
    # a brand-new submission).
    doc["billing_charge_cents"] = int(round(BILLING_FEE_ZAR * 100))
    from routes.billing import spend_guard
    async with spend_guard(doc.get("dealership_id"), "Edit & Re-submit", current):  # checked again, then charged, as one step
        await db.submissions.insert_one(doc)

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
    # Aug 2026: refresh wallet cache — the new -vN submission's R50
    # debit lands as soon as the row is inserted (and the retracted
    # original is filtered out by `_recompute_wallet`).
    try:
        if doc.get("dealership_id"):
            from routes.billing import _recompute_wallet as _bill_recompute
            await _bill_recompute(doc["dealership_id"])
    except Exception as e:
        logger.warning("Wallet recompute after resubmit failed (non-blocking): %s", e)
    doc.pop("_id", None)
    return {
        "submission": {k: v for k, v in doc.items() if k != "photos"},
        "id": new_id,
        "reference": new_ref,
        "retracted_ref": original["reference"],
    }


# Large fields no list screen shows (embedded PDFs, vendor payloads, AI write-ups): left out of list reads so
# a list doesn't load megabytes per car (CORE-11). The detail endpoint still returns everything.
_LIST_EXCLUDE = {
    "_id": 0, "reports.kredo_cartrust.pdf_b64": 0, "reports.kredo_cartrust.callback_payload": 0,
    "market_values.pdf_base64": 0, "license_disk_data": 0, "license_disk_photo": 0,
    "bimmer_spec": 0, "mb_spec": 0, "outvin_spec": 0, "landrover_osh": 0, "porsche_vin_decode": 0,
    "ferrari_vin_decode": 0, "market_analysis": 0, "vehicle_insights": 0, "tyre_estimate": 0, "ad_blurb": 0,
}


def _warn_if_capped(rows: list, cap: int, what: str) -> None:
    if len(rows) >= cap:
        logger.warning("%s hit its %s-record cap; older records were not returned (add paging)", what, cap)


@router.get("/submissions/my")
async def get_my_submissions(current: dict = Depends(get_current_user)):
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
    subs = await db.submissions.find(query, _LIST_EXCLUDE).sort("created_at", -1).to_list(1000)
    _warn_if_capped(subs, 1000, "My Evaluations")
    # Hide archived + retracted submissions from the dealer's active My
    # Evaluations list. Retracted ones are the originals of an Edit &
    # Re-submit chain — they still exist for audit trail in /history but
    # must not clutter the active workflow.
    visible = []
    for s in subs:
        bucket = compute_bucket(s)
        s["bucket"] = bucket
        photos = s.pop("photos", {}) or {}
        # Only expose the front photo if it looks like a real image. Sub-500
        # byte base64 payloads are almost certainly 1x1 placeholder pixels
        # that would render as an ugly blank square on the mobile card.
        # Cloudinary URLs are short (~130 chars) so we accept any http(s) URL.
        front = photos.get("front") or None
        s["front_photo"] = _valid_front_photo(front)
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
    await _enrich_submissions_with_covers(visible)
    return {"submissions": visible}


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
    current: dict = Depends(get_current_user),
):
    """Full submission history including archived records.

    - Dealers see only their own submissions.
    - Admins see submissions from every dealer.
    - `q` searches (case-insensitive contains) across reference, make, model, VIN.
    - `status` filters by workflow status (all|pending|priced|declined).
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

    subs = await db.submissions.find(query, _LIST_EXCLUDE).sort("created_at", -1).to_list(4000)
    _warn_if_capped(subs, 4000, "History")

    results = []
    for s in subs:
        s["bucket"] = compute_bucket(s)
        if is_billable_available := is_billable(s):
            s["billable"] = is_billable_available
        photos = s.pop("photos", {}) or {}
        front = photos.get("front") or None
        s["front_photo"] = _valid_front_photo(front)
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
    return {"submissions": results, "total": len(results)}


@router.get("/submissions/{sub_id}")
async def get_submission(sub_id: str, current: dict = Depends(get_current_user)):
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await _can_access_submission(sub, current):
        raise HTTPException(403, "Not authorized")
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
        if await owns(current, sub, write=True):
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
    # Enrich with the submitter's profile pic + cover photo so the
    # detail page can show a WhatsApp-Business-style header banner
    # without a separate request. Exposed to EVERY viewer — admins,
    # owner-dealership members AND pricing agents (SD-7) — so the "Give Cover"
    # network can see who's submitting the vehicle they're pricing. Done before
    # the cover-agent view below, which checks the image addresses.
    submitter_uid = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    if submitter_uid:
        submitter = await db.users.find_one(
            {"id": submitter_uid},
            {"_id": 0, "profile_pic": 1, "cover_photo": 1},
        )
        if submitter:
            if submitter.get("profile_pic"):
                sub["submitter_profile_pic"] = submitter["profile_pic"]
            if submitter.get("cover_photo"):
                sub["submitter_cover_photo"] = submitter["cover_photo"]
    # If a pricing agent (from a different dealership) is reading the
    # submission via the standard endpoint, strip the TradeAPP admin
    # offer/pricing so their cover isn't anchored by our number.
    is_owner = await owns(current, sub)
    if (
        current.get("role") != "admin"
        and is_cover_agent(current)
        and not is_owner
    ):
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

    return {"submission": sub}
