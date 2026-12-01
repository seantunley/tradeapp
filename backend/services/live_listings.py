"""Live listings: read the public search results of AutoTrader, WeBuyCars and Cars.co.za for one vehicle and
summarise them (price, mileage, colour spread), so a dealer can compare without leaving the app.

Each site is read the way its own web page loads its results: AutoTrader and Cars.co.za embed the result list as JSON
in the search page; WeBuyCars' page calls a JSON search service. If a site changes its layout or refuses us, that
site reports "unavailable" with a link to open the search on the site itself; the others are unaffected.
"""
from __future__ import annotations

from typing import NamedTuple, Optional

import json
import re
import statistics
import time
from collections import Counter
from urllib.parse import quote, urlencode

import httpx

SOURCES = ("autotrader", "webuycars", "carscoza")
SITE_NAMES = {"autotrader": "AutoTrader", "webuycars": "WeBuyCars", "carscoza": "Cars.co.za"}
MAX_PAGES = 3          # up to ~75 listings per site; enough for a summary, light on the sites
CACHE_TTL_S = 30 * 60
_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
# ponytail: per-process cache; move to a shared store if the backend ever runs more than one replica.
_cache: dict[tuple, tuple[float, dict]] = {}
_http: httpx.AsyncClient | None = None


class SiteUnavailable(Exception):
    """The site refused us or its page no longer has the shape we read."""


def _client() -> httpx.AsyncClient:
    global _http
    if _http is None:
        _http = httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=5.0), follow_redirects=True,
                                  headers={"User-Agent": _UA, "Accept-Language": "en-ZA,en;q=0.9"})
    return _http


def _digits(v) -> int | None:
    if isinstance(v, (int, float)):
        return int(v)
    d = re.sub(r"\D", "", str(v or ""))
    return int(d) if d else None


def _slug(label: str) -> str:
    return re.sub(r"-{2,}", "-", re.sub(r"[^a-z0-9-]", "", re.sub(r"[\s/\\]+", "-", label.strip().lower()))).strip("-")


def _text(v) -> str | None:
    return str(v).strip() or None if v else None


def _listing(*, year, variant, price, mileage, colour, location, url, photo=None, transmission=None, fuel=None,
             body=None, seller=None, note=None) -> dict:
    return {"year": _digits(year), "variant": (variant or "").strip(), "price": _digits(price),
            "mileage_km": _digits(mileage), "colour": (colour or "").strip().title() or None,
            "location": _text(location), "url": url, "photo": photo if str(photo or "").startswith("https://") else None,
            "transmission": _text(transmission), "fuel": _text(fuel), "body": _text(body), "seller": _text(seller),
            "note": _text(note)}


# ---- AutoTrader: search page with the results embedded as the React view's JSON props ----
class Criteria(NamedTuple):
    """What the original Check Live Listings buttons searched for: the derivative's production years, its fuel and
    gearbox, and (AutoTrader) only dealers rated 3 stars or more."""
    year_from: int
    year_to: int
    fuel: Optional[str] = None          # Petrol | Diesel | Hybrid | Electric
    transmission: Optional[str] = None  # Automatic | Manual


def normalise_fuel(raw: Optional[str]) -> Optional[str]:
    t = (raw or "").lower()
    for word, fuel in (("hybrid", "Hybrid"), ("electric", "Electric"), ("diesel", "Diesel"), ("petrol", "Petrol"),
                       ("unleaded", "Petrol")):
        if word in t:
            return fuel
    return None


def normalise_transmission(raw: Optional[str]) -> Optional[str]:
    t = (raw or "").lower()
    if "man" in t:
        return "Manual"
    if any(w in t for w in ("auto", "cvt", "dct", "dsg", "tiptronic", "steptronic", "amt", "pdk")):
        return "Automatic"
    return None


def fits(listing: dict, c: Criteria) -> bool:
    """A listing that states a different fuel or gearbox is left out (a site that ignores a filter can't widen it)."""
    fuel, gear = normalise_fuel(listing.get("fuel")), normalise_transmission(listing.get("transmission"))
    return not (c.fuel and fuel and fuel != c.fuel) and not (c.transmission and gear and gear != c.transmission)


