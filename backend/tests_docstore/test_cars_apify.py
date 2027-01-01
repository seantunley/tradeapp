"""Offline Cars.co.za contract tests. No account, live calls or production adverts."""
import asyncio
import json
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from services import cars_apify as actor, live_listings as ll, live_listings_net as net, market_queue as queue

C = ll.Criteria(2019, 2019, "Petrol", "Automatic")
DATASET = "testDataset123456"
RUN = {"actId": actor._ACTOR, "status": "SUCCEEDED", "defaultDatasetId": DATASET}
CAR = {"id": 12345, "make": "Volkswagen", "model": "T-Cross", "year": 2019, "currency": "ZAR",
       "variant": "1.0 TSI Comfortline Auto", "price": 230000, "mileageKm": 82000, "bodyType": "SUV",
       "fuelType": "Petrol", "transmission": "Automatic", "sellerType": "agent", "dealerName": "Example",
       "url": "https://www.cars.co.za/for-sale/used/2019-Volkswagen-T-Cross-Comfortline/12345/?tracking=no",
       "image": "https://img-ik.cars.co.za/carsimages/tr:n-search_result400x300:f-auto/12345.jpg?v=1",
       "dealerPhone": "do not expose", "description": "do not expose"}


@pytest.fixture
def settings(monkeypatch):
    monkeypatch.setenv("CARSCOZA_PROVIDER", "apify")
    monkeypatch.setenv("APIFY_CARS_TOKEN", "test-only")
    monkeypatch.setenv("APIFY_CARS_DAILY_RUN_LIMIT", "5")
    monkeypatch.setenv("MARKET_QUEUE_ENABLED", "1")
    monkeypatch.setattr(queue, "before_hop", AsyncMock())
    monkeypatch.setattr(actor, "_reserve", AsyncMock())


def fetch(monkeypatch, handler):
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            monkeypatch.setattr(net, "client", lambda: client)
            return await ll._fetch("carscoza", "Volkswagen", "T-Cross", C, archive=False)
    return asyncio.run(run())


def test_run_and_results_use_normal_market_pipeline(monkeypatch, settings):
    def handler(req):
        assert req.url.host == "api.apify.com" and req.url.scheme == "https"
        assert req.headers["authorization"] == "Bearer test-only" and "test-only" not in str(req.url)
        if req.method == "POST":
            assert req.url.path == f"/v2/actors/{actor._ACTOR}/runs"
            assert req.url.params["maxTotalChargeUsd"] == "0.20"
            assert req.url.params["timeout"] == "60"
            assert req.url.params["waitForFinish"] == "18"
            assert req.url.params["restartOnError"] == "false"
            assert req.url.params["build"] == "0.1.7"
            assert req.url.params["forcePermissionLevel"] == "LIMITED_PERMISSIONS"
            assert json.loads(req.content) == {"make": "Volkswagen", "model": "T-Cross", "minYear": 2019,
                "maxYear": 2019, "transmission": "Automatic", "fuelType": "Petrol",
                "sort": "newest", "monitorMode": False, "fetchDetails": False, "maxListings": 10}
            return httpx.Response(201, json={"data": RUN})
        assert req.method == "GET" and req.url.path == f"/v2/datasets/{DATASET}/items"
        assert "dealerPhone" not in req.url.params["fields"]
        other = dict(CAR, id=23456, url=CAR["url"].replace("12345", "23456"), transmission="Manual")
        return httpx.Response(200, json=[CAR, CAR, other, dict(CAR, year=2020), dict(CAR, model="T-Roc")])

    data = fetch(monkeypatch, handler)
    assert queue.before_hop.await_count == 2
    actor._reserve.assert_awaited_once_with(5)
    assert data["_complete"] is False and data["total_on_site"] is None
    public = queue._public(data, "carscoza")
    assert "do not expose" not in json.dumps(public) and "tracking" not in json.dumps(public)
    row, = public["listings"]
    assert row["verified"] and row["photo"] == CAR["image"].split("?")[0] and row["seller"] == "Example"
    assert row["mileage_km"] == 82000 and row["price"] == 230000
    car = ll.describe("1.0 TSI Comfortline DSG", "Volkswagen", "T-Cross")
    match = ll.with_trim(row, "Volkswagen", "T-Cross", car, C)
    assert ll._card_figures([match], 2019)["price"] == 230000
    assert ll._card_figures([match], 2020)["price"] is None


