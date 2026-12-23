"""Kredo VIN history (accident and damage records) for a submission."""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from services.kredo_client import get_kredo_client, KredoAPIError
from services.kredo_support import _kredo_502

import docstore
from billing import capture as billing_capture
from core import business_events
from core.auth import get_current_user
from core.car_fields import car_fields
from core.config import logger
from core.db import db
from core.report_carry import refuse_replaced
from core.report_catalog import NOT_SAVED, vendor_result_has_data
from core.tenancy import owns
from core.util import now_utc
from core.vin import VIN_RE, VIN_RULE, clean_vin, typed_vin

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
    vin: str = ""  # only for an admin's lookup with no car: with one, the car's own VIN is used (#1499)
    submission_id: Optional[str] = None
    refresh: bool = False
    seen: Optional[str] = None  # with `refresh`: the `cached_at` of the answer to replace
    cache_only: bool = False


@router.post("/kredo/vin-history")
async def kredo_vin_history(
    payload: KredoVinHistoryRequest,
    current: dict = Depends(get_current_user),
):
    """Fetch (or return cached) Kredo VIN history.

    Access rules:
    * **Dealers only** may trigger a fresh Kredo lookup. Cache hits are
      re-used across the dealer's app and web sessions.
    * **Admins may only view cached data** the dealer has already
      ordered. Admin requests are forced to `cache_only` mode — if the
      dealer hasn't ordered it, the admin sees `result=None` and the
      accident-history panel stays hidden. This keeps reports strictly
      dealer-initiated and prevents admin-side "shadow ordering".

    Modes:
    * `cache_only=True`  → return cached result if present, else `null`.
      Never touches Kredo. Used to auto-populate the screen on mount.
    * `refresh=False` (default) → return cached result if present; otherwise
      call Kredo and cache the fresh response (dealer only).
    * `refresh=True` with `seen` (the stored answer's `cached_at`) → a new call, which rewrites the cache (dealer
      only). When the stored answer is another one, or `seen` isn't given, the stored answer is returned: a request
      repeated after its reply was lost never pays twice (#1499).

    With a submission the VIN asked for is always the car's own, so another car's history never lands on it.
    """
    is_admin = current.get("role") == "admin"
    # Admins are hard-gated to cache-only: a fresh fetch would let admins see
    # reports the dealer never ordered — the user's product rule is "the
    # report must only be visible to the admin if the user has ordered the
    # report".
    if is_admin:
        payload.cache_only = True
        payload.refresh = False
    vin = clean_vin(payload.vin)
    if not vin and not payload.submission_id:
        raise HTTPException(400, "vin is required")

    sub: Optional[dict] = None
    if payload.submission_id:
        sub = await db.submissions.find_one(
            {"id": payload.submission_id}, car_fields("vin", "reports.kredo_vin_history")
        )
        if not sub:
            raise HTTPException(404, "Valuation not found")
        # Dealers may only look up VINs on their own dealership's submissions.
        if not is_admin and not await owns(current, sub):
            raise HTTPException(403, "You cannot access this valuation")
        # A fresh (paid) lookup is the owning dealership's to order; a cover agent from another dealership may
        # only see what the owner already ordered (RTE-19..28).
        if not is_admin and not payload.cache_only and not await owns(current, sub):
            payload.cache_only = True

        vin = clean_vin(sub.get("vin"))
        stored = _stored(sub, payload)
        if stored:
            return stored
        if payload.cache_only:
            return {
                "result": None,
                "cached_at": None,
                "source": "cache",
                "vin": vin,
            }
    elif not is_admin:
        # A dealer must always call this against a specific submission — we
        # need a submission id to enforce dealership access and to attach
        # the report to.
        raise HTTPException(400, "submission_id is required for dealer lookups")

    vin = typed_vin(sub.get("vin") if sub else payload.vin)  # the paid lookup: checked as typed, never upper-cased first (#456)
    if not VIN_RE.match(vin):
        raise HTTPException(400, VIN_RULE)
    if not sub:
        return await _paid_lookup(payload, current, None, vin)
    # One paid lookup per car at a time (#1479): the car's page and the Trust Report's pick list can both ask. The
    # answer is read again inside the claim, so one stored a moment ago is returned, never paid for again.
    from routes.submission_ai import _one_at_a_time

    async def lookup() -> dict:
        await refuse_replaced(payload.submission_id)
        fresh = await db.submissions.find_one({"id": payload.submission_id}, car_fields("vin", "reports.kredo_vin_history")) or {}
        if typed_vin(fresh.get("vin")) != vin:
            raise HTTPException(409, "This car's details changed just now. Try again.")
        return _stored(fresh, payload) or await _paid_lookup(payload, current, sub, vin)
    return await _one_at_a_time(payload.submission_id, "kredo_vin_history", current, lookup)


def _stored(sub: dict, payload: KredoVinHistoryRequest) -> Optional[dict]:
    """The car's stored answer, or None when a paid lookup is due: none is stored, or this very one is to be replaced."""
    kept = (sub.get("reports") or {}).get("kredo_vin_history")
    if not kept or (payload.refresh and payload.seen and payload.seen == kept.get("fetched_at")):
        return None
    return {"result": kept.get("result"), "cached_at": kept.get("fetched_at"), "source": "cache", "vin": clean_vin(sub.get("vin"))}


