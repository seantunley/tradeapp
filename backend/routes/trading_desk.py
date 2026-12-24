"""Read-only dealer worklists. Destinations continue to own all cover and outcome actions."""
from __future__ import annotations

import asyncio
import os
from collections import defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Query

from core.auth import get_current_user, is_cover_agent
from core.config import trading_desk_enabled
from core.desk_cover_activity import cover_activity, valid_cover_price
from core.cover_view import list_cards
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.deals import deal_open, listed_now
from core.list_thumbnails import reuse_thumbnails
from core.tenancy import dealership_scope
from core.util import parse_iso
from routes.cover import GIVEN_CAP, _given_rows, add_pictures, cover_queue
from routes.submissions import MY_CAP, _BUCKET_FIELDS, my_submissions_scope

router = APIRouter(prefix="/trading-desk")

IDENTITY = ("id", "reference", "make_name", "model_name", "derivative_name", "year", "year_registered", "year_of_production", "mileage", "thumbnail")
GIVING = IDENTITY + ("dealership_province", "open_until", "created_at", "submitted_at", "can_place_cover", "tu_values_trade", "tu_values_retail", "value_estimate", "has_trust_report")
OFFER_FIELDS = {"_id": 0, **dict.fromkeys(("id", "submission_id", "price_zar", "status", "created_at", "updated_at", "history",
    "agent_user_id", "agent_dealership_id", "original_price_zar", "last_price_change", "declined_at"), 1)}
EARLIEST = datetime.min.replace(tzinfo=timezone.utc)


async def desk_allowed(current: dict) -> bool:
    if current.get("role") != "dealer" or not trading_desk_enabled():
        return False
    pilot = {part.strip() for part in os.environ.get("TRADING_DESK_DEALERSHIPS", "").split(",") if part.strip()}
    if not pilot:
        return True
    if current.get("view_all"):
        scope = await dealership_scope(current)
        return bool(scope) and scope <= pilot
    return await _get_user_dealership_id(current) in pilot


async def desk_access(current: dict) -> dict:
    enabled = await desk_allowed(current)
    return {"receiving": enabled, "giving": enabled and is_cover_agent(current)}


@router.get("/access")
async def trading_desk_access(current: dict = Depends(get_current_user)):
    return await desk_access(current)


async def require_trading_desk(current: dict = Depends(get_current_user)):
    if not await desk_allowed(current):
        raise HTTPException(404, "Trading desk is unavailable for this dealership.")
    return current


def _latest(events: list[dict]):
    return max(events, key=lambda event: (parse_iso(event["at"]) or EARLIEST, event["cover_id"]), default=None)


def _summarize(covers: list[dict]):
    placements, revisions = [], []
    complete = True
    top = None
    top_rank = None
    open_count = 0
    for cover in covers:
        if not cover.get("id"):
            complete = False
            continue
        placed, changed, known = cover_activity(cover)
        complete = complete and known
        if placed:
            placements.append({**placed, "cover_id": cover["id"]})
        if changed:
            revisions.append({**changed, "cover_id": cover["id"]})
        if (cover.get("status") or "active") == "active":
            open_count += 1
            if valid_cover_price(cover.get("price_zar")):
                rank = (-cover["price_zar"], parse_iso(cover.get("created_at")) or EARLIEST, cover["id"])
                if top_rank is None or rank < top_rank:
                    top = cover
                    top_rank = rank
    placement, revision = _latest(placements), _latest(revisions)
    latest = _latest([e for e in (placement, revision) if e])
    return {"open_cover_count": open_count, "top": {"cover_id": top["id"], "amount": top["price_zar"]} if top else None,
            "latest_placement": placement, "latest_revision": revision, "latest": latest, "activity_complete": complete}


