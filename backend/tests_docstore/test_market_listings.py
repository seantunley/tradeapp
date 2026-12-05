"""#345: the vehicle market database. One record per advert however often it is read, price and mileage history only
on change, the same car on two sites kept as two records linked by a fingerprint, the gone sweep, the re-check adding
only new adverts, nothing stored while live listings are off, and no seller details stored. Never calls the sites."""
from collections import OrderedDict, deque
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
CZ = "https://www.cars.co.za/for-sale/used/2019-Toyota-Corolla-1.8-Prestige-Durban/{}/"
WBC = "https://www.webuycars.co.za/car-for-sale/Toyota/Corolla/{}"
AT = "https://www.autotrader.co.za/car-for-sale/toyota/corolla/1.8-prestige/{}"


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    from services import live_listings as ll
    from services import live_listings_net as net
    from services import market_listings as ml
    for mod, name, value in ((ll, "_cache", OrderedDict()), (ll, "_inflight", {}), (ll, "_failed", {}),
                             (ll, "_waiters", {}), (net, "_budgets", {}), (net, "_blocked_until", {}),
                             (net, "_global", deque()), (ml, "_pending", set())):
        monkeypatch.setattr(mod, name, value)
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "true")


def _row(site, url, **kw):
    from services import live_listings as ll
    base = dict(year=2019, variant="1.8 Prestige", price=200000, mileage=80000, colour="White", location="Durban",
                seller="Jane Private", note=None)
    return ll._listing(**{**base, **kw, "url": url, "site": site})


def _criteria():
    from services import live_listings as ll
    return ll.Criteria(2019, 2019)


def test_listing_id_per_site():
    from services import market_listings as ml
    assert ml.listing_id("autotrader", AT.format(28870698)) == "28870698"
    assert ml.listing_id("webuycars", WBC.format("376E14412")) == "376E14412"
    assert ml.listing_id("carscoza", CZ.format(11372294)) == "11372294"
    assert ml.listing_id("carscoza", "https://www.cars.co.za/for-sale/used/no-id/") is None
    assert ml.listing_id("carscoza", "https://evil.example/for-sale/used/x/1/") is None    # not the site's own host
    assert ml.listing_id("webuycars", AT.format(1)) is None                                  # another site's link


def test_the_same_advert_read_three_times_is_one_record(monkeypatch):
    from services import market_listings as ml

    async def scenario(api, tokens, db):
        for _ in range(3):
            await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1))])
        return await db.market_listings.find({}, {"_id": 0}).to_list(None)

    rows = run(monkeypatch, scenario)
    assert len(rows) == 1
    assert [h["price"] for h in rows[0]["price_history"]] == [200000]                   # same price: no new entry
    assert [h["mileage_km"] for h in rows[0]["mileage_history"]] == [80000]


def test_a_price_change_is_added_to_the_history(monkeypatch):
    from services import market_listings as ml
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)

    async def scenario(api, tokens, db):
        for hours, price in ((0, 200000), (1, 200000), (2, 190000)):
            await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1), price=price)],
                           now=t0 + timedelta(hours=hours))
        return await db.market_listings.find_one({}, {"_id": 0})

    r = run(monkeypatch, scenario)
    assert r["price"] == 190000
    assert r["price_history"] == [{"at": t0.isoformat(), "price": 200000},
                                  {"at": (t0 + timedelta(hours=2)).isoformat(), "price": 190000}]
    assert r["first_seen_at"] == t0.isoformat() and r["last_seen_at"] == (t0 + timedelta(hours=2)).isoformat()


def test_the_same_car_on_two_sites_is_two_records_linked_by_fingerprint(monkeypatch):
    from services import market_listings as ml

    async def scenario(api, tokens, db):
        await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1), mileage=81000)])
        await ml.store("webuycars", "Toyota", "Corolla", _criteria(), [_row("webuycars", WBC.format("A1"), mileage=82500)])
        await ml.store("webuycars", "Toyota", "Corolla", _criteria(), [_row("webuycars", WBC.format("B2"), mileage=150000)])
        return {r["source"] + ":" + r["listing_id"]: r["fingerprint"]
                for r in await db.market_listings.find({}, {"_id": 0}).to_list(None)}

    prints = run(monkeypatch, scenario)
    assert len(prints) == 3
    assert prints["carscoza:1"] == prints["webuycars:A1"] == "toyota|corolla|2019|4|white|durban"
    assert prints["webuycars:B2"] != prints["carscoza:1"]                                 # another mileage band


def test_no_seller_details_are_stored(monkeypatch):
    from services import market_listings as ml

    async def scenario(api, tokens, db):
        await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1))], submission_id="s1")
        return await db.market_listings.find_one({}, {"_id": 0})

    r = run(monkeypatch, scenario)
    assert set(r) == {"id", "source", "listing_id", "url", "year", "variant", "price", "mileage_km", "colour",
                      "location", "photo", "transmission", "fuel", "body", "note", "make", "model", "fingerprint",
                      "search", "first_seen_at", "last_seen_at", "status", "price_history", "mileage_history",
                      "submission_ids"}
    assert "Jane" not in str(r)


