"""Few adverts for the car's own year: the years beside it are read too, the own year first (#1603). And each person's own
AutoTrader dealer rating (#1604), which never reaches another person, the kept adverts or the daily recheck."""
import asyncio
from datetime import date

from services import live_listings as ll, market_listings, market_queue
from test_api_core import auth, run

C = ll.Criteria(2022, 2025, "Petrol", "Automatic")
OWN, NEAR = C._replace(year_from=2023, year_to=2023), C._replace(year_from=2021, year_to=2024)


def ad(year, n=0, match="exact"):
    return {"year": year, "match": match, "url": f"https://x/{year}/{n}"}


def _site(monkeypatch, own, near=None, wide=None, total=7, near_status="ok", wide_status="ok"):
    calls = []

    async def search(source, make, model, c, **kw):
        calls.append(c)
        status, rows, count, at = (("ok", own, total, 10) if c.year_from == c.year_to
                                   else (wide_status, wide or [], 40, 30) if c == C else (near_status, near or [], 30, 20))
        if status != "ok":
            return {"status": status, "retry_after_ms": 1250}
        return {"status": "ok", "listings": rows, "total_on_site": count, "fetched_at": at, "criteria": c._asdict()}

    monkeypatch.setattr(ll, "search", search)
    return calls


def _read(**kw):
    return asyncio.run(ll.search_own_year_first("autotrader", "VW", "Tiguan", C, 2023, **kw))


def test_fewer_than_25_reads_two_years_back_and_one_ahead_with_the_own_year_first(monkeypatch):
    own = [ad(2023), ad(2023, 1, None)]
    calls = _site(monkeypatch, own, near=[ad(2022), ad(2023), ad(2024)], total=24)
    out = _read()
    assert calls == [OWN, NEAR]
    assert out["listings"] == [*own, ad(2022), ad(2024)]  # the own year whole and first, nothing twice
    assert out["total_on_site"] == 30 and out["fetched_at"] == 10  # the older of the two reads is the one said
    assert out["nearby"] and (out["criteria"]["year_from"], out["criteria"]["year_to"]) == (2021, 2024)


def test_25_or_more_reads_the_own_year_alone(monkeypatch):
    calls = _site(monkeypatch, [ad(2023)], total=25)
    assert _read()["listings"] == [ad(2023)] and calls == [OWN]


def test_the_own_year_shows_while_the_others_are_on_their_way_and_stands_if_they_fail(monkeypatch):
    _site(monkeypatch, [ad(2023)], near_status="pending")
    out = _read()
    assert out["status"] == "pending" and out["listings"] == [ad(2023)] and out["retry_after_ms"] == 1250
    _site(monkeypatch, [ad(2023)], near_status="unavailable")
    out = _read()
    assert out["status"] == "ok" and out["listings"] == [ad(2023)]


def test_no_exact_advert_nearby_reads_the_production_years(monkeypatch):
    own, near = ad(2023, 0, None), ad(2021, 0, None)
    calls = _site(monkeypatch, [own], near=[near], wide=[ad(2025)])
    out = _read()
    assert calls == [OWN, NEAR, C] and not out.get("nearby")  # exact in other years only: opens on them (#718)
    assert out["listings"] == [own, near, ad(2025)]  # a capped read never drops what was read before it
    assert (out["criteria"]["year_from"], out["criteria"]["year_to"]) == (2021, 2025)
    _site(monkeypatch, [own], near=[near], wide=[ad(2025, 0, None)])
    assert _read()["nearby"]  # nothing exact anywhere: the other years keep their own section
    calls = _site(monkeypatch, [], near=[ad(2022)])
    out = _read()
    assert out["listings"] == [ad(2022)] and calls == [OWN, NEAR]
    assert out["nearby"]  # an exact advert of another year is never the car's own figure


def test_an_own_year_without_an_exact_advert_stays_while_more_is_read_and_if_that_fails(monkeypatch):
    own, near = ad(2023, 0, "wider"), ad(2022, 0, None)
    for status, said in (("pending", "pending"), ("unavailable", "ok")):
        _site(monkeypatch, [own], near_status=status)
        out = _read()
        assert out["status"] == said and out["listings"] == [own]
        _site(monkeypatch, [own], near=[near], wide_status=status)
        out = _read()
        assert out["status"] == said and out["listings"] == [own, near]
        _site(monkeypatch, [own], total=60, wide_status=status)  # a busy year: straight to the production years
        out = _read()
        assert out["status"] == said and out["listings"] == [own]
        _site(monkeypatch, [], near_status=status)  # nothing to show yet
        assert _read()["status"] == status


def test_a_poll_is_given_the_saved_own_year_again_once_its_shared_result_has_expired(monkeypatch):
    """The first answer came from the saved results, up to hours old; the shared ones are gone after 30 minutes."""
    from services import market_snapshots
    saved, asked = {"listings": [], "fetched_at": 1}, []

    async def dispatch(*args, poll=False, defer=False):
        asked.append(poll)
        return state, None

    async def lookup(*args):
        if saved is None:
            raise market_snapshots.ReadUnavailable
        return saved

    monkeypatch.setattr(market_queue, "dispatch", dispatch)
    monkeypatch.setattr(market_snapshots, "lookup", lookup)
    args = ("autotrader", "VW", "Tiguan", OWN, "u", "d")
    for state in ("unavailable", "pending"):
        assert asyncio.run(market_snapshots.read_or_enqueue(*args, poll=True)) == ("ok", saved)
    saved = None
    assert asyncio.run(market_snapshots.read_or_enqueue(*args, poll=True)) == ("pending", None)
    assert asked == [True] * 3  # never a new read