def test_sport_keeps_only_safe_links():
    item = dict(CAR, make="Land Rover", model="Range Rover Sport", year=2015, image="https://invalid.example/test",
                variant="5.0 V8 S|C HSE Dynamic", sellerType="Private",
                url="https://www.cars.co.za/for-sale/used/2015-Land-Rover-Range-Rover-Sport-V8/12345/")
    row = actor._row(item, "Land Rover", "Range Rover Sport", ll.Criteria(2015, 2015))
    assert row["photo"] is None and row["seller"] is None and row["variant"] == "5.0 V8 S/C HSE Dynamic"
    assert ll.matches_derivative(row["variant"], "SPORT 5.0 V8 S/C HSE DYNAMIC", "Land Rover", "Range Rover Sport")
    assert not ll.matches_derivative(row["variant"], "SPORT 5.0 V8 S/C SVR", "Land Rover", "Range Rover Sport")
    assert not actor._row(item, "Land Rover", "Range Rover", ll.Criteria(2015, 2015))


def test_only_paid_start_is_metered():
    from core.running_costs import suppliers
    path = f"/v2/actors/{actor._ACTOR}/runs"
    assert suppliers.kind_of("api.apify.com", path) == "market_search"
    assert suppliers.kind_of("api.apify.com", path + "/last") is None
    assert suppliers.kind_of("api.apify.com", "/v2/datasets/test/items") is None
    assert suppliers.kind_of("other.api.apify.com", path) is None


def test_development_budget_and_retry_only_the_dataset(monkeypatch, settings):
    monkeypatch.setenv("APP_STAGE", "development")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "aws-cpt-dev")
    monkeypatch.delenv("CARSCOZA_PROVIDER")
    monkeypatch.setenv("APIFY_CARS_DAILY_RUN_LIMIT", "100")
    calls = []

    def reply(req):
        calls.append(req.method)
        if req.method == "POST":
            return httpx.Response(201, json={"data": RUN})
        return httpx.Response(502) if len(calls) == 2 else httpx.Response(200, json=[CAR])

    assert fetch(monkeypatch, reply)["listings"][0]["seller"] == "Example"
    assert calls == ["POST", "GET", "GET"]
    assert queue.before_hop.await_count == 3
    actor._reserve.assert_awaited_once_with(10)


@pytest.mark.parametrize("badge,actual", [("C-Class", "C Class"), ("Atto2", "Atto 2")])
def test_equivalent_badges_and_demo_links(badge, actual):
    url = CAR["url"].replace("T-Cross", actual.replace(" ", "-")).replace("/used/", "/demo/")
    row = actor._row(dict(CAR, model=actual, url=url, sellerType="Dealer"), "Volkswagen", badge, C)
    assert row["seller"] == "Example" and "/demo/" in row["url"]
    assert not actor._row(dict(CAR, model=actual + " XL", url=url), "Volkswagen", badge, C)


def test_cached_card_checks_nearby_before_production(monkeypatch, settings):
    first = {"status": "ok", "total_on_site": None, "figures": {"count": 0}}
    near = {**first, "figures": {"count": 0, "other": 1}}
    search = AsyncMock(side_effect=[first, near])
    monkeypatch.setattr(ll, "search", search)
    out = asyncio.run(ll.search_own_year_first("carscoza", "Volkswagen", "T-Cross",
                                              C._replace(year_to=2024), 2019, card=True))
    assert out == near and search.await_args_list[1].args[3] == ll.nearby_years(C, 2019)


@pytest.mark.parametrize("local", [True, False])
def test_rechecks_exclude_paid_searches_before_paging(monkeypatch, settings, local):
    from services import market_listings as history, market_snapshots

    db = MagicMock()
    find = db[history.SEARCHES].find
    find.return_value.to_list = AsyncMock(return_value=[])
    monkeypatch.setattr(history, "db", db)
    monkeypatch.setattr(history, "storing", lambda: True)
    monkeypatch.setattr(history, "drain", AsyncMock())
    monkeypatch.setattr(market_snapshots, "enabled", lambda: local)
    assert asyncio.run(history.recheck_pass())["searched"] == 0
    assert find.call_args.args[0]["source"] == {"$ne": "carscoza"}