def autotrader_url(make: str, model: str, c: Criteria, page: int = 1) -> str:
    qs = {"pagenumber": page} if page > 1 else {}  # page first: AutoTrader redirects other orders
    qs["year"] = f"{c.year_from}-to-{c.year_to}"
    if c.fuel:
        qs["fueltype"] = c.fuel
    if c.transmission:
        qs["transmission"] = c.transmission
    qs["dealerrating"] = 3  # only dealers rated 3 stars or more, as the original button searched
    return f"https://www.autotrader.co.za/cars-for-sale/{_slug(make)}/{_slug(model)}?{urlencode(qs)}"


def parse_autotrader(html: str) -> tuple[list[dict], int, int]:
    marker = "SearchPageView(), "
    i = html.find(marker)
    if i < 0:
        raise SiteUnavailable("AutoTrader page has no result data (layout changed or a captcha was served)")
    props = json.JSONDecoder().raw_decode(html, i + len(marker))[0]
    res = props["results"]
    out = []
    ids = set(res.get("listingIds") or [])
    for r in res.get("results") or []:
        # resultType 2 = advert tiles; a listing outside listingIds is an empty placeholder (no year, price or variant)
        if r.get("resultType") != 1 or (ids and r.get("listingId") not in ids):
            continue
        icons = r.get("summaryIcons") or []
        icon = lambda key: next((t.get("text") for t in icons if key in (t.get("url") or "")), None)  # noqa: E731
        km = next((t["text"] for t in icons if "km" in t.get("text", "")), None)
        fuel = next((t.get("text") for t in icons if t.get("text") in ("Petrol", "Diesel", "Hybrid", "Electric")), None)
        out.append(_listing(year=r.get("registrationYear"), variant=r.get("variant"), price=r.get("price"),
                            mileage=km, colour=None, location=r.get("dealerCityName"),
                            url="https://www.autotrader.co.za" + (r.get("canonicalUrl") or ""),
                            photo=f"{r['imageUrl']}/Fit420x315" if r.get("imageUrl") else None,
                            transmission=icon("transmission"), fuel=fuel, seller=r.get("dealerName"),
                            note="Certified pre-owned" if r.get("isCertifiedUsedCar") else None))
    return out, int(res.get("resultCount") or len(out)), int(res.get("pageCount") or 1)


async def _autotrader(make: str, model: str, c: Criteria) -> tuple[list[dict], int]:
    listings, total, pages = [], 0, 1
    page = 1
    while page <= min(pages, MAX_PAGES):
        r = await _client().get(autotrader_url(make, model, c, page))
        if r.status_code != 200:
            raise SiteUnavailable(f"AutoTrader returned {r.status_code}")
        got, total, pages = parse_autotrader(r.text)
        listings += got
        page += 1
    return listings, total


# ---- WeBuyCars: the JSON search service its own page calls ----
WBC_SEARCH = "https://appgateway.webuycars.co.za/website-elastic-backend/api/search"


def webuycars_url(make: str, model: str, c: Criteria) -> str:
    qs = {"Make": json.dumps([make]), "Model": json.dumps([model]), "Year_Gte": c.year_from, "Year_Lte": c.year_to,
          "SortBy": "Price_Amount", "SortOrder": "ASC"}
    if c.fuel:
        qs["FuelType"] = json.dumps([c.fuel])
    return "https://www.webuycars.co.za/buy-a-car?" + urlencode(qs)