def _order_row(sub_id: str, current: dict, vin: str, at: str) -> dict:
    return {"submission_id": sub_id, "dealer_id": current["id"], "dealership_id": current.get("dealership_id"), "vin": vin,
            "type": "kredo_vin_history", "name": "Accident / Claim History", "ordered_at": at, "ordered_by": current["id"]}


async def _keep(sub_id: str, current: dict, answer: dict) -> None:
    """Keep a paid answer that couldn't be saved on the car's order for this report (#1499), under the car's claim. It
    holds what the finished report would, never the supplier's own answer. A first order gets its row now, not shown
    (report_catalog.shown_orders); a refresh leaves the report the car has as it is. An edited car takes it along with
    its orders (core/report_carry)."""
    async with docstore.transaction(db):
        car = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "reports.kredo_vin_history.fetched_at": 1})
        stored = ((car or {}).get("reports") or {}).get("kredo_vin_history") or {}
        if not car or stored.get("fetched_at") == answer["fetched_at"]:
            return  # the car was deleted, or it was saved after all and only the reply was lost
        row = await db.report_orders.update_one({"submission_id": sub_id, "type": "kredo_vin_history"}, {"$set": {"answer": answer}})
        if not row.matched_count:
            await db.report_orders.insert_one({"id": str(uuid.uuid4()), "status": "interrupted", "answer": answer,
                                               **_order_row(sub_id, current, answer["vin"], answer["fetched_at"])})


async def _paid_lookup(payload: KredoVinHistoryRequest, current: dict, sub: Optional[dict], vin: str) -> dict:
    # Every table the stored answer, its charge and its event touch, opened before the supplier is paid (#326 review 3).
    await business_events.prepare("submissions", "report_orders", *billing_capture.tables())
    order = await db.report_orders.find_one({"submission_id": payload.submission_id, "type": "kredo_vin_history"},
                                            {"_id": 0, "answer": 1}) if sub else None
    answer = (order or {}).get("answer")
    if not answer or answer.get("vin") != vin:  # else paid for already: only its save failed (_keep)
        try:
            raw = await get_kredo_client().vin_history(vin)
        except KredoAPIError as e:
            raise _kredo_502(e, "vin_history", payload.submission_id) from e
        answer = {"vin": vin, "result_data": _normalise_vin_history(raw), "fetched_at": now_utc()}
    try:
        return await _deliver(payload, current, sub, answer)
    except Exception:
        if not sub:
            raise
        logger.exception("the accident history for %s was answered but could not be saved; its answer is kept", payload.submission_id)
        from routes.vehicle_reports import keep_answer
        await keep_answer(payload.submission_id, lambda: _keep(payload.submission_id, current, answer))
        raise HTTPException(503, NOT_SAVED) from None


async def _deliver(payload: KredoVinHistoryRequest, current: dict, sub: Optional[dict], answer: dict) -> dict:
    vin, normalised, now = answer["vin"], answer["result_data"], answer["fetched_at"]  # when the supplier answered
    # The stored report, its charge and the named event commit together (#326). An admin lookup with no car stores
    # nothing, and its event still commits on its own before the answer is returned.
    async with business_events.change("submissions", "report_orders", *billing_capture.tables()):
        if payload.submission_id:
            async with billing_capture.atomic():  # the stored report and its charge commit together (billing, #863)
                await db.submissions.update_one(
                    {"id": payload.submission_id},
                    {"$set": {"reports.kredo_vin_history": {
                        "result": normalised,
                        "fetched_at": now,
                        "fetched_by_id": current["id"],
                        "fetched_by_role": current.get("role"),
                    }}},
                )
                # One report row per (submission, kredo_vin_history), refreshed on a later fetch. Its `result_data`
                # lets the valuation PDF render the accident-and-claim details on their own page.
                existing = await db.report_orders.find_one(
                    {"submission_id": payload.submission_id, "type": "kredo_vin_history"}, {"_id": 0, "id": 1, "status": 1}
                )
                order_id = existing["id"] if existing else str(uuid.uuid4())
                first = not existing or existing.get("status") == "interrupted"  # never delivered before (_keep)
                delivered = {"result_data": normalised, "delivered_at": now}
                if first:
                    delivered.update(_order_row(payload.submission_id, current, vin, now), status="delivered",
                                     note="Accident and claim history, looked up from the VIN.")
                if not existing:
                    await db.report_orders.insert_one({"id": order_id, **delivered})
                else:
                    # A refresh keeps the delivered `result_data` up to date, so the PDF always renders the latest fetch.
                    await db.report_orders.update_one({"id": order_id}, {"$set": delivered, "$unset": {"answer": ""}})
                # A paid lookup (the first, or a refresh: each is a new call to the supplier) that found something. A clean or
                # empty answer isn't charged, as in the VIN reports (core.report_catalog.vendor_result_has_data).
                if vendor_result_has_data(normalised):
                    await billing_capture.report("kredo_vin_history", order_id if first else f"{order_id}:{now}",
                                                 sub.get("dealership_id") or current.get("dealership_id"), current)

        await business_events.emit_paid("report.ordered", "VIN history looked up (paid)", "submissions", getattr(payload, "submission_id", None),
                                        dealership_id=current.get("dealership_id"), kind="kredo_vin_history")
    return {
        "result": normalised,
        "cached_at": now,
        "source": "kredo",
        "vin": vin,
    }
