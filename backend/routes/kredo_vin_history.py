"""Kredo VIN history (accident and damage records) for a submission, charged to the dealer."""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from services.kredo_client import get_kredo_client, KredoAPIError
from services.kredo_support import _kredo_502

from core.auth import get_current_user
from core.config import logger
from core.db import db
from core.dealerships import _can_access_submission
from core.util import now_utc
from core.vin import clean_vin

router = APIRouter()


# Damage location keys we surface to the UI, in display order. The Kredo
# response uses "Y" / null so we normalise to booleans.
_DAMAGE_KEYS = [
    "front",
    "front-left",
    "front-right",
    "rear",
    "rear-left",
    "rear-right",
    "side-left",
    "side-right",
    "roof",
    "underbody",
    "interior",
    "mechanical",
]


def _normalise_vin_history(raw: dict) -> dict:
    """Flatten Kredo's nested `claim-history` payload into a shape the app
    can render directly."""
    ch = (raw or {}).get("claim-history") or {}
    result = ch.get("result") or {}
    claims_raw = result.get("claim") or []
    if isinstance(claims_raw, dict):
        # Kredo sometimes returns a single object instead of a list.
        claims_raw = [claims_raw]
    claims: list[dict] = []
    for c in claims_raw:
        dmg = ((c.get("damage") or {}).get("general") or {})
        glass = ((c.get("damage") or {}).get("glass") or {})
        veh = c.get("vehicle") or {}
        claims.append({
            "id": c.get("@id"),
            "accident_date": (c.get("claim") or {}).get("accident-date"),
            "creation_date": c.get("creation"),
            "country": c.get("country"),
            "manufacturer": veh.get("car-manufacturer"),
            "model": veh.get("car-model"),
            "mileage_at_claim": veh.get("mileage"),
            "first_registration": veh.get("first-registration"),
            "damage_locations": [k for k in _DAMAGE_KEYS if dmg.get(k) == "Y"],
            "glass_damage": bool(glass.get("front") == "Y"),
        })
    return {
        "claim_count": len(claims),
        "claims": claims,
        "vin": ((ch.get("request") or {}).get("vin")),
    }


class KredoVinHistoryRequest(BaseModel):
    vin: str
    submission_id: Optional[str] = None
    refresh: bool = False
    cache_only: bool = False
    # Dealers must explicitly accept the per-fetch charge before we hit
    # Kredo. Ignored for admins (their fetches are free).
    accepted_charge: bool = False


# Per-fetch cost the dealer sees on their next invoice for the accident /
# claim history VIN lookup. Admins pay nothing.
KREDO_VIN_HISTORY_DEALER_COST_ZAR = 100.0


