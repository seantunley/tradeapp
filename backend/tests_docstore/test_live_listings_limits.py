"""The #60 re-review's findings: every outbound hop checked and charged, a refusal stops the queue, Retry-After
as a date, bounded budget records, dealership budgets, admission before work, a short memory of failures, work
cancelled when every caller has gone, rows capped per site, and listings that must name the searched car, with
honest counts and figures in formats that can't be misread."""
import asyncio
import time
from collections import OrderedDict, deque

import httpx
import pytest

from services import live_listings as ll
from services import live_listings_net as net

Y = ll.Criteria(2019, 2019)
CAR = "https://www.cars.co.za/for-sale/used/2019-toyota-corolla/"


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "1")
    # These limit tests use Cars.co.za's page shape as their synthetic sample; in the app it is link-only and never
    # fetched (test_live_listings.py::test_carscoza_is_never_read), so here every site is read.
    monkeypatch.setattr(ll, "LINK_ONLY", frozenset())
    for mod, name, value in ((ll, "_cache", OrderedDict()), (ll, "_inflight", {}), (ll, "_waiters", {}),
                             (ll, "_failed", {}), (net, "_budgets", {}), (net, "_blocked_until", {}),
                             (net, "_global", deque()), (net, "_sems", {})):
        monkeypatch.setattr(mod, name, value)


def transport(monkeypatch, handler):
    """The sites, faked: `handler(request)` answers; every request is recorded."""
    sent = []

    async def handle(req):
        sent.append(req)
        return await handler(req) if asyncio.iscoroutinefunction(handler) else handler(req)

    monkeypatch.setattr(net, "_http", httpx.AsyncClient(transport=httpx.MockTransport(handle), follow_redirects=False))
    return sent


def row(**kw):
    base = dict(year=2019, variant="1.8 Prestige", price=200000, mileage=80000, colour="White", location=None,
                url=CAR + "1", site="carscoza")
    return ll._listing(**{**base, **kw})


# ----------------------------------------------------------------------------- outbound

def test_a_refusal_stops_the_queued_requests_too(monkeypatch):
    monkeypatch.setattr(net, "PER_SITE_CONCURRENCY", 1)

    async def refuse(req):
        await asyncio.sleep(0.05)
        return httpx.Response(429, headers={"retry-after": "120"})

    sent = transport(monkeypatch, refuse)

    async def both():
        return await asyncio.gather(*(net.fetch("carscoza", "GET", "https://www.cars.co.za/usedcars/") for _ in range(2)),
                                    return_exceptions=True)

    out = asyncio.run(both())
    assert all(isinstance(e, net.SiteUnavailable) for e in out)
    assert len(sent) == 1  # the queued request saw the rest period when its turn came, and sent nothing


def test_every_redirect_hop_is_charged(monkeypatch):
    monkeypatch.setattr(net, "GLOBAL_PER_HOUR", 2)
    sent = transport(monkeypatch, lambda req: httpx.Response(302, headers={"location": "/usedcars/?p=" + str(len(req.url.query))}))
    with pytest.raises(net.Busy):
        asyncio.run(net.fetch("carscoza", "GET", "https://www.cars.co.za/usedcars/"))
    assert len(sent) == 2  # two hops spent the budget; the third was never sent


def test_retry_after_as_seconds_or_a_date_within_bounds():
    assert net.retry_after("120") == 120
    assert net.retry_after("Wed, 21 Oct 2099 07:28:00 GMT") == net.MAX_BACKOFF_S  # honoured up to a day
    assert net.retry_after("Wed, 21 Oct 2015 07:28:00 GMT") == 1                  # already past
    assert net.retry_after("soon") == net.BACKOFF_S and net.retry_after(None) == net.BACKOFF_S


