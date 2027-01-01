"""Live listings: read the public search results of AutoTrader, WeBuyCars and Cars.co.za for one vehicle and
summarise them (price, mileage, colour spread), so a dealer can compare without leaving the app.

By default each site is read the way its own web page loads its results: AutoTrader and Cars.co.za embed the result list as JSON
in the search page; WeBuyCars' page calls a JSON search service. If a site changes its layout or refuses us, that
site reports "unavailable" with a link to open the search on the site itself; the others are unaffected.

Outbound limits and the approved hosts are in live_listings_net. Every listing is validated before it counts:
an approved HTTPS advert link that names the searched make and model, a year within the search, no other fuel or
gearbox; prices and mileages only in formats that can't be misread. Whether each listing's fuel and gearbox were
verified or just not stated is kept, and the counts say what was read, kept and dropped and why, beside the site's
own total, so a summary never claims more than it read. LIVE_LISTINGS_ENABLED switches the reading off (each
site then offers only the link to its own search); it is off in production unless set, pending the client's
confirmation that reading these sites is permitted.
"""
from __future__ import annotations

from typing import Callable, NamedTuple, Optional

import asyncio
import json
import logging
import math
import os
import re
import statistics
import time
from collections import Counter, OrderedDict
from contextlib import contextmanager
from datetime import date
from functools import partial
from urllib.parse import quote, unquote, urlencode, urlsplit

from anyio.lowlevel import RunVar

from core.ops_telemetry import Meter
from services import engine_words, live_listings_net as net, webuycars_models
from services.site_names import site_names
from services.live_listings_net import Busy, SiteUnavailable

logger = logging.getLogger(__name__)

# Local, fixed dimensions. Never record a submitted search, user, URL, car or request identifier.
stages = Meter()


@contextmanager
def timed(stage: str):
    start = time.monotonic()
    status = 200
    try:
        yield
    except asyncio.CancelledError:
        status = 499
        raise
    except Exception as exc:
        status = getattr(exc, "status_code", None) or 500
        if not isinstance(status, int):
            status = 500
        raise
    finally:
        stages.add(stage, status, (time.monotonic() - start) * 1000)


SOURCES = ("autotrader", "webuycars", "carscoza")
SITE_NAMES = {"autotrader": "AutoTrader", "webuycars": "WeBuyCars", "carscoza": "Cars.co.za"}
MAX_PAGES = 3          # up to ~75 listings per site; enough for a summary, light on the sites
MAX_ROWS = 25 * MAX_PAGES  # per site, after the pages are put together
MAX_SEARCHES_IN_FLIGHT = 12  # active public searches, with separate per-site limits in live_listings_net
MAX_SEARCHES_WAITING = 188  # up to 200 distinct keys including active work, never 200 outbound requests
MAX_PENDING_PER_USER = 6  # two interactive comparisons across three sites
QUEUE_WAIT_S = 2.0
CARD_WAIT_S = 20.0  # nonblocking tiles can use more of the same 25-second total deadline
SHARED_WAIT_S = 2.5  # how long one request waits for a search in the shared queue before it says "not yet" (#1565)
_slots: RunVar[asyncio.Semaphore] = RunVar("live-listing-slots")
_pending_by_user: Counter = Counter()
FAILED_TTL_S = 120     # a site search that just failed is not retried for this long (the link is offered meanwhile)
CACHE_TTL_S = 30 * 60
CACHE_MAX = 500        # searches kept; the least recently used goes first
DEADLINE_S = 25        # a whole site search, all pages
PRICE_ZAR = (1_000, 50_000_000)
MILEAGE_KM = (0, 2_000_000)
# Single-process mode only. Shared mode always consults Redis, even on a local hit.
_cache: "OrderedDict[tuple, tuple[float, dict]]" = OrderedDict()
_inflight: dict[tuple, asyncio.Task] = {}
_waiters: dict[tuple, int] = {}  # callers awaiting each in-flight search: the last to leave cancels it
_shared_waits = 0  # requests waiting for the shared queue now
_failed: dict[tuple, tuple[float, str]] = {}  # key: (when, message)
# Each fresh, validated site read is handed here (source, make, model, criteria, listings, submission_id, complete=): the
# vehicle market database sets it at start-up (services.market_listings.start, #345). It must not raise or block.
on_fresh_read: Optional[Callable[..., None]] = None


def enabled() -> bool:
    """Kill switch. Off in production unless LIVE_LISTINGS_ENABLED is set (client sign-off on reading these sites), and
    off wherever an operator pulled its kill switch on the Operations console (core/kill_switches)."""
    from core import kill_switches
    if kill_switches.engaged("live_listings"):
        return False
    flag = os.environ.get("LIVE_LISTINGS_ENABLED", "").strip().lower()
    production = os.environ.get("APP_ENV", "production").strip().lower() == "production"  # as core.config decides
    return flag in ("1", "true", "yes") if flag else not production


_GROUPED = re.compile(r"\d{1,3}(?:[ ,]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?")  # 199 999 / 199,999 / 199999.00


def _amount(v, low: int, high: int) -> int | None:
    """A whole number of rand or km within a plausible range, else None. Only formats that can't be misread:
    'R 199 999', 'R199,999', '199999.00', '82 778 km'. A decimal comma ('199999,00') is refused, never read as
    19 999 900; negative, infinite, empty or out-of-range values don't count."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        n = float(v)
    else:
        t = re.sub(r"(?i)^(zar|r)\s*|\s*km$", "", str(v or "").replace("\u00a0", " ").strip())
        if not _GROUPED.fullmatch(t):
            return None
        n = float(t.replace(" ", "").replace(",", ""))
    if not math.isfinite(n) or not low <= n <= high:
        return None
    return round(n)


def _year(v) -> int | None:
    """A whole year: 2019 or "2019". A fractional or worded year is not a year."""
    if isinstance(v, bool):
        return None
    if isinstance(v, float) and not v.is_integer():
        return None
    if isinstance(v, str) and not re.fullmatch(r"\s*\d{4}\s*", v):
        return None
    return _amount(v, 1950, 2100)


def _slug(label: str) -> str:
    return re.sub(r"-{2,}", "-", re.sub(r"[^a-z0-9!-]", "", re.sub(r"[\s/\\]+", "-", label.strip().lower()))).strip("-")


def _text(v, limit: int = 120) -> str | None:
    return (str(v).strip()[:limit] or None) if isinstance(v, (str, int, float)) and v != "" else None


def _listing(*, year, variant, price, mileage, colour, location, url, photo=None, transmission=None, fuel=None,
             body=None, seller=None, note=None, site: str = "") -> dict | None:
    """One listing in our shape, or None when it can't be trusted: no approved HTTPS link to the advert. Values that
    fail their checks are left empty, so they don't enter the summary."""
    link = net.safe_url(url, site, "page") if site else (url if isinstance(url, str) else None)
    if not link:
        return None
    return {"year": _year(year), "variant": _text(variant) or "", "price": _amount(price, *PRICE_ZAR),
            "mileage_km": _amount(mileage, *MILEAGE_KM), "colour": (_text(colour, 40) or "").title() or None,
            "location": _text(location, 80), "url": link, "photo": net.safe_url(photo, site, "image") if site else None,
            "transmission": _text(transmission, 40), "fuel": _text(fuel, 40), "body": _text(body, 40),
            "seller": _text(seller), "note": _text(note)}


def _rows(items, build) -> list[dict]:
    """Build each row on its own: one malformed row is skipped, not the whole site."""
    out = []
    for item in (items if isinstance(items, list) else [])[:MAX_ROWS]:
        try:
            row = build(item) if isinstance(item, dict) else None
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            row = None
        if row:
            out.append(row)
    return out


# ---- AutoTrader: search page with the results embedded as the React view's JSON props ----
# AutoTrader's dealer rating, each person's own choice in their Profile (owner, 29 Dec 2026, #1604): 3 or 4 stars or
# more, or 0 for every seller. The market estimate, the kept adverts and the daily recheck always use the default.
RATINGS = (0, 3, 4)
DEFAULT_RATING = 3


def rating_of(user: dict) -> int:
    rating = user.get("autotrader_rating")
    return rating if type(rating) is int and rating in RATINGS else DEFAULT_RATING


class Criteria(NamedTuple):
    """What the original Check Live Listings buttons searched for: the derivative's production years, its fuel and
    gearbox, and (AutoTrader) only dealers rated 3 stars or more, unless the person chose otherwise."""
    year_from: int
    year_to: int
    fuel: Optional[str] = None          # Petrol | Diesel | Hybrid | Electric
    transmission: Optional[str] = None  # Automatic | Manual
    rating: int = DEFAULT_RATING        # AutoTrader only; the default for every other site, so they share one read

    def wire(self) -> tuple:
        """As a search is queued and kept: the rating only when it isn't the default, so searches kept or queued by a
        build without it are still the same search."""
        return tuple(self) if self.rating != DEFAULT_RATING else tuple(self[:4])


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


def criteria_verified(listing: dict, c: Criteria) -> bool:
    """Whether the listing itself states the fuel and gearbox we searched for, rather than just not contradicting
    them (fits): only verified listings are "the same car" on those criteria."""
    return ((not c.fuel or normalise_fuel(listing.get("fuel")) == c.fuel)
            and (not c.transmission or normalise_transmission(listing.get("transmission")) == c.transmission))


