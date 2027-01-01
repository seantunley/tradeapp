"""Live listings for the vehicle being viewed: one site's public search results, summarised (services.live_listings)."""
from __future__ import annotations

import asyncio
import logging
import re
from datetime import date
from functools import partial
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, StrictInt, field_validator

from core.auth import get_current_user
from core.car_fields import DEAL, car_fields
from core.db import db
from core.dealerships import _can_access_submission
from core.deals import deal_open
from core.tenancy import owns
from services import advert_details, live_listings, market_listings

router = APIRouter()
logger = logging.getLogger(__name__)

# Site make/model names only: letters, digits and the punctuation real model names use ("C-HR", "Mercedes-Benz",
# "3 Series", "Polo Vivo", "X-Trail"). Everything else is rejected, so nothing odd reaches the sites' URLs.
_NAME = r"^[A-Za-z0-9][A-Za-z0-9 .+&'/!-]{0,39}$"


@router.get("/live-listings")
async def get_live_listings(
    source: str = Query(..., pattern="^(autotrader|webuycars|carscoza)$"),
    make: str = Query(..., pattern=_NAME),
    model: str = Query(..., pattern=_NAME),
    year: int = Query(...),
    year_to: Optional[int] = Query(None),
    fuel: str = Query("", max_length=40),
    transmission: str = Query("", max_length=40),
    derivative: str = Query("", max_length=120),
    model_name: str = Query("", max_length=120),
    submission_id: Optional[str] = Query(None, pattern=r"^[A-Za-z0-9-]{1,64}$"),
    current: dict = Depends(get_current_user),
    card: bool = False,
    card_year: Optional[int] = None,
    car_year: Optional[int] = None,
    poll: bool = False,
):
    """`year` (to `year_to`): the derivative's production years. `fuel` and `transmission` as the vehicle records
    them; they are normalised (Petrol, Diesel, Hybrid, Electric; Automatic, Manual) and anything else is ignored.
    `model_name`: the car's own model name as recorded (`model` is the site's), read only for its generation, drive
    and body. `submission_id`: the car being viewed (one the caller may see). While it is open for cover, its own dealership's
    search is kept, so the vehicle market database re-checks it (services.market_listings, #345). `car_year` (or the
    tile's `card_year`): the car's own year, searched first; with few adverts, the years beside it too; the production
    years only when none of those has an exact advert (live_listings.search_own_year_first, #1483, #1603). AutoTrader is
    read for the dealer rating the person chose in their Profile (#1604)."""
    # card_year opts into the compact tile response. Older app versions still read the per-advert card.
    year_to = year_to or year
    if not 1950 <= year <= year_to <= date.today().year + 1:
        raise HTTPException(422, "Year range out of bounds")
    year, year_to = live_listings.within_limit(year, year_to, car_year or card_year)
    c = live_listings.Criteria(year, year_to, live_listings.normalise_fuel(fuel),
                               live_listings.normalise_transmission(transmission),
                               live_listings.rating_of(current) if source == "autotrader" else live_listings.DEFAULT_RATING)
    sub = None
    remember = False
    if submission_id:
        # Only what the checks below and _catalogue_drive read, never the whole car (#555: 3 reads per Market tab).
        with live_listings.timed("authorization"):
            sub = await db.submissions.find_one({"id": submission_id},
                                                car_fields(*DEAL, "mm_code", "make_name", "model_name", "derivative_name"))
            if not sub:
                raise HTTPException(404, "Valuation not found")
            if not await _can_access_submission(sub, current):
                raise HTTPException(403, "Not authorized")
        # Saved for re-checking only by the car's own dealership (or an admin): its make and model are chosen by the
        # app, so nobody else (a cover agent from another dealership) can change what is re-checked for the car.
        remember = (not poll and market_listings.storing() and deal_open(sub)
                    and await owns(current, sub, write=True))

    async def save():
        try:
            with live_listings.timed("remember_search"):
                # The search the screens read first (#1483), so the recheck keeps that one fresh.
                await market_listings.remember_search(submission_id, source, make.strip(), model.strip(),
                                                      live_listings.own_year(c, car_year or card_year) or c, derivative)
        except Exception:
            logger.exception("Live listings: the search for re-checking was not saved")

    # Do not make the catalogue and provider wait for an independent, already authorised recheck write.
    saving = asyncio.create_task(save()) if remember else None
    drive = lazy_drive = None
    try:
        if sub and live_listings.net.queued():
            # A poll always repeats authorisation, but a pending answer needs no catalogue read.
            scope = (current["id"], current.get("dealership_id"), submission_id)
            lazy_drive = partial(_catalogue_drive, sub, scope=scope)
        elif sub and not poll and live_listings.enabled():
            scope = (current["id"], current.get("dealership_id"), submission_id)
            # The site uses public search criteria. The catalogue drive is needed only when matching
            # the returned adverts. Start both after authorisation, with the same per-source budgets.
            drive = asyncio.create_task(_catalogue_drive(sub, scope=scope))
        with live_listings.timed("search"):
            result = await live_listings.search_own_year_first(
                source, make.strip(), model.strip(), c, car_year or card_year, derivative=derivative, user_id=current["id"],
                dealership_id=current.get("dealership_id"), submission_id=submission_id,
                car_model=model_name, drive_lookup=drive, card=card, card_year=card_year,
                defer=True, poll=poll, lazy_drive=lazy_drive)
        if sub and source == "autotrader" and result.get("status") == "unavailable":
            try:
                historical = await market_listings.autotrader_history(
                    make.strip(), model.strip(), live_listings.own_year(c, car_year or card_year) or c,
                    derivative, model_name)
                if historical:
                    result = {**result, **({"history_count": len(historical)} if card else {"history": historical})}
            except Exception as exc:
                logger.warning("AutoTrader history unavailable (%s)", type(exc).__name__)
        return result
    finally:
        if drive is not None:
            # Drain even a completed exception when the search returned early.
            if not drive.done():
                drive.cancel()
                await asyncio.gather(drive, return_exceptions=True)
            elif not drive.cancelled():
                drive.exception()
        if saving:
            await saving