def test_budget_records_are_pruned_and_dealerships_have_a_budget(monkeypatch):
    monkeypatch.setattr(net, "MAX_TRACKED", 10)
    monkeypatch.setattr(net, "USER_SEARCHES", (20, 0.01))
    monkeypatch.setattr(net, "DEALERSHIP_SEARCHES", (60, 0.01))
    for i in range(40):
        net.charge_search(f"u{i}", None)
    time.sleep(0.02)
    net.charge_search("last", None)
    assert len(net._budgets) <= 11  # inactive ones were dropped

    monkeypatch.setattr(net, "USER_SEARCHES", (20, 600))
    monkeypatch.setattr(net, "DEALERSHIP_SEARCHES", (2, 600))
    net.charge_search("a", "D1")
    net.charge_search("b", "D1")
    with pytest.raises(net.Busy) as busy:
        net.charge_search("c", "D1")
    assert "dealership" in str(busy.value)
    assert not net._budgets.get("user:c")  # refused for the dealership: the user's own budget isn't charged


def test_the_client_ignores_proxy_settings_and_hosts_are_kept_by_kind():
    assert net.client().trust_env is False
    assert net.safe_url("https://img-ik.cars.co.za/p.jpg", "carscoza", "image")
    assert net.safe_url("https://www.cars.co.za/p.jpg", "carscoza", "image") is None   # a page host isn't a photo host
    assert net.safe_url("https://img-ik.cars.co.za/x", "carscoza", "page") is None     # nor a photo host an advert


# ----------------------------------------------------------------------------- searches

def test_admission_failures_remembered_and_cancellation(monkeypatch):
    monkeypatch.setattr(ll, "MAX_SEARCHES_IN_FLIGHT", 1)
    # Exercise refusal with all capacity occupied. The normal waiting room can now take the second search.
    monkeypatch.setattr(ll, "MAX_SEARCHES_WAITING", 0)
    started, cancelled, calls = [], [], []

    async def slow(make, model, c):
        started.append(model)
        try:
            await asyncio.sleep(1)
        except asyncio.CancelledError:
            cancelled.append(model)
            raise
        return [], 0

    async def broken(make, model, c):
        calls.append(model)
        raise ll.SiteUnavailable("captcha")

    monkeypatch.setitem(ll._FETCH, "carscoza", slow)
    monkeypatch.setitem(ll._FETCH, "autotrader", broken)

    async def scenario():
        first = asyncio.ensure_future(ll.search("carscoza", "Toyota", "Corolla", Y))
        await asyncio.sleep(0.05)
        busy = await ll.search("carscoza", "Toyota", "Auris", Y)       # another search: over the in-flight cap
        first.cancel()                                                  # the only caller leaves
        await asyncio.sleep(0.05)
        down1 = await ll.search("autotrader", "Toyota", "Corolla", Y)
        down2 = await ll.search("autotrader", "Toyota", "Corolla", Y)  # within FAILED_TTL_S: not retried
        return busy, down1, down2

    busy, down1, down2 = asyncio.run(scenario())
    assert "busy" in busy["message"] and started == ["Corolla"]
    assert cancelled == ["Corolla"]                                     # no work finished for nobody
    assert down1["status"] == down2["status"] == "unavailable" and len(calls) == 1


def test_rows_are_capped_per_site_after_the_pages_are_joined(monkeypatch):
    async def many(make, model, c):
        return [row(url=CAR + str(i)) for i in range(225)], 500
    monkeypatch.setitem(ll._FETCH, "carscoza", many)
    out = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", Y))
    assert out["read"] == ll.MAX_ROWS == len(out["listings"]) and out["total_on_site"] == 500


def test_shortened_card_deadline_does_not_poison_the_interactive_read(monkeypatch):
    monkeypatch.setattr(ll, "CARD_WAIT_S", 0.2)
    monkeypatch.setattr(ll, "DEADLINE_S", 0.25)
    calls = []

    async def fetch(make, model, criteria):
        calls.append(model)
        if len(calls) == 1:
            await asyncio.sleep(1)
        return [], 0

    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)

    async def scenario():
        slots = asyncio.Semaphore(0)
        ll._slots.set(slots)
        asyncio.get_running_loop().call_later(0.14, slots.release)
        card = await ll.search("carscoza", "Toyota", "Corolla", Y, card=True)
        assert card["reason"] == "busy" and not ll._failed
        assert (await ll.search("carscoza", "Toyota", "Corolla", Y))["status"] == "ok"
        assert calls == ["Corolla", "Corolla"]

    asyncio.run(scenario())