def names_vehicle(url: str, make: str, model: str, variant: str = "") -> bool:
    """The advert's own link names the make and model we searched (each site's links carry them:
    /car-for-sale/toyota/corolla/..., /for-sale/used/2019-toyota-corolla/..., /car-for-sale/Toyota/Corolla/...):
    a result for another car, from a site that loosened the search, doesn't count. The path is decoded first: WeBuyCars
    writes a space as %20 (/car-for-sale/Toyota/Land%20Cruiser/...), and read raw that was "land-20cruiser", so every
    advert for a make or model with a space in its name was dropped (#867). A WeBuyCars link carries the site's plain make
    and model (/car-for-sale/<make>/<model>/<stock>), so each is compared whole: "Land Cruiser 70 Series" is not
    "Land Cruiser" and "Corolla Cross" is not "Corolla" (#868 review). It files some cars under several names, or under
    another car's with their own in the `variant` (webuycars_models, #1582). AutoTrader's model segment can carry a generation
    (/car-for-sale/suzuki/jimny-gen-3/...), so allow its numeric generation suffix on the exact model only."""
    parts = urlsplit(url)
    segs = [unquote(s) for s in parts.path.split("/") if s]  # split first: an encoded "/" stays inside its segment
    if (parts.hostname or "").endswith("webuycars.co.za") and len(segs) >= 3 and segs[0].lower() == "car-for-sale":
        return webuycars_models.is_car(make, model, segs[1], segs[2], variant)
    if parts.hostname in {"autotrader.co.za", "www.autotrader.co.za"}:
        if len(segs) < 3 or segs[0].lower() != "car-for-sale" or _slug(segs[1]) != _slug(make):
            return False
        # Generation is a qualifier on the same model. A longer model such as Corolla Cross is a different car.
        wanted = _slug(model)
        return bool(wanted and re.fullmatch(re.escape(wanted) + r"(?:-gen(?:eration)?-?[0-9]{1,2})?", _slug(segs[2])))
    # A Cars.co.za link runs the model and the variant together, so parse_carscoza has checked the model by its field.
    dashed = lambda s: "-" + re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") + "-"  # noqa: E731
    path = dashed(unquote(parts.path))
    if dashed(f"{make} {model}") in path:
        return True
    # Some Cars.co.za slugs join the badge differently (Atto2 / Atto 2).
    # Require the full badge at the start, ending on a word boundary. Row fields are checked separately.
    if parts.hostname == "www.cars.co.za" and len(segs) == 4 and segs[0] == "for-sale":
        badge = re.sub(r"[^a-z0-9]", "", (make + model).lower())
        return bool(badge and re.match(r"^\d{4}-" + "-*".join(badge) + r"(?:-|$)", _slug(segs[2])))
    return False


def autotrader_url(make: str, model: str, c: Criteria, page: int = 1) -> str:
    # AutoTrader's own parameter order (pagenumber, year, transmission, fueltype, dealerrating); others redirect.
    qs = {"pagenumber": page} if page > 1 else {}
    qs["year"] = f"{c.year_from}-to-{c.year_to}"
    if c.transmission:
        qs["transmission"] = c.transmission
    if c.fuel:
        qs["fueltype"] = c.fuel
    if c.rating:  # 0: every seller, rated or not
        qs["dealerrating"] = c.rating
    return f"https://www.autotrader.co.za/cars-for-sale/{_slug(make)}/{_slug(model)}?{urlencode(qs)}"


def parse_autotrader(html: str, exact: bool = False) -> tuple[list[dict], Optional[int], int]:
    """(listings, the site's total, pages). exact=True: the total is None when the site gave none (no fallback)."""
    marker = "SearchPageView(), "
    i = html.find(marker)
    if i < 0:
        raise SiteUnavailable("AutoTrader page has no result data (layout changed or a captcha was served)")
    try:
        res = json.JSONDecoder().raw_decode(html, i + len(marker))[0]["results"]
        assert isinstance(res, dict)
    except (ValueError, KeyError, TypeError, AssertionError) as e:
        raise SiteUnavailable("AutoTrader result data has an unexpected shape") from e
    ids = set(res.get("listingIds") or [])

    def build(r):
        # resultType 2 = advert tiles; a listing outside listingIds is an empty placeholder (no year, price or variant)
        if r.get("resultType") != 1 or (ids and r.get("listingId") not in ids):
            return None
        icons = [t for t in r.get("summaryIcons") or [] if isinstance(t, dict)]
        icon = lambda key: next((t.get("text") for t in icons if key in str(t.get("url") or "")), None)  # noqa: E731
        km = next((t.get("text") for t in icons if "km" in str(t.get("text") or "")), None)
        fuel = next((t.get("text") for t in icons if t.get("text") in ("Petrol", "Diesel", "Hybrid", "Electric")), None)
        canonical = r.get("canonicalUrl")
        return _listing(year=r.get("registrationYear"), variant=r.get("variant"), price=r.get("price"),
                        mileage=km, colour=None, location=r.get("dealerCityName"), site="autotrader",
                        url="https://www.autotrader.co.za" + canonical if isinstance(canonical, str)
                            and canonical.startswith("/") else None,
                        photo=f"{r['imageUrl']}/Fit420x315" if isinstance(r.get("imageUrl"), str) else None,
                        transmission=icon("transmission"), fuel=fuel, seller=r.get("dealerName"),
                        note="Certified pre-owned" if r.get("isCertifiedUsedCar") else None)

    out = _rows(res.get("results"), build)
    return out, _count(res.get("resultCount"), None if exact else len(out)), _count(res.get("pageCount"), 1)


def _count(v, default: Optional[int]) -> Optional[int]:
    n = _amount(v, 0, 1_000_000)
    return default if n is None else n


# Each site fetcher returns (listings, total, exact): exact = the total is the site's own figure on every page read,
# not a fallback count of what was parsed. Only then can a read be shown to cover all of the site's results.
def _agreed(totals) -> bool:
    """Every page gave a total, and the same one: the results didn't change while the pages were read."""
    seen = set(totals)
    return len(seen) == 1 and None not in seen


async def _autotrader(make: str, model: str, c: Criteria) -> tuple[list[dict], int, bool]:
    async def read(page: int):
        html = (await net.fetch("autotrader", "GET", autotrader_url(make, model, c, page))).decode("utf-8", "replace")
        return parse_autotrader(html, exact=True)

    # The first page says how many there are; the others are read together (#1565). net.fetch still sends the site at
    # most two requests at a time, and there are no more of them than one after another.
    first = await read(1)
    got = [first, *await asyncio.gather(*(read(page) for page in range(2, min(first[2], MAX_PAGES) + 1)))]
    listings = [row for rows, _total, _pages in got for row in rows]
    total = got[-1][1]
    return listings, len(listings) if total is None else total, _agreed(t for _rows, t, _pages in got)


# ---- WeBuyCars: the JSON search service its own page calls ----
WBC_SEARCH = "https://appgateway.webuycars.co.za/website-elastic-backend/api/search"


def webuycars_url(make: str, model: str, c: Criteria) -> str:
    qs = {"Make": json.dumps(webuycars_models.makes(make, model)),
          "Model": json.dumps(webuycars_models.filed_under(make, model)), "Year_Gte": c.year_from, "Year_Lte": c.year_to,
          "SortBy": "Price_Amount", "SortOrder": "ASC"}
    if c.fuel:
        qs["FuelType"] = json.dumps([c.fuel])
    if c.transmission:
        qs["Gearbox"] = json.dumps([c.transmission])
    return "https://www.webuycars.co.za/buy-a-car?" + urlencode(qs)


def _sentence(v, limit: int = 60) -> str | None:
    """"Complete, Up To Date" as "Complete, up to date"."""
    text = _text(v, limit)
    return text[0].upper() + text[1:].lower() if text else None


def webuycars_condition(v: dict) -> dict:
    """WeBuyCars' own inspection of the car, all of it in the search answer we already read (#1529): the grade (1 to 5)
    and what it means, their category (Certified, Ready, or Note when they noted roadworthy issues), the service
    history, and each roadworthy issue. A tyre's depth and condition are one issue, counted once."""
    grade = re.match(r"Grade\s*([1-5])\b\s*(.*)", str(v.get("PricingGrade") or ""))
    issues: dict[str, Optional[str]] = {}
    for d in v.get("InspectionDetails") if isinstance(v.get("InspectionDetails"), list) else []:
        if not isinstance(d, dict) or not d.get("HasAnyRoadworthyRelevant") or not isinstance(d.get("Description"), str):
            continue
        name = re.sub(r"_?\([^)]*\)|_depth$|_result$|^indicate_which_|_are_present$", "", d["Description"])
        name = _sentence(re.sub(r"\s*/\s*", "/", name.replace("_", " ")))
        said = _text(d.get("Comments"), 160)
        if name:  # a bare "0", "True" or "False" is a reading, not a comment
            issues[name] = issues.get(name) or (said if said and " " in said else None)
    listed = [{"name": n, "note": t} for n, t in list(issues.items())[:40]]
    stated = v.get("RoadworthyRelevantIssues")
    km = _amount(v.get("LastServiceKM"), 1, MILEAGE_KM[1])
    served = str(v.get("LastServiceDate") or "")[:10]
    return {"grade": int(grade.group(1)) if grade else None,
            "wear": _text(grade.group(2) if grade else None, 80) or _text(v.get("Condition"), 80),
            "category": _text(v.get("InspectionCondition"), 40), "service": _sentence(v.get("ServiceHistory")),
            "serviced_on": served if re.fullmatch(r"(?:19|20)\d\d-\d\d-\d\d", served) else None, "serviced_km": km,
            "issues": listed,
            "issue_count": len(listed) or (stated if type(stated) is int and 0 <= stated < 100 else None)}