class ListingPreferences(BaseModel):
    autotrader_rating: StrictInt  # one of live_listings.RATINGS: 3 or 4 stars or more, 0 for every seller

    @field_validator("autotrader_rating")
    @classmethod
    def _offered(cls, v):  # a Literal would take JSON false for 0
        if v not in live_listings.RATINGS:
            raise ValueError("Choose one of the ratings offered.")
        return v


@router.get("/live-listings/preferences")
async def get_listing_preferences(current: dict = Depends(get_current_user)):
    """The signed-in person's own choice for the listings (#1604)."""
    return {"autotrader_rating": live_listings.rating_of(current)}


@router.put("/live-listings/preferences")
async def set_listing_preferences(body: ListingPreferences, current: dict = Depends(get_current_user)):
    await db.users.update_one({"id": current["id"]}, {"$set": body.model_dump()})
    return body


@router.get("/live-listings/details")
async def get_advert_details(
    advert: list[str] = Query(..., min_length=1, max_length=advert_details.MAX_ADVERTS),
    poll: bool = False,
    current: dict = Depends(get_current_user),
):
    """What the AutoTrader adverts at these links say about the car: previous owners, service history, last updated,
    the seller's note, and a warning when the note says it was stolen, rebuilt or accident damaged (#1529). Public
    adverts only: nothing about the dealer's own car is asked for or sent."""
    return await advert_details.details(advert, current["id"], current.get("dealership_id"), poll=poll)


# Overlapping market sources only. Nothing survives the last waiter, including unknown and failed reads.
_drives: dict[tuple, asyncio.Task] = {}
_waiting: dict[asyncio.Task, int] = {}
_MAX_DRIVES = 64


async def _catalogue_drive(sub: Optional[dict], *, scope: tuple = ()) -> Optional[str]:
    """The car's drive ("4x2" or "4x4") from the catalogue, so a 4x4 and a 4x2 are never matched as one car. Only for
    a submission the caller may see, by its own identity, never by what the request says (#519 review): its mm_code,
    else its make, model and derivative together. Every matching row is read (distinct, so nothing is cut off), and
    the drive is unknown (None) unless all of them give the same one: no catalogue row, a row without a drive, or
    rows that disagree. Unknown: the words of the derivative are read instead, as before. (Without a submission,
    e.g. a search not about one car, it is unknown: the request's own names are never trusted for it.)"""
    if not sub:
        return None
    if sub.get("mm_code"):
        code = sub["mm_code"]
        if type(code) not in (str, int):
            return None
        query = {"mm_code": code}
        identity = ("code", code)
    elif sub.get("make_name") and sub.get("model_name") and sub.get("derivative_name"):
        if not all(isinstance(sub[k], str) for k in ("make_name", "model_name", "derivative_name")):
            return None
        identity = ("names", sub["make_name"], sub["model_name"], sub["derivative_name"])
        query = {"make": {"$regex": f"^{re.escape(str(sub['make_name']))}$", "$options": "i"},
                 "model": sub["model_name"], "derivative": sub["derivative_name"]}
    else:
        return None
    key = (asyncio.get_running_loop(), id(db), scope, identity)
    task = _drives.get(key)
    if task is None or task.done():
        if len(_drives) >= _MAX_DRIVES:
            return await _read_drive(query)  # no unbounded queue of tasks
        task = _drives[key] = asyncio.create_task(_read_drive(query))
    _waiting[task] = _waiting.get(task, 0) + 1
    try:
        with live_listings.timed("catalogue_wait"):
            return await asyncio.shield(task)
    finally:
        _waiting[task] -= 1
        if not _waiting[task]:
            del _waiting[task]
            if _drives.get(key) is task:
                del _drives[key]
            if not task.done():
                task.cancel()


async def _read_drive(query: dict) -> Optional[str]:
    try:
        with live_listings.timed("catalogue_read"):
            rows = await db.vehicle_specs.find(query, {"_id": 0, "drive": 1}).to_list(None)
    except Exception:
        logger.warning("Live listings: the catalogue drive could not be read")
        return None
    drives = {live_listings.catalogue_drive(r.get("drive")) for r in rows}
    return next(iter(drives)) if len(drives) == 1 and None not in drives else None