def test_paid_search_requires_a_dealer_even_across_worker_changes(monkeypatch, settings):
    from test_market_queue import _redis

    provider = AsyncMock(return_value=([actor._row(CAR, "Volkswagen", "T-Cross", C)], None, False))
    monkeypatch.setitem(ll._FETCH, "carscoza", provider)
    monkeypatch.delenv("MARKET_LOCAL_READS", raising=False)

    async def scenario(db):
        async def read(**kwargs):
            return await ll.search("carscoza", "Volkswagen", "T-Cross", C, user_id="tester",
                                   defer=True, **kwargs)

        assert (await read(card=True, dealer_search=True))["status"] == "unavailable"
        assert (await read())["status"] == "unavailable"
        assert (await read(poll=True, dealer_search=True))["status"] == "unavailable"
        assert not await queue.process_one("carscoza")
        assert (await read(dealer_search=True))["status"] == "pending"
        assert await queue.process_one("carscoza")
        assert (await read(card=True))["status"] == "ok"
        assert (await read(dealer_search=True))["status"] == "ok"
        monkeypatch.setenv("CARSCOZA_PROVIDER", "site")
        assert (await queue.dispatch("carscoza", "Volkswagen", "Polo", C, "old", None, defer=True))[0] == "pending"
        monkeypatch.setenv("CARSCOZA_PROVIDER", "apify")
        assert await queue.process_one("carscoza")
        provider.assert_awaited_once()

    _redis(monkeypatch, scenario)


@pytest.mark.parametrize("change", [{"id": "11111"}, {"price": -1}, {"currency": "USD"}, {"year": 2020},
    {"url": "https://evil.example/for-sale/used/2019-Volkswagen-T-Cross/12345/"},
    {"url": CAR["url"].replace("2019", "2018")}, {"variant": ""}, {"model": "Polo"}])
def test_wrong_or_untrusted_results_are_unavailable(monkeypatch, settings, change):
    def reply(req):
        return httpx.Response(201, json={"data": RUN}) if req.method == "POST" else httpx.Response(200, json=[dict(CAR, **change)])
    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, reply)


@pytest.mark.parametrize("change", [{"status": "RUNNING"}, {"status": "FAILED"}, {"actId": "another"},
                                    {"defaultDatasetId": "../other"}, {"defaultDatasetId": None}])
def test_no_download_from_an_unfinished_or_invalid_run(monkeypatch, settings, change):
    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, lambda req: httpx.Response(201, json={"data": dict(RUN, **change)}))
    assert queue.before_hop.await_count == 1


def test_completed_run_with_projected_error_never_counts_as_empty(monkeypatch, settings, caplog):
    calls = []

    def reply(req):
        calls.append(req.method)
        if req.method == "POST":
            return httpx.Response(201, json={"data": RUN})
        return httpx.Response(200, json=[{}])

    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, reply)
    assert "market_apify dataset=empty_record" in caplog.text
    assert calls == ["POST", "GET"]
    actor._reserve.assert_awaited_once_with(5)


def test_empty_needs_confirmation(monkeypatch, settings):
    run = RUN.copy()

    def reply(req):
        return httpx.Response(201, json={"data": run}) if req.method == "POST" else httpx.Response(200, json=[])

    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, reply)
    run["statusMessage"] = "Done: 7 vehicles delivered."
    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, reply)
    run["statusMessage"] = "Done: 0 vehicles delivered."
    assert fetch(monkeypatch, reply)["listings"] == []


def test_no_redirect_or_retry(monkeypatch, settings):
    def redirect(req):
        assert req.url.host == "api.apify.com"
        return httpx.Response(307, headers={"location": "https://example.org/"})
    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, redirect)
    assert queue.before_hop.await_count == 1
    actor._reserve.assert_awaited_once()


@pytest.mark.parametrize("setting", ["APIFY_CARS_TOKEN", "APIFY_CARS_DAILY_RUN_LIMIT", "MARKET_QUEUE_ENABLED"])
def test_missing_configuration_never_runs(monkeypatch, settings, setting):
    monkeypatch.delenv(setting)
    with pytest.raises(net.SiteUnavailable):
        fetch(monkeypatch, lambda req: pytest.fail("Unexpected request"))
    actor._reserve.assert_not_called()


def test_worker_pause_and_exhausted_budget(monkeypatch, settings):
    queue.before_hop.side_effect = net.Busy()
    with pytest.raises(net.Busy):
        fetch(monkeypatch, lambda req: pytest.fail("No request during a pause"))
    actor._reserve.assert_not_called()
    queue.before_hop.side_effect = None
    actor._reserve.side_effect = net.Busy()
    with pytest.raises(net.Busy):
        fetch(monkeypatch, lambda req: pytest.fail("No request over budget"))


