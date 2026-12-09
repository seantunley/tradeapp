"""#704: when TransUnion has no trade and retail, the second price guide (by M&M code, year and model) stands in as an
estimate: only while it was priced for the car's details as they are now, never written into the TransUnion fields,
the same for the owner and every covering dealer, and printed in the Trust Report in its own highlighted box, labelled
as an estimate and not TransUnion's value."""
from core import cover_view
from core.value_estimate import estimate, guide_current, guide_inputs
from test_report_transunion_values import text

CAR = {"reference": "TA-000005", "year": 2025, "make_name": "BMW", "model_name": "X1 (F48)",
       "derivative_name": "X1 sDRIVE18i M-SPORT", "year_of_production": 2025, "mileage": 34971, "mm_code": "5020560",
       "photos": {}, "vin": "WBA00000000000001"}
GUIDE = {"status": "ok", "trade_price_zar": 617000.0, "retail_price_zar": 729784.89, "mm_code": "5020560",
         "resolved_year": "2025", "input_mileage": 34971, "fetched_at": "2026-12-09T08:29:49+00:00"}
NO_MATCH = {"at": "2026-12-09T08:29:14+00:00", "result_code": "MSG039", "trade": None, "retail": None,
            "list_price": None, "mm_code": None, "key": "k2"}


def car(**extra):
    c = {**CAR, "market_values": {**GUIDE, "inputs": guide_inputs(CAR)}}
    c.update(extra)
    return c


def test_no_transunion_value_gives_the_guides_figures_as_the_estimate():
    assert estimate(car(tu_values_attempt=NO_MATCH)) == {"trade": 617000.0, "retail": 729784.89, "mm_code": "5020560",
                                                         "year": 2025, "mileage": 34971, "at": GUIDE["fetched_at"],
                                                         "answered": True}
    never = estimate(car())  # TransUnion never asked: the same figures, worded as never asked
    assert never["trade"] == 617000.0 and never["answered"] is False


def test_only_a_guide_that_priced_this_car_by_its_mm_code():
    from core.value_estimate import guide_verified
    # the resolver matched a close derivative with another code: same inputs (no new fetch), but never this car's
    near = car()
    near["market_values"]["mm_code"] = "5020999"
    assert guide_current(near, near["market_values"]) and not guide_verified(near, near["market_values"])
    assert estimate(near) is None
    for car_code, guide_code in ((None, "5020560"), ("5020560", None), ("[]", "[]")):  # nothing to verify by
        c = {**CAR, "mm_code": car_code}
        c["market_values"] = {**GUIDE, "mm_code": guide_code, "inputs": guide_inputs(c)}
        assert estimate(c) is None, (car_code, guide_code)
    # only the car's M&M code changed: a different car, so the guide is fetched again
    moved = car(mm_code="5020561")
    assert not guide_current(moved, moved["market_values"]) and estimate(moved) is None


def test_a_zero_or_endless_transunion_figure_is_no_value_as_in_the_app_and_report():
    for v in (0, 0.0, float("inf"), float("nan"), -1):
        assert estimate(car(tu_values_trade=v, tu_values_retail=v))["trade"] == 617000.0, v
    zero_answer = {**NO_MATCH, "trade": 0, "retail": "0"}
    assert estimate(car(tu_values_trade=600000, tu_values_retail=700000, tu_values_fetched_at="2026-12-01T00:00:00+00:00",
                        tu_values_attempt=zero_answer))["trade"] == 617000.0  # a 0 answer is an answer without a price


def test_transunions_own_value_always_wins():
    assert estimate(car(tu_values_trade=600000, tu_values_retail=700000)) is None
    assert estimate(car(tu_values_retail=700000)) is None  # one TransUnion figure is still TransUnion's answer


def test_the_owner_and_a_covering_dealer_see_the_same_values():
    # TransUnion priced older details; its newer answer (a corrected VIN) has no price
    c = car(tu_values_trade=600000, tu_values_retail=700000, tu_values_list_price=800000,
            tu_values_fetched_at="2026-12-01T00:00:00+00:00", tu_values_attempt=NO_MATCH)
    assert estimate(c)["trade"] == 617000.0
    agent = cover_view.for_cover_agent(c)
    assert agent["value_estimate"]["trade"] == 617000.0 and agent["value_estimate"]["mileage"] == 34971
    for k in ("tu_values_trade", "tu_values_retail", "tu_values_list_price", "tu_values_attempt"):
        assert k not in agent, k  # a superseded TransUnion price is never shown as current; the answer never shown
    card = cover_view.list_card(c)
    assert card["value_estimate"]["retail"] == 729784.89 and "market_values" not in card and "tu_values_trade" not in card
    priced = car(tu_values_trade=600000, tu_values_retail=700000, tu_values_fetched_at="2026-12-09T09:00:00+00:00")
    agent = cover_view.for_cover_agent(priced)
    assert agent["tu_values_trade"] == 600000 and "value_estimate" not in agent  # TransUnion's own: no estimate


