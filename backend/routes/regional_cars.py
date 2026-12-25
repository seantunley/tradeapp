"""A regional manager's view-only look at the cars of one dealership in their scope (#1054, owner 14 December 2026).

Two reads: a dealership's cars for the period the Overview reports on, and one car. Regional managers only: a dealer who
was given regional reporting sees the totals, not the cars. A car passes the strict allowlist a covering dealer's view
uses (core/cover_view), then only the fields named here are kept, so a new field on the record is never sent by
accident. Covers name the dealership and the amount, never the agent or their contact details. My Offer, notes, report
orders and supplier data are not sent. Nothing here writes, except the audit entry for a car that was opened.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import Field

import docstore
import governance
from core import cover_view, photo_store
from core.auth import get_current_user, sign_photo_grant
from core.db import db
from core.regional import cohort_ids, counted
from core.tenancy import dealership_scope, is_regional
from routes.cover import cars_with, photo_later

router = APIRouter()

CARS_PAGE = 50
_reason = cover_view._label(160)
COVERS_MAX = 100
_NAME = ("id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name",
         "mileage", "created_at", "tu_values_trade", "value_estimate")
_VIEW = (*_NAME, "colour", "fuel_type", "transmission", "body_type", "vin", "mm_code", "tu_values_mm_code",
         "condition", "overall_condition", "cosmetic_condition", "interior_condition", "mechanical_condition",
         "history_condition", "windscreen_condition", "paint_evidence", "paint_quality", "accident_damage",
         "accident_damage_types", "service_history", "last_service_date", "last_service_mileage", "service_record",
         "factory_warranty_status",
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


@router.get("/admin/dealer-directory/cars")
async def dealership_cars(response: Response, dealership_id: str = Query(..., min_length=1, max_length=100),
                          days: Literal["30", "60", "90"] = "30", outcome: Literal["all", "deal", "none", "open"] = "all",
                          offset: int = Query(0, ge=0, le=10000), pictures: bool = True,
                          current: dict = Depends(require_regional)):
    """One page of a dealership's cars loaded in the period, newest first (regional managers). `pictures=0` (#1444): rows
    say `thumbnail_pending`, and the app asks for the photos on screen (/admin/dealer-directory/car-photos)."""
    response.headers["Cache-Control"] = "private, no-store"
    if dealership_id not in await dealership_scope(current):
        raise HTTPException(404, "Dealership not found")
    # Which cars are in the period is decided by the performance report's own rules and date expression (core/regional),
    # so the list and the report's count for this dealership can't differ; then only this page's cars are read.
    now = datetime.now(timezone.utc)
    ids = await cohort_ids(db, dealership_id, now - timedelta(days=int(days)), now, outcome, offset, CARS_PAGE + 1)
    found, offers = await docstore.read_together(db, [
        ("submissions", {"id": {"$in": ids[:CARS_PAGE]}}), ("cover_offers", {"submission_id": {"$in": ids[:CARS_PAGE]}}),
    ], projections=[_fields(*_NAME, *(["thumbnail"] if pictures else ["updated_at", "thumbnail_rev"]), "tu_values_fetched_at",
                            *_VALUED_BY, *_OUTCOME),
                    {"_id": 0, "submission_id": 1, "price_zar": 1, "status": 1}])
    found = {s["id"]: s for s in found}
    page = [found[i] for i in ids[:CARS_PAGE] if i in found]
    rows = ids
    covers: dict[str, list[int]] = {}
    for c in offers:
        if c.get("status") not in ("declined", "cancelled"):
            covers.setdefault(c["submission_id"], []).append(c.get("price_zar") or 0)
    cars = []
    for sub, card in zip(page, await cover_view.list_cards(page)):
        standing = covers.get(sub["id"], [])
        cars.append({**{k: card[k] for k in (*_NAME, "thumbnail") if card.get(k) is not None}, "outcome": _outcome(sub),
                     "covers": len(standing), "highest_cover_zar": max(standing, default=None),
                     **({} if pictures else photo_later(sub))})
    return {"cars": cars, "next_offset": offset + CARS_PAGE if len(rows) > CARS_PAGE else None}


@router.get("/admin/dealer-directory/car-photos")
async def dealership_car_photos(response: Response, ids: Annotated[list[Annotated[str, Field(min_length=1, max_length=128)]],
                                                                  Query(min_length=1, max_length=12)],
                                current: dict = Depends(require_regional)):
    """The small photos of the cars on screen, in the caller's scope (regional managers)."""
    response.headers["Cache-Control"] = "private, no-store"
    scope = await dealership_scope(current) or ()
    found = [sub for sub in await cars_with(ids, _fields("id", "dealership_id", "status", "retracted", "deleted_at", "thumbnail"))
             if isinstance(sub.get("dealership_id"), str) and sub["dealership_id"] in scope]
    return {"submissions": [{"id": card["id"], "thumbnail": card["thumbnail"]}
                            for card in await cover_view.list_cards([sub for sub in found if counted(sub)])]}