def parse_webuycars(data: dict, exact: bool = False) -> tuple[list[dict], Optional[int]]:
    """(listings, the site's total). exact=True: the total is None when the site gave none (no fallback)."""
    if not isinstance(data, dict) or not isinstance(data.get("data"), list):
        raise SiteUnavailable("WeBuyCars search returned an unexpected shape")

    def photo(v):
        imgs = v.get("Images") if isinstance(v.get("Images"), dict) else {}
        return next(iter(imgs.get("feed") or imgs.get("other") or imgs.get("external") or []), None)

    def build(v):
        if not all(isinstance(v.get(k), (str, int)) and str(v.get(k)) for k in ("Make", "Model", "StockNumber")):
            return None  # no stable identity, no link
        row = _listing(year=v.get("Year"), variant=v.get("Variant"), price=v.get("Price"), mileage=v.get("Mileage"),
                        colour=v.get("Colour"), location=v.get("Province"), site="webuycars",
                        url="https://www.webuycars.co.za/car-for-sale/"
                            + "/".join(quote(str(v.get(k)), safe="") for k in ("Make", "Model", "StockNumber")),
                        photo=photo(v), transmission=v.get("Gearbox"), fuel=v.get("FuelType"),
                        body=v.get("BodyType"), seller="WeBuyCars", note=v.get("Condition"))
        return row and {**row, "condition": webuycars_condition(v)}

    out = _rows(data["data"], build)
    total = data.get("total")
    return out, _count(total.get("value") if isinstance(total, dict) else total, None if exact else len(out))


async def _webuycars(make: str, model: str, c: Criteria) -> tuple[list[dict], int, bool]:
    # The service answers at most 24 adverts per request, whatever `size` asks (checked 8 Dec 2026, #600), so its
    # fuel and gearbox filters decide which 24 we read: without the gearbox, about half were the other gearbox and
    # were dropped by fits(). Both are honoured (all 24 matched them on that check); fits() still applies them.
    body = {"to": 0, "size": 25 * MAX_PAGES, "filter_type": "all", "q": "",
            "Make": webuycars_models.makes(make, model), "Model": webuycars_models.filed_under(make, model),
            "Year_Gte": c.year_from, "Year_Lte": c.year_to}
    if c.fuel:
        body["FuelType"] = [c.fuel]
    if c.transmission:
        body["Gearbox"] = [c.transmission]
    raw = await net.fetch("webuycars", "POST", WBC_SEARCH, json=body,
                          headers={"Origin": "https://www.webuycars.co.za", "Referer": "https://www.webuycars.co.za/"})
    try:
        data = json.loads(raw)
    except ValueError as e:
        raise SiteUnavailable("WeBuyCars answered with something that isn't JSON") from e
    listings, total = parse_webuycars(data, exact=True)
    return listings, len(listings) if total is None else total, total is not None


# ---- Cars.co.za: Next.js search page; results in __NEXT_DATA__ ----
def carscoza_url(make: str, model: str, c: Criteria, page: int = 1) -> str:
    qs = {"make_model": f"{make}[{model}]", "year": f"{c.year_from}-{c.year_to}"}
    if c.transmission:
        qs["transmission"] = c.transmission  # honoured; its fuel filter isn't, so fits() applies that
    if page > 1:
        qs["P"] = page
    return "https://www.cars.co.za/usedcars/?" + urlencode(qs)


# Sellers can type anything in the condition ("Cash only", "F/plan"): only a grade is shown as one.
CARSCOZA_GRADES = {"New", "Excellent", "Very good", "Good", "Fair", "Average", "As expected", "Below average", "Poor"}


def carscoza_advert(a: dict) -> dict:
    """What the advert says beside the car itself, all of it in the search answer (#1607): the condition and roadworthy
    the seller chose, the seller's note, and what that note says happened to the car (as on AutoTrader, #1529)."""
    from services import advert_details  # it reads through this module
    note, warnings = advert_details.seller_note(a.get("description"), 2000)  # the longest seen is 1 705
    grade = _sentence(a.get("condition"), 40)
    return {"condition": grade if grade in CARSCOZA_GRADES else None, "roadworthy": {"1": True, "0": False}.get(str(a.get("roadworthy"))),
            "note": note, "warnings": warnings}


def parse_carscoza(html: str, make: str, model: str) -> tuple[list[dict], Optional[int]]:
    """(listings, the site's total or None). An advert its own fields name as another car is left out."""
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        raise SiteUnavailable("Cars.co.za page has no result data (layout changed)")
    try:
        res = json.loads(m.group(1))["props"]["initialState"]["searchCarReducer"]["searchResults"]
        assert isinstance(res, dict)
    except (KeyError, TypeError, ValueError, AssertionError) as e:
        raise SiteUnavailable("Cars.co.za result data has an unexpected shape") from e

    name = lambda *words: re.sub(r"[^a-z0-9]", "", "".join(str(w) for w in words).lower())  # noqa: E731

    def build(x):                                # meta.featured_listings are adverts (any year): skipped
        a = x.get("attributes") if isinstance(x.get("attributes"), dict) else {}
        if name(a.get("make"), a.get("model")) != name(make, model):
            return None
        img = a.get("image") if isinstance(a.get("image"), dict) else {}
        # The size sits in the path: a kept link loses its query, and the full photo is four times as heavy.
        photo = (f"https://img-ik.cars.co.za/tr:w-420,f-auto,q-70/{quote(str(img['path']))}/{quote(str(img['name']))}"
                 f"{quote(str(img.get('extension', '.jpg')))}") if img.get("path") and img.get("name") else None
        row = _listing(year=a.get("year"), variant=a.get("variant"), price=a.get("price"),
                        mileage=a.get("mileage"), colour=a.get("colour"), site="carscoza",
                        location=a.get("agent_locality") or a.get("province"), url=a.get("website_url"),
                        photo=photo, transmission=a.get("transmission"), fuel=a.get("fuel_type"),
                        body=a.get("body_type"),
                        seller=a.get("agent_name") if a.get("seller_type") == "agent" else "Private seller")
        return row and {**row, "advert": carscoza_advert(a)}

    out = _rows(res.get("data"), build)
    meta = res.get("meta") if isinstance(res.get("meta"), dict) else {}
    return out, _count(meta.get("total"), None)


CARSCOZA_PAGE = 20  # adverts on one of its pages


CARS_SAMPLE_SIZE = 10
_DAILY_LIMIT = {"reason": "daily_limit",
                "message": "Today’s search limit has been reached. Open Cars.co.za directly or try after midnight SAST."}


def aws_market_dev():
    return os.getenv("APP_STAGE") == "development" and os.getenv("TRADEAPP_SCALE_NAMESPACE") == "aws-cpt-dev"


def cars_provider():
    return os.getenv("CARSCOZA_PROVIDER", "apify" if aws_market_dev() else "site").strip().lower()


async def _carscoza(make: str, model: str, c: Criteria) -> tuple[list[dict], Optional[int], bool]:
    provider = cars_provider()
    if provider == "apify":
        from services import cars_apify
        # A capped sample has no site total and cannot prove an older advert disappeared.
        return await cars_apify.listings(make, model, c), None, False
    if provider != "site":
        raise SiteUnavailable("Unknown Cars.co.za provider")

    async def read(page: int):
        html = (await net.fetch("carscoza", "GET", carscoza_url(make, model, c, page))).decode("utf-8", "replace")
        return parse_carscoza(html, make, model)

    # As _autotrader: the first page says how many there are, and the others are read together, two at a time.
    first = await read(1)
    pages = min(math.ceil((first[1] or 0) / CARSCOZA_PAGE), MAX_PAGES)
    got = [first, *await asyncio.gather(*(read(page) for page in range(2, pages + 1)))]
    listings = [row for rows, _total in got for row in rows]
    total = got[-1][1]
    return listings, len(listings) if total is None else total, _agreed(t for _rows, t in got)


_FETCH = {"autotrader": _autotrader, "webuycars": _webuycars, "carscoza": _carscoza}
_SEARCH_URL = {"autotrader": autotrader_url, "webuycars": webuycars_url, "carscoza": carscoza_url}

# ---- Matching and summary ----
# Words that are not trim words: gearbox (a search criterion), body, doors and drive (read as attributes below), filler.
_NOISE = {"auto", "automatic", "manual", "cvt", "at", "mt", "amt", "dct", "dsg", "tiptronic", "steptronic", "tronic",
          "hatch", "hatchback", "sedan", "5dr", "4dr", "3dr", "5", "4", "3", "dr", "door", "doors", "4x4", "4x2", "awd",
          "4wd", "2wd", "fwd", "rwd", "the", "and", "with"}
# An engine size: "1.5", or the hundreds some makers write it in ("250" is Isuzu's 2.5), with a single letter written
# onto it that names the engine ("250C" is not the "250" HO).
_ENGINE = re.compile(r"(?:\d\.\d|[1-9]\d0)[a-z]?", re.I)
# Engine and fuel technology words. They must agree like any trim word (SiT is not BiTurbo), but never name a trim on
# their own: "2.4 GD-6" or "1.0 TSI" alone could be any trim with that engine.
_TECH = {"tsi", "tfsi", "fsi", "tdi", "tdci", "gd6", "d4d", "vvti", "vvt", "ddti", "dci", "crdi", "ecoboost", "biturbo",
         "sit", "tivct", "turbo", "mpi", "gdi", "tgdi", "de", "dohc", "16v", "8v"}
# The catalogue's drive codes (vehicle_specs `drive`): front or rear wheels driven is 4x2, both is 4x4 (and our own
# form, read back as itself).
_CATALOGUE_DRIVE = {"F": "4x2", "R": "4x2", "FR": "4x4", "F/R": "4x4", "4X2": "4x2", "4X4": "4x4"}
_ROMAN = {"i": 1, "ii": 2, "iii": 3, "iv": 4, "v": 5, "vi": 6, "vii": 7, "viii": 8, "ix": 9, "x": 10}
_NUM = r"(\d{1,2}|viii|vii|iii|ix|iv|vi|ii|x|v|i)"


def _rx(pattern: str) -> re.Pattern:
    return re.compile(rf"\b(?:{pattern})\b", re.I)


