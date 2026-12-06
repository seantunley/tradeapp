"""#377: live listings match the car's exact model. Each advert's trim (whole words, engine size included),
generation, drive, body and doors are read. Only an advert of the same trim whose fuel, gearbox, generation, drive and
body are all stated, by it and by our car, and the same is exact; the same advertised trim with any of those unstated
is "wider" (never a default figure); a stated difference is another vehicle. comparables() gives the estimate the
exact adverts of the car's year and their figures, the wider set apart, and never reads a link-only site. The owner's
example: a 2021 Suzuki Jimny 1.5 GLX among GA and GL trims, a Gen 3 and a 2026. Never calls the sites."""
import asyncio
from collections import OrderedDict, deque

import pytest

from services import live_listings as ll
from services import live_listings_net as net

C = ll.Criteria(2018, 2026)
AT = "https://www.autotrader.co.za/car-for-sale/suzuki/{}/{}"
HILUX = "https://www.autotrader.co.za/car-for-sale/toyota/hilux/x/{}"
DM = ll.Criteria(2018, 2026, "Diesel", "Manual")


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    for mod, name, value in ((ll, "_cache", OrderedDict()), (ll, "_inflight", {}), (ll, "_failed", {}),
                             (ll, "_waiters", {}), (net, "_budgets", {}), (net, "_blocked_until", {}),
                             (net, "_global", deque())):
        monkeypatch.setattr(mod, name, value)
    monkeypatch.setattr(ll, "LINK_ONLY", frozenset({"carscoza"}))
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "true")


def _ad(year, variant, price, n, path="jimny"):
    return ll._listing(year=year, variant=variant, price=price, mileage=40000 + n, colour="White", location="Durban",
                       url=AT.format(path, n), site="autotrader")


def _hilux(variant, price, fuel="Diesel", gearbox="Manual", year=2021, body=None):
    return ll._listing(year=year, variant=variant, price=price, mileage=60000, colour="White", location="Durban",
                       url=HILUX.format(price), fuel=fuel, transmission=gearbox, body=body, site="autotrader")


JIMNY = [_ad(2021, "1.5 GLX", 300000, 1), _ad(2021, "1.5 GLX Auto", 320000, 2), _ad(2026, "1.5 GLX", 420000, 3),
         _ad(2021, "1.5 GL", 260000, 4), _ad(2021, "1.5 GA", 240000, 5), _ad(2018, "1.3 JX", 150000, 6, "jimny-gen-3")]
