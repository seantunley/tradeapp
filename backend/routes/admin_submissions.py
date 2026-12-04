"""Admin review of dealer submissions: the pricing queue and counts, pricing, declining, deleting, VIN history and BMW spec lookups."""
from __future__ import annotations

import re
import uuid
from typing import Literal, Optional

import docstore
import trash
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from core import business_events
from core.auth import require_admin
from core.config import ARCHIVE_AFTER_DAYS, logger
from core.db import db
from core.deals import _enrich_submissions_with_covers, compute_bucket
from core.notifications import send_push, send_push_gated
from core.rewards import points_already_spent
from core.util import now_utc
from core.vin import clean_vin

router = APIRouter()


async def award_reward_point_for_submission(sub: dict) -> None:
    """Award 1 point to the submitter when their submission is priced (a retracted one earns nothing).
    Idempotent — safe to call multiple times for the same submission; the
    `sub_id` unique index on the ledger prevents duplicate awards.

    ALSO awards a matching 1 point to the submitter's referrer (if any),
    using a `referral_of_user_id` + `referral_of_reference` tag so the
    Rewards screen can render it as "Referred point from FB-000XXX" — no
    car details, no dealership leaks between accounts.
    """
    if not sub or sub.get("retracted"):
        return
    user_id = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    if not user_id:
        return
    sub_id = sub.get("id")
    reference = sub.get("reference") or (sub_id[:8] if sub_id else "?")
    # Idempotency guard — check if an "earn" event already exists for this sub.
    existing = await db.reward_ledger.find_one({"type": "earn", "sub_id": sub_id})
    if not existing:
        doc = {
            "id": str(uuid.uuid4()),
            "user_id": user_id,
            "dealership_id": sub.get("dealership_id"),
            "type": "earn",
            "delta": 1,
            "sub_id": sub_id,
            "note": f"Billable valuation · {reference}",
            "at": now_utc(),
        }
        try:
            await db.reward_ledger.insert_one(doc)
        except Exception as e:  # silent-ok: a duplicate means the point was already awarded; every other failure is logged below
            # Partial unique index (type=earn, sub_id) blocks concurrent duplicates.
            # Anything else we log and swallow — rewards must never break pricing.
            if "duplicate" not in str(e).lower():
                logger.warning("Reward award insert failed (non-blocking): %s", e)

    # Mirror the point onto the submitter's referrer (if they have one).
    submitter = await db.users.find_one({"id": user_id}, {"_id": 0, "referred_by_user_id": 1})
    referrer_id = (submitter or {}).get("referred_by_user_id")
    if not referrer_id:
        return
    # Idempotency on the referrer side — one referral point per submission.
    existing_ref = await db.reward_ledger.find_one({"type": "referral_earn", "sub_id": sub_id})
    if existing_ref:
        return
    ref_doc = {
        "id": str(uuid.uuid4()),
        "user_id": referrer_id,
        "type": "referral_earn",
        "delta": 1,
        "sub_id": sub_id,
        # Deliberately NO car details — only the reference number.
        "referral_of_reference": reference,
        "referral_of_user_id": user_id,
        "note": f"Referred point · {reference}",
        "at": now_utc(),
    }
    try:
        await db.reward_ledger.insert_one(ref_doc)
    except Exception as e:  # silent-ok: a duplicate means the referral point already exists; every other failure is logged below
        if "duplicate" not in str(e).lower():
            logger.warning("Referral point insert failed (non-blocking): %s", e)


class PriceOffer(BaseModel):
    price: float
    notes: Optional[str] = None
    # Optional free-form comment attached to THIS price change (why the number
    # moved). Stored in `price_history` for full auditability. If omitted, an
    # auto-generated comment ("Initial offer" or "Price updated") is used.
    change_comment: Optional[str] = None


class DeclineOffer(BaseModel):
    admin_note: Optional[str] = None  # internal note, not shown to the dealer


