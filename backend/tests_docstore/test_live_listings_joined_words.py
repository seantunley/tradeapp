"""#712: a trim written "M Sport" by a site and "M-SPORT" by our catalogue is one trim. The hyphen is ignored when a trim is
read ("M-SPORT" is "MSPORT"), so the sites' two-word spelling never matched it and the BMW X1 showed no listings.
Words that one side writes apart and the other joins are read the same way, but only joins the other side actually
writes, never an engine size, so two different trims never meet. No site is called."""
import pytest

from services import live_listings as ll


def same(advert, derivative, make="BMW", model="X1"):
    return ll.matches_derivative(advert, derivative, make, model)


@pytest.mark.parametrize("advert,derivative", [
    ("sDrive18i M Sport", "X1 sDRIVE18i M-SPORT"),                    # the owner's BMW: AutoTrader's spelling
    ("sDrive18i M Sport Auto (F48)", "X1 sDRIVE18i M-SPORT"),         # WeBuyCars' other spelling, gearbox and code
    ("sDrive18i M-Sport", "X1 sDRIVE18i M-SPORT"),                    # the one that already matched
    ("sDrive18i MSport", "X1 sDRIVE18i M-SPORT"),
    ("sDRIVE18i M-SPORT", "X1 sDrive18i M Sport"),                    # and the other way round
    ("sDrive20d xLine", "X1 sDRIVE20d X-LINE"),
    ("sDrive20d X Line", "X1 sDRIVE20d X-LINE"),
    ("S Line 2.0 TDI", "A4 2.0 TDI S-LINE"),
    ("2.0 TDI S line", "A4 2.0 TDI S-LINE"),
    ("1.5 TSI R Line", "Golf 1.5 TSI R-LINE"),
    ("1.6 GT Line", "Seltos 1.6 GT-LINE"),
])
def test_the_same_trim_in_either_spelling_matches(advert, derivative):
    make, model = ("Audi", "A4") if "A4" in derivative else ("Volkswagen", "Golf") if "Golf" in derivative else \
        ("Kia", "Seltos") if "Seltos" in derivative else ("BMW", "X1")
    derivative = derivative.split(" ", 1)[1] if derivative.startswith(model + " ") else derivative
    assert same(advert, derivative, make, model)


@pytest.mark.parametrize("advert,derivative", [
    ("sDrive18i xLine", "X1 sDRIVE18i M-SPORT"),                      # another trim
    ("sDrive20i M Sport", "X1 sDRIVE18i M-SPORT"),                    # another engine
    ("sDrive18i M Sport Pro Plus", "X1 sDRIVE18i M-SPORT"),           # states more than ours
    ("sDrive18i M", "X1 sDRIVE18i M-SPORT"),                          # half of a joined word is not the word
    ("sDrive18i Sport", "X1 sDRIVE18i M-SPORT"),
    ("1.5 TSI Sport", "Golf 1.5 TSI R-LINE"),
])
def test_other_trims_still_never_match(advert, derivative):
    model = "Golf" if "Golf" in derivative else "X1"
    make = "Volkswagen" if model == "Golf" else "BMW"
    derivative = derivative.split(" ", 1)[1] if derivative.startswith(model + " ") else derivative
    assert not same(advert, derivative, make, model)


def test_an_engine_size_is_never_joined_to_a_word():
    assert ll._fold(["2.0", "t"], {"2.0t"}) == ["2.0", "t"]  # an engine size is never joined to a word
    assert ll._fold(["sdrive18i", "2.0"], {"sdrive18i2.0"}) == ["sdrive18i", "2.0"]
    assert ll.folded_keys("m sport", "msport") == ("msport", "msport")
    assert ll.folded_keys("x line", "xline") == ("xline", "xline")
    assert ll.folded_keys("m sport pro", "msport pro") == ("msport pro", "msport pro")
    # a join the other side does not write stays two words
    assert ll.folded_keys("m sport", "m sport") == ("m sport", "m sport")
    assert ll.folded_keys("m sport", "sport m") == ("m sport", "m sport")


def test_the_owners_bmw_is_exact_with_fuel_and_gearbox_stated():
    c = ll.Criteria(2022, 2026, "Petrol", "Automatic")
    car = ll.describe("X1 sDRIVE18i M-SPORT", "Bmw", "X1", "X1 (F48)")
    rows = [
        {"variant": "sDrive18i M Sport", "year": 2023, "price": 600000, "fuel": "Petrol", "transmission": "Automatic",
         "url": "https://www.autotrader.co.za/car-details/bmw-x1-sdrive18i-m-sport/1", "mileage_km": 30000},
        {"variant": "sDrive18i xLine", "year": 2023, "price": 590000, "fuel": "Petrol", "transmission": "Automatic",
         "url": "https://www.autotrader.co.za/car-details/bmw-x1-sdrive18i-xline/2", "mileage_km": 31000},
        {"variant": "sDrive18i M Sport", "year": 2024, "price": 640000, "fuel": None, "transmission": None,
         "url": "https://www.autotrader.co.za/car-details/bmw-x1-sdrive18i-m-sport/3", "mileage_km": 20000},
    ]
    got = [ll.with_trim(r, "Bmw", "X1", car, c) for r in rows]
    assert [g["match"] for g in got] == ["exact", None, "wider"]  # unstated fuel and gearbox: close, never exact
