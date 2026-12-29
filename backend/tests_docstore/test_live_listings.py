"""Live listings: each site's result data is read correctly (adverts and placeholders skipped), our derivative is
matched, the summary is right, a broken site degrades to "open on the site", results are cached, and the endpoint
needs a sign-in and rejects odd names. Uses small hand-made pages in each site's shape; never calls the sites."""
import asyncio
from collections import OrderedDict
import json

import pytest

from services import live_listings as ll
from test_api_core import auth, run


NBSP = " "


def _autotrader_page(results, ids, count):
    props = {"results": {"results": results, "listingIds": ids, "resultCount": count, "pageCount": 1}}
    return f"<script>$(async function(){{reactRender(false, createElement(await Components.Desktop_Views_Search_SearchPageView(), {json.dumps(props)}))}})</script>"


def test_parse_autotrader_skips_adverts_and_placeholders():
    page = _autotrader_page([
        {"resultType": 1, "listingId": 1, "registrationYear": 2019, "variant": "1.8 Prestige", "price": f"R 229{NBSP}990",
         "summaryIcons": [{"text": "Used"}, {"text": f"82{NBSP}778 km"},
                          {"url": "/Tile/transmission-manual.svg", "text": "Manual"}, {"text": "Petrol"}],
         "dealerCityName": "Durban", "dealerName": "RR Motors", "imageUrl": "https://img.autotrader.co.za/9",
         "canonicalUrl": "/car-for-sale/toyota/corolla/prestige/1"},
        {"resultType": 2, "listingId": 2, "variant": "advert"},
        {"resultType": 1, "listingId": 3, "registrationYear": None, "variant": None, "price": None},
    ], ids=[1], count=1)
    listings, total, pages = ll.parse_autotrader(page)
    assert total == 1 and pages == 1
    assert listings == [{"year": 2019, "variant": "1.8 Prestige", "price": 229990, "mileage_km": 82778, "colour": None,
                         "location": "Durban", "url": "https://www.autotrader.co.za/car-for-sale/toyota/corolla/prestige/1",
                         "photo": "https://img.autotrader.co.za/9/Fit420x315", "transmission": "Manual",
                         "fuel": "Petrol", "body": None, "seller": "RR Motors", "note": None}]


def test_parse_carscoza_and_webuycars():
    data = {"props": {"initialState": {"searchCarReducer": {"searchResults": {
        "meta": {"total": 2, "featured_listings": {"data": [{"attributes": {"year": 2016, "price": 1}}]}},
        "data": [{"attributes": {"year": 2019, "make": "Toyota", "model": "Corolla", "variant": "1.8 Prestige", "price": 206900, "mileage": "83 115 Km",
                                 "colour": "white", "agent_locality": "Cape Town", "website_url": "https://www.cars.co.za/for-sale/used/2019-toyota-corolla/1",
                                 "seller_type": "private", "agent_name": "J Botha", "vehicle_tags": ["fast seller,good deal"],
                                 "condition": "Very Good", "roadworthy": "1",
                                 "description": "One owner.<br>Stolen and recovered, code 2.",
                                 "image": {"path": "carsimages", "name": "11", "extension": ".jpg", "version": 3}}},
                 {"attributes": {"year": 2019, "make": "Toyota", "model": "Corolla Cross", "variant": "1.8 XS", "price": 1,
                                 "website_url": "https://www.cars.co.za/for-sale/used/2019-toyota-corolla-cross/2"}}]}}}}}
    listings, total = ll.parse_carscoza(f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script>',
                                        "Toyota", "Corolla")
    assert total == 2 and len(listings) == 1     # neither the featured advert (2016) nor the Corolla Cross is a result
    assert listings[0]["mileage_km"] == 83115 and listings[0]["colour"] == "White"
    assert listings[0]["seller"] == "Private seller" and listings[0]["note"] is None  # their view of the price isn't ours
    assert listings[0]["photo"] == "https://img-ik.cars.co.za/tr:w-420,f-auto,q-70/carsimages/11.jpg"
    assert listings[0]["advert"] == {"condition": "Very good", "roadworthy": True, "warnings": ["Stolen and recovered"],
                                     "note": "One owner.\nStolen and recovered, code 2."}
    assert ll.carscoza_advert({"condition": "", "roadworthy": None}) == {
        "condition": None, "roadworthy": None, "note": None, "warnings": []}
    assert ll.carscoza_advert({"roadworthy": "0"})["roadworthy"] is False

    wbc, wtotal = ll.parse_webuycars({"total": {"value": 1}, "data": [
        {"Year": 2019, "Make": "Toyota", "Model": "Corolla", "Variant": "1.8 Prestige", "Price": 206900,
         "Mileage": 83115, "Colour": "White", "Province": "Gauteng", "StockNumber": "1DA814194", "Gearbox": "Manual",
         "Condition": "Good", "Images": {"feed": ["https://photos.webuycars.co.za/1.jpeg"]}}]})
    assert wtotal == 1 and wbc[0]["url"] == "https://www.webuycars.co.za/car-for-sale/Toyota/Corolla/1DA814194"
    assert wbc[0]["photo"] == "https://photos.webuycars.co.za/1.jpeg" and wbc[0]["transmission"] == "Manual"
    assert wbc[0]["note"] == "Good" and wbc[0]["seller"] == "WeBuyCars"


