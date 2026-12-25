"""Dealer estimate contract, sample selection, guardrails and usage attribution."""
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from core.running_costs import tokens
from core.util import SAST
from services.recon_pricing import operation_for, quote
from test_api_core import auth, run, URL

CAR = dict(make="Renault", model="Duster", body_type="SUV", year=2022,
           province="Western Cape", repairer="independent", paint="metallic")
PANEL = "left_front_fender"
TODAY = datetime.now(SAST).date()


def price(cost, **kwargs):
    return {**CAR, "operation": "body_repair", "panel": PANEL, "low": cost, "high": cost,
            "source": "invoice", "as_of": TODAY.isoformat(), **kwargs}


def test_suggestions_require_an_actual_repair():
    assert operation_for(PANEL, {"Resprayed"}) is None
    assert operation_for(PANEL, {"Scratches", "Dents"}) == "body_repair"
    assert operation_for(PANEL, {"Scratches", "Dents", "Needs replacing"}) == "body_replace"
    assert operation_for("left_front_tyre", {"Uneven wear"}) is None
    assert operation_for("engine", {"Smoke"}) == "diagnose"
    assert operation_for("brakes", {"No issues found"}) is None
    assert operation_for("brakes", {"Worn pads", "Worn discs"}) == "brake_discs"
    assert operation_for("detail_valet", {"Required"}) == "detail_valet"
    assert operation_for("left_front_rim", {"Kerb rash"}) == "rim_refinish"


def test_invoice_median_after_extreme_removal_and_rate_precedence():
    invoices = [price(n) for n in (3000, 3300, 3500, 4000, 50000)]
    line = quote(CAR, PANEL, "body_repair", invoices, [], TODAY)
    assert (line["amount"], line["samples"], line["low"], line["high"]) == (3400, 4, 3000, 4000)
    assert line["average"] == 3450
    rates = [price(4000, high=6000, source="dealer"), price(9000, source="supplier")]
    agreed = quote(CAR, PANEL, "body_repair", invoices + rates, [], TODAY)
    assert agreed["amount"] == 5000 and "3 450" in agreed["reason"]


def test_recent_actuals_lead_and_measure_variance_without_applying_a_discount_twice():
    rows = [price(n, vehicle_sample=i, estimate=3000) for i, n in enumerate((2100, 2400, 2550, 9000, 2500))]
    rows.extend([price(1800, panel="right_front_fender", vehicle_sample=1, estimate=1100),
                 price(1000, vehicle_sample=5, estimate=3000, as_of=(TODAY - timedelta(days=91)).isoformat()),
                 price(5100, source="dealer")])
    network = price(4500, source="network", amount=4500, samples=30)
    assert quote(CAR, PANEL, "body_repair", [network, *rows], [price(3700), price(3900)], TODAY)["amount"] == 3800
    result = quote(CAR, PANEL, "body_repair", [network, *rows], [], TODAY)
    assert result["learned"] and "network" not in result and "market" not in result
    assert (result["samples"], result["low"], result["amount"], result["high"]) == (4, 2100, 2450, 2550)
    assert result["confidence"] == "High" and "18% below budget" in result["reason"]
    assert "vehicle_sample" not in result and "estimate" not in result
    corrected = [price(2400, vehicle_sample=i, estimate=2000) for i in range(3)]
    assert "20% above budget" in quote(CAR, PANEL, "body_repair", corrected, [], TODAY)["reason"]
    corrected[0]["estimate"] = 0
    assert "budget" not in quote(CAR, PANEL, "body_repair", corrected, [], TODAY)["reason"]


def test_learning_requires_distinct_recent_vehicles_and_consistent_prices():
    recent = [price(n, vehicle_sample=i) for i, n in enumerate((2200, 2300, 2400))]
    market = [price(3100), price(3200)]
    for change in ({"vehicle_sample": 0}, {"vehicle_sample": None}, {"repairer": "approved"},
                   {"low": 5000, "high": 5000}, {"paint": "pearl"}, {"province": "Gauteng"},
                   {"as_of": (TODAY - timedelta(days=91)).isoformat()}):
        evidence = [*recent[:2], {**recent[2], **change}]
        result = quote(CAR, PANEL, "body_repair", evidence, market, TODAY)
        assert result["amount"] == 3150 and not result.get("learned")
    similar = [price(2400, vehicle_sample=i, model="Kiger") for i in range(5)]
    assert not quote(CAR, PANEL, "body_repair", similar[:4], [], TODAY).get("learned")
    learned = quote(CAR, PANEL, "body_repair", similar, [], TODAY)
    assert learned["learned"] and learned["amount"] == 2400 and learned["confidence"] == "Medium"