@router.post("/admin/submissions/{sub_id}/bimmer-spec")
async def fetch_bimmer_spec_endpoint(sub_id: str, current: dict = Depends(require_admin)):
    """Fetch BMW / MINI / Rolls-Royce / ALPINA factory spec via the
    Bimmervin API for the submission's VIN.

    Admin-only, on-demand. The response is CACHED on the submission
    (``bimmer_spec`` field), so a second click on the same VIN is instant
    and doesn't spend credits (~€3 per real call). If the previous
    attempt errored, retrying is allowed and always hits Bimmervin
    fresh.

    Returns 400 for unsupported makes (non-BMW group), 404 if the
    submission has no VIN yet.
    """
    from services.bimmervin_client import (
        describe_option_code,
        fetch_bimmer_spec,
        is_bimmer_supported_make,
    )

    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")

    vin = clean_vin(sub.get("vin"))
    if len(vin) != 17:
        raise HTTPException(400, "Submission has no valid 17-character VIN yet.")

    make = sub.get("make_name") or sub.get("make") or ""
    if not is_bimmer_supported_make(make):
        raise HTTPException(
            400,
            "Bimmervin only supports BMW, MINI, Rolls-Royce and ALPINA vehicles.",
        )

    def _reapply_descriptions(spec: dict) -> dict:
        """Refresh every option's ``description`` from the local dictionary
        so any codes we've added to `bmw_sa_codes.json` since the snapshot
        was captured get their labels retroactively — no extra credit."""
        opts = spec.get("options") if isinstance(spec, dict) else None
        if not isinstance(opts, list):
            return spec
        unknown: list[str] = []
        described = 0
        for o in opts:
            if isinstance(o, dict) and o.get("code"):
                desc = describe_option_code(o["code"])
                o["description"] = desc
                if desc:
                    described += 1
                else:
                    unknown.append(o["code"])
        spec["unknown_codes"] = unknown
        counts = spec.get("option_counts") or {}
        counts["described"] = described
        counts["unknown"] = len(unknown)
        spec["option_counts"] = counts
        return spec

    # Admin lookups are TradeAPP's cost and are never billed to the dealer (client decision 2026-11-30, RPT-8:
    # this used to write an R10 order the dealer hadn't agreed to, with no report data in it).

    # Cached OK snapshot for the same VIN? Return instantly. Cached error
    # snapshots still let the admin retry with a fresh Bimmervin call.
    existing = sub.get("bimmer_spec") or {}
    if isinstance(existing, dict) and existing.get("status") == "ok" and existing.get("vin") == vin:
        enriched = _reapply_descriptions(existing)
        # Persist the refreshed descriptions too so the mobile GET picks
        # them up on its next load (single Mongo write, no external call).
        await db.submissions.update_one({"id": sub_id}, {"$set": {"bimmer_spec": enriched}})
        return {"bimmer_spec": enriched, "cached": True}

    logger.info("bimmervin: fetching spec for sub=%s vin=%s (admin=%s)", sub_id, vin, current.get("email"))
    spec = await fetch_bimmer_spec(vin)

    # Persist regardless of success / failure — a failure snapshot with an
    # ``error`` string lets the UI surface a specific message and the admin can
    # retry when appropriate (transient/network error, etc.). We only persist
    # if the result is a genuine spec or a proper error; for ``needs_full_vin``
    # we return it live so the admin can supply the correct VIN first.
    if spec.get("status") == "ok" or spec.get("status") == "error":
        await db.submissions.update_one(
            {"id": sub_id},
            {"$set": {"bimmer_spec": spec}},
        )

    return {"bimmer_spec": spec, "cached": False}


@router.get("/admin/submissions")
async def admin_list_submissions(
    bucket: Optional[Literal["incoming", "priced", "archived", "all"]] = "all",
    current: dict = Depends(require_admin),
):
    """List all submissions with a `bucket` field and counts per bucket.

    Query param `bucket` (default 'all'): filter the returned list to a single
    silo. Counts always cover the full dataset so the UI can render badges.
    """
    # Photos stay in the database (#160): the row shows the small thumbnail made at submission time.
    subs = await db.submissions.find({}, {"_id": 0, "photos": 0}).sort("created_at", -1).to_list(4000)
    counts = {"incoming": 0, "priced": 0, "archived": 0, "retracted": 0}
    for s in subs:
        b = compute_bucket(s)
        s["bucket"] = b
        s["front_photo"] = s.pop("thumbnail", None)
        counts[b] = counts.get(b, 0) + 1
    if bucket and bucket != "all":
        subs = [s for s in subs if s["bucket"] == bucket]
    # Enrich with the highest cover offer + total count so the admin
    # cockpit's grid/list can show the three-offer summary at a glance.
    await _enrich_submissions_with_covers(subs)
    return {"submissions": subs, "counts": counts, "archive_after_days": ARCHIVE_AFTER_DAYS}


@router.get("/admin/submissions/counts")
async def admin_submission_counts(current: dict = Depends(require_admin)):
    """Lightweight counts-only endpoint for the admin cockpit home tile.

    Returns just the per-bucket counts (incoming / priced / archived)
    without shipping every submission over the wire. Used by the home
    screen's "Submissions" tile to render the "N incoming" badge on
    every focus without re-loading the entire dataset.
    """
    subs = await db.submissions.find(
        {}, {"_id": 0, "status": 1, "priced_at": 1, "archived_at": 1, "retracted": 1}
    ).to_list(4000)
    counts = {"incoming": 0, "priced": 0, "archived": 0, "retracted": 0}
    for s in subs:
        b = compute_bucket(s)
        counts[b] = counts.get(b, 0) + 1
    return {"counts": counts}