def parse_webuycars(data: dict) -> tuple[list[dict], int]:
    if not isinstance(data, dict) or "data" not in data:
        raise SiteUnavailable("WeBuyCars search returned an unexpected shape")
    def photo(v):
        imgs = v.get("Images") if isinstance(v.get("Images"), dict) else {}
        return next(iter(imgs.get("feed") or imgs.get("other") or imgs.get("external") or []), None)

    out = [_listing(year=v.get("Year"), variant=v.get("Variant"), price=v.get("Price"), mileage=v.get("Mileage"),
                    colour=v.get("Colour"), location=v.get("Province"),
                    url="https://www.webuycars.co.za/car-for-sale/"
                        + "/".join(quote(str(v.get(k) or ""), safe="") for k in ("Make", "Model", "StockNumber")),
                    photo=photo(v), transmission=v.get("Gearbox"), fuel=v.get("FuelType"), body=v.get("BodyType"),
                    seller="WeBuyCars", note=v.get("Condition"))
           for v in data["data"]]
    total = data.get("total")
    return out, int(total.get("value") if isinstance(total, dict) else total or len(out))


async def _webuycars(make: str, model: str, c: Criteria) -> tuple[list[dict], int]:
    body = {"to": 0, "size": 25 * MAX_PAGES, "filter_type": "all", "q": "", "Make": [make], "Model": [model],
            "Year_Gte": c.year_from, "Year_Lte": c.year_to}
    if c.fuel:
        body["FuelType"] = [c.fuel]  # honoured; its gearbox filter isn't, so fits() applies that
    r = await _client().post(WBC_SEARCH, json=body, headers={"Origin": "https://www.webuycars.co.za",
                                                            "Referer": "https://www.webuycars.co.za/"})
    if r.status_code != 200:
        raise SiteUnavailable(f"WeBuyCars returned {r.status_code}")
    return parse_webuycars(r.json())


# ---- Cars.co.za: Next.js search page; results in __NEXT_DATA__ ----
def carscoza_url(make: str, model: str, c: Criteria, page: int = 1) -> str:
    qs = {"make_model": f"{make}[{model}]", "year": f"{c.year_from}-{c.year_to}"}
    if c.transmission:
        qs["transmission"] = c.transmission  # honoured; its fuel filter isn't, so fits() applies that
    if page > 1:
        qs["P"] = page
    return "https://www.cars.co.za/usedcars/?" + urlencode(qs)


def parse_carscoza(html: str) -> tuple[list[dict], int]:
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        raise SiteUnavailable("Cars.co.za page has no result data (layout changed)")
    try:
        res = json.loads(m.group(1))["props"]["initialState"]["searchCarReducer"]["searchResults"]
    except (KeyError, TypeError, ValueError) as e:
        raise SiteUnavailable("Cars.co.za result data has an unexpected shape") from e
    out = []
    for x in res.get("data") or []:              # meta.featured_listings are adverts (any year): skipped
        a = x.get("attributes") or {}
        img = a.get("image") or {}
        photo = (f"https://img-ik.cars.co.za/{img['path']}/{img['name']}{img.get('extension', '.jpg')}"
                 f"?v={img.get('version', '')}&tr=w-420,f-auto,q-70") if img.get("path") and img.get("name") else None
        tags = ", ".join(t for tag in a.get("vehicle_tags") or [] for t in str(tag).split(",") if t.strip())
        out.append(_listing(year=a.get("year"), variant=a.get("variant"), price=a.get("price"),
                            mileage=a.get("mileage"), colour=a.get("colour"),
                            location=a.get("agent_locality") or a.get("province"), url=a.get("website_url"),
                            photo=photo, transmission=a.get("transmission"), fuel=a.get("fuel_type"),
                            body=a.get("body_type"),
                            seller=a.get("agent_name") if a.get("seller_type") == "agent" else "Private seller",
                            note=tags.capitalize() or None))
    return out, int((res.get("meta") or {}).get("total") or len(out))


async def _carscoza(make: str, model: str, c: Criteria) -> tuple[list[dict], int]:
    # Its totalPages is a zero-based last index, so page until we have them all (or hit MAX_PAGES).
    listings: list[dict] = []
    total, page = 1, 1
    while len(listings) < total and page <= MAX_PAGES:
        r = await _client().get(carscoza_url(make, model, c, page))
        if r.status_code != 200:
            raise SiteUnavailable(f"Cars.co.za returned {r.status_code}")
        got, total = parse_carscoza(r.text)
        if not got:
            break
        listings += got
        page += 1
    return listings, total