# What a vehicle's wording (its derivative, model, an advert's variant, body or link) says besides its trim, each read
# to one form. Generation: "Gen 3", "Generation 3", "Mk 3", "MkIII", "Mark 3" and a bare "III" are all "Gen 3" (a bare
# numeral only II to IX without V: I, V and X are trim letters). The first pattern that matches in a text wins.
_ATTRS: dict[str, tuple[tuple[re.Pattern, str], ...]] = {
    "generation": ((_rx(rf"(?:gen(?:eration)?|mk|mark)[\s.-]*{_NUM}"), "gen"), (_rx(r"(ii|iii|iv|vi|vii|viii|ix)"), "gen")),
    # AllGrip is Suzuki's name for its 4x4 system ("1.5 GLX AllGrip" is a GLX 4x4; "AllGrip Pro" keeps "Pro" as a trim
    # word); Hi-Rider is Ford's raised 4x2 (#518), R/B (raised body) Toyota's.
    "drive": ((_rx(r"4x4|4wd|awd|all[\s-]?grip|4xplor"), "4x4"),
              (_rx(r"4x2|2wd|fwd|rwd|hi[\s-]?rider|r/b|raised[\s-]?body"), "4x2")),
    # SuperCab is also written "SUP/CAB" or "SUP CAB" (the catalogue) and "Sup/cab" (WeBuyCars, whose own body field
    # then says "Single Cab": the variant is read first, so the cab it names wins).
    "body_type": ((_rx(r"d/?cab|d/c|dc|double[\s-]?cab"), "Double cab"), (_rx(r"s/?cab|s/c|sc|single[\s-]?cab"), "Single cab"),
                  (_rx(r"[ex]/?cab|ext(?:ended)?[\s-]?cab|xtra[\s-]?cab|sup(?:er)?[\s/-]?cab|club[\s-]?cab|king[\s-]?cab"),
                   "Extended cab"),
                  (_rx(r"hatch(?:back)?|h/b"), "Hatch"), (_rx(r"sedan|saloon"), "Sedan"), (_rx(r"coup[eé]"), "Coupe"),
                  (_rx(r"cabrio(?:let)?|convertible"), "Convertible"), (_rx(r"(?:station[\s-]?)?wagon|estate"), "Wagon"),
                  (_rx(r"p/v|panel[\s-]?van"), "Panel van")),
    # What a bakkie carries behind its cab: a load box (P/U, pick-up) or a bare chassis (C/C) for a body of its own.
    "load": ((_rx(r"c/c|chassis[\s-]?cab|cab[\s-]?chassis"), "Chassis cab"), (_rx(r"p/u|pick[\s-]?up"), "Pick-up")),
    "doors": ((_rx(r"([2-5])[\s-]?d(?:r|oor)s?"), "doors"),),
    "seats": ((_rx(r"([4-9])[\s-]?seat(?:er|s)?"), "seats"),),
}
_POWER = _rx(r"(\d{2,3})\s?kw")
# One thing written two ways (#1582): read the same on both sides, so neither writing is a trim of its own.
_ONE_WAY = tuple((re.compile(pattern, re.I), word) for pattern, word in (
    (r"\(\s*([kswz]\d{1,2}l?)\s*\)", r" \1 "),                  # Mahindra's trims come in brackets: "(W8)"
    (r"(\d{2,3})\s+kw\b", r"\1kW"),
    (r"\br(?=\d\.\d)", ""),                                    # Hyundai's "R2.2"
    (r"(\d\.\d\S*\s+)[2-4]\d0t\b", r"\1"),                     # Chery's and Omoda's torque badge: "1.5T 230T"
    (r"\btdgi\b", "TGDI"), (r"\blux\b", "Luxury"), (r"\bext\b", "Extended"), (r"\bstd\b", "Standard"),
    (r"\b4\s?m\b", "4Motion"), (r"\b4\s+matic\b", "4Matic")))
# Words that one side states and the other leaves out: a power (compared as an attribute), an electric car's "Range" and
# "EV", and a maker's name for a plain diesel or turbo petrol engine where the other side names none ("1.9TD", "2.2CRDe").
_OPTIONAL = re.compile(r"\d{2,3}kw|range|ev")
_PLAIN_ENGINE = {"td", "tdi", "tdci", "dci", "ddti", "did", "crdi", "crde", "tce", "tgdi"}
_JOINED = re.compile(r"[a-z]{1,3}([1-9]\d0)[dtil]?")  # "GLA200d": the model and its number
# Attributes an exact match needs stated, the same, by our car and the advert. Doors only ever tell two apart.
_REQUIRED = ("generation", "drive", "body_type")


def attributes(*texts: str) -> dict:
    """Generation, drive, body type, load (pick-up or chassis cab), doors, seats and power (`kw`), each as the first text that states it
    gives it ("Gen 3", "4x4", "Double cab", "Chassis cab", "5dr"), else None: None is unknown, never a value of its
    own."""
    out: dict = dict.fromkeys(_ATTRS)
    for name, specs in _ATTRS.items():
        for t in texts:
            hits = [(m.start(), m, kind) for rx, kind in specs if (m := rx.search(t or ""))]
            if hits:
                _, m, kind = min(hits, key=lambda h: h[0])
                n = (m.group(1) or "").lower() if kind in ("gen", "doors", "seats") else ""
                out[name] = (f"Gen {_ROMAN.get(n) or int(n)}" if kind == "gen" else f"{n}dr" if kind == "doors"
                             else f"{n} seats" if kind == "seats" else kind)
                break
    out["kw"] = next((m[1] for t in texts if (m := _POWER.search(t or ""))), None)
    return out


def feature_names(make: str) -> set[str]:
    """What an advert's features (advert_features) hold for this make: each a text or None."""
    return {*_ATTRS, "kw", *(engine_words.FACTS if engine_words.reads(make) else ())}


def _differs(name: str, a, b) -> bool:
    """Two stated values that can't be one car. A power is rounded differently here and there: 4 kW either way is one."""
    return bool(a and b) and (abs(int(a) - int(b)) > 4 if name == "kw" else a != b)


def generation(*texts: str) -> Optional[str]:
    """The generation the first text that names one gives, in one form ("Gen 3" for Gen 3, Mk 3, MkIII), else None."""
    return attributes(*texts)["generation"]


def trim(variant: str, make: str = "", model: str = "") -> tuple[str, str]:
    """(label, key) of a derivative's own words: engine size and trim words, without gearbox, body, drive or
    generation words or the make and model. Whole words only, so "GL" is never "GLX". The key is the same words in
    a fixed order, lower case: "1.5 GLX Auto" and "GLX 1.5" are one trim.
    The catalogue and the sites write the same car differently (#518), so both are read the same way first:
    - a bracketed code is dropped: "318i A/T (G20)", "(5DR)" (doors are read from the original text); "(Aircon)" stays;
    - bi-turbo is one word: "BI-T", "Bi-Turbo", "2.0BiTurbo"; A/C is "Aircon", as the sites write it;
    - body, drive, load and gearbox short forms (D/C, R/B, P/U, C/C, P/V, A/T) are attributes or noise, never trim
      words; so is any other one-letter slash form (F/C);
    - one thing written two ways is one word (_ONE_WAY);
    - hyphens are ignored: "GD-6" is "GD6", "X-Line" "XLine";
    - letters written onto the engine size: a lone D, T, I or L is the fuel, turbo, injection or litres and is dropped
      ("2.0D" and "1.0T" are 2.0 and 1.0); another lone letter names the engine and stays on it ("250C"); a longer word
      is read apart ("2.4GD-6" is 2.4 and GD6, "2.5DE" 2.5 and DE, "1.0TSI" 1.0 and TSI)."""
    text = variant or ""
    for rx, word in _ONE_WAY:
        text = rx.sub(word, text)
    text = re.sub(r"\([^)]*\d[^)]*\)", " ", text)
    if len(name := _alnum(model)) > 2:  # the model as anyone writes it: "XUV 700" is "XUV700"
        text = re.sub(rf"\b{r'[ -]*'.join(name)}(?![a-z0-9.])", " ", text, flags=re.I)
    text = re.sub(r"(?<![A-Za-z])bi[\s-]?t(?:urbo)?\b", " BiTurbo", text, flags=re.I)
    text = re.sub(r"\ba/c\b", " Aircon ", text, flags=re.I)
    for specs in _ATTRS.values():  # read as attributes (attributes()), never dropped unread
        for rx, _ in specs:
            text = rx.sub(" ", text)
    text = re.sub(r"\b[a-z]/[a-z]\b", " ", text, flags=re.I)
    text = re.sub(r"(?<=[A-Za-z0-9])-(?=[A-Za-z0-9])", "", text)
    text = re.sub(r"\b(\d\.\d|[1-9]\d0)[dtil]\b", r"\1", text, flags=re.I)
    text = re.sub(r"\b(\d\.\d|[1-9]\d0)(?=[a-z]{2})(?!kw)", r"\1 ", text, flags=re.I)  # 110kW is power, not 110
    names = f"{make} {model}"
    skip = _NOISE | {w.lower() for w in re.findall(r"[A-Za-z0-9]+", f"{names} {names.replace('-', '')}")}
    skip |= set(re.findall(r"(?<=\d)[a-z]{3,}", model.lower()))  # "X70plus" is the "X70" whose variant says "Plus"
    seen: set[str] = set()
    words = [w for w in re.findall(r"\d+\.\d+[A-Za-z]?\b|[A-Za-z0-9]+", text)
             if w.lower() not in skip and not (w.lower() in seen or seen.add(w.lower()))]
    engine = sorted(w.lower() for w in words if _ENGINE.fullmatch(w))
    rest = sorted(w.lower() for w in words if not _ENGINE.fullmatch(w))
    return " ".join(words), " ".join(engine + rest)


def _trim_key(words: list[str]) -> str:
    """Trim words as a key, in trim()'s form: the engine size first, then the other words, each in order."""
    engine = sorted(w for w in words if _ENGINE.fullmatch(w))
    return " ".join(engine + sorted(w for w in words if not _ENGINE.fullmatch(w)))


