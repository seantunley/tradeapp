"""#122: the market estimate can't browse, so its prompt never says it saw adverts. The owner's Option A: adverts for
the car's trim and generation within 3 years of its year on AutoTrader and WeBuyCars go into the dossier as figures with
their site and time, from a recent search or read now through the dealer's own live-listings rules; Cars.co.za is
never read. When no site can be read, the estimate still goes ahead and says it is not based on live adverts."""
import json
import os
import time
from collections import OrderedDict

import pytest

from services import live_listings as ll
from services.live_listings_net import SiteUnavailable
from test_ai_hardening import fake_api
from test_ai_provider import fake  # noqa: F401
from test_api_core import URL, auth, run

SUB = {"id": "sub-h", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VOLKSWAGEN", "model_name": "POLO (AW)",
       "derivative_name": "1.0 TSI COMFORTLINE", "year": 2020, "mileage": 60000, "fuel_type": "Petrol",
       "transmission": "Manual", "variant_manufacture_range": {"min": 2014, "max": 2021},
       "tu_values_trade": 180000, "tu_values_retail": 215000}
CRITERIA = ll.Criteria(2014, 2021, "Petrol", "Manual")
READ_AT = 1764936000.0  # 2025-12-05 12:00 UTC


def _advert(variant, year, price, km, n, site="autotrader"):
    host = {"autotrader": "www.autotrader.co.za", "webuycars": "www.webuycars.co.za"}[site]
    return {"variant": variant, "year": year, "price": price, "mileage_km": km, "colour": "White",
            "url": f"https://{host}/car-for-sale/volkswagen/polo/x/{n}", "fuel": None, "transmission": None}


def _adverts(site):
    return [_advert("1.0 TSI Comfortline", 2020, 190000, 50000, 1, site),
            _advert("1.0 TSI Comfortline", 2020, 210000, 70000, 2, site),
            _advert("1.0 TSI Comfortline", 2017, 150000, 90000, 3, site),   # 3 years older: within the window
            _advert("1.0 TSI Comfortline", 2016, 120000, 110000, 6, site),  # 4 years older: left out
            _advert("1.0 TSI Highline", 2020, 260000, 30000, 4, site),      # another trim: left out
            _advert("1.4 Comfortline", 2020, 230000, 40000, 5, site)]       # another engine: left out


@pytest.fixture
def sites(monkeypatch):
    """Fresh caches; each site's read faked and counted (Cars.co.za must never be read)."""
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "1")
    for name in ("_cache", "_failed", "_inflight", "_waiters"):
        monkeypatch.setattr(ll, name, OrderedDict() if name == "_cache" else {})
    reads = {"autotrader": 0, "webuycars": 0, "carscoza": 0}
    state = {"fail": False}

    def reader(source):
        async def read(make, model, c):
            reads[source] += 1
            if source == "carscoza":
                raise AssertionError("Cars.co.za must never be read")
            if state["fail"]:
                raise SiteUnavailable(f"{source} answered 403")
            assert (make, model, c) == ("Volkswagen", "Polo", CRITERIA)
            return _adverts(source), 5
        return read
    monkeypatch.setattr(ll, "_FETCH", {s: reader(s) for s in reads})
    return reads, state


