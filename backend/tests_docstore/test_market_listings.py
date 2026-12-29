"""#345: the vehicle market database. One record per advert however often (and however concurrently) it is read, with
price and mileage history only on change; an older observation never overwrites a newer one and a failure leaves no
half-written advert; the same car on two sites is two records linked by a fingerprint; "gone" only when a complete
read no longer shows the advert; the re-check adds only new adverts, a bounded page at a time;
nothing is stored unless both switches are on; only the car's own dealership saves its search; no seller details,
bounded histories, retention; stores are cancelled and joined at shutdown. Never calls the sites."""
import asyncio
from collections import Counter, OrderedDict, deque
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
CZ = "https://www.cars.co.za/for-sale/used/2019-Toyota-Corolla-1.8-Prestige-Durban/{}/"
WBC = "https://www.webuycars.co.za/car-for-sale/Toyota/Corolla/{}"
AT = "https://www.autotrader.co.za/car-for-sale/toyota/corolla/1.8-prestige/{}"
Q = {"source": "webuycars", "make": "Toyota", "model": "Corolla", "year": 2019}


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    from services import live_listings as ll
    from services import live_listings_net as net
    from services import market_listings as ml
    for mod, name, value in ((ll, "_cache", OrderedDict()), (ll, "_inflight", {}), (ll, "_failed", {}),
                             (ll, "_waiters", {}), (net, "_budgets", {}), (net, "_blocked_until", {}),
                             (net, "_global", deque()), (ml, "_pending", set()), (ml, "stats", Counter())):
        monkeypatch.setattr(mod, name, value)
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "true")
    monkeypatch.setenv("MARKET_LISTINGS_STORE", "true")


def _row(site, url, **kw):
    from services import live_listings as ll
    base = dict(year=2019, variant="1.8 Prestige", price=200000, mileage=80000, colour="White", location="Durban",
                seller="Jane Private", note=None)
    return ll._listing(**{**base, **kw, "url": url, "site": site})


def _wbc(*ids, **kw):
    return [_row("webuycars", WBC.format(i), **kw) for i in ids]


def _criteria():
    from services import live_listings as ll
    return ll.Criteria(2019, 2019)


async def _store(ids_or_rows, when=None, complete=False, submission_id=None):
    from services import market_listings as ml
    rows = _wbc(*ids_or_rows) if all(isinstance(i, str) for i in ids_or_rows) else ids_or_rows
    return await ml.store("webuycars", "Toyota", "Corolla", _criteria(), rows, submission_id=submission_id, now=when,
                          complete=complete)


async def _all(db):
    return await db.market_listings.find({}, {"_id": 0}).to_list(None)


def test_listing_id_per_site():
    from services import market_listings as ml
    assert ml.listing_id("autotrader", AT.format(28870698)) == "28870698"
    assert ml.listing_id("webuycars", WBC.format("376E14412")) == "376E14412"
    assert ml.listing_id("carscoza", CZ.format(11372294)) == "11372294"
    assert ml.listing_id("carscoza", "https://www.cars.co.za/for-sale/used/no-id/") is None
    assert ml.listing_id("carscoza", "https://evil.example/for-sale/used/x/1/") is None    # not the site's own host
    assert ml.listing_id("webuycars", AT.format(1)) is None                                  # another site's link


def test_the_same_advert_read_three_times_is_one_record(monkeypatch):
    async def scenario(api, tokens, db):
        for _ in range(3):
            await _store(["A1"])
        return await _all(db)

    rows = run(monkeypatch, scenario)
    assert len(rows) == 1
    assert [h["price"] for h in rows[0]["price_history"]] == [200000]                   # same price: no new entry
    assert [h["mileage_km"] for h in rows[0]["mileage_history"]] == [80000]


def test_a_price_change_is_added_to_the_history(monkeypatch):
    from services import market_listings as ml
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)

    async def scenario(api, tokens, db):
        for hours, price in ((0, 200000), (1, 200000), (2, 190000)):
            await _store(_wbc("A1", price=price), when=t0 + timedelta(hours=hours))
        return (await _all(db))[0]

    r = run(monkeypatch, scenario)
    assert r["price"] == 190000
    assert r["price_history"] == [{"at": ml._ts(t0), "price": 200000},
                                  {"at": ml._ts(t0 + timedelta(hours=2)), "price": 190000}]
    assert r["first_seen_at"] == ml._ts(t0) and r["last_seen_at"] == ml._ts(t0 + timedelta(hours=2))