def _fold(words: list[str], other: set[str]) -> list[str]:
    """One trim's words with neighbouring words joined wherever the other trim writes them as one word."""
    out, i = [], 0
    while i < len(words):
        for n in (3, 2):  # the longest join first
            piece = words[i:i + n]
            if (len(piece) == n and "".join(piece) in other and not any(_ENGINE.fullmatch(w) for w in piece)):
                out.append("".join(piece))
                i += n
                break
        else:
            out.append(words[i])
            i += 1
    return out


def folded_keys(advert_label: str, our_label: str) -> tuple[str, str]:
    """(advert key, our key) with words that one side writes apart and the other joins read the same way: the sites
    write "M Sport" and our catalogue "M-SPORT" (a hyphen is ignored, so "MSPORT"), "X Line" and "X-Line", "S Line" and
    "S-Line". Without this the same trim was never the same words (BMW X1 sDrive18i M Sport: 0 of ~30 matched, #712).
    Only joins that the other side actually writes, and never an engine size, so no two different trims meet.
    The same goes for a model joined to its number ("GLA200" and our "GLA 200"), and for the words that don't tell two
    cars apart when only one side says them (_OPTIONAL, _PLAIN_ENGINE; #1582)."""
    ad, ours = advert_label.lower().split(), our_label.lower().split()
    ad, ours = ([m[1] if (m := _JOINED.fullmatch(w)) and m[1] in other else w for w in words]
                for words, other in ((ad, ours), (ours, ad)))

    # A model number both state ("550") names the engine, so a size only one of them adds says nothing new. Two sizes
    # are always compared: a "LF 520 1.3" is no "LF 520 1.6".
    sized = [any(re.fullmatch(r"\d\.\d", w) for w in words) for words in (ad, ours)]
    numbered = not all(sized) and any(re.fullmatch(r"[1-9]\d0", w) for w in set(ad) & set(ours))

    def said(words, other):
        plain = _TECH.isdisjoint(other)
        return [w for w in words if w in other or not (_OPTIONAL.fullmatch(w) or (plain and w in _PLAIN_ENGINE)
                                                       or (numbered and re.fullmatch(r"\d\.\d", w)))]

    ad, ours = _fold(ad, set(ours)), _fold(ours, set(ad))
    return _trim_key(said(ad, ours)), _trim_key(said(ours, ad))


def same_trim(advert_key: str, our_key: str) -> bool:
    """An advert's trim key (trim()) names our car's: the same engine size, every trim word it states is one of ours
    (the catalogue often says more: "B4 DISC", "VVTI"), and at least one of them is a real trim word, not only an
    engine one ("1.5" or "2.4 GD-6" alone could be any trim). A derivative named by its engine alone ("FORTUNER
    2.4GD-6 R/B") is matched by an advert that states all of it. Whole words: GL is not GLX, and GLX AllGrip Pro is
    not GLX."""
    engine = lambda key: sorted(w for w in key.split() if _ENGINE.fullmatch(w))  # noqa: E731
    words = lambda key: {w for w in key.split() if not _ENGINE.fullmatch(w)}  # noqa: E731
    ad, ours = words(advert_key), words(our_key)
    if not ours and not ad:  # a model number names the trim ("E 220d", "320i"); an engine size ("1.5") never does (#1399)
        return engine(our_key) == engine(advert_key) and any(re.fullmatch(r"[1-9]\d0[a-z]?", w) for w in engine(our_key))
    return (bool(ours) and engine(advert_key) == engine(our_key) and ad <= ours
            and (bool(ad - _TECH) or ad == ours))


def same_trim_unsized(advert_key: str, our_key: str) -> bool:
    """An advert that states our trim but no engine size (#662: AutoTrader writes a 2019 Polo "2.0 GTI" as "GTI"):
    every trim word it states is one of ours and at least one is a real trim word (as same_trim), it states no
    engine size, and ours has one. Not exact (the engine isn't confirmed): a close match, labelled so."""
    engine = lambda key: [w for w in key.split() if _ENGINE.fullmatch(w)]  # noqa: E731
    words = lambda key: {w for w in key.split() if not _ENGINE.fullmatch(w)}  # noqa: E731
    ad, ours = words(advert_key), words(our_key)
    return (not engine(advert_key) and bool(engine(our_key)) and bool(ad) and ad <= ours and bool(ad - _TECH))


def matches_derivative(variant: str, derivative: str, make: str = "", model: str = "") -> bool:
    """The advert names our derivative's trim (same_trim). The same advertised trim only: an exact match also needs
    the fuel and gearbox confirmed and nothing stated that differs (with_trim)."""
    return same_trim(*folded_keys(trim(variant, make, model)[0], trim(derivative, make, model)[0]))


def catalogue_drive(code: Optional[str]) -> Optional[str]:
    """The catalogue's drive code (vehicle_specs `drive`) as an advert's drive: "4x2" or "4x4", else None."""
    return _CATALOGUE_DRIVE.get((code or "").strip().upper())