def test_carscoza_reads_its_other_pages_up_to_the_cap(monkeypatch):
    """The first page's total says how many there are: three pages at most, and a total it doesn't state is never exact."""
    asked, state = [], {"total": 138, "moved": 0}

    async def fetch(_site, _method, url, **_kw):
        asked.append(url)
        rows = [{"attributes": {"make": "Volkswagen", "model": "T-Cross", "year": 2023,
                                "website_url": f"https://www.cars.co.za/for-sale/used/2023-Volkswagen-T-Cross-1.0-TSI/{len(asked)}{n:02}/"}}
                for n in range(20)]
        total = state["total"] and state["total"] + (state["moved"] if len(asked) > 1 else 0)
        meta = {"searchResults": {"meta": {"total": total}, "data": rows}}
        return f'<script id="__NEXT_DATA__">{json.dumps({"props": {"initialState": {"searchCarReducer": meta}}})}</script>'.encode()

    monkeypatch.setattr(ll.net, "fetch", fetch)
    c = ll.Criteria(2023, 2023)
    got = asyncio.run(ll._carscoza("Volkswagen", "T-Cross", c))
    assert (len(got[0]), got[1], got[2]) == (60, 138, True) and ["P=2" in u or "P=3" in u for u in asked] == [False, True, True]
    assert all(ll.names_vehicle(x["url"], "Volkswagen", "T-Cross") for x in got[0])
    asked.clear()
    state["total"] = None
    assert asyncio.run(ll._carscoza("Volkswagen", "T-Cross", c))[1:] == (20, False) and len(asked) == 1
    asked.clear()
    state.update(total=60, moved=1)  # an advert was added while the pages were read: shown, but not authoritative
    got = asyncio.run(ll._carscoza("Volkswagen", "T-Cross", c))
    assert len(got[0]) == 60 and got[2] is False


def test_derivative_match_and_summary():
    assert ll.matches_derivative("1.8 Prestige", "1.8 Prestige CVT")
    assert not ll.matches_derivative("1.6 Prestige", "1.8 Prestige CVT")     # different engine
    assert not ll.matches_derivative("1.8 Esteem", "1.8 Prestige CVT")       # different trim
    assert not ll.matches_derivative("anything", "")

    rows = [ll._listing(year=2019, variant="a", price=p, mileage=k, colour=c, location=None, url=str(p))
            for p, k, c in [(100000, 50, "White"), (300000, 10, "Silver"), (200000, None, "white")]]
    s = ll.summarise(rows)
    assert s["price"] == {"min": 100000, "max": 300000, "avg": 200000, "median": 200000}
    assert s["mileage_km"] == {"min": 10, "max": 50, "avg": 30}
    assert s["colours"] == [{"colour": "White", "count": 2}, {"colour": "Silver", "count": 1}]
    assert s["cheapest"]["price"] == 100000 and s["highest_km"]["mileage_km"] == 50
    assert ll.summarise([])["price"] is None