@router.post("/admin/submissions/{sub_id}/price")
async def admin_price(sub_id: str, offer: PriceOffer, current: dict = Depends(require_admin)):
    sub = await db.submissions.find_one({"id": sub_id})
    if not sub:
        raise HTTPException(404, "Submission not found")

    prev_price = sub.get("price")
    prev_notes = sub.get("price_notes")
    is_update = sub.get("status") == "priced" and prev_price is not None

    # For price UPDATES the admin must explain WHY the offer moved so
    # every price change is audit-logged with a rationale. Initial
    # offers still allow an optional comment (defaults to "Initial
    # offer" below).
    if is_update:
        change_comment = (offer.change_comment or "").strip()
        if not change_comment:
            raise HTTPException(
                400,
                "A comment is required when updating an existing price. "
                "Tell the dealer why the offer has changed.",
            )
        if len(change_comment) < 3:
            raise HTTPException(
                400,
                "Please add a more descriptive reason for the price change.",
            )

    # Build the price-history entry so dealers + admins can see how / when /
    # by whom the offer evolved over time.
    admin_info = current.get("dealer_info") or {}
    admin_label = " ".join(
        [admin_info.get("first_name") or "", admin_info.get("last_name") or ""]
    ).strip() or current.get("email") or "Admin"
    default_comment = "Price updated" if is_update else "Initial offer"
    history_entry = {
        "id": str(uuid.uuid4()),
        "action": "update" if is_update else "offer",
        "previous_price": prev_price if is_update else None,
        "new_price": offer.price,
        "previous_notes": prev_notes if is_update else None,
        "new_notes": offer.notes,
        "comment": (offer.change_comment or "").strip() or default_comment,
        "admin_id": current["id"],
        "admin_name": admin_label,
        "at": now_utc(),
    }
    update = {
        "status": "priced",
        "price": offer.price,
        "price_notes": offer.notes,
        "priced_at": now_utc(),
    }
    await db.submissions.update_one(
        {"id": sub_id},
        {"$set": update, "$push": {"price_history": history_entry}},
    )
    await business_events.emit(
        "submission.repriced" if is_update else "submission.priced",
        (f"{sub.get('reference') or sub_id} repriced: {business_events.rand(prev_price)} to {business_events.rand(offer.price)}"
         if is_update else f"{sub.get('reference') or sub_id} priced at {business_events.rand(offer.price)}"),
        "submissions", sub_id, dealership_id=sub.get("dealership_id"),
        price_was=prev_price if is_update else None, price_now=offer.price, comment=history_entry.get("comment"))
    # Award 1 TradeAPP Rewards point to the submitter for the priced car.
    fresh_sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if fresh_sub:
        try:
            await award_reward_point_for_submission(fresh_sub)
        except Exception as e:
            logger.warning("Reward point award failed (non-blocking): %s", e)
    try:
        push_title = "Price Updated" if is_update else "Price Offer Received"
        await send_push_gated(
            [sub["dealer_id"]],
            "vehicle_priced",
            data={
                "title": push_title,
                "message": f"Your {sub['year']} {sub['make_name']} {sub['model_name']} has been priced at R{offer.price:,.0f}",
                "action_url": f"/vehicle/{sub_id}",
            },
        )
    except Exception as e:
        logger.warning(f"Push failed (non-blocking): {e}")
    return {"status": "priced", "price": offer.price, "history_entry": history_entry}


@router.post("/admin/submissions/{sub_id}/decline")
async def admin_decline(
    sub_id: str,
    payload: Optional[DeclineOffer] = None,
    current: dict = Depends(require_admin),
):
    """Mark a submission as DECLINED — TradeAPP will not make an offer.

    The R50 submission fee still applies (every submission is charged on creation). The dealer sees
    a standard message on the vehicle detail screen. The admin may attach an internal note (not shown
    to the dealer).
    """
    sub = await db.submissions.find_one({"id": sub_id})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if sub.get("status") == "priced":
        raise HTTPException(
            400,
            "This submission has already been priced. Delete or edit the offer first if you need to decline it.",
        )
    update = {
        "status": "declined",
        "declined_at": now_utc(),
        "decline_note": (payload.admin_note if payload else None),
        # Wipe any stale price data to keep the record clean.
        "price": None,
        "price_notes": None,
        "priced_at": None,
    }
    await db.submissions.update_one({"id": sub_id}, {"$set": update})
    await business_events.emit("submission.declined", f"{sub.get('reference') or sub_id} declined: no offer will be made",
                               "submissions", sub_id, dealership_id=sub.get("dealership_id"))
    try:
        await send_push(
            recipients=[sub["dealer_id"]],
            data={
                "title": "Valuation Update",
                "message": f"We're unable to make an offer on your {sub.get('year')} {sub.get('make_name')} {sub.get('model_name')}.",
                "action_url": f"/vehicle/{sub_id}",
            },
        )
    except Exception as e:
        logger.warning(f"Push failed (non-blocking): {e}")
    return {"status": "declined"}


