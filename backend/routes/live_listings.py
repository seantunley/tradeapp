"""Live listings for the vehicle being viewed: one site's public search results, summarised (services.live_listings)."""
from __future__ import annotations

import logging
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from core.auth import get_current_user
from core.db import db
from core.dealerships import _can_access_submission
from core.deals import open_for_cover
from core.tenancy import owns
from services import live_listings, market_listings

router = APIRouter()
logger = logging.getLogger(__name__)

# Site make/model names only: letters, digits and the punctuation real model names use ("C-HR", "Mercedes-Benz",
# "3 Series", "Polo Vivo", "X-Trail"). Everything else is rejected, so nothing odd reaches the sites' URLs.
_NAME = r"^[A-Za-z0-9][A-Za-z0-9 .+&'/-]{0,39}$"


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
):
    """`year` (to `year_to`): the derivative's production years. `fuel` and `transmission` as the vehicle records
    them; they are normalised (Petrol, Diesel, Hybrid, Electric; Automatic, Manual) and anything else is ignored.
    `model_name`: the car's own model name as recorded (`model` is the site's), read only for its generation, drive
    and body. `submission_id`: the car being viewed (one the caller may see). While it is open for cover, its own dealership's
    search is kept, so the vehicle market database re-checks it (services.market_listings, #345)."""
    year_to = year_to or year
    if not 1950 <= year <= year_to <= date.today().year + 1 or year_to - year > 15:
        raise HTTPException(422, "Year range out of bounds")
    c = live_listings.Criteria(year, year_to, live_listings.normalise_fuel(fuel),
                               live_listings.normalise_transmission(transmission))
    if submission_id:
        sub = await db.submissions.find_one({"id": submission_id}, {"_id": 0})
        if not sub:
            raise HTTPException(404, "Submission not found")
        if not await _can_access_submission(sub, current):
            raise HTTPException(403, "Not authorized")
        # Saved for re-checking only by the car's own dealership (or an admin): its make and model are chosen by the
        # app, so nobody else (a cover agent from another dealership) can change what is re-checked for the car.
        if (market_listings.storing() and source not in market_listings.link_only() and open_for_cover(sub)
                and await owns(current, sub, write=True)):
            try:  # best effort: the listings are answered either way
                await market_listings.remember_search(submission_id, source, make.strip(), model.strip(), c,
                                                      derivative)
            except Exception:
                logger.exception("Live listings: the search for re-checking was not saved")
    return await live_listings.search(source, make.strip(), model.strip(), c, derivative, user_id=current["id"],
                                      dealership_id=current.get("dealership_id"), submission_id=submission_id,
                                      car_model=model_name)