def test_only_a_guide_for_the_cars_details_as_they_are_now():
    assert guide_current(car(), car()["market_values"])
    for change in ({"mileage": 40000}, {"year_of_production": 2024}, {"model_name": "X3 (G01)"},
                   {"derivative_name": "X1 sDRIVE20d"}, {"make_name": "Audi"}):
        c = car(**change)
        assert not guide_current(c, c["market_values"]) and estimate(c) is None, change
    same = car(make_name=" bmw ", model_name="x1 (f48)")  # only re-cased or padded: the same details
    assert guide_current(same, same["market_values"])


def test_a_guide_from_before_inputs_were_kept_needs_the_cars_mm_code_year_and_mileage():
    legacy = {**CAR, "market_values": dict(GUIDE)}
    assert guide_current(legacy, legacy["market_values"]) and estimate(legacy)["retail"] == 729784.89
    for change in ({"mileage": 50000}, {"year_of_production": 2024},
                   {"mm_code": "5020999", "derivative_name": "X1 sDRIVE20d"},  # another derivative, same year and km
                   {"mm_code": None, "model_name": "X3 (G01)"}):  # no code to check the car by
        c = {**legacy, **change}
        assert not guide_current(c, c["market_values"]) and estimate(c) is None, change
    bare = {**CAR, "market_values": {"status": "ok", "trade_price_zar": 1}}  # nothing to tell which car it was for
    assert not guide_current(bare, bare["market_values"]) and estimate(bare) is None


def test_only_a_guide_priced_for_older_details_is_fetched_again():
    from core.value_estimate import guide_stale
    assert not guide_stale(car(), car()["market_values"])
    assert guide_stale(car(mileage=40000), car()["market_values"])
    # a guide from before #704 stays locked as it always was, whatever the car: no re-fetch, no record rewrite
    legacy = {**CAR, "mileage": 99999, "market_values": dict(GUIDE)}
    assert not guide_stale(legacy, legacy["market_values"]) and estimate(legacy) is None


def test_no_estimate_without_a_good_guide_or_a_real_price():
    for mv in ({**GUIDE, "status": "error"}, {**GUIDE, "status": "loading"}, None,
               {**GUIDE, "trade_price_zar": 0, "retail_price_zar": None},
               {**GUIDE, "trade_price_zar": float("inf"), "retail_price_zar": float("nan")},
               {**GUIDE, "trade_price_zar": -5, "retail_price_zar": True}):
        c = {**CAR, "market_values": {**mv, "inputs": guide_inputs(CAR)} if mv else mv}
        assert estimate(c) is None, mv


def test_the_report_prints_the_estimate_in_its_own_box_never_as_transunions():
    out = text(car(tu_values_attempt=NO_MATCH))
    assert "TransUnion trade No current value" in out and "TransUnion retail No current value" in out
    assert "ESTIMATE · NOT TRANSUNION'S VALUE" in out
    assert "Estimated trade R617,000.00" in out and "Estimated retail R729,784.89" in out
    assert "Based on M&M 5020560 · 2025 · 34,971 km" in out
    assert "This estimate is based on the M&M code, year and model only." in out
    assert "TransUnion trade R617" not in out


def test_the_report_has_no_estimate_when_transunion_valued_the_car():
    out = text(car(tu_values_trade=600000, tu_values_retail=700000, tu_values_fetched_at="2026-12-09T09:00:00+00:00"))
    assert "TransUnion trade R600,000.00" in out and "ESTIMATE" not in out and "617,000" not in out


def test_the_report_tells_never_asked_from_no_match():
    never, no_match = text(car()), text(car(tu_values_attempt=NO_MATCH))
    assert "TransUnion trade No value" in never and "Estimated trade R617,000.00" in never
    assert "There is no TransUnion value for this car yet." in never and "couldn't value" not in never
    assert "TransUnion trade No current value" in no_match and "TransUnion couldn't value this VIN" in no_match