def test_network_uses_only_prechecked_aggregate_and_never_overrides_local_only():
    network = price(2400, source="network", high=2800, amount=2600, samples=10,
                    supplier_id="PRIVATE", invoice="PRIVATE", dealer="PRIVATE")
    fallback = [price(1000, source="dealer"), price(1100)]
    market = [price(3000), price(3100)]
    result = quote(CAR, PANEL, "body_repair", [*fallback, network], [], TODAY)
    assert result["network"] and result["samples"] == 10 and result["amount"] == 2600
    assert "PRIVATE" not in str(result)
    local = quote(dict(CAR, pricing="local"), PANEL, "body_repair", [network, *fallback], [], TODAY)
    assert local["amount"] == 1000 and not local.get("network")
    for change in ({"samples": 9}, {"amount": 4000}, {"as_of": (TODAY + timedelta(days=1)).isoformat()},
                   {"as_of": TODAY.isoformat() + "PRIVATE"},
                   {"panel": "bonnet"}, {"operation": "body_spray"}):
        assert quote(CAR, PANEL, "body_repair", [dict(network, **change)], market, TODAY)["market"]


def test_comparable_models_only_contribute_compatible_labour():
    records = [price(q, model="Kiger", year=2021) for q in (2200, 2500, 2700)]
    for mismatch in ({"province": "Gauteng"}, {"repairer": "approved"}, {"paint": "pearl"},
                     {"year": 2017}, {"body_type": "Sedan"}, {"panel": "bonnet"},
                     {"as_of": (TODAY - timedelta(days=367)).isoformat()}):
        records.append(price(9900, model="Kiger", **mismatch))
    line = quote(CAR, PANEL, "body_repair", records, [], TODAY)
    assert line["amount"] == 2500 and line["samples"] == 3
    assert "similar cars" in line["reason"] and line["confidence"] == "Low"
    assert quote(CAR, PANEL, "body_repair", records[1:], [], TODAY)["amount"] is None
    assert quote(CAR, PANEL, "body_repair", records + [price(3100)], [], TODAY)["amount"] == 3100
    assert quote(CAR, PANEL, "body_replace", [{**r, "operation": "body_replace"} for r in records], [], TODAY)["amount"] is None


def test_invoices_for_replacements_need_a_known_matching_derivative():
    car = {**CAR, "derivative": "1.5 dCi"}
    part = price(6200, operation="body_replace", derivative="1.5 dCi")
    for change in ({"derivative": None}, {"derivative": "1.6"}, {"body_type": "Sedan"}, {"year": 2023}):
        assert quote(car, PANEL, "body_replace", [{**part, **change}], [], TODAY)["amount"] is None
    assert quote(CAR, PANEL, "body_replace", [{**part, "derivative": None}], [], TODAY)["amount"] is None
    assert quote(car, PANEL, "body_replace", [part], [], TODAY)["amount"] == 6200


def test_tyre_fitting_per_unit_and_review_only_research():
    wheel = "right_front_tyre"
    rows = [price(2100, operation="tyre_replace", panel="left_rear_tyre", tyre_size="225/45 R18")]
    assert quote(CAR, wheel, "tyre_replace", rows, [], TODAY)["amount"] is None
    assert quote({**CAR, "tyre_size": "225/45r18"}, wheel, "tyre_replace", rows, [], TODAY)["amount"] == 2100
    line = quote(CAR, PANEL, "body_repair", [], [price(2000, high=3000)], TODAY)
    assert line["confidence"] == "Low" and line["amount"] == 2500


def test_the_market_leads_and_own_prices_fill_the_gaps():
    """Owner, 25 Dec 2026 (#1568): a saved rate or invoice is suggested only when no market price is found."""
    local = [price(1600, source="dealer"), price(1900)]
    market = [price(2000, high=2400, provisional=True), price(2400, provisional=True),
              price(3500, provisional=True), price(99000, provisional=True)]
    supplier = price(1750, source="supplier")
    recent = [price(n, vehicle_sample=i) for i, n in enumerate((2200, 2300, 2400))]
    network = price(2400, source="network", amount=2400, samples=10)
    for own, amount in ((local, 1600), ([supplier, *local], 1600), ([supplier, local[1]], 1750),
                        (recent, 2300), ([network], 2400), ([], None)):
        found = quote(CAR, PANEL, "body_repair", own, market, TODAY)
        assert found["market"] and found["amount"] == 2700
        assert quote(CAR, PANEL, "body_repair", own, [], TODAY)["amount"] == amount
        assert quote(dict(CAR, pricing="local"), PANEL, "body_repair", own, [], TODAY)["amount"] == (
            None if own == [network] else amount)
    line = quote(CAR, PANEL, "body_repair", local[1:], market, TODAY)
    assert line["market"] and line["provisional"]
    assert (line["amount"], line["low"], line["high"], line["samples"]) == (2700, 2000, 3500, 3)
    assert "1 900" in line["reason"]
    for sparse in ([], market[:1], market[2:]):
        assert quote(CAR, PANEL, "body_repair", local, sparse, TODAY)["amount"] == 1600
        assert quote(CAR, PANEL, "body_repair", [], sparse, TODAY)["amount"] is None