async def _attach_names(summaries, cover_by_id):
    facts = [summary[key] for summary in summaries for key in ("top", "latest", "latest_placement", "latest_revision") if summary[key]]
    if not facts:
        return
    offers = [cover_by_id[fact["cover_id"]] for fact in facts]
    agent_ids = {offer.get("agent_user_id") for offer in offers} - {None, ""}
    users = {u["id"]: u for u in await db.users.find({"id": {"$in": list(agent_ids)}},
        {"_id": 0, "id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1, "dealership_id": 1}).to_list(None)} if agent_ids else {}
    dealer_ids = {o.get("agent_dealership_id") or users.get(o.get("agent_user_id"), {}).get("dealership_id") for o in offers} - {None, ""}
    dealers = {d["id"]: d.get("name") for d in await db.dealerships.find({"id": {"$in": list(dealer_ids)}},
        {"_id": 0, "id": 1, "name": 1}).to_list(None)} if dealer_ids else {}
    for fact, offer in zip(facts, offers):
        agent = users.get(offer.get("agent_user_id"), {})
        info = agent.get("dealer_info") or {}
        fact["dealer"] = dealers.get(offer.get("agent_dealership_id") or agent.get("dealership_id"))
        fact["agent"] = " ".join(info.get(key) or "" for key in ("first_name", "last_name")).strip() or None


@router.get("/receiving")
async def receiving(
    limit: int = Query(40, ge=1, le=200),
    before: str | None = Query(None, max_length=45),
    before_id: str | None = Query(None, max_length=128),
    current: dict = Depends(require_trading_desk),
    accept: str | None = Header(None),
):
    cursor_time = parse_iso(before)
    if (before or before_id) and not (cursor_time and before_id):
        raise HTTPException(422, "Invalid receiving cursor.")
    scope = await my_submissions_scope(current)
    query = {"$and": [scope, listed_now(), {"retracted": {"$ne": True}, "deal.done": None,
        "status": {"$in": ["pending", "priced", None]}, "resubmit_in_progress": {"$in": [None, ""]}}]}
    candidates = await db.submissions.find(query, {**_BUCKET_FIELDS, "deal.done": 1, "resubmit_in_progress": 1}).sort(
        [("created_at", -1), ("id", -1)]).limit(MY_CAP + 1).to_list(MY_CAP + 1)
    cars = [car for car in candidates[:MY_CAP] if deal_open(car)]
    if not cars:
        return {"submissions": [], "next": None, "truncated": len(candidates) > MY_CAP}
    covers = await db.cover_offers.find({"submission_id": {"$in": [car["id"] for car in cars]}}, OFFER_FIELDS).to_list(None)
    by_car = defaultdict(list)
    for cover in covers:
        by_car[cover["submission_id"]].append(cover)
    cover_by_id = {cover["id"]: cover for cover in covers if cover.get("id")}
    ranked = []
    for car in cars:
        summary = _summarize(by_car[car["id"]])
        listed = parse_iso(car.get("created_at") or car.get("submitted_at"))
        activity_at = parse_iso(summary["latest"]["at"]) if summary["latest"] else listed
        key = (activity_at or EARLIEST, car["id"])
        if not before_id or key < (cursor_time, before_id):
            ranked.append((key, listed, summary))
    ranked.sort(key=lambda row: row[0], reverse=True)
    chosen = ranked[:limit]
    ids = [key[1] for key, _, _ in chosen]
    photos_and_facts = {car["id"]: car for car in await db.submissions.find({"$and": [query, {"id": {"$in": ids}}]},
        {"_id": 0, **dict.fromkeys(IDENTITY, 1)}).to_list(len(ids))} if ids else {}
    await _attach_names([summary for key, _, summary in chosen if key[1] in photos_and_facts], cover_by_id)
    # Keep image decoding off the event loop, with the same allowlist and bounded workers as the cover feed.
    cleaned = await list_cards(list(photos_and_facts.values()))
    for card, view in zip(photos_and_facts.values(), cleaned, strict=True):
        card["thumbnail"] = view.get("thumbnail")
    rows = []
    for (_, car_id), listed, summary in chosen:
        if car_id in photos_and_facts:
            card = photos_and_facts[car_id]
            rows.append({**card, "listed_at": listed.isoformat() if listed else None, **summary})
    next_cursor = None
    if len(ranked) > limit:
        cutoff, last_id = chosen[-1][0]
        next_cursor = {"before": cutoff.isoformat(), "before_id": last_id}
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows, "next": next_cursor, "truncated": len(candidates) > MY_CAP}


async def _desk_offers_scope(current: dict) -> dict:
    query = {"agent_user_id": current["id"]}
    acting = await _get_user_dealership_id(current)
    home = current.get("home_dealership_id") or acting
    if current.get("view_all"):
        branches = list(await dealership_scope(current) or ())
        query["agent_dealership_id"] = {"$in": branches + ([None] if home in branches else [])}
    else:
        query["agent_dealership_id"] = {"$in": [acting, None]} if acting == home else acting
    return query


def _own_offer(cover: dict | None):
    if not cover:
        return None
    placed, changed, complete = cover_activity(cover)
    return {**{key: cover.get(key) for key in ("id", "price_zar", "status", "created_at", "updated_at", "declined_at")},
            "placement": placed, "latest_revision": changed, "activity_complete": complete}


def _giving_card(car):
    fields = {field: car.get(field) for field in GIVING}
    if not fields["open_until"]:
        fields["can_place_cover"] = None  # timing alone can't close a standing cover's listing
    return {**fields, "my_cover": _own_offer(car.get("my_cover"))}


@router.get("/deadlines")
async def deadlines(
    all: bool = False,
    page: int = Query(0, ge=0, le=200),
    limit: int = Query(200, ge=1, le=200),
    current: dict = Depends(require_trading_desk),
    accept: str | None = Header(None),
):
    if not is_cover_agent(current):
        raise HTTPException(403, "Giving cover is available to cover agents only.")
    scope = await _desk_offers_scope(current)
    if not all:
        scope["status"] = {"$in": ["active", None]}
    take = limit if all else GIVEN_CAP
    cursor = db.cover_offers.find(scope, OFFER_FIELDS).sort([("created_at", -1), ("id", -1)])
    offers = await cursor.skip(page * limit if all else 0).limit(take + 1).to_list(take + 1)
    cars = await _given_rows(offers[:take], standing_only=not all, exclude_dealerships=await dealership_scope(current) or frozenset())
    rows = [_giving_card(car) for car in cars]
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows, "has_more": all and len(offers) > take,
            "truncated": not all and len(offers) > take}


@router.get("/giving")
async def giving(
    limit: int = Query(40, ge=1, le=200),
    offset: int = Query(0, ge=0, le=5000),
    current: dict = Depends(require_trading_desk),
    accept: str | None = Header(None),
):
    if not is_cover_agent(current):
        raise HTTPException(403, "Giving cover is available to cover agents only.")
    agent_scope = await _desk_offers_scope(current)
    waiting, standing = await asyncio.gather(cover_queue(current, desk=True), db.cover_offers.find(
        {**agent_scope, "status": {"$in": ["active", None]}}, OFFER_FIELDS).sort(
            [("created_at", -1), ("id", -1)]).limit(GIVEN_CAP + 1).to_list(GIVEN_CAP + 1))
    given = await _given_rows(standing[:GIVEN_CAP], standing_only=True, exclude_dealerships=await dealership_scope(current) or frozenset())
    pending_ids = [car["id"] for car in waiting["submissions"] if car.get("my_cover")]
    if pending_ids:
        scoped_declines = await db.cover_offers.find({**agent_scope, "submission_id": {"$in": pending_ids}, "status": "declined"},
            OFFER_FIELDS).to_list(None)
        declined_by_car = {offer["submission_id"]: offer for offer in scoped_declines}
    else:
        declined_by_car = {}
    ready = [car if not car.get("my_cover") else {**car, "my_cover": declined_by_car[car["id"]]}
             for car in waiting["submissions"] if not car.get("my_cover") or car["id"] in declined_by_car]
    rows = {car["id"]: car for car in ready}
    rows.update((car["id"], car) for car in given)
    standing_ids = {car["id"] for car in given}

    def order(car):
        end = parse_iso(car.get("open_until"))
        group = (0 if car.get("can_place_cover") else 2) if end else 1
        return group, end or EARLIEST, car["id"]

    selected = sorted(rows.values(), key=order)[offset:offset + limit + 1]
    chosen = selected[:limit]
    await add_pictures([car for car in chosen if car["id"] not in standing_ids])  # the given rows carry theirs
    page = [_giving_card(car) for car in chosen]
    reuse_thumbnails(page, "thumbnail", accept, current["id"])
    return {"submissions": page,
            "next": {"offset": offset + limit} if len(selected) > limit else None,
            "truncated": waiting["truncated"] or len(standing) > GIVEN_CAP}