def test_adverts_not_seen_for_14_days_are_marked_gone(monkeypatch):
    from services import market_listings as ml
    now = datetime.now(timezone.utc)

    async def scenario(api, tokens, db):
        await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1))],
                       now=now - timedelta(days=20))
        await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(2))],
                       now=now - timedelta(days=1))
        gone = await ml.gone_sweep(now)
        after = {r["listing_id"]: r["status"] for r in await db.market_listings.find({}, {"_id": 0}).to_list(None)}
        await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1))], now=now)
        back = (await db.market_listings.find_one({"listing_id": "1"}, {"_id": 0}))["status"]
        return gone, after, back

    gone, after, back = run(monkeypatch, scenario)
    assert gone == 1 and after == {"1": "gone", "2": "active"}
    assert back == "active"                                                              # seen again: on sale again


def test_the_recheck_adds_only_new_adverts(monkeypatch):
    from services import live_listings as ll
    from services import market_listings as ml
    monkeypatch.setattr(ll, "on_fresh_read", ml.store_soon)
    adverts = [_row("carscoza", CZ.format(1))]

    async def fetch(make, model, c):
        return list(adverts), len(adverts)
    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)
    now = datetime.now(timezone.utc).isoformat()

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            {"id": "sub-a", "dealership_id": "DA", "status": "pending", "created_at": now},
            {"id": "sub-done", "dealership_id": "DA", "status": "declined", "created_at": now}])
        await ml.remember_search("sub-a", "carscoza", "Toyota", "Corolla", _criteria(), "1.8 Prestige")
        await ml.remember_search("sub-done", "carscoza", "Toyota", "Corolla", _criteria())
        first = await ml.recheck_pass()
        before = await db.market_listings.find_one({"listing_id": "1"}, {"_id": 0})
        adverts.append(_row("carscoza", CZ.format(2), price=210000))
        ll._cache.clear()  # past the 30-minute cache: the next pass reads the site again
        second = await ml.recheck_pass()
        rows = await db.market_listings.find({}, {"_id": 0}).to_list(None)
        searches = [s["id"] for s in await db.market_searches.find({}, {"_id": 0}).to_list(None)]
        return first, second, before, rows, searches

    first, second, before, rows, searches = run(monkeypatch, scenario)
    assert first["searched"] == 1 and second["searched"] == 1
    assert sorted(r["listing_id"] for r in rows) == ["1", "2"]                          # one new, none duplicated
    old = next(r for r in rows if r["listing_id"] == "1")
    assert old["first_seen_at"] == before["first_seen_at"] and old["last_seen_at"] > before["last_seen_at"]
    assert old["submission_ids"] == ["sub-a"]
    assert searches == ["sub-a:carscoza"]                                                # a closed car's search is dropped


def test_nothing_is_stored_while_live_listings_are_off(monkeypatch):
    from services import live_listings as ll
    from services import market_listings as ml
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "false")
    monkeypatch.setattr(ll, "on_fresh_read", ml.store_soon)

    async def fetch(make, model, c):
        return [_row("carscoza", CZ.format(1))], 1
    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)

    async def scenario(api, tokens, db):
        await db.market_searches.insert_one({"id": "sub-b:carscoza", "submission_id": "sub-b", "source": "carscoza",
                                             "make": "Toyota", "model": "Corolla",
                                             "criteria": _criteria()._asdict(), "derivative": ""})
        passed = await ml.recheck_pass()
        direct = await ll.search("carscoza", "Toyota", "Corolla", _criteria())
        r = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={
            "source": "carscoza", "make": "Toyota", "model": "Corolla", "year": 2019, "submission_id": "sub-b"})
        await ml.drain()
        return (passed, direct["status"], r.status_code, await db.market_listings.count_documents({}),
                await db.market_searches.count_documents({}))

    passed, direct, code, listings, searches = run(monkeypatch, scenario)
    assert passed == {"searched": 0, "gone": 0} and direct == "disabled" and code == 200
    assert listings == 0 and searches == 1                                               # only the row put there by hand


def test_a_dealer_saves_the_search_only_for_a_car_they_may_see(monkeypatch):
    from services import live_listings as ll

    async def fetch(make, model, c):
        return [], 0
    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)
    q = {"source": "carscoza", "make": "Toyota", "model": "Corolla", "year": 2019}

    async def scenario(api, tokens, db):
        other = await api.get("/api/live-listings", headers=auth(tokens["a"]), params={**q, "submission_id": "sub-b"})
        missing = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={**q, "submission_id": "nope"})
        bad = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={**q, "submission_id": "a;b"})
        own = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={**q, "submission_id": "sub-b"})
        saved = await db.market_searches.find({}, {"_id": 0}).to_list(None)
        return other.status_code, missing.status_code, bad.status_code, own.status_code, saved

    other, missing, bad, own, saved = run(monkeypatch, scenario)
    assert (other, missing, bad, own) == (403, 404, 422, 200)
    assert [(s["id"], s["make"], s["model"]) for s in saved] == [("sub-b:carscoza", "Toyota", "Corolla")]