def test_concurrent_and_late_reads_of_one_advert_keep_one_consistent_record(monkeypatch):
    from services import market_listings as ml
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
    seen = [(3, 190000), (0, 200000), (5, 185000), (1, 200000), (4, 190000), (2, 195000)]  # (hour, price), out of order

    async def scenario(api, tokens, db):
        await asyncio.gather(*[_store(_wbc("A1", price=p), when=t0 + timedelta(hours=h)) for h, p in seen])
        return await _all(db)

    rows = run(monkeypatch, scenario)
    assert len(rows) == 1
    r = rows[0]
    assert r["last_seen_at"] == ml._ts(t0 + timedelta(hours=5)) and r["price"] == 185000   # the newest observation wins
    ats = [h["at"] for h in r["price_history"]]
    prices = [h["price"] for h in r["price_history"]]
    assert ats == sorted(set(ats))                                                        # in time order, no duplicates
    assert prices[-1] == 185000 and all(a != b for a, b in zip(prices, prices[1:]))       # an entry only on change
    assert r["first_seen_at"] <= r["last_seen_at"]


def test_a_failed_write_leaves_no_half_written_advert(monkeypatch):
    from services import market_listings as ml
    real = ml._merged
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)

    def flaky(cur, x, *a, **kw):
        if x["url"].endswith("/B2"):
            raise RuntimeError("write failed")
        return real(cur, x, *a, **kw)

    async def scenario(api, tokens, db):
        monkeypatch.setattr(ml, "_merged", flaky)
        with pytest.raises(RuntimeError):
            await _store(["A1", "B2", "C3"], when=t0)
        after_failure = sorted(r["listing_id"] for r in await _all(db))
        monkeypatch.setattr(ml, "_merged", real)
        await _store(["A1", "B2", "C3"], when=t0 + timedelta(hours=1))                  # the same read, retried
        return after_failure, await _all(db)

    after_failure, rows = run(monkeypatch, scenario)
    assert after_failure == ["A1"]                                                         # B2 rolled back, C3 not reached
    assert sorted(r["listing_id"] for r in rows) == ["A1", "B2", "C3"]
    a1 = next(r for r in rows if r["listing_id"] == "A1")
    assert len(a1["price_history"]) == 1 and a1["first_seen_at"] == ml._ts(t0)             # the retry added no duplicate


def test_the_same_car_on_two_sites_is_two_records_linked_by_fingerprint(monkeypatch):
    from services import market_listings as ml

    async def scenario(api, tokens, db):
        await ml.store("carscoza", "Toyota", "Corolla", _criteria(), [_row("carscoza", CZ.format(1), mileage=81000)])
        await _store(_wbc("A1", mileage=82500))
        await _store(_wbc("B2", mileage=150000))
        return {r["source"] + ":" + r["listing_id"]: r["fingerprint"] for r in await _all(db)}

    prints = run(monkeypatch, scenario)
    assert len(prints) == 3
    assert prints["carscoza:1"] == prints["webuycars:A1"] == "toyota|corolla|2019|4|white|durban"
    assert prints["webuycars:B2"] != prints["carscoza:1"]                                 # another mileage band