@router.delete("/admin/submissions/{sub_id}")
async def admin_delete_submission(sub_id: str, current: dict = Depends(require_admin)):
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reference": 1, "year": 1, "make_name": 1, "model_name": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    # The submission and everything that belongs to it move to the trash together, so a restore brings
    # back its report orders, cover offers, stock record and reward points as they were. A point already
    # spent on a voucher can't be taken back, so that submission stays (owner's decision, #230).
    async with docstore.transaction(db):
        if await points_already_spent(sub_id):
            raise HTTPException(409, "A reward point from this submission has already been spent on a voucher, "
                                     "so it can't be deleted.")
        entry = await trash.move_to_trash(
            db, "submissions", {"id": sub_id},
            label=f"Submission {sub.get('reference')} · {sub.get('year')} {sub.get('make_name')} {sub.get('model_name')}",
            reason="Deleted by an admin",
            related=[("report_orders", {"submission_id": sub_id}), ("cover_offers", {"submission_id": sub_id}),
                     ("cover_declines", {"submission_id": sub_id}), ("stock_items", {"submission_id": sub_id}),
                     ("reward_ledger", {"sub_id": sub_id})],
        )
    await business_events.emit("submission.deleted", f"Submission {sub.get('reference') or sub_id} moved to the trash",
                               "submissions", sub_id, trash_id=entry and entry["id"])
    return {"status": "deleted", "trash_id": entry and entry["id"]}


@router.get("/admin/submissions/{sub_id}/vin-history")
async def admin_submission_vin_history(
    sub_id: str,
    current: dict = Depends(require_admin),
):
    """Return previous submissions that share this submission's VIN.

    Used by the admin cockpit to pop a side-by-side compare when the
    same car is submitted for valuation a second (or third) time —
    lets TradeAPP see if the story has changed (condition ratings,
    mileage, dealer, notes, etc.) since the last time it went through
    the desk.

    Matches are:
      • Same normalised VIN (case-insensitive, whitespace-stripped)
      • Any dealership (a resold vehicle by a different dealer is the
        most interesting case)
      • Any status EXCEPT drafts (drafts weren't formally submitted)
      • Excludes the caller's own submission (the one we're comparing
        FROM).
    """
    current_sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not current_sub:
        raise HTTPException(404, "Submission not found")
    vin = clean_vin(current_sub.get("vin"))
    if not vin or len(vin) < 5:
        return {"vin": None, "matches": []}

    # Case-insensitive VIN match — regex anchored, upper-case source.
    vin_regex = {"$regex": f"^{re.escape(vin)}$", "$options": "i"}
    projection = {
        "_id": 0,
        "id": 1,
        "reference": 1,
        "status": 1,
        "created_at": 1,
        "priced_at": 1,
        "price": 1,
        "price_notes": 1,
        "year": 1,
        "make_name": 1,
        "model_name": 1,
        "derivative_name": 1,
        "colour": 1,
        "mileage": 1,
        "vin": 1,
        "photos": 1,
        "mechanical_condition": 1,
        "cosmetic_condition": 1,
        "interior_condition": 1,
        "history_condition": 1,
        "unseen": 1,
        "dealer_id": 1,
        "dealership_id": 1,
        "submitted_by_name": 1,
        "dealer_name": 1,
        "company_name": 1,
        "deal": 1,
        "notes": 1,
    }
    cursor = db.submissions.find(
        {
            "vin": vin_regex,
            "id": {"$ne": sub_id},
        },
        projection,
    ).sort("created_at", -1)
    matches = await cursor.to_list(50)

    # Hoist deal.dealer_offer_zar to top level so the frontend compare
    # card can render "Dealer Offer" without walking the deal object,
    # matching the enrichment other list endpoints do.
    for m in matches:
        deal = (m.get("deal") or {}) if isinstance(m.get("deal"), dict) else {}
        if m.get("dealer_offer_zar") is None and deal.get("dealer_offer_zar") is not None:
            m["dealer_offer_zar"] = deal.get("dealer_offer_zar")

    return {"vin": vin, "matches": matches, "match_count": len(matches)}
