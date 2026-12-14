"""A regional manager's view-only look at the cars of one dealership in their scope (#1054, owner 14 December 2026).

Two reads: a dealership's cars for the period the Overview reports on, and one car. Regional managers only: a dealer who
was given regional reporting sees the totals, not the cars. A car passes the strict allowlist a covering dealer's view
uses (core/cover_view), then only the fields named here are kept, so a new field on the record is never sent by
accident. Covers name the dealership and the amount, never the agent or their contact details. My Offer, notes, report
orders and supplier data are not sent. Nothing here writes, except the audit entry for a car that was opened.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response

import governance
from core import cover_view, photo_store
from core.auth import get_current_user, sign_photo_grant
from core.db import db
from core.tenancy import dealership_scope, is_regional

router = APIRouter()

CARS_PAGE = 50
_reason = cover_view._label(160)
COVERS_MAX = 100
# The same cars the performance report counts (core/regional): no drafts, replaced versions or deleted records.
_COUNTED = {"status": {"$ne": "draft"}, "retracted": {"$ne": True}, "deleted_at": None}
_NAME = ("id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name",
         "mileage", "created_at", "tu_values_trade", "value_estimate")
_VIEW = (*_NAME, "colour", "fuel_type", "transmission", "body_type", "vin", "mm_code", "tu_values_mm_code",
         "condition", "overall_condition", "cosmetic_condition", "interior_condition", "mechanical_condition",
         "history_condition", "windscreen_condition", "paint_evidence", "paint_quality", "accident_damage",
         "accident_damage_types", "service_history", "last_service_date", "last_service_mileage", "factory_warranty_status",
         "maintenance_plan_status", "service_plan_status", "extras_fitted", "extras_other", "marked_panels",
         "reconditioning_items", "reconditioning_total_zar", "tu_values_retail", "tu_values_fetched_at", "submitted_by_name")
# What the estimated value is worked out from when TransUnion has no price (core/value_estimate); never sent.
_VALUED_BY = ("tu_values_last_attempt_at", "tu_values_attempt.at", "tu_values_attempt.trade", "tu_values_attempt.retail",
              "tu_values_attempt.list_price", "market_values.status", "market_values.inputs", "market_values.mm_code",
              "market_values.resolved_year", "market_values.input_mileage", "market_values.trade_price_zar",
              "market_values.retail_price_zar", "market_values.fetched_at")
_OUTCOME = ("deal.done", "deal.auto_expired", "deal.sale_price_zar", "deal.no_deal_reason", "deal.buyer")


def _fields(*names: str) -> dict:
    return {"_id": 0, **dict.fromkeys((n for n in names if n != "value_estimate"), 1)}


async def require_regional(current: dict = Depends(get_current_user)) -> dict:
    if not is_regional(current):
        raise HTTPException(403, "Regional account required")
    return current


def _outcome(sub: dict) -> Optional[dict]:
    """The recorded outcome, counted as the performance report counts it: an automatic close is not an answer."""
    deal = sub.get("deal") or {}
    if deal.get("done") is True:
        buyer = (deal.get("buyer") or {}).get("kind")
        price = deal.get("sale_price_zar")
        return {"kind": "deal", "buyer": buyer if buyer in ("cover", "outside", "stock") else None,
                "sale_price_zar": price if isinstance(price, (int, float)) and not isinstance(price, bool) else None}
    if deal.get("done") is False and deal.get("auto_expired") is not True:
        return {"kind": "none", "reason": _reason(deal.get("no_deal_reason"))}
    return None


_BY_OUTCOME = {
    "all": {},
    "deal": {"deal.done": True},
    "none": {"deal.done": False, "deal.auto_expired": {"$ne": True}},
    "open": {"$or": [{"deal.done": {"$nin": [True, False]}}, {"deal.done": False, "deal.auto_expired": True}]},
}


@router.get("/admin/dealer-directory/cars")
async def dealership_cars(response: Response, dealership_id: str = Query(..., min_length=1, max_length=100),
                          days: Literal["30", "60", "90"] = "30", outcome: Literal["all", "deal", "none", "open"] = "all",
                          offset: int = Query(0, ge=0, le=10000), current: dict = Depends(require_regional)):
    """One page of a dealership's cars loaded in the period, newest first (regional managers)."""
    response.headers["Cache-Control"] = "private, no-store"
    if dealership_id not in await dealership_scope(current):
        raise HTTPException(404, "Dealership not found")
    # Loading times are stored in UTC with the same offset, so they compare as text and the date index serves the read.
    since = (datetime.now(timezone.utc) - timedelta(days=int(days))).isoformat()
    rows = await db.submissions.find(
        {"$and": [{"dealership_id": dealership_id, "created_at": {"$gte": since}, **_COUNTED}, _BY_OUTCOME[outcome]]},
        _fields(*_NAME, "thumbnail", "tu_values_fetched_at", *_VALUED_BY, *_OUTCOME),
    ).sort([("created_at", -1), ("id", -1)]).skip(offset).limit(CARS_PAGE + 1).to_list(CARS_PAGE + 1)
    page = rows[:CARS_PAGE]
    covers: dict[str, list[int]] = {}
    async for c in db.cover_offers.find({"submission_id": {"$in": [s["id"] for s in page]}},
                                        {"_id": 0, "submission_id": 1, "price_zar": 1, "status": 1}):
        if c.get("status") not in ("declined", "cancelled"):
            covers.setdefault(c["submission_id"], []).append(c.get("price_zar") or 0)
    cars = []
    for sub, card in zip(page, await cover_view.list_cards(page)):
        standing = covers.get(sub["id"], [])
        cars.append({**{k: card[k] for k in (*_NAME, "thumbnail") if card.get(k) is not None}, "outcome": _outcome(sub),
                     "covers": len(standing), "highest_cover_zar": max(standing, default=None)})
    return {"cars": cars, "next_offset": offset + CARS_PAGE if len(rows) > CARS_PAGE else None}