def test_only_vehicle_facts_are_stored_and_histories_are_bounded(monkeypatch):
    from services import market_listings as ml
    monkeypatch.setattr(ml, "HISTORY_MAX", 3)
    monkeypatch.setattr(ml, "SUBMISSIONS_MAX", 2)
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)

    async def scenario(api, tokens, db):
        for i in range(5):
            await _store(_wbc("A1", price=200000 - i * 1000, photo="https://photos.webuycars.co.za/p.jpg",
                              note="Call Jane on 082 000 0000"),
                         when=t0 + timedelta(hours=i), submission_id=f"s{i % 3}")
        return (await _all(db))[0]

    r = run(monkeypatch, scenario)
    assert set(r) == {"id", "source", "listing_id", "url", "year", "variant", "price", "mileage_km", "colour",
                      "location", "transmission", "fuel", "body", "make", "model", "fingerprint", "search",
                      "search_key", "first_seen_at", "last_seen_at", "status", "price_history", "mileage_history",
                      "submission_ids"}
    assert "Jane" not in str(r) and "photos." not in str(r)                               # no seller, note or photo
    assert [h["price"] for h in r["price_history"]] == [198000, 197000, 196000]           # the latest HISTORY_MAX
    assert r["submission_ids"] == ["s0", "s1"]                                            # the latest SUBMISSIONS_MAX


def test_gone_only_when_a_complete_read_no_longer_shows_it(monkeypatch):
    now = datetime.now(timezone.utc)

    async def scenario(api, tokens, db):
        status = lambda rows: {r["listing_id"]: r["status"] for r in rows}  # noqa: E731
        await _store(["A1", "B2", "C3"], when=now - timedelta(days=20))
        await _store(["D4"], when=now - timedelta(days=5))
        await _store(["B2"], when=now)                                      # incomplete: proves nothing missing
        partial = status(await _all(db))
        await _store(["B2", "C3"], when=now + timedelta(seconds=1), complete=True)
        complete = status(await _all(db))
        await _store(["A1"], when=now + timedelta(seconds=2))
        back = status(await _all(db))["A1"]
        return partial, complete, back

    partial, complete, back = run(monkeypatch, scenario)
    assert set(partial.values()) == {"active"}
    assert complete == {"A1": "gone", "B2": "active", "C3": "active", "D4": "active"}     # D4: missing, but seen 5 days ago
    assert back == "active"                                                              # seen again: on sale again


def test_records_past_retention_are_deleted(monkeypatch):
    from services import market_listings as ml
    now = datetime.now(timezone.utc)

    async def scenario(api, tokens, db):
        await _store(["OLD"], when=now - timedelta(days=ml.RETAIN_DAYS + 1))
        await _store(["NEW"], when=now - timedelta(days=1))
        return await ml.expire_old(now), [r["listing_id"] for r in await _all(db)]

    assert run(monkeypatch, scenario) == (1, ["NEW"])


def test_a_record_seen_again_during_the_purge_is_kept(monkeypatch):
    from services import market_listings as ml
    now = datetime.now(timezone.utc)
    old = now - timedelta(days=ml.RETAIN_DAYS + 1)

    async def scenario(api, tokens, db):
        await _store(["SEEN", "STALE"], when=old)
        cutoff = ml._retain_cutoff(now)
        ids = await ml._expired_ids(cutoff)                          # both selected for deletion...
        await _store(["SEEN"], when=now)                             # ...then SEEN is read again,
        await _store(["STALE"], when=old - timedelta(days=1))        # and a late, older read of STALE arrives
        deleted = await ml._delete_expired(ids, cutoff)
        return len(ids), deleted, [r["listing_id"] for r in await _all(db)]

    assert run(monkeypatch, scenario) == (2, 1, ["SEEN"])                                 # the fresh one survives


def test_retention_runs_with_storage_switched_off(monkeypatch):
    from services import market_listings as ml
    monkeypatch.setenv("MARKET_LISTINGS_STORE", "")
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "false")
    now = datetime.now(timezone.utc)

    async def scenario(api, tokens, db):
        await _store(["OLD"], when=now - timedelta(days=ml.RETAIN_DAYS + 1))  # kept while storing was on
        await _store(["NEW"], when=now - timedelta(days=1))
        return await ml.run_pass(now), [r["listing_id"] for r in await _all(db)]

    assert run(monkeypatch, scenario) == ({"searched": 0, "dropped": 0, "expired": 1}, ["NEW"])