@router.post("/kredo/vin-history")
async def kredo_vin_history(
    payload: KredoVinHistoryRequest,
    current: dict = Depends(get_current_user),
):
    """Fetch (or return cached) Kredo VIN history.

    Access rules:
    * **Dealers only** may trigger a fresh Kredo lookup — each new fetch
      is billed R100 to the dealership. Cache hits are free and re-used
      across the dealer's app and web sessions.
    * **Admins may only view cached data** the dealer has already
      ordered. Admin requests are forced to `cache_only` mode — if the
      dealer hasn't ordered it, the admin sees `result=None` and the
      accident-history panel stays hidden. This keeps reports strictly
      dealer-initiated and prevents admin-side "shadow ordering".

    Modes:
    * `cache_only=True`  → return cached result if present, else `null`.
      Never touches Kredo. Used to auto-populate the screen on mount.
    * `refresh=False` (default) → return cached result if present; otherwise
      call Kredo and cache + bill the fresh response (dealer only).
    * `refresh=True` → always call Kredo. Rewrites the cache. Billed (dealer only).
    """
    is_admin = current.get("role") == "admin"
    # Admins are hard-gated to cache-only. A fresh fetch would either
    # trigger billing (unfair) or bypass billing (revenue leak) and would
    # let admins see reports the dealer never ordered — the user's product
    # rule is "the report must only be visible to the admin if the user
    # has ordered the report".
    if is_admin:
        payload.cache_only = True
        payload.refresh = False
    vin = clean_vin(payload.vin)
    if not vin:
        raise HTTPException(400, "vin is required")

    sub: Optional[dict] = None
    if payload.submission_id:
        sub = await db.submissions.find_one(
            {"id": payload.submission_id}, {"_id": 0}
        )
        if not sub:
            raise HTTPException(404, "Submission not found")
        # Dealers may only look up VINs on their own dealership's submissions.
        if not is_admin and not await _can_access_submission(sub, current):
            raise HTTPException(403, "You cannot access this submission")
        # A fresh (paid) lookup is the owning dealership's to order; a cover agent from another dealership may
        # only see what the owner already ordered (RTE-19..28).
        if not is_admin and not payload.cache_only and sub.get("dealership_id") != current.get("dealership_id"):
            payload.cache_only = True

        cached = ((sub.get("reports") or {}).get("kredo_vin_history") or None)
        if cached and not payload.refresh:
            return {
                "result": cached.get("result"),
                "cached_at": cached.get("fetched_at"),
                "source": "cache",
                "vin": vin,
                "cost_zar": 0.0,
            }
        if payload.cache_only:
            return {
                "result": None,
                "cached_at": None,
                "source": "cache",
                "vin": vin,
                "cost_zar": 0.0,
            }
    elif not is_admin:
        # A dealer must always call this against a specific submission — we
        # need a submission id to enforce dealership access and to attach
        # the R100 bill to.
        raise HTTPException(400, "submission_id is required for dealer lookups")

    # Fresh call to Kredo below — dealers must have accepted the charge.
    if not is_admin and not payload.accepted_charge:
        raise HTTPException(
            400,
            f"Please accept the R{int(KREDO_VIN_HISTORY_DEALER_COST_ZAR)} charge before requesting the accident / claim history.",
        )

    try:
        raw = await get_kredo_client().vin_history(vin)
    except KredoAPIError as e:
        raise _kredo_502(e) from e
    normalised = _normalise_vin_history(raw)
    now = now_utc()

    billed_amount = 0.0
    if payload.submission_id:
        await db.submissions.update_one(
            {"id": payload.submission_id},
            {"$set": {"reports.kredo_vin_history": {
                "result": normalised,
                "fetched_at": now,
                "fetched_by_id": current["id"],
                "fetched_by_role": current.get("role"),
            }}},
        )
        # Dealer billing — one charge per (submission, kredo_vin_history)
        # even if they hit refresh again later. We ALWAYS update the
        # `result_data` field so the valuation PDF can render the full
        # accident-and-claim details on its own page (the PDF renderer
        # skips report_orders rows whose `result_data` is None).
        dealership_id = current.get("dealership_id")
        existing_bill = await db.report_orders.find_one(
            {"submission_id": payload.submission_id, "type": "kredo_vin_history"}
        )
        if not existing_bill:
            if not is_admin and dealership_id:
                # A real charge (RTE-19..28): `dealer_id` holds the user and `dealership_id` the dealership (it
                # used to put the dealership in `dealer_id`), and the amount reaches the wallet and invoices.
                await db.report_orders.insert_one({
                    "id": str(uuid.uuid4()),
                    "submission_id": payload.submission_id,
                    "dealer_id": current["id"],
                    "dealership_id": dealership_id,
                    "vin": vin,
                    "type": "kredo_vin_history",
                    "name": "Accident / Claim History",
                    "cost_zar": KREDO_VIN_HISTORY_DEALER_COST_ZAR,
                    "billing_charge_cents": int(round(float(KREDO_VIN_HISTORY_DEALER_COST_ZAR) * 100)),
                    "vat_inclusive": False,
                    "status": "delivered",
                    "ordered_at": now,
                    "ordered_by": current["id"],
                    "delivered_at": now,
                    "note": "Kredo VIN accident / claim history live lookup.",
                    "result_data": normalised,
                })
                billed_amount = KREDO_VIN_HISTORY_DEALER_COST_ZAR
                logger.info(
                    "kredo_vin_history: billed R%s to dealership %s for sub %s",
                    int(billed_amount), dealership_id, payload.submission_id,
                )
                from routes.billing import _recompute_wallet
                await _recompute_wallet(dealership_id)
        else:
            # Refresh / cache hit — keep the delivered `result_data`
            # up-to-date so the PDF always renders the latest fetch.
            await db.report_orders.update_one(
                {"id": existing_bill["id"]},
                {"$set": {
                    "result_data": normalised,
                    "delivered_at": now,
                }},
            )

    return {
        "result": normalised,
        "cached_at": now,
        "source": "kredo",
        "vin": vin,
        "cost_zar": billed_amount,
    }