# A 2021 Hilux 2.8 GD-6 Raider 4x4 double cab, generation 8, diesel manual: only the first is it, confirmed.
RAIDER = [_hilux("2.8 GD-6 Raider 4x4 Double Cab Gen 8", 600000),
          _hilux("2.8 GD-6 Raider 4x2 D/C Mk VIII", 450000),           # 4x2 is another vehicle
          _hilux("2.8 GD-6 Raider 4x4 S/C Gen 8", 480000),             # single cab is another vehicle
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 7", 400000),             # generation 7 is another vehicle
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 8", 610000, fuel=None),  # fuel not stated
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 8", 620000, gearbox=None),  # gearbox not stated
          _hilux("2.8 GD-6 Raider 4x4 D/C", 630000),                   # generation not stated
          _hilux("2.8 GD-6 Raider Gen 8", 640000, body="Double Cab"),  # drive not stated (body from the site's field)
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 8", 650000, year=2019)]  # outside the car's year


def _serve(monkeypatch, rows):
    calls = []

    async def fetch(make, model, c):
        calls.append(model)
        return list(rows), len(rows)
    monkeypatch.setitem(ll._FETCH, "autotrader", fetch)
    return calls


def test_trim_and_attributes_are_read_from_the_advert():
    assert ll.trim("1.5 GLX", "Suzuki", "Jimny") == ("1.5 GLX", "1.5 glx")
    assert ll.trim("Jimny 1.5 GLX A/T", "Suzuki", "Jimny")[1] == "1.5 glx"           # model, gearbox left out
    assert ll.trim("GLX 1.5")[1] == ll.trim("1.5 GLX auto")[1]                        # word order doesn't matter
    assert ll.generation("1.3 JX Gen 3") == "Gen 3"
    assert ll.generation("1.3 JX", "/car-for-sale/suzuki/jimny-gen-3/1.3-jx/6") == "Gen 3"  # from the advert's link
    # One form, whatever the wording: Gen 3, Generation 3, Mk 3, MkIII, Mark III and a bare III are one generation.
    for words in ("Gen 3", "Generation 3", "Mk 3", "MkIII", "Mark III", "Jimny III", "gen-3"):
        assert ll.generation(words) == "Gen 3", words
    assert ll.generation("Golf 2.0 GTI Mk7") == ll.generation("Golf GTI MkVII") == "Gen 7"
    assert ll.generation("Raider X", "2.0 V", "1.5 GLX", "/car-for-sale/suzuki/jimny/1.5-glx/1") is None  # trim letters
    assert ll.trim("1.3 JX Gen 3")[1] == "1.3 jx"                                     # the generation is not a trim word
    a = ll.attributes("2.8 GD-6 Raider 4x4 D/C 4-door")
    assert a == {"generation": None, "drive": "4x4", "body_type": "Double cab", "doors": "4dr"}
    assert ll.attributes("1.0 TSI Comfortline 5dr Hatch", "Polo")["body_type"] == "Hatch"
    assert ll.attributes("2.4 GD-6 SR 4x2 S/C")["drive"] == "4x2"
    assert ll.trim("2.8 GD-6 Raider 4x4 D/C")[1] == ll.trim("2.8 GD-6 Raider 4x2 S/C")[1]  # read apart, not as trim


def test_gl_never_matches_glx():
    assert not ll.matches_derivative("1.5 GL", "1.5 GLX")
    assert not ll.matches_derivative("1.5 GLX", "1.5 GL")
    assert not ll.matches_derivative("1.5 GA", "1.5 GLX")
    assert not ll.matches_derivative("1.5 GLX AllGrip Pro", "1.5 GLX")                # a higher trim is not ours
    assert not ll.matches_derivative("1.3 GLX", "1.5 GLX")                            # engine size must match
    assert ll.matches_derivative("Jimny 1.5 GLX auto", "1.5 GLX A/T", "Suzuki", "Jimny")


def test_exact_needs_fuel_gearbox_generation_drive_and_body_confirmed(monkeypatch):
    _serve(monkeypatch, RAIDER)
    # The generation is in the car's model name only ("Hilux Mk 8"), not in its derivative.
    out = asyncio.run(ll.search("autotrader", "Toyota", "Hilux", DM, "2.8 GD-6 Raider 4x4 D/C", car_model="Hilux Mk 8"))
    assert out["car"] == {"trim": "2.8 GD 6 Raider", "trim_key": "2.8 6 gd raider", "generation": "Gen 8",
                          "drive": "4x4", "body_type": "Double cab", "doors": None}
    by_price = {x["price"]: x for x in out["listings"]}
    assert {p for p, x in by_price.items() if x["match"] == "exact"} == {600000, 650000}
    assert {p for p, x in by_price.items() if x["match"] is None} == {450000, 480000, 400000}  # 4x2, S/C, Gen 7
    assert {p: x["unconfirmed"] for p, x in by_price.items() if x["match"] == "wider"} == {
        610000: ["fuel"], 620000: ["gearbox"], 630000: ["generation"], 640000: ["drive"]}
    assert all(x["exact"] == (x["match"] == "exact") for x in out["listings"])         # older app builds
    assert out["derivative_summary"]["count"] == 2 and out["wider_summary"]["count"] == 6
    assert [x["match"] for x in out["listings"]][:2] == ["exact", "exact"]             # exact first, then wider


def test_two_unknown_generations_are_not_a_match(monkeypatch):
    _serve(monkeypatch, JIMNY)
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", C, "1.5 GLX"))
    assert out["car"]["generation"] is None
    by_price = {x["price"]: x for x in out["listings"]}
    assert not any(x["exact"] for x in out["listings"])                               # nothing is confirmed
    assert {p for p, x in by_price.items() if x["match"] == "wider"} == {300000, 320000, 420000}  # GLX, labelled wider
    assert "generation" in by_price[300000]["unconfirmed"] and "fuel" in by_price[300000]["unconfirmed"]
    assert by_price[150000]["generation"] == "Gen 3" and by_price[150000]["match"] is None
    assert by_price[260000]["match"] is None and by_price[240000]["match"] is None    # GL and GA
    assert out["derivative_summary"]["count"] == 0 and out["wider_summary"]["count"] == 3


def test_a_stated_generation_never_matches_an_unstated_one(monkeypatch):
    _serve(monkeypatch, [_ad(2016, "1.3 JX", 150000, 6, "jimny-gen-3"), _ad(2016, "1.3 JX", 170000, 7),
                         _ad(2016, "1.3 JX", 190000, 8, "jimny-gen-4")])
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", ll.Criteria(2010, 2018), "1.3 JX Mk III"))
    assert out["car"]["generation"] == "Gen 3"                                        # Mk III and Gen 3 are one form
    match = {x["price"]: x["match"] for x in out["listings"]}
    assert match == {150000: "wider", 170000: "wider", 190000: None}                   # Gen 4 is another vehicle
    assert "generation" not in out["listings"][0]["unconfirmed"]                      # the Gen 3 one: confirmed


def test_a_car_without_a_trim_has_no_comparables(monkeypatch):
    _serve(monkeypatch, JIMNY)
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", C, ""))
    assert out["car"]["trim_key"] == "" and all(x["match"] is None for x in out["listings"])
    assert out["derivative_summary"]["count"] == 0 and out["wider_summary"]["count"] == 0


def test_comparables_are_the_verified_adverts_of_the_cars_year_with_the_wider_set_apart(monkeypatch):
    calls = _serve(monkeypatch, RAIDER)
    args = ("autotrader", "Toyota", "Hilux", "2.8 GD-6 Raider 4x4 D/C", 2021, DM)
    own = asyncio.run(ll.comparables(*args, car_model="Hilux Mk 8"))
    assert own["status"] == "ok" and [x["price"] for x in own["listings"]] == [600000]
    assert own["summary"]["price"] == {"min": 600000, "max": 600000, "avg": 600000, "median": 600000}
    assert sorted(x["price"] for x in own["wider_listings"]) == [600000, 610000, 620000, 630000, 640000]
    assert own["wider_summary"]["count"] == 5
    near = asyncio.run(ll.comparables(*args, year_window=2, car_model="Hilux Mk 8"))
    assert [x["price"] for x in near["listings"]] == [600000, 650000]                  # the 2019 only when asked for
    # Without the model's generation, nothing is confirmed: no figure, only the wider set (the Gen 7 among it now).
    unknown = asyncio.run(ll.comparables(*args))
    assert unknown["listings"] == [] and unknown["summary"]["price"] is None
    assert sorted(x["price"] for x in unknown["wider_listings"]) == [400000, 600000, 610000, 620000, 630000, 640000]
    assert calls == ["Hilux"]                                                          # one site read, then the cache


def test_comparables_never_reads_a_link_only_site(monkeypatch):
    fetched = []

    async def fetch(make, model, c):
        fetched.append(1)
        return [], 0

    async def no_requests(*a, **kw):
        raise AssertionError("a link-only site must never be requested")
    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)
    monkeypatch.setattr(net, "fetch", no_requests)
    out = asyncio.run(ll.comparables("carscoza", "Suzuki", "Jimny", "1.5 GLX", 2021, C))
    assert out["status"] == "link" and out["listings"] == [] and out["summary"]["count"] == 0
    assert out["wider_listings"] == [] and out["search_url"].startswith("https://www.cars.co.za/") and fetched == []


def test_comparables_passes_on_why_a_site_couldnt_be_read(monkeypatch):
    async def down(make, model, c):
        raise ll.SiteUnavailable("the site answered 503")
    monkeypatch.setitem(ll._FETCH, "autotrader", down)
    out = asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))
    assert out["status"] == "unavailable" and "refused" in out["message"] and out["listings"] == []
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "false")
    assert asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))["status"] == "disabled"