def test_search_caches_and_degrades(monkeypatch):
    calls = []

    async def ok(make, model, c):
        calls.append((make, model, c))
        row = ll._listing(year=c.year_from, variant="1.8 Prestige", price=200000, mileage=80000, colour="White",
                          location=None, url="https://www.cars.co.za/for-sale/used/2019-toyota-corolla/1")
        return [row, dict(row)], 1                      # a repeated listing is counted once

    async def broken(make, model, c):
        raise ll.SiteUnavailable("captcha")

    monkeypatch.setattr(ll, "_cache", OrderedDict())
    monkeypatch.setitem(ll._FETCH, "carscoza", ok)
    monkeypatch.setitem(ll._FETCH, "autotrader", broken)
    y2019 = ll.Criteria(2019, 2019)
    first = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", y2019, "1.8 Prestige CVT"))
    again = asyncio.run(ll.search("carscoza", "toyota", "corolla", y2019, "1.6 Esteem"))
    assert len(calls) == 1                              # second search served from the cache
    assert first["summary"]["count"] == 1 and first["wider_summary"]["count"] == 1  # same trim, details unstated
    assert first["derivative_summary"]["count"] == 0    # exact needs fuel, gearbox, generation, drive, body stated
    assert again["wider_summary"]["count"] == 0         # matched against the new derivative
    down = asyncio.run(ll.search("autotrader", "Toyota", "Corolla", y2019))
    assert down["status"] == "unavailable"
    assert down["search_url"] == ("https://www.autotrader.co.za/cars-for-sale/toyota/corolla"
                                  "?year=2019-to-2019&dealerrating=3")


def test_endpoint_requires_sign_in_and_clean_names(monkeypatch):
    seen = []

    async def fake(make, model, c):
        seen.append(c)
        return [], 0

    monkeypatch.setattr(ll, "_cache", OrderedDict())
    monkeypatch.setitem(ll._FETCH, "webuycars", fake)

    async def scenario(api, tokens, db):
        q = {"source": "webuycars", "make": "Toyota", "model": "Corolla", "year": 2019}
        anon = await api.get("/api/live-listings", params=q)
        good = await api.get("/api/live-listings", params=q, headers=auth(tokens["a"]))
        odd = await api.get("/api/live-listings", params={**q, "model": "<script>"}, headers=auth(tokens["a"]))
        site = await api.get("/api/live-listings", params={**q, "source": "gumtree"}, headers=auth(tokens["a"]))
        ranged = await api.get("/api/live-listings", headers=auth(tokens["a"]), params={
            **q, "year": 2018, "year_to": 2020, "fuel": "PETROL", "transmission": "Auto CVT"})
        backwards = await api.get("/api/live-listings", params={**q, "year_to": 2010}, headers=auth(tokens["a"]))
        return anon, good, odd, site, ranged, backwards

    anon, good, odd, site, ranged, backwards = run(monkeypatch, scenario)
    assert ranged.status_code == 200 and seen[-1] == ll.Criteria(2018, 2020, "Petrol", "Automatic")
    assert backwards.status_code == 422
    assert anon.status_code == 401
    assert good.status_code == 200, good.text
    assert good.json()["status"] == "ok", good.json() and good.json()["summary"]["count"] == 0
    assert odd.status_code == 422 and site.status_code == 422


def test_original_search_criteria_reach_every_site():
    """The criteria the original Check Live Listings buttons used: the derivative's production years, fuel and
    gearbox, and on AutoTrader only dealers rated 3 stars or more. Where a site ignores a filter, fits() applies it."""
    c = ll.Criteria(2018, 2020, "Petrol", "Automatic")
    at = ll.autotrader_url("Toyota", "Corolla", c)
    assert "year=2018-to-2020" in at and "fueltype=Petrol" in at and "transmission=Automatic" in at
    assert "dealerrating=3" in at
    assert "year=2018-2020" in ll.carscoza_url("Toyota", "Corolla", c)
    assert "Year_Gte=2018" in ll.webuycars_url("Toyota", "Corolla", c)
    assert "Gearbox=%5B%22Automatic%22%5D" in ll.webuycars_url("Toyota", "Corolla", c)
    row = lambda fuel, gear: ll._listing(year=2019, variant="x", price=1, mileage=1, colour=None, location=None,  # noqa: E731
                                         url="u", fuel=fuel, transmission=gear)
    assert ll.fits(row("Petrol", "Automatic"), c) and ll.fits(row(None, None), c)   # unknown is kept
    assert not ll.fits(row("Diesel", "Automatic"), c) and not ll.fits(row("Petrol", "Manual"), c)