def test_concurrent_daily_reservations(monkeypatch, caplog):
    from test_market_queue import _redis

    async def scenario(db):
        results = await asyncio.gather(*(actor._reserve(3) for _ in range(8)), return_exceptions=True)
        assert results.count(None) == 3
        assert sum(isinstance(r, net.Busy) for r in results) == 5
        assert sum(isinstance(r, net.DailyLimit) for r in results) == 5
        assert sum("market_apify daily_limit" in r.getMessage() for r in caplog.records) == 1
        key = actor.scale_store.key("{market-v1}:cars-runs")
        assert 0 <= await db.ttl(key) <= 86400

    _redis(monkeypatch, scenario)


def test_sample_count_never_becomes_a_site_total(monkeypatch):
    base = {"status": "ok", "total_on_site": None, "read": 1, "fetched_at": 1,
            "listings": [{"url": "one", "match": "exact"}], "criteria": C._asdict()}
    wider = {**base, "listings": [*base["listings"], {"url": "two"}]}
    search = AsyncMock(side_effect=[base, wider])
    monkeypatch.setattr(ll, "search", search)
    out = asyncio.run(ll.search_own_year_first("carscoza", "Volkswagen", "T-Cross", C._replace(year_to=2024), 2019))
    assert search.await_args_list[0].args[3] == C
    assert out["nearby"] and len(out["listings"]) == 2 and out["total_on_site"] is None


def test_full_exact_sample_finishes_after_one_range(monkeypatch):
    first = {"status": "ok", "total_on_site": None, "read": 10, "listings": [{"match": "exact"}]}
    search = AsyncMock(return_value=first)
    monkeypatch.setattr(ll, "search", search)
    result = asyncio.run(ll.search_own_year_first("carscoza", "Volkswagen", "T-Cross",
                                                C._replace(year_to=2024), 2019, dealer_search=True))
    assert result == first
    search.assert_awaited_once()


def test_daily_limit_crosses_the_real_queue(monkeypatch, settings):
    from test_market_queue import _redis

    async def scenario(db):
        calls = []

        async def limited(make, model, criteria):
            calls.append(model)
            raise net.DailyLimit()

        monkeypatch.setitem(ll._FETCH, "carscoza", limited)
        monkeypatch.delenv("MARKET_LOCAL_READS", raising=False)
        kw = dict(defer=True, dealer_search=True, user_id="viewer")
        assert (await ll.search("carscoza", "Volkswagen", "Polo", C, **kw))["status"] == "pending"
        assert await queue.process_one("carscoza")
        result = await ll.search("carscoza", "Volkswagen", "Polo", C, poll=True, **kw)
        assert result["reason"] == "daily_limit" and "midnight SAST" in result["message"]
        assert result["search_url"].startswith("https://www.cars.co.za/") and calls == ["Polo"]

    _redis(monkeypatch, scenario)


def test_paid_snapshot_waits_for_current_price_and_keeps_fallback(monkeypatch):
    from services import market_snapshots as index
    import time
    from datetime import timezone

    monkeypatch.setattr(index, "SAST", timezone.utc)
    monkeypatch.setattr(index, "OPEN_HOUR", 0)
    monkeypatch.setattr(index, "CLOSE_HOUR", 24)
    old = {"fetched_at": time.time() - 10800, "listings": [{"price": 230099}], "_older": True}
    fresh = {"fetched_at": time.time(), "listings": [{"price": 199000}]}
    lookup = AsyncMock(return_value=old)
    monkeypatch.setattr(index, "lookup", lookup)
    monkeypatch.setattr(queue, "dispatch", AsyncMock(side_effect=[
        ("pending", None), ("pending", None), ("ok", fresh), ("unavailable", None), ("daily_limit", None)]))

    async def scenario():
        args = ("carscoza", "Volkswagen", "T-Cross", C, "viewer", None)
        assert await index.read_or_enqueue(*args, dealer_search=True) == ("pending", None)
        assert await index.read_or_enqueue(*args, dealer_search=True, poll=True) == ("pending", None)
        lookup.assert_awaited_once()
        assert await index.read_or_enqueue(*args, dealer_search=True, poll=True) == ("ok", fresh)
        assert await index.read_or_enqueue(*args, dealer_search=True, poll=True) == ("ok", old)
        assert await index.read_or_enqueue(*args, dealer_search=True) == ("ok", {**old, "_daily_limit": True})
        assert "_daily_limit" not in old

    asyncio.run(scenario())
