"""Live listings search the car's own year first (#1483). One search over every production year of a busy model was
cut at 75 adverts, so most of the car's own year was never read (a 2023 Ranger Raptor: 7 of 63). The production years
are read only when the car's year has no exact advert, so "exact in other years" (#718) still works."""
import asyncio

from services import live_listings as ll
from test_api_core import auth, run

RANGE = ll.Criteria(2023, 2026, "Petrol", "Automatic")


def _fake(monkeypatch, own_exact: bool, status: str = "ok"):
    calls = []

    async def search(source, make, model, c, **kw):
        calls.append((c, kw.get("poll", False)))
        if c.year_from == c.year_to:
            if kw.get("card_year"):
                return {"status": status, "figures": {"count": int(own_exact)}}
            rows = [{"year": c.year_from, "match": "exact" if own_exact else "wider", "url": "own"}]
            return {"status": status, "listings": rows, "criteria": c._asdict(), "fetched_at": 1}
        return {"status": "ok", "listings": [{"year": 2025, "match": "exact", "url": "other"}], "range": True,
                "criteria": c._asdict(), "fetched_at": 1, "total_on_site": 40}

    monkeypatch.setattr(ll, "search", search)
    return calls


def test_own_year_with_an_exact_advert_is_one_read_of_that_year(monkeypatch):
    calls = _fake(monkeypatch, own_exact=True)
    out = asyncio.run(ll.search_own_year_first("autotrader", "Ford", "Ranger", RANGE, 2023))
    assert calls == [(ll.Criteria(2023, 2023, "Petrol", "Automatic"), False)]
    assert [(x["year"], x["match"]) for x in out["listings"]] == [(2023, "exact")]


def test_no_exact_in_own_year_reads_the_production_years_once(monkeypatch):
    calls = _fake(monkeypatch, own_exact=False)
    out = asyncio.run(ll.search_own_year_first("autotrader", "Ford", "Ranger", RANGE, 2023, poll=True))
    # The poll repeats the first read; the second read is started or joined, never only polled.
    assert calls == [(ll.Criteria(2023, 2023, "Petrol", "Automatic"), True), (RANGE, False)]
    assert out.get("range") and not out.get("nearby")
    assert [x["url"] for x in out["listings"]] == ["own", "other"]  # the own year's adverts are kept, and first


def test_tile_counts_decide_for_the_compact_card(monkeypatch):
    for exact, reads in ((True, 1), (False, 2)):
        calls = _fake(monkeypatch, own_exact=exact)
        asyncio.run(ll.search_own_year_first("webuycars", "Ford", "Ranger", RANGE, 2023, card=True, card_year=2023))
        assert len(calls) == reads


def test_pending_or_failed_own_year_is_returned_as_it_is(monkeypatch):
    for status in ("pending", "unavailable"):
        calls = _fake(monkeypatch, own_exact=False, status=status)
        out = asyncio.run(ll.search_own_year_first("autotrader", "Ford", "Ranger", RANGE, 2023))
        assert out["status"] == status and len(calls) == 1


def test_no_year_one_year_or_a_year_outside_the_range_searches_as_before(monkeypatch):
    for c, year in ((RANGE, None), (ll.Criteria(2023, 2023), 2023), (RANGE, 2021), (RANGE, 2027)):
        calls = _fake(monkeypatch, own_exact=True)
        asyncio.run(ll.search_own_year_first("autotrader", "Ford", "Ranger", c, year))
        assert calls == [(c, False)]


def test_endpoint_searches_the_car_year_and_the_tile_year(monkeypatch):
    calls = _fake(monkeypatch, own_exact=True)

    async def scenario(api, tokens, db):
        q = {"source": "autotrader", "make": "Ford", "model": "Ranger", "year": 2023, "year_to": 2026,
             "fuel": "Petrol", "transmission": "Automatic"}
        popup = await api.get("/api/live-listings", params={**q, "car_year": 2023}, headers=auth(tokens["a"]))
        tile = await api.get("/api/live-listings", params={**q, "card": 1, "card_year": 2024}, headers=auth(tokens["a"]))
        older = await api.get("/api/live-listings", params=q, headers=auth(tokens["a"]))
        return popup, tile, older

    popup, tile, older = run(monkeypatch, scenario)
    assert popup.status_code == tile.status_code == older.status_code == 200
    assert [c for c, _ in calls] == [ll.Criteria(2023, 2023, "Petrol", "Automatic"),
                                     ll.Criteria(2024, 2024, "Petrol", "Automatic"),
                                     RANGE]  # an older app build that sends no car year searches as before


def test_the_daily_recheck_keeps_the_own_year_search_fresh(monkeypatch):
    from services import market_listings
    monkeypatch.setenv("MARKET_LISTINGS_STORE", "true")
    _fake(monkeypatch, own_exact=True)
    saved = []

    async def remember(submission_id, source, make, model, c, derivative=""):
        saved.append(c)
    monkeypatch.setattr(market_listings, "remember_search", remember)

    async def scenario(api, tokens, db):
        q = {"source": "autotrader", "make": "Ford", "model": "Ranger", "year": 2023, "year_to": 2026,
             "fuel": "Petrol", "transmission": "Automatic", "submission_id": "sub-b"}
        for extra in ({"car_year": 2024}, {}):
            assert (await api.get("/api/live-listings", params={**q, **extra}, headers=auth(tokens["b"]))).status_code == 200
            await asyncio.sleep(0)  # the save runs beside the search

    run(monkeypatch, scenario)
    # What the screens read first is what the recheck reads again; an older build's range stays the range.
    assert saved == [ll.Criteria(2024, 2024, "Petrol", "Automatic"), RANGE]


def test_a_version_sold_for_longer_than_the_limit_is_searched_around_the_cars_year(monkeypatch):
    """M8 (#1499): a Land Cruiser 79 4.0 (2009 to 2026) was refused by every site, on the Market tab and in the analysis."""
    calls = _fake(monkeypatch, own_exact=False)

    async def scenario(api, tokens, db):
        q = {"source": "autotrader", "make": "Toyota", "model": "Land Cruiser 79", "year": 2009, "year_to": 2026}
        return [(await api.get("/api/live-listings", params={**q, **extra}, headers=auth(tokens["a"]))).status_code
                for extra in ({"car_year": 2021}, {"card": 1, "card_year": 2010}, {})]

    assert run(monkeypatch, scenario) == [200, 200, 200]
    assert [(c.year_from, c.year_to) for c, _ in calls] == [
        (2021, 2021), (2011, 2026), (2010, 2010), (2009, 2024), (2011, 2026)]
    assert ll.within_limit(2011, 2026, 2015) == (2011, 2026)     # within the limit: every production year, as before
    assert ll.within_limit(1984, 2026, 2000) == (1993, 2008)
    sub = {"year": 2021, "variant_manufacture_range": {"min": 2009, "max": 2026}}
    assert ll.criteria_for(sub)[:2] == (2011, 2026)

    from services import market_queue
    assert market_queue._valid("autotrader", "Toyota", "Land Cruiser 79", ll.criteria_for(sub))
