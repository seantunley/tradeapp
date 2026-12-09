"""#704: when TransUnion has no trade and retail, the second price guide (by M&M code, year and model) stands in as an
estimate: only while it was priced for the car's details as they are now, never written into the TransUnion fields,
and printed in the Trust Report in its own highlighted box, labelled as an estimate and not TransUnion's value."""
from core.value_estimate import estimate, guide_current, guide_inputs
from test_report_transunion_values import text

CAR = {"reference": "TA-000005", "year": 2025, "make_name": "BMW", "model_name": "X1 (F48)",
       "derivative_name": "X1 sDRIVE18i M-SPORT", "year_of_production": 2025, "mileage": 34971, "photos": {},
       "vin": "WBA00000000000001"}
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
                                                         "year": 2025, "at": GUIDE["fetched_at"]}
    assert estimate(car())["trade"] == 617000.0  # never looked up at all: the same


def test_transunions_own_value_always_wins():
    assert estimate(car(tu_values_trade=600000, tu_values_retail=700000)) is None
    assert estimate(car(tu_values_retail=700000)) is None  # one TransUnion figure is still TransUnion's answer


def test_a_newer_no_price_answer_counts_for_the_owner_but_not_a_cover_agents_stored_view():
    c = car(tu_values_trade=600000, tu_values_retail=700000, tu_values_fetched_at="2026-12-01T00:00:00+00:00",
            tu_values_attempt=NO_MATCH)
    assert estimate(c)["trade"] == 617000.0  # the owner: TransUnion has no current value
    assert estimate(c, latest=False) is None  # a cover agent sees the stored TransUnion values, as their app does


def test_only_a_guide_for_the_cars_details_as_they_are_now():
    assert guide_current(car(), car()["market_values"])
    for change in ({"mileage": 40000}, {"year_of_production": 2024}, {"model_name": "X3 (G01)"},
                   {"derivative_name": "X1 sDRIVE20d"}, {"make_name": "Audi"}):
        c = car(**change)
        assert not guide_current(c, c["market_values"]) and estimate(c) is None, change
    # details only re-cased or padded are the same details
    same = car(make_name=" bmw ", model_name="x1 (f48)")
    assert guide_current(same, same["market_values"])


def test_a_guide_from_before_inputs_were_kept_needs_its_year_and_mileage_to_match():
    legacy = {**CAR, "market_values": dict(GUIDE)}
    assert guide_current(legacy, legacy["market_values"]) and estimate(legacy)["retail"] == 729784.89
    assert not guide_current({**legacy, "mileage": 50000}, legacy["market_values"])
    bare = {**CAR, "market_values": {"status": "ok", "trade_price_zar": 1}}  # nothing to tell which car it was for
    assert not guide_current(bare, bare["market_values"]) and estimate(bare) is None


def test_no_estimate_without_a_good_guide_or_a_price():
    for mv in ({**GUIDE, "status": "error"}, {**GUIDE, "status": "loading"}, None,
               {**GUIDE, "trade_price_zar": 0, "retail_price_zar": None}):
        c = {**CAR, "market_values": mv}
        assert estimate(c) is None, mv


def test_the_report_prints_the_estimate_in_its_own_box_never_as_transunions():
    out = text(car(tu_values_attempt=NO_MATCH))
    assert "TransUnion trade No current value" in out and "TransUnion retail No current value" in out
    assert "ESTIMATE · NOT TRANSUNION'S VALUE" in out
    assert "Estimated trade R617,000.00" in out and "Estimated retail R729,784.89" in out
    assert "Based on M&M 5020560 · 2025" in out
    assert "This estimate is based on the M&M code, year and model only." in out
    assert "TransUnion trade R617" not in out


def test_the_report_has_no_estimate_when_transunion_valued_the_car():
    out = text(car(tu_values_trade=600000, tu_values_retail=700000, tu_values_fetched_at="2026-12-09T09:00:00+00:00"))
    assert "TransUnion trade R600,000.00" in out and "ESTIMATE" not in out and "617,000" not in out


def test_the_report_shows_the_estimate_when_transunion_was_never_asked():
    out = text(car())
    assert "TransUnion trade No value" in out and "Estimated trade R617,000.00" in out