# ---- PR #60 review: P1-1 load, P1-2 destinations and links, P1-3 data integrity, P2-4 isolation, kill switch
import httpx  # noqa: E402
import pytest  # noqa: E402

from services import live_listings_net as net  # noqa: E402

Y = ll.Criteria(2019, 2019)


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    monkeypatch.setattr(ll, "_cache", OrderedDict())
    monkeypatch.setattr(ll, "_inflight", {})
    monkeypatch.setattr(net, "_budgets", {})
    monkeypatch.setattr(ll, "_failed", {})
    monkeypatch.setattr(ll, "_waiters", {})
    monkeypatch.setattr(net, "_blocked_until", {})
    monkeypatch.setattr(net, "_global", __import__("collections").deque())
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "true")


def row(**kw):
    base = dict(year=2019, variant="1.8 Prestige", price=200000, mileage=80000, colour="White", location=None,
                url="https://www.cars.co.za/for-sale/used/2019-toyota-corolla/1", site="carscoza")
    return ll._listing(**{**base, **kw})


@pytest.mark.parametrize("indexed", [False, True])
def test_repeated_trim_work_stays_within_one_search(monkeypatch, indexed):
    from unittest.mock import Mock

    variants = [
        {}, {"fuel": None}, {"transmission": None}, {"fuel": "Diesel"},
        {"transmission": "Automatic"}, {"body": "Hatchback"}, {"variant": "1.8 Esteem"},
    ]
    adverts = [row(**{"fuel": "Petrol", "transmission": "Manual", "body": "Sedan", "price": 100000 + i,
                      "url": f"https://www.cars.co.za/for-sale/used/2019-toyota-corolla/{i}", **extra})
               for i, extra in enumerate(variants)]
    data = {"listings": adverts, "total_on_site": len(adverts), "left_out": {}, "fetched_at": 123}
    if indexed:
        data["_features"] = [ll.advert_features(x, "Toyota", "Corolla") for x in adverts]
    monkeypatch.setattr(net, "queued", lambda: False)
    monkeypatch.setattr(ll, "_cached", lambda key: data)
    compare = Mock(wraps=ll.folded_keys)
    monkeypatch.setattr(ll, "folded_keys", compare)
    criteria = ll.Criteria(2019, 2019, "Petrol", "Manual")

    def search(trim):
        return asyncio.run(ll.search("carscoza", "Toyota", "Corolla", criteria, trim, car_model="Corolla Sedan"))

    result = search("1.8 Prestige")
    assert compare.call_count == 2
    rows = sorted(result["listings"], key=lambda x: x["price"])
    assert [x["match"] for x in rows] == ["exact", "wider", "wider", None, None, None, None]
    assert result["summary"] == ll.summarise(rows)
    assert result["derivative_summary"] == ll.summarise(rows[:1])
    assert result["wider_summary"] == ll.summarise(rows[:3])
    assert search("1.8 Esteem")["derivative_summary"]["cheapest"]["price"] == 100006
    assert compare.call_count == 4
    data["listings"] = adverts[:1]
    single = search("1.8 Prestige")
    assert compare.call_count == 5
    assert single["summary"] == single["derivative_summary"] == single["wider_summary"] == ll.summarise(rows[:1])
    assert all("match" not in advert for advert in adverts)


def test_webuycars_is_asked_for_our_fuel_and_gearbox(monkeypatch):
    """#600: WeBuyCars answers 24 adverts a request, so its own filters decide which 24: the gearbox is sent too."""
    sent = []

    async def fake_fetch(site, method, url, **kw):
        sent.append(kw["json"])
        return json.dumps({"total": {"value": 0}, "data": []}).encode()

    monkeypatch.setattr(net, "fetch", fake_fetch)
    asyncio.run(ll._webuycars("Ford", "Ranger", ll.Criteria(2019, 2023, "Diesel", "Automatic")))
    asyncio.run(ll._webuycars("Ford", "Ranger", ll.Criteria(2019, 2023)))
    assert sent[0]["FuelType"] == ["Diesel"] and sent[0]["Gearbox"] == ["Automatic"]
    assert "Gearbox" not in sent[1] and "FuelType" not in sent[1]                    # unknown: not filtered


