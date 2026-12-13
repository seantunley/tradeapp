"""#712 (owner, 9 Dec 2026): when exact trims are too strict, other trims of the same model are offered as "similar":
the same make and model (the search), the fuel and gearbox searched stated and the same, the same engine size and
engine designation, nothing stated about generation, drive, body, load or doors that differs. Only the trim differs.
`similar` is its own flag: it never changes `match` (exact or close), so no exact or close figure and no market
estimate moves. No site is called."""
from services import live_listings as ll

C = ll.Criteria(2022, 2026, "Petrol", "Automatic")
BMW = ll.describe("X1 sDRIVE18i M-SPORT", "Bmw", "X1", "X1 (F48)")


def advert(variant, fuel="Petrol", gearbox="Automatic", url="https://www.autotrader.co.za/car-details/bmw-x1-a/1", year=2023):
    return {"variant": variant, "year": year, "price": 600000, "mileage_km": 30000, "colour": None, "fuel": fuel,
            "transmission": gearbox, "url": url, "body": None}


def tag(x, car=BMW, make="Bmw", model="X1", c=C):
    r = ll.with_trim(x, make, model, car, c)
    return r["match"], r["similar"]


def test_the_same_trim_is_exact_and_not_also_similar():
    assert tag(advert("sDrive18i M Sport")) == ("exact", False)
    assert tag(advert("sDrive18i M-Sport")) == ("exact", False)


def test_another_trim_of_the_same_engine_is_similar():
    assert tag(advert("sDrive18i xLine")) == (None, True)
    assert tag(advert("sDRIVE18i M-SPORT PRO")) == (None, True)        # states more than ours: not this car, but alike
    assert tag(advert("sDrive18i Pure Design")) == (None, True)


def test_a_different_engine_is_never_similar():
    assert tag(advert("sDrive20i M Sport")) == (None, False)            # 20i is not 18i
    assert tag(advert("M35i xDrive M-Sport Pro")) == (None, False)
    assert tag(advert("xDrive20d xLine")) == (None, False)


def test_fuel_and_gearbox_must_be_stated_and_the_same():
    assert tag(advert("sDrive18i xLine", fuel="Diesel")) == (None, False)
    assert tag(advert("sDrive18i xLine", gearbox="Manual")) == (None, False)
    assert tag(advert("sDrive18i xLine", fuel=None)) == (None, False)    # unstated: never "similar" (the close tier is for the same trim)
    assert tag(advert("sDrive18i xLine", gearbox=None)) == (None, False)


def test_a_stated_difference_in_generation_or_body_is_another_car():
    car = ll.describe("1.5 GLX AllGrip", "Suzuki", "Jimny", "Jimny")  # a 4x4
    c = ll.Criteria(2018, 2026, "Petrol", "Manual")
    jimny = lambda variant, **kw: {**advert(variant, gearbox="Manual", **kw), "url": "https://www.autotrader.co.za/x/suzuki-jimny/9"}  # noqa: E731
    assert ll.with_trim(jimny("1.5 GL"), "Suzuki", "Jimny", car, c)["similar"] is True        # other trim, same engine
    assert ll.with_trim(jimny("1.3 GL"), "Suzuki", "Jimny", car, c)["similar"] is False       # other engine size
    assert ll.with_trim(jimny("1.5 GL 4x2"), "Suzuki", "Jimny", car, c)["similar"] is False   # states a different drive
    assert ll.with_trim(jimny("1.5 GL Gen 3"), "Suzuki", "Jimny", car, c)["similar"] is True  # we state no generation


def _golf(variant, car_derivative="1.0 TSI Comfortline", c=None, **kw):
    car = ll.describe(car_derivative, "Volkswagen", "Golf", "Golf")
    c = c or ll.Criteria(2018, 2026, "Petrol", "Manual")
    x = {**advert(variant, gearbox="Manual", **kw), "url": "https://www.autotrader.co.za/x/volkswagen-golf/9"}
    return ll.with_trim(x, "Volkswagen", "Golf", car, c)


