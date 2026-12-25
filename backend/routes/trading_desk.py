"""Read-only dealer worklists. Destinations continue to own all cover and outcome actions."""
from __future__ import annotations

import os
from collections import Counter, defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Query

from core.auth import get_current_user, is_cover_agent
from core.config import trading_desk_enabled
from core.desk_cover_activity import cover_activity, valid_cover_price
from core.cover_view import list_cards
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.cover_browse import Browse
from core.deals import deal_open, feed_until, listed_now, open_for_cover
from core.list_thumbnails import reuse_thumbnails
from core.read_pair import read_pair
from core.tenancy import dealership_scope
from core.util import parse_iso
from core.value_estimate import estimate, latest_no_price
from core.vehicle_page import DeadlinePage, receiving_times
from docstore import Via, read_together
from routes.cover import (GIVEN_CAP, _LATER_FIELDS, _MEMBERSHIP_FIELDS, _WINDOW_FIELDS, _given_rows, add_pictures,
                          cards_of, deadline_page, photo_later, waiting_ids)
from routes.submissions import _LIST_VALUE_FIELDS, MY_CAP, my_submissions_scope

router = APIRouter(prefix="/trading-desk")

IDENTITY = ("id", "reference", "make_name", "model_name", "derivative_name", "year", "year_registered", "year_of_production", "mileage", "thumbnail")
GIVING = IDENTITY + ("dealership_province", "open_until", "created_at", "submitted_at", "can_place_cover", "tu_values_trade", "tu_values_retail", "value_estimate", "has_trust_report")
OFFER_FIELDS = {"_id": 0, **dict.fromkeys(("id", "submission_id", "price_zar", "status", "created_at", "updated_at", "history",
    "agent_user_id", "agent_dealership_id", "original_price_zar", "last_price_change", "declined_at"), 1)}
# What a dealer's own car needs for the board (#1544): its trade and retail, or the estimate standing in, and its closing time.
# The guide behind an estimate is read here and never sent.
OWN_VALUES = ("tu_values_trade", "tu_values_retail")
_OWN_INPUTS = (*OWN_VALUES, "derivative_name", "mm_code", "cover_relisted_at", "feed_days", *_LIST_VALUE_FIELDS)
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
    amounts = Counter()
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
                amounts[cover["price_zar"]] += 1
                rank = (-cover["price_zar"], parse_iso(cover.get("created_at")) or EARLIEST, cover["id"])
                if top_rank is None or rank < top_rank:
                    top = cover
                    top_rank = rank
    placement, revision = _latest(placements), _latest(revisions)
    latest = _latest([e for e in (placement, revision) if e])
    # Each different price once, with how many covers stand at it: [[400000, 2], [410000, 1]].
    return {"open_cover_count": open_count, "open_amounts": sorted(amounts.items()), "top": {"cover_id": top["id"], "amount": top["price_zar"]} if top else None,
            "latest_placement": placement, "latest_revision": revision, "latest": latest, "activity_complete": complete}


def _own_facts(car: dict) -> dict:
    """The car as its own dealership's board shows it: the values every other screen shows for it, and when its covers close."""
    values = {key: None if latest_no_price(car) else car.get(key) for key in OWN_VALUES}
    return {**{key: car[key] for key in (*IDENTITY, "thumbnail_rev", "updated_at", "created_at", "submitted_at") if key in car},
            **values, "value_estimate": estimate(car), "open_until": feed_until(car)}