async def _covers(sub_id: str, bought: Optional[str]) -> list[dict]:
    rows = await db.cover_offers.find(
        {"submission_id": sub_id}, {"_id": 0, "id": 1, "price_zar": 1, "status": 1, "created_at": 1, "updated_at": 1, "agent_user_id": 1},
    ).sort("price_zar", -1).limit(COVERS_MAX).to_list(COVERS_MAX)
    agents = {u["id"]: u.get("dealership_id") async for u in db.users.find(
        {"id": {"$in": [c.get("agent_user_id") for c in rows]}}, {"_id": 0, "id": 1, "dealership_id": 1})}
    names = {d["id"]: d.get("name") async for d in db.dealerships.find(
        {"id": {"$in": [d for d in set(agents.values()) if d]}}, {"_id": 0, "id": 1, "name": 1})}
    return [{"dealership": names.get(agents.get(c.get("agent_user_id"))) or "A dealership", "price_zar": c.get("price_zar"),
             "status": c.get("status") or "active", "placed_at": c.get("updated_at") or c.get("created_at"),
             **({"bought": True} if bought and c["id"] == bought else {})} for c in rows]


@router.get("/admin/dealer-directory/car")
async def dealership_car(response: Response, id: str = Query(..., min_length=1, max_length=100),
                         current: dict = Depends(require_regional)):
    """One car of a dealership in the caller's scope, view only (regional managers). Opening it is recorded."""
    response.headers["Cache-Control"] = "private, no-store"
    sub = await db.submissions.find_one({"id": id, **_COUNTED}, _fields("dealership_id", *_VIEW, *_VALUED_BY, *_OUTCOME))
    if not sub or sub.get("dealership_id") not in await dealership_scope(current):
        raise HTTPException(404, "Valuation not found")  # the same answer, so a car outside the scope is not confirmed
    if isinstance(sub.get(photo_store.RECON), list):
        sub[photo_store.RECON] = photo_store.recon_without_photos(sub[photo_store.RECON])
    seen = cover_view.for_cover_agent(sub)
    # Links to the six photos' display copies only, never the licence disc. A record not moved yet holds its own.
    linked = await photo_store.links(id, lambda path: sign_photo_grant(path, current.get("_session") or {}, current),
                                     ("photos",), agent=True)
    photos = (linked or {}).get("photos")
    if linked is None:
        photos = cover_view.photos((await db.submissions.find_one({"id": id}, {"_id": 0, "photos": 1}) or {}).get("photos"))
    await governance.record("regional_manager.car_viewed", f"Regional manager opened {sub.get('reference') or 'a car'}",
                            entity_type="submissions", entity_id=id, dealership_id=sub["dealership_id"], db=db)
    buyer = (sub.get("deal") or {}).get("buyer") or {}
    return {"car": {**{k: seen[k] for k in _VIEW if k in seen}, "photos": photos or {}, "outcome": _outcome(sub)},
            "covers": await _covers(id, buyer.get("cover_id"))}
