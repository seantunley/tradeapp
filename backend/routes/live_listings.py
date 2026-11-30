"""Live listings for the vehicle being viewed: one site's public search results, summarised (services.live_listings)."""
from __future__ import annotations

from datetime import date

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
    derivative: str = Query("", max_length=120),
    current: dict = Depends(get_current_user),
):
    if not 1950 <= year <= date.today().year + 1:
        raise HTTPException(422, "Year out of range")
    return await live_listings.search(source, make.strip(), model.strip(), year, derivative)