def test_only_an_authoritative_full_read_counts_as_complete(monkeypatch):
    from services import live_listings as ll
    seen = []
    monkeypatch.setattr(ll, "on_fresh_read", lambda *a, **kw: seen.append(kw))
    other = _row("webuycars", "https://www.webuycars.co.za/car-for-sale/Toyota/Yaris/X9")
    cases = {
        "full": (_wbc("A1", "B2"), 2, True),
        "fallback total": (_wbc("A1", "B2"), 2),                    # the site gave no total: a parsed count
        "parser dropped a row": (_wbc("A1", "B2"), 3, True),        # 3 results, 2 parsed
        "more than read": (_wbc("A1", "B2"), 200, True),
        "another vehicle": ([*_wbc("A1"), other], 2, True),
        "pages overlap": (_wbc("A1", "B2", "B2"), 3, True),       # 3 rows, but only 2 of the 3 adverts
    }

    async def go():
        out = {}
        for name, answer in cases.items():
            async def fetch(make, model, c, answer=answer):
                return answer
            monkeypatch.setitem(ll._FETCH, "webuycars", fetch)
            ll._cache.clear()
            result = await ll.search("webuycars", "Toyota", "Corolla", _criteria())
            out[name] = (seen[-1]["complete"], seen[-1]["observed_at"] == result["fetched_at"], result["cached"])
        return out

    out = asyncio.run(go())
    assert out == {"full": (True, True, False), "fallback total": (False, True, False),
                   "parser dropped a row": (False, True, False), "more than read": (False, True, False),
                   "another vehicle": (False, True, False), "pages overlap": (False, True, False)}


def test_the_site_total_is_authoritative_only_when_the_site_gave_one(monkeypatch):
    import json as _json
    from services import live_listings as ll
    from services import live_listings_net as net
    item = {"Make": "Toyota", "Model": "Corolla", "StockNumber": "A1", "Year": 2019, "Price": 200000}
    assert ll.parse_webuycars({"data": [item]}) == (ll.parse_webuycars({"data": [item]})[0], 1)  # display: a fallback
    assert ll.parse_webuycars({"data": [item]}, exact=True)[1] is None                          # exact: no total given
    answers = []

    async def fake_fetch(site, method, url, **kw):
        return _json.dumps(answers.pop(0)).encode()
    monkeypatch.setattr(net, "fetch", fake_fetch)

    async def go():
        answers.extend([{"total": {"value": 1}, "data": [item]}, {"data": [item]}])
        return [(await ll._webuycars("Toyota", "Corolla", _criteria()))[1:] for _ in range(2)]

    assert asyncio.run(go()) == [(1, True), (1, False)]


def test_the_recheck_adds_only_new_adverts_and_records_successful_reads(monkeypatch):
    from services import live_listings as ll
    from services import market_listings as ml
    monkeypatch.setattr(ll, "on_fresh_read", ml.store_soon)
    adverts = _wbc("A1")

    async def wbc(make, model, c):
        return list(adverts), len(adverts), True

    async def down(make, model, c):
        raise ll.SiteUnavailable("the site answered 503")
    monkeypatch.setitem(ll._FETCH, "webuycars", wbc)
    monkeypatch.setitem(ll._FETCH, "autotrader", down)
    now = datetime.now(timezone.utc).isoformat()

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            {"id": "sub-a", "dealership_id": "DA", "status": "pending", "created_at": now},
            {"id": "sub-done", "dealership_id": "DA", "status": "declined", "created_at": now}])
        for sub, source in (("sub-a", "webuycars"), ("sub-a", "autotrader"), ("sub-done", "webuycars")):
            await ml.remember_search(sub, source, "Toyota", "Corolla", _criteria(), "1.8 Prestige")
        first = await ml.recheck_pass()
        before = await db.market_listings.find_one({"listing_id": "A1"}, {"_id": 0})
        adverts.extend(_wbc("B2", price=210000))
        ll._cache.clear()  # past the 30-minute cache: the next pass reads the site again
        await asyncio.sleep(0.03)  # a later clock tick: a pass takes only what was checked before it started
        second = await ml.recheck_pass()
        after_fresh = {s["id"]: s for s in await db.market_searches.find({}, {"_id": 0}).to_list(None)}
        rows = await _all(db)
        await asyncio.sleep(0.03)
        third = await ml.recheck_pass()                     # within the 30 minutes: answered from the cache
        searches = {s["id"]: s for s in await db.market_searches.find({}, {"_id": 0}).to_list(None)}
        return first, second, third, before, rows, after_fresh, searches

    first, second, third, before, rows, after_fresh, searches = run(monkeypatch, scenario)
    assert (first["searched"], first["dropped"], second["searched"], third["searched"]) == (2, 1, 2, 2)
    assert sorted(r["listing_id"] for r in rows) == ["A1", "B2"]                           # one new, none duplicated
    old = next(r for r in rows if r["listing_id"] == "A1")
    assert old["first_seen_at"] == before["first_seen_at"] and old["last_seen_at"] > before["last_seen_at"]
    assert old["submission_ids"] == ["sub-a"]
    assert set(searches) == {"sub-a:webuycars", "sub-a:autotrader"}                       # the closed car's search dropped
    fresh, cached = after_fresh["sub-a:webuycars"], searches["sub-a:webuycars"]
    # observed_at is when the site was read (the fetch), the same time the adverts were stored as seen.
    assert fresh["last_result"] == "fresh" and fresh["observed_at"] == old["last_seen_at"]
    # To the millisecond: the read and the check can land on one clock tick, and rounding then puts them out of order.
    assert fresh["observed_at"][:23] <= fresh["checked_at"][:23]
    # A cached answer is an attempt, not a new observation: observed_at keeps the fetch time.
    assert cached["last_result"] == "cached" and cached["observed_at"] == fresh["observed_at"]
    assert cached["checked_at"] > fresh["checked_at"]
    down = searches["sub-a:autotrader"]
    assert down["checked_at"] and down["last_result"] == "unavailable" and "observed_at" not in down