_FETCH = {"autotrader": _autotrader, "webuycars": _webuycars, "carscoza": _carscoza}
_SEARCH_URL = {"autotrader": autotrader_url, "webuycars": webuycars_url, "carscoza": carscoza_url}

# ---- Matching and summary ----
_NOISE = {"auto", "automatic", "manual", "cvt", "at", "mt", "dct", "dsg", "tiptronic", "steptronic", "hatch",
          "hatchback", "sedan", "5dr", "4dr", "3dr", "5", "4", "3", "dr", "door", "the", "and", "with"}


def _tokens(s: str) -> set[str]:
    return {t for t in re.findall(r"\d+\.\d+|[a-z0-9]+", (s or "").lower()) if t not in _NOISE}


def matches_derivative(variant: str, derivative: str) -> bool:
    """Same engine size (when ours names one) and at least half of our trim words."""
    ours, theirs = _tokens(derivative), _tokens(variant)
    if not ours:
        return False
    engine = {t for t in ours if "." in t}
    if engine and not engine & theirs:
        return False
    trim = ours - engine
    return not trim or len(trim & theirs) * 2 >= len(trim)


def summarise(listings: list[dict]) -> dict:
    prices = sorted(x["price"] for x in listings if x["price"])
    kms = [x["mileage_km"] for x in listings if x["mileage_km"] is not None]
    priced = [x for x in listings if x["price"]]
    with_km = [x for x in listings if x["mileage_km"] is not None]
    return {
        "count": len(listings),
        "price": {"min": prices[0], "max": prices[-1], "avg": round(statistics.mean(prices)),
                  "median": round(statistics.median(prices))} if prices else None,
        "mileage_km": {"min": min(kms), "max": max(kms), "avg": round(statistics.mean(kms))} if kms else None,
        "colours": [{"colour": c, "count": n}
                    for c, n in Counter(x["colour"] for x in listings if x["colour"]).most_common()],
        "cheapest": min(priced, key=lambda x: x["price"]) if priced else None,
        "dearest": max(priced, key=lambda x: x["price"]) if priced else None,
        "lowest_km": min(with_km, key=lambda x: x["mileage_km"]) if with_km else None,
        "highest_km": max(with_km, key=lambda x: x["mileage_km"]) if with_km else None,
    }


async def search(source: str, make: str, model: str, c: Criteria, derivative: str = "") -> dict:
    """Listings for the vehicle on one site (make, model and the criteria), summarised for all of them and for our
    derivative."""
    url = _SEARCH_URL[source](make, model, c)
    key = (source, make.lower(), model.lower(), c)
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
        fetched = hit[1]
    else:
        try:
            listings, total = await _FETCH[source](make, model, c)
        except (SiteUnavailable, httpx.HTTPError, ValueError, KeyError) as e:
            return {"source": source, "site": SITE_NAMES[source], "status": "unavailable", "search_url": url,
                    "message": f"Couldn't read {SITE_NAMES[source]}'s results right now ({e.__class__.__name__})."}
        unique = list({x["url"]: x for x in listings}.values())  # a site can repeat a promoted listing
        listings = [x for x in unique if fits(x, c)]
        # Where we left out cars a site's own filter let through, its count would overstate the matches.
        total = max(len(listings), (total or 0) - (len(unique) - len(listings)))
        fetched = {"listings": listings, "total_on_site": total, "fetched_at": time.time()}
        _cache[key] = (time.monotonic(), fetched)
    listings = [{**x, "exact": matches_derivative(x["variant"], derivative)} for x in fetched["listings"]]
    return {"source": source, "site": SITE_NAMES[source], "status": "ok", "search_url": url, "criteria": c._asdict(),
            "total_on_site": fetched["total_on_site"], "fetched_at": fetched["fetched_at"],
            "summary": summarise(listings), "derivative_summary": summarise([x for x in listings if x["exact"]]),
            "listings": sorted(listings, key=lambda x: (not x["exact"], x["price"] or 0))}
