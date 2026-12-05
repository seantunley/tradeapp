"""#122: the AI market analysis can't browse, so its prompt never says it saw adverts. Live listings already read
for the car (the cache only, never a new site read) go into the dossier as real figures with their site and time;
without them, the dossier and the stored disclaimer say there were none."""
import json
import os
import time
from collections import OrderedDict

import pytest

from services import live_listings as ll
from test_ai_hardening import fake_api
from test_ai_provider import fake  # noqa: F401
from test_api_core import URL, auth, run

SUB = {"id": "sub-h", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VOLKSWAGEN", "model_name": "POLO (AW)",
       "derivative_name": "1.0 TSI COMFORTLINE", "year": 2020, "mileage": 60000, "fuel_type": "Petrol",
       "transmission": "Manual", "tu_values_trade": 180000, "tu_values_retail": 215000}
READ_AT = 1764936000.0  # 2025-12-05 12:00 UTC


def _listing(variant, price, km, n):
    return {"variant": variant, "price": price, "mileage_km": km, "colour": "White", "verified": True,
            "url": f"https://www.autotrader.co.za/car-for-sale/volkswagen/polo/x/{n}"}


def _cache_polo(monkeypatch, criteria=None, model="Polo", at=None):
    key = ("autotrader", "volkswagen", model.lower(), criteria or ll.criteria_for(SUB))
    fetched = {"listings": [_listing("1.0 TSI Comfortline", 190000, 50000, 1),
                            _listing("1.0 TSI Comfortline", 210000, 70000, 2),
                            _listing("1.4 Highline", 260000, 30000, 3)], "fetched_at": READ_AT}
    monkeypatch.setattr(ll, "_cache", OrderedDict({key: (at if at is not None else time.monotonic(), fetched)}))

    async def never(*a, **kw):
        raise AssertionError("the AI path must not read a site")
    monkeypatch.setattr(ll.net, "fetch", never)


def _context(live):
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        os.environ.setdefault(k, "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    from services.market_analysis_context import _market_analysis_context
    return _market_analysis_context(SUB, live)


def test_a_cached_search_gives_real_figures_with_their_source(monkeypatch):
    _cache_polo(monkeypatch)
    live = ll.cached_for(SUB)
    assert [(r["site"], r["closest_match"], r["summary"]["count"]) for r in live] == [("AutoTrader", True, 2)]
    prompt = _context(live)
    assert "Live listings read from AutoTrader at 2025-12-05 12:00 UTC: 2 adverts (closest derivative match)" in prompt
    assert "min R190 000, median R200 000, max R210 000" in prompt
    assert "TransUnion values" in prompt and "trade R180 000, retail R215 000" in prompt


@pytest.mark.parametrize("change", ["other year", "other make", "expired", "other model"])
def test_only_this_cars_fresh_search_counts(monkeypatch, change):
    if change == "other year":
        _cache_polo(monkeypatch, criteria=ll.Criteria(2018, 2018, "Petrol", "Manual"))
    elif change == "other make":
        monkeypatch.setitem(SUB, "make_name", "TOYOTA")
        _cache_polo(monkeypatch)
    elif change == "expired":
        _cache_polo(monkeypatch, at=time.monotonic() - ll.CACHE_TTL_S - 1)
    else:
        _cache_polo(monkeypatch, model="Golf")
    assert ll.cached_for(SUB) == []


def test_without_a_cached_search_the_dossier_says_so(monkeypatch):
    monkeypatch.setattr(ll, "_cache", OrderedDict())
    assert ll.cached_for(SUB) == []
    prompt = _context([])
    assert "no observed adverts" in prompt and "Live listings read from" not in prompt
    assert "autotrader.co.za" not in prompt.lower()  # no search link the model could claim to have opened


BROWSING = ("opened", "scan the entire", "scanned", "search url", "autotrader.co.za", "result set")


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
@pytest.mark.parametrize("cached", [True, False])
def test_the_endpoint_never_claims_to_browse_and_labels_its_source(monkeypatch, fake, cached):
    sent = []

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        if cached:
            _cache_polo(monkeypatch)
        else:
            monkeypatch.setattr(ll, "_cache", OrderedDict())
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
    system = json.dumps(sent[0][0]).lower()
    for claim in BROWSING:
        assert claim not in system, claim
    assert "cannot browse" in system
    body, user = res.json(), json.dumps(sent[0])
    if cached:
        assert "Live listings read from AutoTrader at 2025-12-05 12:00 UTC" in user
        assert body["comparables"] == [{"site": "AutoTrader", "count": 2, "fetched_at": READ_AT}]
        assert body["analysis"]["disclaimer"] == ("Estimate from the vehicle's details and TransUnion values, not live "
                                                  "adverts. Based on 2 live listings from AutoTrader.")
    else:
        assert "no observed adverts" in user
        assert body["comparables"] == []
        assert body["analysis"]["disclaimer"] == "Estimate from the vehicle's details and TransUnion values, not live adverts."


def test_the_disclaimer_dealers_see_never_mentions_ai():
    """Owner's rule (5 December 2026): nothing a dealer sees mentions AI. The server's disclaimer is what the PDF
    prints for every analysis, old ones included (their stored one claimed AutoTrader search results)."""
    _context([])  # sets the config the module needs when this test runs alone
    from services.market_analysis_context import market_disclaimer
    for comparables in (None, [], [{"site": "AutoTrader", "count": 1}],
                        [{"site": "AutoTrader", "count": 3}, {"site": "WeBuyCars", "count": 0}]):
        text = market_disclaimer(comparables)
        assert text.startswith("Estimate from the vehicle's details and TransUnion values, not live adverts.")
        for word in ("AI", "GPT", "model", "generated", "AutoTrader.co.za"):
            assert word not in text, (word, text)
    assert market_disclaimer([{"site": "AutoTrader", "count": 1}]).endswith("Based on 1 live listing from AutoTrader.")