async def _photos_and_covers(sub_id: str) -> list[list]:
    """The car's photo manifest, its covers, their agents, and the dealerships of both, in one statement."""
    offers, users, name = 1, 2, {"_id": 0, "id": 1, "name": 1}  # their places below
    return await docstore.read_together(db, [
        (photo_store.MEDIA, {"id": sub_id}), ("cover_offers", {"submission_id": sub_id}),
        ("users", {"id": docstore.Via(offers, "agent_user_id")}),
        ("dealerships", {"id": docstore.Via(offers, "agent_dealership_id")}), ("dealerships", {"id": docstore.Via(users, "dealership_id")}),
    ], projections=[{"_id": 0, **dict.fromkeys(photo_store._cover_fields(urls=True), 1)},
                    {"_id": 0, "id": 1, "price_zar": 1, "status": 1, "created_at": 1, "updated_at": 1, "agent_user_id": 1,
                     "agent_dealership_id": 1}, {"_id": 0, "id": 1, "dealership_id": 1}, name, name])


def _covers(rows: list, users: list, dealerships: list, bought: Optional[str]) -> list[dict]:
    rows = docstore._sorted(rows, [("price_zar", -1)])[:COVERS_MAX]
    # The dealership the cover was given for, as recorded with it. Only an offer without one (older ones) falls back to
    # where the agent is now, as the deal log does: a moved agent, or a group manager who acted for a branch, never
    # moves a past offer to another dealership.
    now_at = {u["id"]: u.get("dealership_id") for u in users}
    agents = {c["id"]: c.get("agent_dealership_id") or now_at.get(c.get("agent_user_id")) for c in rows}
    names = {d["id"]: d.get("name") for d in dealerships}
    return [{"dealership": names.get(agents[c["id"]]) or "A dealership", "price_zar": c.get("price_zar"),
             "status": c.get("status") or "active", "placed_at": c.get("updated_at") or c.get("created_at"),
             **({"bought": True} if bought and c["id"] == bought else {})} for c in rows]


@router.get("/admin/dealer-directory/car")
async def dealership_car(response: Response, id: str = Query(..., min_length=1, max_length=100),
                         current: dict = Depends(require_regional)):
    """One car of a dealership in the caller's scope, view only (regional managers). Opening it is recorded."""
    response.headers["Cache-Control"] = "private, no-store"
    sub = await db.submissions.find_one({"id": id}, _fields("dealership_id", "status", "retracted", "deleted_at", *_VIEW, *_VALUED_BY, *_OUTCOME))
    if not sub or not counted(sub) or sub.get("dealership_id") not in await dealership_scope(current):
        raise HTTPException(404, "Valuation not found")  # the same answer, so a car outside the scope is not confirmed
    if isinstance(sub.get(photo_store.RECON), list):
        sub[photo_store.RECON] = photo_store.recon_without_photos(sub[photo_store.RECON])
    seen = cover_view.for_cover_agent(sub)
    # Links to the six photos' display copies only, never the licence disc. A record not moved yet holds its own.
    manifest, offers, users, theirs, homes = await _photos_and_covers(id)
    linked = photo_store._display_links(id, manifest[0] if manifest else None, lambda path: sign_photo_grant(
        path, current.get("_session") or {}, current), ("photos",), True)
    photos = (linked or {}).get("photos")
    if linked is None:
        photos = cover_view.photos((await db.submissions.find_one({"id": id}, {"_id": 0, "photos": 1}) or {}).get("photos"))
    await governance.record("regional_manager.car_viewed", f"Regional manager opened {sub.get('reference') or 'a car'}",
                            entity_type="submissions", entity_id=id, dealership_id=sub["dealership_id"], db=db)
    buyer = (sub.get("deal") or {}).get("buyer") or {}
    return {"car": {**{k: seen[k] for k in _VIEW if k in seen}, "photos": photos or {}, "outcome": _outcome(sub)},
            "covers": _covers(offers, users, [*theirs, *homes], buyer.get("cover_id"))}