def test_money_mileage_and_year_are_validated():
    a = lambda v: ll._amount(v, *ll.PRICE_ZAR)  # noqa: E731
    assert a("R 199 999.00") == 199999 and a("R199,999") == 199999 and a(250000.4) == 250000
    assert a("-1") is None and a(float("inf")) is None and a("") is None and a("abc") is None and a(True) is None
    assert a(50) is None and a(10**9) is None                                    # implausible prices don't count
    assert ll._amount("83 115 Km", *ll.MILEAGE_KM) == 83115


def test_untrusted_links_and_photos_are_dropped():
    for bad in ("javascript:alert(1)", "http://www.cars.co.za/x", "//www.cars.co.za/x", "https://evil.example/x",
                "https://user:pw@www.cars.co.za/x", "https://www.cars.co.za:8443/x", "https://10.0.0.1/x", None, 7):
        assert net.safe_url(bad, "carscoza") is None, bad
        assert row(url=bad) is None                                              # no trusted advert link, no row
    assert row(photo="https://evil.example/p.jpg")["photo"] is None              # photo dropped, row kept
    assert row(photo="https://img-ik.cars.co.za/p.jpg")["photo"] == "https://img-ik.cars.co.za/p.jpg"


def test_strict_derivative_match():
    assert not ll.matches_derivative("2.0 TDI Comfortline", "2.0 TDI Highline")   # half the trim is not enough
    assert ll.matches_derivative("2.0 TDI Highline DSG", "2.0 TDI Highline")


def test_bad_rows_and_payloads_never_break_the_search(monkeypatch):
    rows, total = ll.parse_webuycars({"total": None, "data": ["junk", {"Year": "x"}, {"Make": "Toyota", "Model": "Corolla",
                                      "StockNumber": "1", "Year": 2019, "Price": float("inf")}]})
    assert len(rows) == 1 and rows[0]["price"] is None and total == 1        # junk skipped, bad price left empty

    async def odd(make, model, c):
        raise TypeError("unexpected shape")
    monkeypatch.setitem(ll._FETCH, "carscoza", odd)
    out = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", Y))
    assert out["status"] == "unavailable" and out["search_url"].startswith("https://www.cars.co.za/")
    assert "page couldn't be read" in out["message"]

    async def refused(make, model, c):
        raise ll.SiteUnavailable("the site answered 403")
    monkeypatch.setitem(ll._FETCH, "autotrader", refused)
    out = asyncio.run(ll.search("autotrader", "Toyota", "Corolla", Y))
    assert "refused our request" in out["message"]                               # a block, told apart from a layout change


def test_market_card_preserves_comparison_fields_without_narrowing_cached_popup(monkeypatch):
    calls = []

    async def provider(*args):
        calls.append(1)
        return [row(url=f"https://www.cars.co.za/for-sale/used/2019-toyota-corolla/{i}") for i in range(25)], 25

    monkeypatch.setitem(ll._FETCH, "carscoza", provider)

    async def scenario(api, tokens, db):
        path = "/api/live-listings"
        q = {"source": "carscoza", "year": 2019, "make": "Toyota", "model": "Corolla",
             "derivative": "1.8 Prestige", "submission_id": "sub-b"}
        assert (await api.get(path, params={**q, "card": 1}, headers=auth(tokens["a"]))).status_code == 403
        assert not calls
        card = await api.get(path, params={**q, "card": 1}, headers=auth(tokens["b"]))
        compact = await api.get(path, params={**q, "card": 1, "card_year": 2019}, headers=auth(tokens["b"]))
        assert compact.status_code == 200 and compact.json()["figures"]["year"] == 2019
        assert "listings" not in compact.json() and len(compact.content) < len(card.content) / 4
        popup = await api.get(path, params=q, headers=auth(tokens["b"]))
        assert card.status_code == popup.status_code == 200
        assert len(calls) == 1 and popup.json()["cached"]
        fields = ("year", "price", "match", "similar", "unconfirmed")
        rows = popup.json()["listings"]
        assert len(rows) == 25 and rows[0]["url"]
        assert card.json()["listings"] == [{k: item.get(k) for k in fields} for item in rows]
        assert len(card.content) < len(popup.content) / 2

    run(monkeypatch, scenario)