def test_similar_needs_an_affirmative_engine_identity_stated_by_both(monkeypatch):
    # (#713 review) two cars that state no engine size or designation say nothing about their engines
    car = ll.describe("GLX", "Suzuki", "Swift", "Swift")
    x = {**advert("GL", gearbox="Manual"), "url": "https://www.autotrader.co.za/x/suzuki-swift/9"}
    assert ll.with_trim(x, "Suzuki", "Swift", car, ll.Criteria(2018, 2026, "Petrol", "Manual"))["similar"] is False
    # an engine size or designation one side states and the other doesn't is not the same engine
    assert _golf("1.0 Highline")["similar"] is False                  # the advert states 1.0, the car states 1.0 TSI: tech differs
    assert _golf("Highline")["similar"] is False                      # the advert states no engine at all
    assert _golf("1.0 TSI Highline")["similar"] is True               # the same size and the same technology


def test_contradictory_engine_technology_is_never_similar():
    assert _golf("1.0 MPI Highline")["similar"] is False              # TSI is not MPI
    assert _golf("1.0 Highline", car_derivative="1.0 TSI Comfortline")["similar"] is False
    assert _golf("1.0 TSI Highline", car_derivative="1.0 Comfortline")["similar"] is False  # one-sided technology
    turbo = _golf("2.0 Turbo Highline", car_derivative="2.0 Comfortline")
    assert turbo["similar"] is False                                  # turbo vs naturally aspirated
    assert _golf("2.0 Highline", car_derivative="2.0 Comfortline")["similar"] is True


def test_similar_needs_both_the_fuel_and_the_gearbox_that_were_searched():
    assert _golf("1.0 TSI Highline", c=ll.Criteria(2018, 2026, None, "Manual"))["similar"] is False    # no fuel searched
    assert _golf("1.0 TSI Highline", c=ll.Criteria(2018, 2026, "Petrol", None))["similar"] is False    # no gearbox searched
    assert _golf("1.0 TSI Highline", c=ll.Criteria(2018, 2026))["similar"] is False
    assert _golf("1.0 TSI Highline")["similar"] is True


def test_a_similar_advert_names_what_it_leaves_unstated():
    got = ll.with_trim(advert("sDrive18i xLine"), "Bmw", "X1", BMW, C)
    assert got["similar"] is True and got["unconfirmed"] == ["generation", "drive", "body_type"]
    exact = ll.with_trim(advert("sDrive18i M Sport"), "Bmw", "X1", BMW, C)
    assert exact["match"] == "exact" and exact["similar"] is False


def test_a_car_with_no_trim_words_has_nothing_to_be_similar_by():
    car = ll.describe("", "Suzuki", "Jimny", "Jimny")
    assert ll.with_trim(advert("1.5 GL"), "Suzuki", "Jimny", car, ll.Criteria(2018, 2026))["similar"] is False


def test_similar_never_changes_the_exact_or_close_tiers_or_the_estimate_set():
    rows = [advert("sDrive18i M Sport"), advert("sDrive18i xLine"), advert("sDrive20i xLine"), advert("sDrive18i M Sport", fuel=None)]
    tagged = [ll.with_trim(r, "Bmw", "X1", BMW, C) for r in rows]
    assert [(t["match"], t["similar"]) for t in tagged] == [("exact", False), (None, True), (None, False), ("wider", False)]
    assert [t["exact"] for t in tagged] == [True, False, False, False]
    # the exact and close summaries (and so the estimate, which reads exact only) don't include the similar advert
    assert ll.summarise([t for t in tagged if t["exact"]])["count"] == 1
    assert ll.summarise([t for t in tagged if t["match"]])["count"] == 2
    assert ll.summarise([t for t in tagged if t["similar"]])["count"] == 1