def test_a_tile_with_an_exact_advert_of_its_year_reads_nothing_more(monkeypatch):
    calls = []

    async def search(source, make, model, c, **kw):
        calls.append(c)
        return {"status": "ok", "total_on_site": 3, "figures": {"count": int(exact), "other": None}}

    monkeypatch.setattr(ll, "search", search)
    exact = True
    _read(card=True, card_year=2023)
    assert calls == [OWN]
    exact = False
    calls.clear()
    _read(card=True, card_year=2023)
    assert calls == [OWN, NEAR, C]


def test_the_years_never_pass_next_year(monkeypatch):
    now = date.today().year
    assert ll.nearby_years(C, now + 1)[:2] == (now - 1, now + 1)
    assert market_queue._valid("autotrader", "VW", "Tiguan", ll.nearby_years(C, now + 1))


def test_the_rating_is_in_the_address_and_never_mixes_kept_searches():
    urls = {r: ll.autotrader_url("Volkswagen", "Tiguan", C._replace(rating=r)) for r in ll.RATINGS}
    assert "dealerrating" not in urls[0] and urls[3].endswith("dealerrating=3") and urls[4].endswith("dealerrating=4")
    keys = {market_queue._digest("autotrader", "VW", "Tiguan", C._replace(rating=r)) for r in ll.RATINGS}
    assert len(keys) == 3
    # The default is queued and kept as it always was, so nothing kept before this is lost.
    assert C.wire() == (2022, 2025, "Petrol", "Automatic") and ll.Criteria(*C.wire()) == C
    assert market_queue._valid("autotrader", "VW", "Tiguan", C._replace(rating=0))
    assert not market_queue._valid("autotrader", "VW", "Tiguan", C._replace(rating=2))
    assert not market_queue._valid("webuycars", "VW", "Tiguan", C._replace(rating=4))


def test_another_rating_is_not_kept_as_the_market(monkeypatch):
    monkeypatch.setattr(market_listings, "storing", lambda: True)
    monkeypatch.setattr(market_listings, "_store_logged", None)  # would raise if it got that far
    market_listings.store_soon("autotrader", "VW", "Tiguan", C._replace(rating=4), [ad(2023)])


def test_a_wider_read_leaves_an_advert_with_the_search_that_rechecks_it():
    def merged(cur, c):
        x = {"url": "u", "year": 2023, "variant": "v", "price": 1}
        return market_listings._merged(cur, x, "VW", "Tiguan", c, market_listings.search_key("autotrader", "VW", "Tiguan", c), "t", None)

    first = merged(None, OWN)
    assert merged(first, NEAR)["search_key"] == first["search_key"]
    assert merged(merged(None, NEAR), OWN)["search_key"] == first["search_key"]
    assert "rating" not in first["search"]


def test_each_person_has_their_own_rating_and_the_recheck_keeps_the_default(monkeypatch):
    monkeypatch.setenv("MARKET_LISTINGS_STORE", "true")
    read, saved = [], []

    async def search(source, make, model, c, **kw):
        read.append((source, c.rating))
        return {"status": "ok", "listings": [ad(2023)], "total_on_site": 90, "fetched_at": 1}

    monkeypatch.setattr(ll, "search", search)

    async def scenario(api, tokens, db):
        url, q = "/api/live-listings/preferences", {"make": "Volkswagen", "model": "Tiguan", "year": 2023, "car_year": 2023}
        a, b = auth(tokens["a"]), auth(tokens["b"])
        assert (await api.get(url, headers=a)).json() == {"autotrader_rating": 3}
        for bad in (2, False, "3", None):
            assert (await api.put(url, json={"autotrader_rating": bad}, headers=a)).status_code == 422
        assert (await api.get(url, headers=a)).json() == {"autotrader_rating": 3}
        assert (await api.put(url, json={"autotrader_rating": 0}, headers=b)).json() == {"autotrader_rating": 0}
        for who, source in ((a, "autotrader"), (b, "autotrader"), (b, "webuycars")):
            r = await api.get("/api/live-listings", params={**q, "source": source, "submission_id": "sub-b"} if who is b
                              else {**q, "source": source}, headers=who)
            assert r.status_code == 200, r.text
        saved.extend([r["criteria"] async for r in db.market_searches.find({}, {"_id": 0})])
        return (await api.get(url, headers=b)).json()

    assert run(monkeypatch, scenario) == {"autotrader_rating": 0}
    assert read == [("autotrader", 3), ("autotrader", 0), ("webuycars", 3)]
    assert saved and all("rating" not in c for c in saved)


def test_the_market_estimate_keeps_three_stars():
    sub = {"year": 2023, "fuel_type": "Petrol", "transmission": "Automatic"}
    assert ll.criteria_for(sub).rating == 3