def test_compact_tile_uses_only_exact_same_year_prices_and_keeps_counts():
    rows = [
        {"year": 2021, "price": 100000, "match": "exact", "unconfirmed": ["drive"]},
        {"year": 2021, "price": 100001, "match": "exact"},
        {"year": 2021, "price": None, "match": "exact"},
        {"year": 2021, "price": 900000, "match": "wider"},
        {"year": 2021, "price": 300000, "match": None, "similar": True},
        {"year": 2019, "price": 200000, "match": "exact"},
        {"year": 2020, "price": 210000, "match": "exact"},
    ]
    assert ll._card_figures(rows, 2021) == {
        "year": 2021, "count": 3, "price": 100001, "unstated": 1, "close": 1, "similar": 1,
        "other": {"n": 2, "from": 2019, "to": 2020},
    }
    assert ll._card_figures(rows, 2022)["price"] is None
    assert ll._card_figures([], 2021)["other"] is None


def test_authorised_catalogue_lookup_overlaps_site_and_is_applied(monkeypatch):
    from routes import live_listings as route

    async def scenario(api, tokens, db):
        started, searched = asyncio.Event(), asyncio.Event()

        async def drive(*args, **kwargs):
            started.set()
            await asyncio.wait_for(searched.wait(), 1)
            return "4x4"

        async def provider(*args):
            await asyncio.wait_for(started.wait(), 1)
            searched.set()
            return [], 0

        monkeypatch.setattr(route, "_catalogue_drive", drive)
        monkeypatch.setitem(ll._FETCH, "webuycars", provider)
        response = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={
            "source": "webuycars", "make": "Toyota", "model": "Hilux", "year": 2019, "submission_id": "sub-b"})
        assert response.json()["car"]["drive"] == "4x4"

    run(monkeypatch, scenario)


def test_market_search_and_authorised_recheck_save_overlap_and_finish(monkeypatch):
    from services import market_listings
    monkeypatch.setenv("MARKET_LISTINGS_STORE", "true")

    async def scenario(api, tokens, db):
        started, searched, saved = asyncio.Event(), asyncio.Event(), asyncio.Event()

        async def save(*args):
            started.set()
            await asyncio.wait_for(searched.wait(), 1)
            saved.set()

        async def provider(*args):
            await asyncio.wait_for(started.wait(), 1)
            searched.set()
            return [], 0

        monkeypatch.setattr(market_listings, "remember_search", save)
        monkeypatch.setitem(ll._FETCH, "webuycars", provider)
        response = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={
            "source": "webuycars", "make": "Toyota", "model": "Corolla", "year": 2019, "submission_id": "sub-b"})
        assert response.json()["status"] == "ok" and saved.is_set()

    run(monkeypatch, scenario)


def test_other_years_are_left_out(monkeypatch):
    async def mixed(make, model, c):
        base = "https://www.cars.co.za/for-sale/used/2019-toyota-corolla/"
        return [row(url=base + "a"), row(year=2015, url=base + "b"), row(year=None, url=base + "c")], 3
    monkeypatch.setitem(ll._FETCH, "carscoza", mixed)
    out = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", Y))
    assert [x["url"][-1] for x in out["listings"]] == ["a"]
    # The site's own total as it gave it, and what was read and left out beside it (never a subtracted guess).
    assert out["total_on_site"] == 3 and out["read"] == 3 and out["left_out"]["year"] == 2


def test_identical_searches_share_one_fetch_and_the_cache_is_bounded(monkeypatch):
    calls = []

    async def slow(make, model, c):
        calls.append(model)
        await asyncio.sleep(0.05)
        return [row()], 1
    monkeypatch.setitem(ll._FETCH, "carscoza", slow)
    monkeypatch.setattr(ll, "CACHE_MAX", 3)

    async def go():
        same = await asyncio.gather(*[ll.search("carscoza", "Toyota", "Corolla", Y) for _ in range(5)])
        for m in ("A", "B", "C", "D", "E"):
            await ll.search("carscoza", "Toyota", m, Y)
        return same
    same = asyncio.run(go())
    assert calls.count("Corolla") == 1 and all(s["status"] == "ok" for s in same)
    assert len(ll._cache) == 3                                                   # least recently used evicted