async def _cards_and_covers(query, ids, pictures) -> tuple[dict, dict]:
    """The page's cars, still the caller's, and what their covers come to with who gave the ones it names. One statement."""
    covers, cars, users, *dealers = await read_together(db, [
        ("cover_offers", {"submission_id": {"$in": ids}}), ("submissions", {"$and": [query, {"id": {"$in": ids}}]}),
        ("users", {"id": Via(0, "agent_user_id")}), ("dealerships", {"id": Via(0, "agent_dealership_id")}),
        ("dealerships", {"id": Via(2, "dealership_id")})],
        projections=[OFFER_FIELDS, {"_id": 0, "created_at": 1, "submitted_at": 1,
                                    **dict.fromkeys(IDENTITY if pictures else (*IDENTITY[:-1], "updated_at", "thumbnail_rev"), 1),
                                    **dict.fromkeys(_OWN_INPUTS, 1)},
                     {"_id": 0, "id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1, "dealership_id": 1},
                     *[{"_id": 0, "id": 1, "name": 1}] * 2])
    users = {u["id"]: u for u in users}
    dealers = {d["id"]: d.get("name") for rows in dealers for d in rows}
    cover_by_id = {cover["id"]: cover for cover in covers if cover.get("id")}
    summaries = _by_car(ids, covers)
    for summary in summaries.values():
        for key in ("top", "latest", "latest_placement", "latest_revision"):
            if not (fact := summary[key]):
                continue
            offer = cover_by_id[fact["cover_id"]]
            agent = users.get(offer.get("agent_user_id"), {})
            info = agent.get("dealer_info") or {}
            fact["dealer"] = dealers.get(offer.get("agent_dealership_id") or agent.get("dealership_id"))
            fact["agent"] = " ".join(info.get(key) or "" for key in ("first_name", "last_name")).strip() or None
    return {car["id"]: _own_facts(car) for car in cars}, summaries


def _by_car(ids, covers) -> dict:
    by_car = defaultdict(list)
    for cover in covers:
        by_car[cover["submission_id"]].append(cover)
    return {sid: _summarize(by_car[sid]) for sid in ids}


@router.get("/receiving")
async def receiving(
    limit: int = Query(40, ge=1, le=200),
    before: str | None = Query(None, max_length=45),
    before_id: str | None = Query(None, max_length=128),
    pictures: bool = True,
    current: dict = Depends(require_trading_desk),
    accept: str | None = Header(None),
):
    """The dealership's cars taking covers, latest activity first. `pictures=0` (#1444): rows say `thumbnail_pending`,
    and the app asks for the photos on screen (/submissions/photos)."""
    cursor_time = parse_iso(before)
    if (before or before_id) and not (cursor_time and before_id):
        raise HTTPException(422, "Invalid receiving cursor.")
    scope = await my_submissions_scope(current)
    query = {"$and": [scope, listed_now(), {"retracted": {"$ne": True}, "deal.done": None,
        "status": {"$in": ["pending", "priced", None]}, "resubmit_in_progress": {"$in": [None, ""]}}]}
    # Order every open car by two times each; only the page's own cars and covers are then read (#1444).
    times = await receiving_times(db, scope, MY_CAP)
    cars, truncated = times[:MY_CAP], len(times) > MY_CAP
    unsure = [car["id"] for car in cars if car["unsure"]]
    exact = _by_car(unsure, await db.cover_offers.find({"submission_id": {"$in": unsure}}, OFFER_FIELDS).to_list(None)) if unsure else {}
    ranked = []
    for car in cars:
        latest = exact.get(car["id"], {}).get("latest")
        key = ((parse_iso(latest["at"]) if latest else car["acted"]) or car["listed"] or EARLIEST, car["id"])
        if not before_id or key < (cursor_time, before_id):
            ranked.append(key)
    ranked.sort(reverse=True)
    chosen = ranked[:limit]
    ids = [sid for _, sid in chosen]
    photos_and_facts, summaries = await _cards_and_covers(query, ids, pictures) if ids else ({}, {})
    # Keep image decoding off the event loop, with the same allowlist and bounded workers as the cover feed.
    cleaned = await list_cards(list(photos_and_facts.values())) if pictures else ()
    for card, view in zip(photos_and_facts.values(), cleaned, strict=pictures):
        card["thumbnail"] = view.get("thumbnail")
    for card in () if pictures else photos_and_facts.values():
        card.update(photo_later(card))
        card.pop("updated_at", None)
    rows = []
    for sid in ids:
        if card := photos_and_facts.get(sid):
            created, submitted = card.pop("created_at", None), card.pop("submitted_at", None)
            listed = parse_iso(created or submitted)
            rows.append({**card, "listed_at": listed.isoformat() if listed else None, **summaries[sid]})
    next_cursor = None
    if len(ranked) > limit:
        cutoff, last_id = chosen[-1]
        next_cursor = {"before": cutoff.isoformat(), "before_id": last_id}
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows, "next": next_cursor, "truncated": truncated}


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
    if car.get("thumbnail_pending"):  # its photo is asked for on its own
        fields.update({key: car[key] for key in ("thumbnail_pending", "thumbnail_rev")})
    if not fields["open_until"]:
        fields["can_place_cover"] = None  # timing alone can't close a standing cover's listing
    return {**fields, "my_cover": _own_offer(car.get("my_cover"))}