def summarise(listings: list[dict]) -> dict:
    """Figures with their denominators: `count` listings, of which `priced` have a price (the price figures) and
    `with_mileage` a mileage (the mileage figures), `verified` state our fuel and gearbox, and `unconfirmed` leave
    something unstated (a generation, drive or body: labelled, #519 review), so a figure never reads as all confirmed."""
    prices = sorted(x["price"] for x in listings if x["price"])
    kms = [x["mileage_km"] for x in listings if x["mileage_km"] is not None]
    priced = [x for x in listings if x["price"]]
    with_km = [x for x in listings if x["mileage_km"] is not None]
    return {
        "count": len(listings), "priced": len(priced), "with_mileage": len(with_km),
        "verified": sum(1 for x in listings if x.get("verified")),
        "unconfirmed": sum(1 for x in listings if x.get("unconfirmed")),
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


def _cached(key) -> dict | None:
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
        _cache.move_to_end(key)
        return hit[1]
    _cache.pop(key, None)
    return None


def criteria_for(sub: dict) -> Optional[Criteria]:
    """The criteria the app searches with for a submission (mobile useMarket / LiveListingsResults): the
    derivative's production years when known, else its year; its fuel and gearbox."""
    rng = sub.get("variant_manufacture_range") or {}
    yf, yt = _year(rng.get("min")), _year(rng.get("max"))
    own = _year(sub.get("year_of_production") or sub.get("year"))
    year = yf if yf and yt else own or yf
    if not year:
        return None
    return Criteria(*within_limit(year, yt if yf and yt else year, own), normalise_fuel(sub.get("fuel_type")),
                    normalise_transmission(sub.get("transmission")))


# Never Cars.co.za: many dealers put one car on both sites, and it would count twice (owner, 29 Dec 2026, #1607).
ESTIMATE_SOURCES = ("autotrader", "webuycars")


def _alnum(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


async def estimate_comparables(sub: dict, *, user_id: str = "", dealership_id: Optional[str] = None,
                               sources: Optional[dict] = None, drive_code: Optional[str] = None) -> list[dict]:
    """Adverts for this car within 3 years of its year for the market estimate (#371, owner's Option A): its own year
    first, and the 3 years either side only when its year has no exact advert (#1483). Per site,
    AutoTrader and WeBuyCars only: comparables()' exact set and nothing else (never its wider set, whose fuel or
    gearbox is unconfirmed). An exact advert may leave the generation, drive or body unstated (#518): its summary
    counts those as `unconfirmed`, and the estimate says so. `drive_code`: the catalogue's drive for the car, resolved
    from the submission itself (routes.live_listings._catalogue_drive, #519). A recent search is reused from the
    cache; otherwise the site is read now, through search(), so the dealer's own Live Listings rules apply (cache,
    failed-search pause, budgets, per-site limits). A site that can't be read, or has no such advert, is left out:
    the estimate then goes ahead without it. `sources`, when given, is filled with each site's status in words:
    adverts used, no exact matches, no asking prices, switched off or couldn't be read (#371 review)."""
    c = criteria_for(sub)
    year = _year(sub.get("year_of_production") or sub.get("year"))
    if not c or not year or not sub.get("make_name") or not sub.get("model_name"):
        return []

    first = own_year(c, year)

    async def one(source):
        # The app's own rules, so a search it made recently has exactly this key and is reused; the car's year first.
        names = site_names(source, sub.get("make_name"), sub.get("model_name"), sub.get("derivative_name"))
        if not names:
            return None
        make, model = names
        kw = dict(user_id=user_id, dealership_id=dealership_id, car_model=sub.get("model_name") or "", drive_code=drive_code)
        # The car's own year first, as the listings do (owner, 23 Dec 2026, #1483); adverts within ±3 years of it
        # (owner's decision, #371) only when that year has no exact advert.
        if first:
            own = await comparables(source, make, model, sub.get("derivative_name") or "", year, first, **kw)
            if own.get("status") != "ok" or own["summary"]["count"]:
                return own
        return await comparables(source, make, model, sub.get("derivative_name") or "", year, c, year_window=3, **kw)

    out = []
    status = sources if sources is not None else {}
    for source, r in zip(ESTIMATE_SOURCES, await asyncio.gather(*(one(s) for s in ESTIMATE_SOURCES),
                                                                  return_exceptions=True)):
        site = SITE_NAMES[source]
        if not isinstance(r, dict) or r.get("status") not in ("ok", "disabled"):
            status[site] = "couldn't be read"
        elif r["status"] == "disabled":
            status[site] = "switched off"
        elif not r["summary"]["count"]:
            status[site] = "no adverts stating this car's exact trim"
        else:
            status[site] = "adverts used" if r["summary"].get("priced") else "no asking prices"
            out.append({"source": r["source"], "site": r["site"], "fetched_at": r["fetched_at"],
                        "summary": r["summary"]})
    return out


def _remember(key, fetched: dict) -> None:
    _cache[key] = (time.monotonic(), fetched)
    _cache.move_to_end(key)
    while len(_cache) > CACHE_MAX:
        _cache.popitem(last=False)


async def _fetch(source: str, make: str, model: str, c: Criteria, submission_id: Optional[str] = None,
                 *, archive: bool = True) -> dict:
    with timed("source_read"):
        got = await asyncio.wait_for(_FETCH[source](make, model, c), DEADLINE_S)
    fetched_at = time.time()  # when the site answered: the observation's time, whenever it is stored
    listings, total, exact = got[0], got[1], len(got) > 2 and got[2] is True
    read = listings[:MAX_ROWS]  # the cap applies to the site as a whole, after its pages are put together
    unique = list({x["url"]: x for x in read}.values())  # the advert link is its identity; repeats count once
    left_out = {"duplicate": len(read) - len(unique), "other_vehicle": 0, "year": 0, "fuel_or_gearbox": 0}
    kept = []
    for x in unique:
        if not names_vehicle(x["url"], make, model, x["variant"]):
            left_out["other_vehicle"] += 1
        elif not (x["year"] and c.year_from <= x["year"] <= c.year_to):
            left_out["year"] += 1
        elif not fits(x, c):
            left_out["fuel_or_gearbox"] += 1
        else:
            kept.append({**x, "verified": criteria_verified(x, c)})
    # Every site ends its advert link with the advert's id. Pages can overlap (an advert moved while they were read),
    # so what counts is how many different adverts were read, not how many rows.
    ids = {x["url"].partition("?")[0].rstrip("/").rpartition("/")[2] for x in unique}
    complete = exact and len(ids) == total and left_out["other_vehicle"] == 0
    if archive and on_fresh_read is not None:
        try:  # storing is best effort: it never costs the dealer this answer
            # complete: authoritative proof that an advert missing from this read is missing from the site. The
            # site's own total (not a fallback count), every one of its results read and parsed (a malformed or
            # unlinked row is dropped by the parser, so the count falls short), and none of them another vehicle.
            on_fresh_read(source, make, model, c, kept, submission_id, complete=complete, observed_at=fetched_at)
        except Exception:
            logging.getLogger(__name__).exception("A fresh %s read could not be handed to storage", source)
    # The site's own total is reported as the site gave it; what we read, kept and left out is said beside it.
    return {"listings": kept, "total_on_site": total, "read": len(read), "left_out": left_out,
            "fetched_at": fetched_at, **({} if archive else {"_complete": complete})}


def local_wait_limit(max_requests: Optional[int] = None) -> int:
    """All callers waiting on local reads, including joiners, may use a quarter of API capacity."""
    if max_requests is None:
        max_requests = int(os.environ.get("MAX_CONCURRENT_REQUESTS", "200"))
    return max(1, max_requests // 4)


async def _admitted(source, make, model, c, submission_id, user_id, dealership_id, card, release):
    """Bound both active reads and the time spent waiting for a slot. Never retry a refused site."""
    try:
        slots = _slots.get()
    except LookupError:
        slots = asyncio.Semaphore(MAX_SEARCHES_IN_FLIGHT)
        _slots.set(slots)
    queued = slots.locked()
    started = time.monotonic()
    try:
        async with asyncio.timeout(min(CARD_WAIT_S if card else QUEUE_WAIT_S, DEADLINE_S)):
            await slots.acquire()
    except TimeoutError:
        stages.add("queue_wait", 429, (time.monotonic() - started) * 1000)
        raise Busy("Live listings are busy. Please try again shortly.") from None
    try:
        stages.add("queue_wait", 200, (time.monotonic() - started) * 1000)
        if not enabled():  # an operator may have stopped reads while this key waited
            raise Busy("Live listings are switched off. Open the search on the site instead.")
        remaining = DEADLINE_S - (time.monotonic() - started)
        if remaining <= 0:
            raise Busy("Live listings are busy. Please try again shortly.")
        # No await between releasing the hold and charging the same two budgets.
        release()
        net.charge_search(user_id, dealership_id)
        if not queued:
            return await _fetch(source, make, model, c, submission_id)
        # Only our shorter deadline is local congestion. A site timeout raised
        # before it expires still follows the normal site-failure path.
        deadline = asyncio.timeout(remaining)
        try:
            async with deadline:
                return await _fetch(source, make, model, c, submission_id)
        except TimeoutError:
            if not deadline.expired():
                raise
            raise Busy("Live listings are busy. Please try again shortly.") from None
    finally:
        slots.release()


def _finished(task, key, owner, release):
    release()
    _pending_by_user[owner] -= 1
    if not _pending_by_user[owner]:
        del _pending_by_user[owner]
    if _inflight.get(key) is task:
        _inflight.pop(key)


async def _shared_answer(check: Callable) -> tuple[str, Optional[dict]]:
    """A search in the shared queue mostly has its answer within a second or two, so the request waits for it. The app
    asks again only after a fixed 1.25 seconds or more, which was most of what a dealer waited (#1565).
    At most half of the market requests this server takes may wait at once. In a rush the others hear "not yet" at
    once, as all of them did before, so lists that are already there are still answered straight away."""
    global _shared_waits
    state, fetched = "pending", None
    if _shared_waits >= local_wait_limit() // 2:
        return state, fetched
    _shared_waits += 1
    try:
        end = time.monotonic() + SHARED_WAIT_S
        while state == "pending" and time.monotonic() < end:
            await asyncio.sleep(0.1)
            state, fetched = await check()
    finally:
        _shared_waits -= 1
    return state, fetched


async def search(source: str, make: str, model: str, c: Criteria, derivative: str = "", user_id: str = "",
                 dealership_id: Optional[str] = None, submission_id: Optional[str] = None, car_model: str = "",
                 drive_code: Optional[str] = None, *, card: bool = False, card_year: Optional[int] = None,
                 drive_lookup: Optional[asyncio.Task] = None, defer: bool = False, poll: bool = False,
                 lazy_drive: Optional[Callable] = None, dealer_search: bool = False) -> dict:
    """Listings for the vehicle on one site (make, model and the criteria), summarised for all of them
    (`summary`), the exact ones (`derivative_summary`) and the exact plus the unconfirmed same trim (`wider_summary`;
    see with_trim). `car_model`: the car's own model name as recorded, read for its generation, drive and body.
    `drive_code`: the catalogue's drive for the derivative, when known (describe).
    Never raises for a site's sake: anything that goes wrong becomes "unavailable" with the site link."""
    url = _SEARCH_URL[source](make, model, c)
    down = {"source": source, "site": SITE_NAMES[source], "status": "unavailable", "search_url": url}
    if not enabled():
        return {**down, "status": "disabled", "message": "Live listings are switched off on this server "
                f"(LIVE_LISTINGS_ENABLED). Open the search on {SITE_NAMES[source]} instead."}
    intent = {}
    if source == "carscoza" and cars_provider() == "apify":
        # A tile or older client can only join or reuse a result, including every wider range.
        if not net.queued():
            return {**down, "message": "Live listings require the market worker."}
        if card or not dealer_search:
            poll = True
        else:
            intent["dealer_search"] = True
    key = (source, make.lower(), model.lower(), c)
    if net.queued():
        # Never use a local hit or a local supplier fallback when shared coordination is selected.
        try:
            from services import market_queue
            snapshots = defer and os.getenv("MARKET_LOCAL_READS") == "1"
            with timed("market_dispatch"):
                if snapshots:
                    from services import market_snapshots
                    state, fetched = await market_snapshots.read_or_enqueue(source, make, model, c, user_id, dealership_id,
                                                                            poll=poll, **intent)
                else:
                    state, fetched = await market_queue.dispatch(source, make, model, c, user_id, dealership_id,
                                                                poll=poll, defer=defer, **intent)
            if state == "pending":
                with timed("market_wait"):
                    check = market_snapshots.read_or_enqueue if snapshots and intent else market_queue.dispatch
                    state, fetched = await _shared_answer(partial(
                        check, source, make, model, c, user_id, dealership_id, poll=True, **intent))
        except Exception as exc:
            logger.warning("Shared listings unavailable (%s)", type(exc).__name__)
            state, fetched = "unavailable", None
        if state == "pending":
            return {**down, "status": "pending", "retry_after_ms": 1250}
        if state == "daily_limit":
            return {**down, **_DAILY_LIMIT}
        if state != "ok" or fetched is None:
            return {**down, "reason": state, "message": "Live listings are unavailable right now. Try again shortly."}
    elif poll:
        return {**down, "message": "This search is no longer available."}
    else:
        fetched = _cached(key)
    cached = fetched is not None and not fetched.get("_fresh")
    if fetched is None:
        failed = _failed.get(key)
        if failed and time.monotonic() - failed[0] < FAILED_TTL_S:  # just failed: don't hammer the site
            return {**down, "message": failed[1]}
        task = _inflight.get(key)
        try:
            if sum(_waiters.values()) >= local_wait_limit():
                stages.add("queue_full", 429, 0)
                raise Busy("Live listings are busy. Please try again shortly.")
            if task is None:  # the first asker fetches; everyone asking the same meanwhile shares that fetch
                owner = user_id or "anonymous"
                if (len(_inflight) >= MAX_SEARCHES_IN_FLIGHT + MAX_SEARCHES_WAITING
                        or (_pending_by_user[owner] >= MAX_PENDING_PER_USER and len(_inflight) >= MAX_SEARCHES_IN_FLIGHT)):
                    stages.add("queue_full", 429, 0)
                    raise Busy("Live listings are busy. Please try again shortly.")
                release = net.reserve_search(owner, dealership_id)
                task = _inflight[key] = asyncio.create_task(
                    _admitted(source, make, model, c, submission_id, owner, dealership_id, card, release))
                _pending_by_user[owner] += 1
                task.add_done_callback(lambda done: _finished(done, key, owner, release))
            _waiters[key] = _waiters.get(key, 0) + 1
            try:
                fetched = await asyncio.shield(task)
            except asyncio.CancelledError:
                if _waiters.get(key, 0) <= 1 and not task.done():
                    if _inflight.get(key) is task:
                        del _inflight[key]  # a new caller must never join an abandoned queue entry
                    task.cancel()  # the last caller left: stop the work, don't finish it for nobody
                raise
            finally:
                _waiters[key] = _waiters.get(key, 1) - 1
                if _waiters[key] <= 0:
                    _waiters.pop(key, None)
            _remember(key, fetched)
            _failed.pop(key, None)
        except Busy as e:  # over a search budget or too many at once: said as such (reason), not a site's failure
            return {**down, "message": str(e), "reason": "busy"}
        except asyncio.CancelledError:
            raise
        except Exception as e:  # a site's failure (refusal, timeout, odd page) must never become a 500
            # A refusal (403/429/503, often bot protection on datacenter IPs) is told apart from a changed page.
            refused = isinstance(e, SiteUnavailable) and re.search(r"answered (403|429|503)|resting", str(e))
            reason = ("it took too long" if isinstance(e, asyncio.TimeoutError)
                      else "the site refused our request" if refused else "its page couldn't be read")
            message = f"Couldn't read {SITE_NAMES[source]}'s results right now ({reason})."
            # The dealer is told; so is the system log (#289), once an hour per site and cause: a site that changed
            # its page fails every lookup, and that must reach an admin, not only the people looking.
            from core.util import warn_once
            warn_once(logger, f"live_listings:{source}:{type(e).__name__}",
                      "Live listings: %s could not be read (%s)", SITE_NAMES[source], type(e).__name__)
            _failed[key] = (time.monotonic(), message)
            while len(_failed) > CACHE_MAX:
                _failed.pop(next(iter(_failed)))
            return {**down, "message": message}
    if lazy_drive is not None:
        drive_code = await lazy_drive()
    elif drive_lookup is not None:
        drive_code = await drive_lookup
    car = describe(derivative, make, model, car_model, drive_code)
    features = fetched.get("_features")
    # One car, one result set. Reuse only the wording comparison, never the
    # vehicle attributes or a dealer's final match on an individual advert.
    trim_cache = {}
    listings = [with_trim(x, make, model, car, c, prepared=features[i] if features else None, trim_cache=trim_cache)
                for i, x in enumerate(fetched["listings"])]
    freshness = {"local_observation": True, "older_observation": fetched["_older"]} if fetched.get("_local") else {}
    if fetched.get("_daily_limit"):
        freshness.update(_DAILY_LIMIT)
    if card:
        # Narrow only this caller's response, keeping common observations intact.
        if card_year:
            return {"status": "ok", "cached": cached, "fetched_at": fetched["fetched_at"],
                    "total_on_site": fetched["total_on_site"], **freshness, "figures": _card_figures(listings, card_year)}
        fields = ("year", "price", "match", "similar", "unconfirmed")
        return {"status": "ok", "car": car, "cached": cached, "fetched_at": fetched["fetched_at"],
                "total_on_site": fetched["total_on_site"], **freshness, "listings": [{field: row.get(field) for field in fields} for row in listings]}
    rank = {"exact": 0, "wider": 1}
    # Exact is a subset of wider, which is a subset of all. Each preserves
    # source order, so equal lengths mean identical rows, even for tied prices.
    exact = [x for x in listings if x["exact"]]
    wider = [x for x in listings if x["match"]]
    summary = summarise(listings)
    wider_summary = summary if len(wider) == len(listings) else summarise(wider)
    exact_summary = wider_summary if len(exact) == len(wider) else summarise(exact)
    return {"source": source, "site": SITE_NAMES[source], "status": "ok", "search_url": url, "criteria": c._asdict(),
            **freshness, "total_on_site": fetched["total_on_site"], "read": fetched.get("read"),
            "left_out": fetched.get("left_out"), "fetched_at": fetched["fetched_at"], "car": car, "cached": cached,
            "summary": summary, "derivative_summary": exact_summary, "wider_summary": wider_summary,
            "similar_summary": summarise([x for x in listings if x["similar"]]),
            "listings": sorted(listings, key=lambda x: (rank.get(x["match"], 2 if x["similar"] else 3), x["price"] or 0))}


def _any_exact(res: dict) -> bool:
    if "figures" in res:
        return bool(res["figures"]["count"] or res["figures"].get("other"))
    return any(x.get("match") == "exact" for x in res.get("listings") or [])


# Fewer adverts than this for the car's own year: the years beside it are read too (owner, 29 Dec 2026, #1603).
NEARBY_BELOW = 25
YEARS_BEFORE, YEARS_AFTER = 2, 1


def nearby_years(c: Criteria, car_year: int) -> Criteria:
    return c._replace(year_from=max(1950, car_year - YEARS_BEFORE),
                      year_to=min(date.today().year + 1, car_year + YEARS_AFTER))


def _own_first(have: dict, got: dict) -> dict:
    """A wider read's answer with everything read before it kept and first: neither a site's cap on one read (WeBuyCars
    gives 24 adverts) nor the next range of years drops an advert already read."""
    urls = {x["url"] for x in have["listings"]}
    rows = [*have["listings"], *(x for x in got["listings"] if x["url"] not in urls)]
    first, last = have["criteria"], got["criteria"]
    # Older first reads omit the total. Only an explicit null marks a limited sample.
    total = got.get("total_on_site")
    limited = have.get("total_on_site", total) is None or total is None
    out = {**got, "listings": rows, "fetched_at": min(have["fetched_at"], got["fetched_at"]),
           "total_on_site": None if limited else max(total, len(rows)),
           "criteria": {**last, "year_from": min(first["year_from"], last["year_from"]),
                        "year_to": max(first["year_to"], last["year_to"])}}
    if have.get("older_observation"):
        out["older_observation"] = True
    return out


MAX_YEARS = 15  # the widest range of years one search covers


def within_limit(year_from: int, year_to: int, car_year: Optional[int]) -> tuple[int, int]:
    """The years to search for a version: all of its production years, or for one sold for longer than MAX_YEARS the
    ones around the car's own year (the latest ones when it isn't known), never a refusal (#1499)."""
    if year_to - year_from <= MAX_YEARS:
        return year_from, year_to
    start = min(max(year_from, (car_year or year_to) - MAX_YEARS // 2), year_to - MAX_YEARS)
    return start, start + MAX_YEARS


def own_year(c: Criteria, car_year: Optional[int]) -> Optional[Criteria]:
    """The criteria search_own_year_first reads first, or None when it searches `c` as it is. The daily recheck keeps
    this one fresh, since the screens read it first."""
    if not car_year or c.year_from == c.year_to or not c.year_from <= car_year <= c.year_to:
        return None
    return c._replace(year_from=car_year, year_to=car_year)


async def search_own_year_first(source: str, make: str, model: str, c: Criteria, car_year: Optional[int],
                                **kw) -> dict:
    """search() for the car's own year first (owner, 23 Dec 2026, #1483). One search over every production year of a
    busy model was cut at MAX_ROWS: a 2023 Ranger Raptor's 2023-2026 search had 615 adverts, and only 7 of
    AutoTrader's 63 2023 Raptors were among the 75 read.

    Fewer than NEARBY_BELOW adverts for that year: 2 years before and 1 after are read too, listed after the car's own
    year (#1603) and marked `nearby`, so the pop-up never opens on another year's price. No exact advert in any of
    those: the production years, for "exact in other years" (#718). What has been read is answered as "pending" with its
    rows while the next years are on their way, and stands on its own if they can't be read. A tile only counts, so it
    reads no more once a read has an exact one. A car year outside the production years is searched as before."""
    if not car_year or not c.year_from <= car_year <= c.year_to:
        return await search(source, make, model, c, **kw)
    out = await search(source, make, model, own_year(c, car_year) or c, **kw)
    if out.get("status") != "ok":
        return out
    card, total, near = kw.get("card"), out.get("total_on_site"), nearby_years(c, car_year)
    if out.get("reason") == "daily_limit":
        return out
    if (source == "carscoza" and total is None and (out.get("read") or 0) >= CARS_SAMPLE_SIZE
            and _any_exact(out)):
        return out
    # With a capped sample the number read can justify widening, never a site-wide count.
    few = "total_on_site" in out and (total or 0) < NEARBY_BELOW
    steps = [near] if few else []
    if own_year(c, car_year) and not (few and near.year_from <= c.year_from and c.year_to <= near.year_to):
        steps.append(c)  # unless the years beside it hold every production year
    for i, years in enumerate(steps):
        production = i > 0 or not few
        if _any_exact(out) and (card or production):
            break
        # A poll of the first read starts (or joins) the next: it was never requested before (market_queue.dispatch).
        got = await search(source, make, model, years, **{**kw, "poll": False})
        if got.get("status") != "ok":
            if got.get("reason") == "daily_limit" and not card and out["listings"]:
                return {**out, **_DAILY_LIMIT}
            if card and source == "carscoza" and cars_provider() == "apify" and got.get("status") != "pending":
                return out
            if card or not out["listings"]:
                return got
            return {**out, "status": "pending", "retry_after_ms": got["retry_after_ms"]} if got["status"] == "pending" else out
        out = got if card else _own_first(out, got)
        if not card and few and not (production and _any_exact(out)):
            out["nearby"] = True
        if out.get("reason") == "daily_limit":
            break
    return out


def _card_figures(listings: list[dict], year: int) -> dict:
    """The opening tile, equivalent to useMarket's filters. Never use the broad search median.
    Older app builds and interactive popups can still ask for rows from the same full search."""
    exact, close, similar, unstated = 0, 0, 0, 0
    prices, other = [], []
    for row in listings:
        match = row["match"]
        if row["year"] != year:
            if match == "exact" and row["year"]:
                other.append(row["year"])
        elif match == "exact":
            exact += 1
            if row.get("unconfirmed"):
                unstated += 1
            if row.get("price"):
                prices.append(row["price"])
        elif match == "wider":
            close += 1
        elif row["similar"]:
            similar += 1
    # Prices are positive whole rand. Match Math.round for medians ending in half a rand.
    return {"year": year, "count": exact, "close": close, "similar": similar, "unstated": unstated,
            "price": math.floor(statistics.median(prices) + 0.5) if prices else None,
            "other": {"n": len(other), "from": min(other), "to": max(other)} if other else None}


def describe(derivative: str, make: str = "", model: str = "", car_model: str = "",
             drive_code: Optional[str] = None) -> dict:
    """Our car's trim (label and key), generation, drive, body type, load and doors, read as an advert's are, from its
    derivative and its model names (the car's own `car_model` as recorded, e.g. "Golf VII", and the site's).
    `drive_code`: the catalogue's drive for the derivative ("F", "R", "FR", or "4x2"/"4x4"); when known and the words
    don't say, it is the car's drive, so a 4x4 and a 4x2 are never one car. Words that state the other drive win
    over nothing: the drive is then unknown (#519 review). Unknown catalogue drive: the words', as before."""
    engine = {}
    if engine_words.reads(make):
        derivative, engine = engine_words.read(derivative, make, model)
    label, key = trim(derivative, make, model)
    got = {**attributes(derivative, car_model, model), **engine}
    known, said = catalogue_drive(drive_code), got["drive"]
    return {"trim": label, "trim_key": key, **got, "drive": said if not known else (known if said in (None, known) else None)}


def advert_features(x, make, model):
    """Site-only features. The private derivative and catalogue drive never enter this structure."""
    variant, engine = x.get("variant") or "", {}
    if engine_words.reads(make):
        variant, engine = engine_words.read(variant, make, model)
    label, key = trim(variant, make, model)
    got = {**attributes(variant, x.get("body") or "", urlsplit(x.get("url") or "").path), **engine}
    return label, key, got


def _sized_alike(ad: str, ours: str) -> tuple[str, str]:
    """Two trims known to have the same engine, where only one says its size: both say it."""
    sizes = [[w for w in label.split() if _ENGINE.fullmatch(w)] for label in (ad, ours)]
    if bool(sizes[0]) == bool(sizes[1]):
        return ad, ours
    return " ".join([*sizes[1], ad]), " ".join([*sizes[0], ours])


def with_trim(x: dict, make: str, model: str, car: dict, c: Criteria, *, prepared=None, trim_cache=None) -> dict:
    """An advert with its trim, attributes (from its variant, its body and its link) and how it compares with our
    car (`match`):
    - None: another trim (same_trim; or we have none), or a stated generation, drive, body, load or doors that differ
      from ours.
    - "exact": the same trim, its fuel and gearbox stated and the same as ours, and nothing it states differs. A
      generation, drive or body that the advert or our car doesn't state doesn't stop the match (owner, 7 December
      2026, #518: sites rarely state a generation, so the stricter rule left almost every car with nothing); it is
      named in `unconfirmed` so the app can say so.
    - "wider": the same advertised trim, but its fuel or gearbox isn't stated, or (#662) it states our trim words but
      no engine size (same_trim_unsized; `unconfirmed` then names "engine"): a close match, never part of the default
      figures, only counted and shown as close, labelled as such.
    `exact` (match == "exact") is kept for older app builds."""
    label, key, got = prepared or advert_features(x, make, model)
    match, unconfirmed = None, []
    same_engine = engine_words.same_engine(got, car)
    pair = _sized_alike(label, car["trim"]) if same_engine else (label, car["trim"])
    comparison = trim_cache.get(pair) if trim_cache is not None else None
    if comparison is None:
        akey, okey = folded_keys(*pair)
        # A car named by its engine alone is matched by an advert that says no more.
        sized = same_trim(akey, okey) or bool(akey and akey == okey and (same_engine or engine_words.reads(make)))
        unsized = not sized and same_trim_unsized(akey, okey)
        if trim_cache is not None:
            trim_cache[pair] = (akey, okey, sized, unsized)
    else:
        akey, okey, sized, unsized = comparison
    # A fuel or gearbox the advert states and that differs from ours is another car, never "not stated" (#663 review).
    fuel, box = normalise_fuel(x.get("fuel")), normalise_transmission(x.get("transmission"))
    contradicts = bool((c.fuel and fuel and fuel != c.fuel) or (c.transmission and box and box != c.transmission))
    if ((sized or unsized) and not contradicts
            and not any(_differs(a, car[a], got[a]) for a in got)):
        unconfirmed = [name for name, ok in (
            ("engine", not unsized and not engine_words.says_more(got, car)),
            ("fuel", c.fuel and fuel == c.fuel),
            ("gearbox", c.transmission and box == c.transmission),
            *((a, car[a] and got[a]) for a in _REQUIRED)) if not ok]
        match = "wider" if {"engine", "fuel", "gearbox"} & set(unconfirmed) else "exact"
    similar = match is None and similar_trim(akey, okey, x, c, car, got, same_engine)
    if similar:  # what a similar advert leaves unstated (a generation, drive or body), said as for an exact one
        unconfirmed = [a for a in _REQUIRED if not (car[a] and got[a])]
    return {**x, "trim": label, "trim_key": key, **got, "match": match, "unconfirmed": unconfirmed,
            "exact": match == "exact", "similar": similar}


def _designations(key: str) -> set[str]:
    """A trim key's engine designations: words that carry both letters and digits and are not an engine size ("sdrive18i",
    "320i", "m35i"): a different one is a different engine, whatever the trim."""
    return {w for w in key.split() if re.search(r"\d", w) and re.search(r"[a-z]", w) and not _ENGINE.fullmatch(w)}


def similar_trim(akey: str, okey: str, x: dict, c: Criteria, car: dict, got: dict, same_engine: bool = False) -> bool:
    """An advert that is not this car's trim but is a fair car to compare with (owner, 9 Dec 2026, #712: matching exact
    trims alone left cars with nothing to compare): the same make and model (the search), the fuel and gearbox we
    searched stated and the same, the same engine size and engine designation ("sDrive18i" is not "sDrive20i"), and
    nothing it states about generation, drive, body, load or doors differing from ours. Only its trim differs. Labelled
    "similar" everywhere; never part of an exact or close figure, and never used in the market estimate. `same_engine`:
    both state the same power or engine code (engine_words)."""
    if not okey or not akey:  # a car or an advert with no trim words has nothing to be similar by
        return False
    engine = lambda key: sorted(w for w in key.split() if _ENGINE.fullmatch(w))  # noqa: E731
    tech = lambda key: {w for w in key.split() if w in _TECH}  # noqa: E731
    a_eng, o_eng, a_des, o_des = engine(akey), engine(okey), _designations(akey), _designations(okey)
    # An affirmative engine identity, stated by both: the same engine size or the same designation. Two cars that
    # state neither ("GLX" and "GL") say nothing about their engines, so are not similar (#713 review).
    if not (same_engine or (o_eng and a_eng == o_eng) or (o_des and a_des == o_des)):
        return False
    if a_eng != o_eng or a_des != o_des:  # and neither may state an engine size or designation the other doesn't
        return False
    if tech(akey) != tech(okey):  # contradictory (or one-sided) engine technology: TSI is not MPI, turbo is not not
        return False
    if any(_differs(a, car[a], got[a]) for a in got):
        return False
    # Both the fuel and the gearbox we searched, stated by the advert and the same: nothing missing counts as the same.
    return bool(c.fuel and c.transmission and normalise_fuel(x.get("fuel")) == c.fuel
                and normalise_transmission(x.get("transmission")) == c.transmission)


async def comparables(source: str, make: str, model: str, derivative: str, year: int, c: Criteria, *,
                      year_window: int = 0, user_id: str = "", dealership_id: Optional[str] = None,
                      car_model: str = "", drive_code: Optional[str] = None) -> dict:
    """Comparable adverts on one site, for a year within `year_window` of ours. Shared by live listings and the market
    estimate (#371). The contract:
    - `listings` / `summary`: the verified exact comparables only (with_trim: match "exact"). Default figures and
      estimates use these and nothing else; none means no figure.
    - `wider_listings` / `wider_summary`: those plus the same advertised trim with an unconfirmed fuel, gearbox,
      generation, drive or body (match "wider", each with `unconfirmed`). Only for a view the dealer chooses to
      widen to, always labelled as wider; never a default figure or an estimate.
    Reads through search(), so its cache, failed-search pause, budgets and per-site limits apply. `make`/`model` are the site's own names, as for search(); `car_model` the car's own;
    `drive_code` the catalogue's drive (describe)."""
    empty = {"source": source, "site": SITE_NAMES[source], "listings": [], "summary": summarise([]),
             "wider_listings": [], "wider_summary": summarise([]),
             "car": describe(derivative, make, model, car_model, drive_code)}
    res = await search(source, make, model, c, derivative, user_id=user_id, dealership_id=dealership_id,
                       car_model=car_model, drive_code=drive_code)
    if res.get("status") != "ok":
        return {**empty, **{k: v for k, v in res.items() if k not in ("listings", "summary")}}
    near = [x for x in res["listings"] if x["match"] and x["year"] and abs(x["year"] - year) <= year_window]
    rows = [x for x in near if x["match"] == "exact"]
    return {**empty, "status": "ok", "search_url": res["search_url"], "fetched_at": res["fetched_at"],
            "total_on_site": res["total_on_site"], "listings": rows, "summary": summarise(rows),
            "wider_listings": near, "wider_summary": summarise(near)}