@pytest.mark.parametrize("same_user", [True, False])
def test_an_exhausted_creator_cannot_refuse_another_dealers_search(monkeypatch, same_user):
    monkeypatch.setattr(net, "USER_SEARCHES", (1, 600))
    monkeypatch.setattr(net, "DEALERSHIP_SEARCHES", (1, 600))
    net.charge_search("used", "spent")
    calls = []

    async def fetch(make, model, criteria):
        calls.append(model)
        return [], 0

    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)

    def ask(user, dealer):
        return ll.search("carscoza", "Toyota", "Corolla", Y, user_id=user, dealership_id=dealer)

    async def scenario():
        refused, valid = await asyncio.gather(
            ask("used", "free") if same_user else ask("fresh", "spent"), ask("other", "available"))
        assert refused["reason"] == "busy" and valid["status"] == "ok"
        assert calls == ["Corolla"] and not net._reserved
        assert not net._budgets.get("user:fresh") and not net._budgets.get("dealership:free")
        assert len(net._budgets["user:other"]) == len(net._budgets["dealership:available"]) == 1

    asyncio.run(scenario())


def test_waiting_creator_reserves_the_last_allowance_without_spending_it(monkeypatch):
    monkeypatch.setattr(net, "DEALERSHIP_SEARCHES", (1, 600))

    async def fetch(make, model, criteria):
        return [], 0

    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)

    def ask(model, user, dealer):
        return ll.search("carscoza", "Toyota", model, Y, user_id=user, dealership_id=dealer)

    async def scenario():
        slots = asyncio.Semaphore(0)
        ll._slots.set(slots)
        first = asyncio.create_task(ask("Corolla", "one", "group"))
        await asyncio.sleep(0)
        assert (await ask("Auris", "two", "group"))["reason"] == "busy"
        assert not net._budgets and len(ll._inflight) == 1
        slots.release()
        results = await asyncio.gather(first, ask("Auris", "three", "other"))
        assert all(result["status"] == "ok" for result in results)
        assert not net._reserved and not net._budgets.get("user:two")
        assert len(net._budgets["dealership:group"]) == 1

    asyncio.run(scenario())


def test_only_the_searched_car_counts_and_unknown_criteria_are_marked(monkeypatch):
    async def mixed(make, model, c):
        return [row(url=CAR + "1", fuel="Petrol", transmission="Automatic"),            # verified
                row(url=CAR + "2"),                                                     # fuel, gearbox unstated
                row(url="https://www.cars.co.za/for-sale/used/2019-toyota-auris/3"),     # another model
                row(url=CAR + "4", price="199999,00")], 4                                # unpriced: kept, not in prices
    monkeypatch.setitem(ll._FETCH, "carscoza", mixed)
    out = asyncio.run(ll.search("carscoza", "Toyota", "Corolla", ll.Criteria(2019, 2019, "Petrol", "Automatic")))
    s = out["summary"]
    assert s["count"] == 3 and s["priced"] == 2 and s["verified"] == 1
    assert out["left_out"]["other_vehicle"] == 1 and out["total_on_site"] == 4
    assert [x["verified"] for x in out["listings"] if x["url"].endswith("/1")] == [True]


def test_figures_only_in_formats_that_cannot_be_misread():
    assert ll._amount("199999,00", *ll.PRICE_ZAR) is None                 # a decimal comma is refused
    assert ll._amount("R 199 999", *ll.PRICE_ZAR) == 199999
    assert ll._amount("R229 990", *ll.PRICE_ZAR) == 229990
    assert ll._amount("R199,999.00", *ll.PRICE_ZAR) == 199999
    assert ll._amount("82 778 km", *ll.MILEAGE_KM) == 82778
    assert ll._year(2019) == 2019 and ll._year("2019") == 2019
    assert ll._year(2019.5) is None and ll._year("2019/20") is None
    assert ll.names_vehicle(CAR + "1", "Toyota", "Corolla") and not ll.names_vehicle(CAR + "1", "Toyota", "Auris")
    assert ll.names_vehicle("https://www.autotrader.co.za/car-for-sale/mercedes-benz/c-class/x/1", "Mercedes-Benz", "C-Class")