def _context(live):
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        os.environ.setdefault(k, "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    from services.market_analysis_context import _market_analysis_context
    return _market_analysis_context(SUB, live)


def test_with_no_cache_each_site_is_read_once_and_only_this_trim_within_3_years_counts(sites):
    import asyncio
    reads, _ = sites
    first = asyncio.run(ll.estimate_comparables(SUB, user_id="u-fresh"))
    again = asyncio.run(ll.estimate_comparables(SUB, user_id="u-fresh"))  # the search is cached now
    assert reads == {"autotrader": 1, "webuycars": 1, "carscoza": 0}
    # 2020, 2020 and 2017 (3 years older) count; 2016, another trim and another engine don't.
    assert [(r["site"], r["summary"]["count"]) for r in first] == [("AutoTrader", 3), ("WeBuyCars", 3)]
    assert first[0]["summary"]["price"]["median"] == 190000 and again == first
    prompt = _context(first)
    assert "Live listings read from AutoTrader at" in prompt
    assert "3 adverts (same trim and generation, within 3 years of this car's year)" in prompt
    assert "min R150 000, median R190 000, max R210 000" in prompt
    assert "TransUnion values" in prompt and "trade R180 000, retail R215 000" in prompt


def test_cars_co_za_is_never_read():
    assert "carscoza" not in ll.ESTIMATE_SOURCES and "carscoza" in ll.LINK_ONLY


def test_a_recent_search_from_the_app_names_the_site_and_is_reused(sites):
    import asyncio
    reads, _ = sites
    fetched = {"listings": _adverts("autotrader"), "fetched_at": READ_AT, "total_on_site": 5}
    ll._cache[("autotrader", "volkswagen", "polo", CRITERIA)] = (time.monotonic(), fetched)
    assert ll.site_names(SUB, "autotrader", CRITERIA) == ("volkswagen", "polo")
    assert ll.site_names(SUB, "webuycars", CRITERIA) == ("Volkswagen", "Polo")  # none cached: our own names
    live = asyncio.run(ll.estimate_comparables(SUB, user_id="u-cached"))
    assert reads["autotrader"] == 0 and live[0]["fetched_at"] == READ_AT
    assert "Live listings read from AutoTrader at 2025-12-05 12:00 UTC" in _context(live)


def test_a_failed_read_leaves_the_estimate_without_adverts(sites):
    import asyncio
    reads, state = sites
    state["fail"] = True
    assert asyncio.run(ll.estimate_comparables(SUB, user_id="u-fail")) == []
    assert reads == {"autotrader": 1, "webuycars": 1, "carscoza": 0}
    prompt = _context([])
    assert "no observed adverts" in prompt and "Live listings read from" not in prompt
    assert "autotrader.co.za" not in prompt.lower()  # no search link the model could claim to have opened


BROWSING = ("opened", "scan the entire", "scanned", "search url", "autotrader.co.za", "result set")


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
@pytest.mark.parametrize("fail", [False, True])
def test_the_endpoint_never_claims_to_browse_and_labels_its_source(monkeypatch, fake, sites, fail):
    reads, state = sites
    state["fail"] = fail
    sent = []

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        fake_api(monkeypatch, [])
        import openai
        base = openai.AsyncOpenAI

        class Capture(base):
            async def create(self, model, messages, **kw):
                sent.append(messages)
                return await super().create(model, messages, **kw)
        monkeypatch.setattr(openai, "AsyncOpenAI", Capture)
        return await api.post("/api/submissions/sub-h/market-analysis", headers=auth(tokens["a"]))

    res = run(monkeypatch, scenario)
    assert res.status_code == 200, res.text
    assert reads == {"autotrader": 1, "webuycars": 1, "carscoza": 0}
    system = json.dumps(sent[0][0]).lower()
    for claim in BROWSING:
        assert claim not in system, claim
    assert "cannot browse" in system
    body, user = res.json(), json.dumps(sent[0])
    if not fail:
        assert "Live listings read from AutoTrader at" in user and "Live listings read from WeBuyCars at" in user
        assert [(c["site"], c["count"]) for c in body["comparables"]] == [("AutoTrader", 3), ("WeBuyCars", 3)]
        assert body["analysis"]["disclaimer"] == ("Estimate from the vehicle's details and TransUnion values. Based on "
                                                  "3 live listings from AutoTrader and 3 live listings from WeBuyCars.")
    else:
        assert "no observed adverts" in user
        assert body["comparables"] == []
        assert body["analysis"]["disclaimer"] == ("Estimate from the vehicle's details and TransUnion values, not based "
                                                  "on live adverts.")


def test_the_disclaimer_dealers_see_never_mentions_ai():
    """Owner's rule (5 December 2026): nothing a dealer sees mentions AI. The server's disclaimer is what the PDF
    prints for every analysis, old ones included (their stored one claimed AutoTrader search results)."""
    _context([])  # sets the config the module needs when this test runs alone
    from services.market_analysis_context import market_disclaimer
    for comparables in (None, [], [{"site": "AutoTrader", "count": 1}],
                        [{"site": "AutoTrader", "count": 3}, {"site": "WeBuyCars", "count": 0}]):
        text = market_disclaimer(comparables)
        assert text.startswith("Estimate from the vehicle's details and TransUnion values")
        for word in ("AI", "GPT", "model", "generated", "AutoTrader.co.za"):
            assert word not in text, (word, text)
    assert market_disclaimer(None).endswith(", not based on live adverts.")
    assert market_disclaimer([{"site": "AutoTrader", "count": 1}]).endswith(". Based on 1 live listing from AutoTrader.")
