"""Live listings for the vehicle being viewed: one site's public search results, summarised (services.live_listings)."""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from core.auth import get_current_user
from services import live_listings

router = APIRouter()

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
    current: dict = Depends(get_current_user),
):
    """`year` (to `year_to`): the derivative's production years. `fuel` and `transmission` as the vehicle records
    them; they are normalised (Petrol, Diesel, Hybrid, Electric; Automatic, Manual) and anything else is ignored."""
    year_to = year_to or year
    if not 1950 <= year <= year_to <= date.today().year + 1 or year_to - year > 15:
        raise HTTPException(422, "Year range out of bounds")
    c = live_listings.Criteria(year, year_to, live_listings.normalise_fuel(fuel),
                               live_listings.normalise_transmission(transmission))
    return await live_listings.search(source, make.strip(), model.strip(), c, derivative, user_id=current["id"],
                                      dealership_id=current.get("dealership_id"))
