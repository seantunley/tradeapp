"""Live listings: each site's result data is read correctly (adverts and placeholders skipped), our derivative is
matched, the summary is right, a broken site degrades to "open on the site", results are cached, and the endpoint
needs a sign-in and rejects odd names. Uses small hand-made pages in each site's shape; never calls the sites."""
import asyncio
import json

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
        "data": [{"attributes": {"year": 2019, "variant": "1.8 Prestige", "price": 206900, "mileage": "83 115 Km",
                                 "colour": "white", "agent_locality": "Cape Town", "website_url": "https://c/1",
                                 "seller_type": "private", "vehicle_tags": ["fast seller,good deal"],
                                 "image": {"path": "carsimages", "name": "11", "extension": ".jpg", "version": 3}}}]}}}}}
    listings, total = ll.parse_carscoza(f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script>')
    assert total == 2 and len(listings) == 1     # the featured advert (2016) is not a result
    assert listings[0]["mileage_km"] == 83115 and listings[0]["colour"] == "White"
    assert listings[0]["seller"] == "Private seller" and listings[0]["note"] == "Fast seller, good deal"
    assert listings[0]["photo"] == "https://img-ik.cars.co.za/carsimages/11.jpg?v=3&tr=w-420,f-auto,q-70"

    wbc, wtotal = ll.parse_webuycars({"total": {"value": 1}, "data": [
        {"Year": 2019, "Make": "Toyota", "Model": "Corolla", "Variant": "1.8 Prestige", "Price": 206900,
         "Mileage": 83115, "Colour": "White", "Province": "Gauteng", "StockNumber": "1DA814194", "Gearbox": "Manual",
         "Condition": "Good", "Images": {"feed": ["https://photos.webuycars.co.za/1.jpeg"]}}]})
    assert wtotal == 1 and wbc[0]["url"] == "https://www.webuycars.co.za/car-for-sale/Toyota/Corolla/1DA814194"
    assert wbc[0]["photo"] == "https://photos.webuycars.co.za/1.jpeg" and wbc[0]["transmission"] == "Manual"
    assert wbc[0]["note"] == "Good" and wbc[0]["seller"] == "WeBuyCars"


def test_derivative_match_and_summary():
    assert ll.matches_derivative("1.8 Prestige", "1.8 Prestige CVT")
    assert not ll.matches_derivative("1.6 Prestige", "1.8 Prestige CVT")     # different engine
    assert not ll.matches_derivative("1.8 Esteem", "1.8 Prestige CVT")       # different trim
    assert not ll.matches_derivative("anything", "")

    rows = [ll._listing(year=2019, variant="a", price=p, mileage=k, colour=c, location=None, url=str(p))
            for p, k, c in [(100, 50, "White"), (300, 10, "Silver"), (200, None, "white")]]
    s = ll.summarise(rows)
    assert s["price"] == {"min": 100, "max": 300, "avg": 200, "median": 200}
    assert s["mileage_km"] == {"min": 10, "max": 50, "avg": 30}
    assert s["colours"] == [{"colour": "White", "count": 2}, {"colour": "Silver", "count": 1}]
    assert s["cheapest"]["price"] == 100 and s["highest_km"]["mileage_km"] == 50
    assert ll.summarise([])["price"] is None


def test_search_caches_and_degrades(monkeypatch):
    calls = []

    async def ok(make, model, c):
        calls.append((make, model, c))
        row = ll._listing(year=c.year_from, variant="1.8 Prestige", price=200000, mileage=80000, colour="White",
                          location=None, url="u")
        return [row, dict(row)], 1                      # a repeated listing is counted once

    async def broken(make, model, c):
        raise ll.SiteUnavailable("captcha")

    monkeypatch.setattr(ll, "_cache", {})
    monkeypatch.setitem(ll._FETCH, "carscoza", ok)
    monkeypatch.setitem(ll._FETCH, "autotrader", broken)
    y2019 = ll.Criteria(2019, 2019)
    first = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", y2019, "1.8 Prestige CVT"))
    again = asyncio.run(ll.search("carscoza", "toyota", "corolla", y2019, "1.6 Esteem"))
    assert len(calls) == 1                              # second search served from the cache
    assert first["summary"]["count"] == 1 and first["derivative_summary"]["count"] == 1
    assert again["derivative_summary"]["count"] == 0    # matched against the new derivative
    down = asyncio.run(ll.search("autotrader", "Toyota", "Corolla", y2019))
    assert down["status"] == "unavailable"
    assert down["search_url"] == ("https://www.autotrader.co.za/cars-for-sale/toyota/corolla"
                                  "?year=2019-to-2019&dealerrating=3")


def test_endpoint_requires_sign_in_and_clean_names(monkeypatch):
    seen = []

    async def fake(make, model, c):
        seen.append(c)
        return [], 0

    monkeypatch.setattr(ll, "_cache", {})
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
    assert good.status_code == 200 and good.json()["status"] == "ok" and good.json()["summary"]["count"] == 0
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
    row = lambda fuel, gear: ll._listing(year=2019, variant="x", price=1, mileage=1, colour=None, location=None,  # noqa: E731
                                         url="u", fuel=fuel, transmission=gear)
    assert ll.fits(row("Petrol", "Automatic"), c) and ll.fits(row(None, None), c)   # unknown is kept
    assert not ll.fits(row("Diesel", "Automatic"), c) and not ll.fits(row("Petrol", "Manual"), c)