def test_a_webuycars_link_with_a_space_in_the_make_or_model_names_the_car():
    """#867: WeBuyCars links carry the make and model with the space percent-encoded. Read raw, "Land%20Cruiser" was
    "land-20cruiser", and all 17 Land Cruisers on the development check were dropped as another vehicle."""
    rows, _ = ll.parse_webuycars({"data": [
        {"Make": "Toyota", "Model": "Land Cruiser", "StockNumber": "S1", "Year": 2019, "Variant": "200 V8 4.5d Vx-R Auto",
         "Price": 999900, "Mileage": 70000},
        {"Make": "Land Rover", "Model": "Range Rover Sport", "StockNumber": "S2", "Year": 2020, "Variant": "SDV6 HSE",
         "Price": 899900, "Mileage": 60000}]})
    assert "Land%20Cruiser" in rows[0]["url"] and "Land%20Rover" in rows[1]["url"]
    assert ll.names_vehicle(rows[0]["url"], "Toyota", "Land Cruiser")
    assert ll.names_vehicle(rows[1]["url"], "Land Rover", "Range Rover Sport")
    assert not ll.names_vehicle(rows[0]["url"], "Toyota", "Land Cruiser 70 Series")  # still another vehicle
    assert not ll.names_vehicle(rows[0]["url"], "Toyota", "Urban Cruiser")


def test_a_longer_model_in_the_link_is_another_vehicle_both_ways():
    """#868 review: WeBuyCars segments are compared whole, so a model that merely starts with the one searched is another
    car. AutoTrader keeps the flattened check: its model segment can carry the generation."""
    wbc = "https://www.webuycars.co.za/car-for-sale/Toyota/{}/S2"
    assert not ll.names_vehicle(wbc.format("Land%20Cruiser%2070%20Series"), "Toyota", "Land Cruiser")
    assert not ll.names_vehicle(wbc.format("Land%20Cruiser"), "Toyota", "Land Cruiser 70 Series")
    assert not ll.names_vehicle(wbc.format("Corolla%20Cross"), "Toyota", "Corolla")
    assert not ll.names_vehicle(wbc.format("Corolla"), "Toyota", "Corolla Cross")
    assert not ll.names_vehicle(wbc.format("Land%2FCruiser"), "Toyota", "Land")  # an encoded "/" stays in its segment
    assert ll.names_vehicle(wbc.format("Land%20Cruiser%2070%20Series"), "Toyota", "Land Cruiser 70 Series")
    assert ll.names_vehicle(wbc.format("Corolla%20Cross"), "Toyota", "Corolla Cross")
    assert ll.names_vehicle("https://www.autotrader.co.za/car-for-sale/suzuki/jimny-gen-3/1.3-jx/6", "Suzuki", "Jimny")


def test_autotrader_requires_whole_model_but_keeps_generation():
    url = "https://www.autotrader.co.za/car-for-sale/toyota/{}/trim/1"
    for model, other in [("Corolla", "Corolla Cross"), ("Land Cruiser", "Land Cruiser 70 Series")]:
        short = model.lower().replace(" ", "-")
        long = other.lower().replace(" ", "-")
        assert ll.names_vehicle(url.format(short), "Toyota", model)
        assert ll.names_vehicle(url.format(long), "Toyota", other)
        assert not ll.names_vehicle(url.format(long), "Toyota", model)
        assert not ll.names_vehicle(url.format(short), "Toyota", other)
        assert not ll.names_vehicle(url.format(short + "-gen-3-sport"), "Toyota", model)
        assert not ll.names_vehicle(url.format(short), "Other", model)
        assert ll.names_vehicle(url.format(short + "-gen-3"), "Toyota", model)
        assert ll.names_vehicle(url.format(short + "-generation-10"), "Toyota", model)
