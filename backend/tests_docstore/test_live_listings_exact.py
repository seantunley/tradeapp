"""#377: live listings match the car's exact model. Each advert's trim (whole words, engine size included) and
generation are read; only adverts of the car's own trim and generation count as exact; comparables() gives the
estimate the exact adverts of the car's year and their figures, and never reads a link-only site. The owner's
example throughout: a 2021 Suzuki Jimny 1.5 GLX among GA and GL trims, a Gen 3 and a 2026. Never calls the sites."""
import asyncio
from collections import OrderedDict, deque

import pytest

from services import live_listings as ll
from services import live_listings_net as net

C = ll.Criteria(2018, 2026)
AT = "https://www.autotrader.co.za/car-for-sale/suzuki/{}/{}"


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


JIMNY = [_ad(2021, "1.5 GLX", 300000, 1), _ad(2021, "1.5 GLX Auto", 320000, 2), _ad(2026, "1.5 GLX", 420000, 3),
         _ad(2021, "1.5 GL", 260000, 4), _ad(2021, "1.5 GA", 240000, 5), _ad(2018, "1.3 JX", 150000, 6, "jimny-gen-3")]


def _serve(monkeypatch, rows):
    calls = []

    async def fetch(make, model, c):
        calls.append(model)
        return list(rows), len(rows)
    monkeypatch.setitem(ll._FETCH, "autotrader", fetch)
    return calls


def test_trim_and_generation_are_read_from_the_advert():
    assert ll.trim("1.5 GLX", "Suzuki", "Jimny") == ("1.5 GLX", "1.5 glx")
    assert ll.trim("Jimny 1.5 GLX A/T", "Suzuki", "Jimny")[1] == "1.5 glx"           # model, gearbox left out
    assert ll.trim("GLX 1.5")[1] == ll.trim("1.5 GLX auto")[1]                        # word order doesn't matter
    assert ll.generation("1.3 JX Gen 3") == "Gen 3"
    assert ll.generation("1.3 JX", "/car-for-sale/suzuki/jimny-gen-3/1.3-jx/6") == "Gen 3"  # from the advert's link
    assert ll.generation("Golf 2.0 GTI Mk7") == ll.generation("Golf GTI MkVII") == "Mk 7"
    assert ll.generation("1.5 GLX", "/car-for-sale/suzuki/jimny/1.5-glx/1") is None
    assert ll.trim("1.3 JX Gen 3")[1] == "1.3 jx"                                     # the generation is not a trim word


def test_gl_never_matches_glx():
    assert not ll.matches_derivative("1.5 GL", "1.5 GLX")
    assert not ll.matches_derivative("1.5 GLX", "1.5 GL")
    assert not ll.matches_derivative("1.5 GA", "1.5 GLX")
    assert not ll.matches_derivative("1.5 GLX AllGrip Pro", "1.5 GLX")                # a higher trim is not ours
    assert not ll.matches_derivative("1.3 GLX", "1.5 GLX")                            # engine size must match
    assert ll.matches_derivative("Jimny 1.5 GLX auto", "1.5 GLX A/T", "Suzuki", "Jimny")


def test_the_jimny_example_counts_only_the_cars_own_trim_and_generation(monkeypatch):
    _serve(monkeypatch, JIMNY)
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", C, "1.5 GLX"))
    assert out["car"] == {"trim": "1.5 GLX", "trim_key": "1.5 glx", "generation": None}
    by_price = {x["price"]: x for x in out["listings"]}
    assert {p for p, x in by_price.items() if x["exact"]} == {300000, 320000, 420000}  # GLX, any year; no GL/GA/Gen 3
    assert by_price[150000]["generation"] == "Gen 3" and by_price[150000]["trim"] == "1.3 JX"
    assert by_price[320000]["trim"] == "1.5 GLX" and by_price[260000]["trim_key"] == "1.5 gl"
    assert [x["year"] for x in out["listings"]] == [2021, 2021, 2026, 2018, 2021, 2021]  # exact first, then by price
    assert out["derivative_summary"]["count"] == 3 and out["summary"]["count"] == 6


def test_a_car_of_an_older_generation_matches_only_that_generation(monkeypatch):
    _serve(monkeypatch, [_ad(2016, "1.3 JX", 150000, 6, "jimny-gen-3"), _ad(2016, "1.3 JX", 170000, 7)])
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", ll.Criteria(2010, 2018), "1.3 JX Gen 3"))
    assert out["car"]["generation"] == "Gen 3"
    assert [x["price"] for x in out["listings"] if x["exact"]] == [150000]            # not stated is not Gen 3


def test_comparables_are_the_exact_adverts_of_the_cars_year_with_their_figures(monkeypatch):
    calls = _serve(monkeypatch, JIMNY)
    own = asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))
    wider = asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C, year_window=5))
    assert own["status"] == "ok" and [x["price"] for x in own["listings"]] == [300000, 320000]
    assert own["summary"]["price"] == {"min": 300000, "max": 320000, "avg": 310000, "median": 310000}
    assert [x["price"] for x in wider["listings"]] == [300000, 320000, 420000]        # the 2026 only when asked for
    assert wider["summary"]["price"]["median"] == 320000
    assert calls == ["Jimny"]                                                          # one site read, then the cache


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
    assert out["search_url"].startswith("https://www.cars.co.za/") and fetched == []


def test_comparables_passes_on_why_a_site_couldnt_be_read(monkeypatch):
    async def down(make, model, c):
        raise ll.SiteUnavailable("the site answered 503")
    monkeypatch.setitem(ll._FETCH, "autotrader", down)
    out = asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))
    assert out["status"] == "unavailable" and "refused" in out["message"] and out["listings"] == []
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "false")
    assert asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))["status"] == "disabled"