def test_the_recheck_is_bounded_and_takes_the_least_recently_checked_first(monkeypatch):
    from services import live_listings as ll
    from services import market_listings as ml
    monkeypatch.setattr(ml, "SEARCHES_PER_PASS", 3)
    monkeypatch.setattr(ml, "PAGE", 2)
    asked = []

    async def fake_search(source, make, model, c, derivative="", **kw):
        asked.append(kw["submission_id"])
        return {"status": "ok"}
    monkeypatch.setattr(ll, "search", fake_search)
    now = datetime.now(timezone.utc).isoformat()

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": f"s{i}", "dealership_id": "DA", "status": "pending", "created_at": now}
                                          for i in range(7)])
        for i in range(7):
            await ml.remember_search(f"s{i}", "webuycars", "Toyota", "Corolla", _criteria())
        passes = []
        for _ in range(3):
            before = len(asked)
            await ml.recheck_pass()
            passes.append(asked[before:])
        return passes

    passes = run(monkeypatch, scenario)
    assert [len(p) for p in passes] == [3, 3, 3]                                          # never more than the cap
    assert len(set(passes[0] + passes[1])) == 6 and passes[2][0] not in passes[0] + passes[1]  # unchecked first


@pytest.mark.parametrize("live, keep", [("false", "true"), ("true", "false"), ("true", "")])
def test_nothing_is_stored_unless_both_switches_are_on(monkeypatch, live, keep):
    from services import live_listings as ll
    from services import market_listings as ml
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", live)
    monkeypatch.setenv("MARKET_LISTINGS_STORE", keep)
    monkeypatch.setattr(ll, "on_fresh_read", ml.store_soon)

    async def fetch(make, model, c):
        return _wbc("A1"), 1
    monkeypatch.setitem(ll._FETCH, "webuycars", fetch)

    async def scenario(api, tokens, db):
        await db.market_searches.insert_one({"id": "sub-b:autotrader", "submission_id": "sub-b", "source": "autotrader",
                                             "make": "Toyota", "model": "Corolla", "checked_at": "",
                                             "criteria": _criteria()._asdict(), "derivative": ""})
        passed = await ml.recheck_pass()
        await ll.search("webuycars", "Toyota", "Corolla", _criteria())
        r = await api.get("/api/live-listings", headers=auth(tokens["b"]), params={**Q, "submission_id": "sub-b"})
        await ml.drain()
        return passed, r.status_code, len(await _all(db)), await db.market_searches.count_documents({})

    passed, code, listings, searches = run(monkeypatch, scenario)
    assert passed == {"searched": 0, "dropped": 0} and code == 200
    assert listings == 0 and searches == 1                                                # only the row put there by hand