@router.get("/deadlines")
async def deadlines(
    all: bool = False,
    page: int = Query(0, ge=0, le=200),
    limit: int = Query(200, ge=1, le=200),
    pictures: bool = True,
    current: dict = Depends(require_trading_desk),
    accept: str | None = Header(None),
):
    """The caller's covers at this dealership: those standing, or `all`. `pictures=0` as on Receiving, from
    /cover/given/photos."""
    if not is_cover_agent(current):
        raise HTTPException(403, "Giving cover is available to cover agents only.")
    scope = await _desk_offers_scope(current)
    if not all:
        scope["status"] = {"$in": ["active", None]}
    take = limit if all else GIVEN_CAP
    cursor = db.cover_offers.find(scope, OFFER_FIELDS).sort([("created_at", -1), ("id", -1)])
    offers = await cursor.skip(page * limit if all else 0).limit(take + 1).to_list(take + 1)
    cars = await _given_rows(offers[:take], standing_only=not all, exclude_dealerships=await dealership_scope(current) or frozenset(),
                             pictures=pictures)
    rows = [_giving_card(car) for car in cars]
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows, "has_more": all and len(offers) > take,
            "truncated": not all and len(offers) > take}


@router.post("/deadlines")
async def deadlines_page(r: DeadlinePage, current: dict = Depends(require_trading_desk)):
    """Cover deadlines a page at a time, as POST /cover/deadlines, for the covers given at this dealership (#1444)."""
    if not is_cover_agent(current):
        raise HTTPException(403, "Giving cover is available to cover agents only.")
    return await deadline_page(current, await _desk_offers_scope(current), await dealership_scope(current) or (), r)


@router.get("/giving")
async def giving(
    limit: int = Query(40, ge=1, le=200),
    offset: int = Query(0, ge=0, le=5000),
    pictures: bool = True,
    current: dict = Depends(require_trading_desk),
    accept: str | None = Header(None),
):
    """Cars waiting for the caller's cover and those they covered. `pictures=0` as on Receiving, from /cover/thumbnails."""
    if not is_cover_agent(current):
        raise HTTPException(403, "Giving cover is available to cover agents only.")
    agent_scope = await _desk_offers_scope(current)
    own = list(await dealership_scope(current) or ())  # a group never covers its own cars

    async def waiting():
        # Give cover's own Waiting list, the oldest first when there are more than it holds.
        ids, more = await waiting_ids(current, own, Browse(sort_key="created"))
        declined = {"submission_id": {"$in": ids}, "status": "declined"}
        return more, *await read_together(db, [
            ("submissions", {"id": {"$in": ids}}), ("cover_offers", {"agent_user_id": current["id"], **declined}),
            ("cover_offers", {**agent_scope, **declined})],
            projections=[_MEMBERSHIP_FIELDS, {"_id": 0, "submission_id": 1}, OFFER_FIELDS])

    async def given():
        return await read_together(db, [
            ("cover_offers", {**agent_scope, "status": {"$in": ["active", None]}}), ("submissions", {"id": Via(0, "submission_id")})],
            projections=[OFFER_FIELDS, _MEMBERSHIP_FIELDS], pages={0: ([("created_at", -1), ("id", -1)], GIVEN_CAP + 1)})

    # Choose the page from the fields that decide its order; only its own cars are then read in full.
    (more, cars, declined, scoped), (standing, covered) = await read_pair(db, waiting, given)
    declined, scoped = {offer["submission_id"] for offer in declined}, {offer["submission_id"]: offer for offer in scoped}
    rows = {car["id"]: (car, scoped.get(car["id"])) for car in cars
            if open_for_cover(car) and car.get("dealership_id") not in own and (car["id"] not in declined or car["id"] in scoped)}
    covered = {car["id"]: car for car in covered if deal_open(car) and car.get("dealership_id") not in own}
    rows.update((sid, (covered[sid], offer)) for offer in standing[:GIVEN_CAP] if (sid := offer.get("submission_id")) in covered)

    def order(row):
        end = parse_iso(feed_until(row[0]))
        group = (0 if open_for_cover(row[0]) else 2) if end else 1
        return group, end or EARLIEST, row[0]["id"]

    selected = sorted(rows.values(), key=order)[offset:offset + limit + 1]
    chosen = [car["id"] for car, _ in selected[:limit]]
    if pictures:
        photos = [{"id": sid} for sid in chosen]
        cards, _ = await read_pair(db, lambda: cards_of(chosen, _WINDOW_FIELDS, deal_open), lambda: add_pictures(photos))
        for row in photos:
            cards.get(row["id"], {})["thumbnail"] = row.get("thumbnail")
    else:
        cards = await cards_of(chosen, _LATER_FIELDS, deal_open)
    page = [_giving_card({**cards[sid], "my_cover": rows[sid][1]}) for sid in chosen if sid in cards]
    reuse_thumbnails(page, "thumbnail", accept, current["id"])
    return {"submissions": page,
            "next": {"offset": offset + limit} if len(selected) > limit else None,
            "truncated": more or len(standing) > GIVEN_CAP}
