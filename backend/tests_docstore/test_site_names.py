"""The server names a car on each site exactly as the app does (#1582), for the market estimate's own searches. The answers
come from the app (mobile/__tests__/siteNamesShared.test.ts writes and checks the fixture)."""
import asyncio
import gzip
import hashlib
import json
import time
from pathlib import Path

import pytest

from services import live_listings as ll
from services.site_names import site_names

SITES = ("autotrader", "webuycars")
APP = json.loads((Path(__file__).parent / "fixtures/site_names.json").read_text(encoding="utf-8"))
SPORT = {"make_name": "LAND ROVER", "model_name": "RANGE ROVER", "derivative_name": "RANGE ROVER SPORT 3.0D SE (190KW)",
         "year": 2019, "fuel_type": "Diesel", "transmission": "Automatic"}
C200 = {"make_name": "MERCEDES-BENZ", "model_name": "C CLASS", "derivative_name": "C200 A/T (W206)", "year": 2021,
        "fuel_type": "Petrol", "transmission": "Automatic"}


def _named(make, model, derivative):
    return ["|".join(n) if (n := site_names(site, make, model, derivative)) else None for site in SITES]


@pytest.mark.parametrize("make, model, derivative, autotrader, webuycars", APP["cases"])
def test_a_car_has_the_apps_names(make, model, derivative, autotrader, webuycars):
    assert _named(make, model, derivative) == [autotrader, webuycars]


def test_every_car_in_the_catalogue_has_the_apps_names():
    rows = json.loads(gzip.decompress((Path(__file__).parents[1] / "vehicle_specs_kredo.json.gz").read_bytes()))
    cars = list(dict.fromkeys((r["make"], r["model"], r["derivative"]) for r in rows))
    lines = ["\t".join(x or "" for x in (*car, *_named(*car))) for car in cars]
    assert (len(cars), hashlib.sha256("\n".join(lines).encode()).hexdigest()) == (APP["cars"], APP["sha256"])


@pytest.fixture
def asked(monkeypatch):
    """What the estimate asks each site for, with every read answered by nothing."""
    seen = []

    def site(name):
        async def fetch(make, model, c):
            seen.append((name, make, model))
            return [], 0, True
        return fetch

    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "1")
    monkeypatch.setattr(ll, "_FETCH", {name: site(name) for name in SITES})
    monkeypatch.setattr(ll, "on_fresh_read", None)
    monkeypatch.setattr(ll, "_cache", type(ll._cache)())
    monkeypatch.setattr(ll, "_failed", type(ll._failed)())
    return seen


def test_with_nothing_cached_the_estimate_asks_for_the_right_car(asked):
    asyncio.run(ll.estimate_comparables(SPORT, user_id="names-1"))
    assert set(asked) == {("autotrader", "Land Rover", "Range Rover Sport"), ("webuycars", "Land Rover", "Range Rover Sport")}


@pytest.mark.parametrize("order", [1, -1])
def test_another_makes_recent_search_is_never_taken_for_the_cars_own(asked, order):
    """A C200 took the figures of a Mercedes-AMG C-Class when that had been searched first."""
    c = ll.own_year(ll.criteria_for(C200), 2021) or ll.criteria_for(C200)
    advert = {"url": "https://www.autotrader.co.za/car-for-sale/mercedes-benz/c-class/c200/1", "variant": "C200", "year": 2021,
              "price": 700000, "mileage_km": 40000, "fuel": "Petrol", "transmission": "Automatic", "body": None, "colour": None,
              "verified": True}
    kept = {"listings": [advert], "fetched_at": time.time(), "total_on_site": 1, "read": 1, "left_out": {}}
    for make in ("mercedes-amg", "mercedes-benz")[::order]:
        ll._cache[("autotrader", make, "c-class", c)] = (time.monotonic(), {**kept, "listings": kept["listings"] if make == "mercedes-benz" else []})
    got = asyncio.run(ll.estimate_comparables(C200, user_id=f"names-2{order}"))
    assert [(r["source"], r["summary"]["count"]) for r in got] == [("autotrader", 1)]
    assert not [a for a in asked if a[0] == "autotrader"]  # the car's own search was reused