def test_user_budget_deadline_and_kill_switch(monkeypatch):
    async def fine(make, model, c):
        return [], 0
    monkeypatch.setitem(ll._FETCH, "carscoza", fine)
    monkeypatch.setattr(net, "USER_SEARCHES", (2, 600))
    outs = [asyncio.run(ll.search("carscoza", "Toyota", m, Y, user_id="u1"))["status"] for m in ("A", "B", "C")]
    assert outs == ["ok", "ok", "unavailable"]                                   # third fresh search refused
    assert asyncio.run(ll.search("carscoza", "Toyota", "A", Y, user_id="u1"))["status"] == "ok"   # cached: free

    async def hang(make, model, c):
        await asyncio.sleep(5)
    monkeypatch.setitem(ll._FETCH, "autotrader", hang)
    monkeypatch.setattr(ll, "DEADLINE_S", 0.05)
    slow = asyncio.run(ll.search("autotrader", "Toyota", "Corolla", Y))
    assert slow["status"] == "unavailable" and "too long" in slow["message"]

    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "false")
    off = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", Y))
    assert off["status"] == "disabled" and off["search_url"].startswith("https://www.cars.co.za/")
    assert "switched off" in off["message"]                                      # says why, not just "open the site"
    monkeypatch.delenv("LIVE_LISTINGS_ENABLED")
    monkeypatch.setenv("APP_ENV", "production")
    assert not ll.enabled()                                                      # off in production unless switched on


def test_outbound_requests_refuse_redirects_oversize_and_back_off(monkeypatch):
    seen = []

    def handler(req):
        seen.append(str(req.url))
        if "redirect" in req.url.path:
            return httpx.Response(302, headers={"location": "http://169.254.169.254/"})
        if "moved" in req.url.path:
            return httpx.Response(301, headers={"location": "/ok?canonical=1"})   # same site: followed
        if "big" in req.url.path:
            return httpx.Response(200, content=b"x" * (net.MAX_BYTES + 1))
        if "slow-down" in req.url.path:
            return httpx.Response(429, headers={"retry-after": "120"})
        return httpx.Response(200, content=b"ok")

    async def go():
        net._http = httpx.AsyncClient(transport=httpx.MockTransport(handler), follow_redirects=False)
        out = []
        for path in ("/ok", "/redirect", "/big", "/moved", "/slow-down", "/ok"):
            try:
                out.append((await net.fetch("carscoza", "GET", "https://www.cars.co.za" + path)).decode()[:2])
            except net.SiteUnavailable as e:
                out.append(str(e))
        try:
            await net.fetch("carscoza", "GET", "https://evil.example/x")
        except net.SiteUnavailable as e:
            out.append(str(e))
        await net.aclose()
        return out
    out = asyncio.run(go())
    assert out[0] == "ok" and "unapproved" in out[1] and "larger" in out[2] and out[3] == "ok" and "429" in out[4]
    assert "resting" in out[5] and out[6] == "not an approved address"
    assert len(seen) == 6                     # the private-address redirect, resting site and evil host never called


def test_carscoza_shows_a_grade_as_the_condition_and_nothing_else_sellers_type_there():
    says = lambda word: ll.carscoza_advert({"condition": word})["condition"]  # noqa: E731
    assert [says(w) for w in ("Excellent", "As Expected", "Below Average")] == ["Excellent", "As expected", "Below average"]
    assert [says(w) for w in ("Cash only", "F/plan", "", None)] == [None] * 4


def test_an_advert_repeated_on_the_next_page_is_shown_once_and_never_proves_another_gone(monkeypatch):
    """#1608 review: 21 results, 20 on page one, and page two repeats the last of them instead of giving the 21st."""
    async def fetch(_site, _method, url, **_kw):
        ids = [20] if "P=2" in url else range(1, 21)
        rows = [{"attributes": {"make": "Volkswagen", "model": "T-Cross", "year": 2023,
                                "website_url": f"https://www.cars.co.za/for-sale/used/2023-Volkswagen-T-Cross-1.0-TSI/{n}/"}} for n in ids]
        meta = {"searchResults": {"meta": {"total": 21}, "data": rows}}
        return f'<script id="__NEXT_DATA__">{json.dumps({"props": {"initialState": {"searchCarReducer": meta}}})}</script>'.encode()

    monkeypatch.setattr(ll.net, "fetch", fetch)
    got = asyncio.run(ll._fetch("carscoza", "Volkswagen", "T-Cross", ll.Criteria(2023, 2023), archive=False))
    assert len(got["listings"]) == 20 and got["left_out"]["duplicate"] == 1 and got["_complete"] is False