def test_only_the_cars_own_dealership_saves_its_search(monkeypatch):
    from services import live_listings as ll

    async def fetch(make, model, c):
        return [], 0
    monkeypatch.setitem(ll._FETCH, "webuycars", fetch)

    async def scenario(api, tokens, db):
        get = lambda who, sub: api.get("/api/live-listings", headers=auth(tokens[who]),  # noqa: E731
                                       params={**Q, "submission_id": sub})
        other = (await get("a", "sub-b")).status_code
        missing = (await get("b", "nope")).status_code
        bad = (await get("b", "a;b")).status_code
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent = await get("a", "sub-b")                                                  # may read, may not save
        saved_by_agent = await db.market_searches.count_documents({})
        own = (await get("b", "sub-b")).status_code
        saved = await db.market_searches.find({}, {"_id": 0}).to_list(None)
        return other, missing, bad, agent.status_code, saved_by_agent, own, saved

    other, missing, bad, agent, saved_by_agent, own, saved = run(monkeypatch, scenario)
    assert (other, missing, bad, agent, own) == (403, 404, 422, 200, 200)
    assert saved_by_agent == 0
    assert [(s["id"], s["make"], s["model"]) for s in saved] == [("sub-b:webuycars", "Toyota", "Corolla")]


def test_shutdown_cancels_and_joins_the_stores_under_way(monkeypatch):
    from services import market_listings as ml

    async def slow(*a, **kw):
        await asyncio.sleep(30)
    monkeypatch.setattr(ml, "store", slow)

    async def go():
        ml.store_soon("webuycars", "Toyota", "Corolla", _criteria(), _wbc("A1"))
        ml.store_soon("webuycars", "Toyota", "Corolla", _criteria(), _wbc("B2"))
        ml.store_soon("webuycars", "Toyota", "Corolla", _criteria(), _wbc("C3"))  # past MAX_PENDING: skipped
        running = len(ml._pending)
        await ml.shutdown()
        return running, len(ml._pending), dict(ml.stats)

    assert asyncio.run(go()) == (2, 0, {"skipped": 1, "cancelled": 2})


def test_a_site_we_may_not_keep_is_live_only_while_the_others_are_kept(monkeypatch):
    """#1608 review: Cars.co.za has no permission to be kept, so nothing of it reaches the history or the re-checks."""
    from services import live_listings as ll
    from services import market_listings as ml
    monkeypatch.setattr(ll, "on_fresh_read", ml.store_soon)
    asked = []

    def site(name, rows):
        async def fetch(make, model, c):
            asked.append(name)
            return rows, len(rows), True
        monkeypatch.setitem(ll._FETCH, name, fetch)
    site("webuycars", _wbc("A1"))
    site("carscoza", [_row("carscoza", CZ.format(1))])

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "status": "pending"})
        for source in ("webuycars", "carscoza"):
            assert len((await ll.search(source, "Toyota", "Corolla", _criteria()))["listings"]) == 1  # both are shown
            await ml.remember_search("sub-a", source, "Toyota", "Corolla", _criteria())
        await ml.drain()
        saved = [s["source"] for s in await db.market_searches.find({}, {"_id": 0}).to_list(None)]
        await db.market_searches.insert_one({"id": "sub-a:carscoza", "submission_id": "sub-a", "source": "carscoza", "make": "Toyota",
                                             "model": "Corolla", "criteria": {"year_from": 2019, "year_to": 2019}, "checked_at": ""})
        ll._cache.clear()
        asked.clear()
        done = await ml.recheck_pass()                      # one saved before the rule is dropped, never run
        left = [s["source"] for s in await db.market_searches.find({}, {"_id": 0}).to_list(None)]
        return saved, {r["source"] for r in await _all(db)}, done, list(asked), left

    assert run(monkeypatch, scenario) == (["webuycars"], {"webuycars"}, {"searched": 1, "dropped": 1}, ["webuycars"], ["webuycars"])