def test_guide_average_does_not_override_fitted_prices():
    guides = [price(n, high=n+200, guide=True, as_of=None, provisional=True) for n in (2200, 2600)]
    def estimate(local, web):
        return quote(CAR, PANEL, "body_repair", local, web, TODAY)
    result = estimate([], guides)
    assert result["guide"] and result["amount"] == 2500 and result["as_of"] is None
    assert result["confidence"] == "Low" and result["samples"] == 2
    assert estimate([], guides[:1])["amount"] is None
    assert estimate([], [dict(guides[0], provisional=False)])["amount"] is None
    assert estimate([], [guides[0], price(9000, guide=True)])["amount"] is None
    assert estimate([price(1500)], guides)["amount"] == 2500  # a published market price still leads our own
    assert estimate([price(1500)], guides[:1])["amount"] == 1500
    assert estimate([], guides + [price(1900)])["amount"] == 1900
    assert estimate([], guides + [price(1900), price(2100)])["amount"] == 2000
    assert estimate([], guides + [price(1000), price(4500)])["amount"] is None
    assert estimate([], [guides[0], price(2700, provisional=True)])["guide"]


def test_research_search_fees_are_counted_once():
    now = datetime.now(SAST)
    book = dict(month=now.strftime("%Y-%m"), start=TODAY.isoformat(), groups={})
    tokens.accumulate(book, dict(model="gpt-5.2", purpose="recon_research", provider="openai_api",
                                 counts={**dict.fromkeys(tokens.COUNTS, 0), "input": 1000}, web_search_calls=2), now)
    result = tokens.summary(book, now, SimpleNamespace(production_model="gpt-5.2", volume=1), 31)
    assert result["groups"][0]["actual"] == pytest.approx(.02175)
    assert result["groups"][0]["production"] == pytest.approx(.02175)


@pytest.mark.skipif(not URL, reason="Needs temporary PostgreSQL")
def test_draft_is_scoped_and_read_only(monkeypatch):
    async def scenario(api, sessions, db):
        from services import recon_research
        monkeypatch.setattr(recon_research, "_key", lambda: "")
        vehicle = dict(make="Renault", model="Duster", warranty="active", mileage=82000)
        mark = dict(panel=PANEL, states=["Dents", "Scratches"])
        req = dict(vehicle=vehicle, marks=[mark])
        path = "/api/recon/estimate"
        await db.recon_costs.insert_one(dict(id="local", dealership_id="DA", kind="rate", source="dealer",
                                              low=4000, high=6000, as_of=TODAY.isoformat(),
                                              operation="body_repair", repairer="approved"))
        assert (await api.post(path, headers=auth(sessions["admin"]), json=req)).status_code == 403
        for bad in [{**req, "marks": [mark, mark]}, {**req, "vehicle": {**vehicle, "vin": "unused"}},
                    {**req, "marks": [{**mark, "operation": "rim_replace"}]}]:
            assert (await api.post(path, headers=auth(sessions["a"]), json=bad)).status_code == 422
        r = await api.post(path, headers=auth(sessions["a"]), json=req)
        assert r.status_code == 200, r.text
        assert r.json()["lines"][0]["amount"] == 5000
        assert r.json()["research"] == "unavailable" and len(r.json()["checks"]) >= 2
        assert (await api.post(path, headers=auth(sessions["b"]), json=req)).json()["lines"][0]["amount"] is None
        assert await db.recon_research.count_documents({}) == 0
        assert await db.submissions.count_documents({}) == 1
    run(monkeypatch, scenario)


@pytest.mark.parametrize("source", ["supplier", "dealer"])
def test_saved_work_is_looked_up_too_and_used_when_nothing_is_found(monkeypatch, source):
    import asyncio
    from routes import recon
    calls, found = [], []

    async def evidence(*args):
        return [price(1350, source=source)]

    async def lookup(current, car, operations, **kwargs):
        calls.append(list(operations))
        return {"status": "available", "rows": found, "checks": []}

    monkeypatch.setattr(recon, "evidence", evidence)
    monkeypatch.setattr(recon.recon_research, "lookup", lookup)
    identity = {"dealership_id": "DA"}, CAR["province"]
    vehicle = {k: v for k, v in CAR.items() if k != "province"}
    marks = [dict(panel=PANEL, states=["Scratches", "Dents"])]
    data = recon.Estimate(vehicle=vehicle, marks=marks)
    key = "body_repair:front_fender"
    for paid in (False, True):
        reply = asyncio.run(recon.calculate(data, identity, request=paid))
        assert reply["lines"][0]["amount"] == 1350 and reply["search_required"]
    assert calls == [[key], [key]]
    found.extend(dict(operation=key, low=n, high=n, as_of=TODAY.isoformat()) for n in (2000, 2400))
    line = asyncio.run(recon.calculate(data, identity))["lines"][0]
    assert line["market"] and line["amount"] == 2200
    # "Dealership only" never asks the market.
    calls.clear()
    own = asyncio.run(recon.calculate(recon.Estimate(vehicle={**vehicle, "pricing": "local"}, marks=marks), identity))
    assert own["lines"][0]["amount"] == 1350 and not own["search_required"] and not calls
