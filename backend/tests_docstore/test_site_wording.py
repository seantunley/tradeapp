"""Each site's own names and wording for our cars (#1582): the names WeBuyCars files a car under, Land Rover and Jaguar
engine codes, and one thing written two ways. A 2019 Range Rover Sport found nothing on either site."""
import asyncio
import json

import pytest

from services import engine_words, live_listings as ll, webuycars_models as wm

DIESEL = ll.Criteria(2018, 2022, "Diesel", "Automatic")
PETROL = ll.Criteria(2018, 2022, "Petrol", "Automatic")


def match(ours, advert, make="Land Rover", model="Range Rover Sport", c=DIESEL):
    x = {"variant": advert, "url": "https://www.autotrader.co.za/car-for-sale/x/y/z/1", "fuel": c.fuel,
         "transmission": c.transmission, "body": None}
    got = ll.with_trim(x, make, model, ll.describe(ours, make, model), c)
    return got["match"] or ("similar" if got["similar"] else None)


@pytest.mark.parametrize("ours, advert, expected", [
    # The car that found nothing: AutoTrader's code and WeBuyCars' power are both our 190 kW.
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "SE TDV6", "exact"),
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "3.0d SE (190 KW)", "exact"),
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "Sport 3.0d SE (190 KW)", "exact"),
    # A different engine or trim is another car, however alike the words.
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "SE SDV6", None),
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "3.0d SE (225 KW)", None),
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "D350 Dynamic SE", None),
    ("RANGE ROVER SPORT 3.0D SE (190KW)", "HSE TDV6", "similar"),
    ("RANGE ROVER SPORT 3.0D HSE (225KW)", "HSE SDV6", "exact"),
    ("RANGE ROVER SPORT 3.0D DYNAMIC HSE (D350)", "D350 Dynamic HSE", "exact"),
    # Our wording doesn't say which engine, so the advert's is not confirmed: a close match.
    ("RANGE ROVER SPORT 3.0D SE", "SE TDV6", "wider"),
])
def test_a_range_rover_sport_is_matched_by_its_engine(ours, advert, expected):
    assert match(ours, advert) == expected


@pytest.mark.parametrize("ours, advert, make, model, expected", [
    ("DEFENDER 110 D300 SE (221KW)", "110 D300 SE", "Land Rover", "Defender", "exact"),
    ("DEFENDER 110 D300 SE (221KW)", "90 D300 SE", "Land Rover", "Defender", None),
    ("RANGE ROVER VELAR 2.0D SE (D180)", "Range Rover Velar 2.0d SE (D200)", "Land Rover", "Velar", None),
    ("RANGE ROVER VELAR 2.0D SE (D180)", "D180 SE", "Land Rover", "Range Rover Velar", "exact"),
    ("DISCOVERY SPORT 2.2 SD4 SE", "SE SD4", "Land Rover", "Discovery Sport", "exact"),
    ("DISCOVERY SPORT 2.2 SD4 SE", "SE TD4", "Land Rover", "Discovery Sport", None),
    ("F-PACE 2.0Di4 AWD PURE (177KW)", "25d AWD Pure", "Jaguar", "F-Pace", "exact"),
])
def test_other_land_rovers_and_jaguars(ours, advert, make, model, expected):
    assert match(ours, advert, make, model) == expected


def test_a_supercharged_v8_is_no_single_cab():
    car = ll.describe("RANGE ROVER 5.0 V8 S/C VOGUE SE", "Land Rover", "Range Rover")
    assert (car["body_type"], car["charged"], car["cylinders"]) == (None, "yes", "8")
    assert ll.describe("DEFENDER 110 2.2D P/U S/C", "Land Rover", "Defender")["body_type"] == "Single cab"
    assert not engine_words.reads("Toyota")


@pytest.mark.parametrize("ours, advert, make, model, c, expected", [
    ("GLA 200 AMG LINE A/T", "GLA200 AMG Line", "Mercedes-Benz", "GLA", PETROL, "exact"),
    ("MU-X 1.9D LS A/T", "1.9TD LS", "Isuzu", "mu-X", DIESEL, "exact"),
    ("XUV 500 2.2D MHAWK (W8) 7 SEAT", "2.2CRDe W8 Auto", "Mahindra", "XUV500", DIESEL, "exact"),
    ("XUV 500 2.2D MHAWK (W8) 7 SEAT", "2.2CRDe W6 Auto", "Mahindra", "XUV500", DIESEL, None),
    ("GX 550 3.5T OVERTRAIL", "550 Overtrail", "Lexus", "GX", PETROL, "exact"),
    ("OMODA C5 1.5T LUXURY X", "1.5T 230T Lux X", "Omoda", "C5", PETROL, "exact"),
    ("A4 35 TDI ADVANCED STRONIC (B9)", "35TDI Advanced", "Audi", "A4", DIESEL, "exact"),
    ("PALISADE 2.2D ELITE AWD A/T (7 SEAT)", "2.2D 4WD Elite 7-seater", "Hyundai", "Palisade", DIESEL, "exact"),
    ("PALISADE 2.2D ELITE AWD A/T (8 SEAT)", "2.2D 4WD Elite 7-seater", "Hyundai", "Palisade", DIESEL, None),
    ("CORSA 1.2T ELEGANCE (74KW)", "1.2T Elegance Auto (96 KW)", "Opel", "Corsa", PETROL, None),
    ("T-ROC 1.4 TSI DESIGN TIPTRONIC", "1.4TSI 110kW Design", "Volkswagen", "T-Roc", PETROL, "exact"),
    # A model number both state says the engine only while no more than one of them adds its size.
    ("LF 520 1.6 LX", "520 1.6 LX", "Lifan", "520", PETROL, "exact"),
    ("LF 520 1.6 LX", "520 1.3 LX", "Lifan", "520", PETROL, None),
    ("LF 520 1.3 LX", "520 1.6 LX", "Lifan", "520", PETROL, None),
    # An engine word only counts as "a plain diesel" when the other side names no engine of its own.
    ("RANGER 2.0D BI-TURBO XLT A/T", "2.0TDCi XLT", "Ford", "Ranger", DIESEL, None),
])
def test_one_thing_written_two_ways(ours, advert, make, model, c, expected):
    got = match(ours, advert, make, model, c)
    assert got == expected or (expected is None and got == "similar")


def test_webuycars_is_asked_for_every_name_a_car_is_filed_under():
    assert wm.filed_under("Land Rover", "Range Rover Sport") == ["Range Rover Sport", "Range Rover"]
    assert wm.filed_under("Volkswagen", "Golf 7") == ["Golf 7", "Golf"]
    assert wm.filed_under("Nissan", "Nv350") == ["Nv350", "NV350"]              # its search is case-sensitive
    assert wm.filed_under("Toyota", "Fortuner") == ["Fortuner"]
    assert wm.makes("Chery", "Omoda") == ["Omoda", "Chery"] and wm.makes("Chery", "Tiggo 7") == ["Chery"]
    # The app asks for the car itself; the site has it under "C5", or under "Omoda" with the C5 in its variant.
    assert (wm.makes("Omoda", "C5"), wm.filed_under("Omoda", "C5")) == (["Omoda", "Chery"], ["C5", "Omoda"])


@pytest.mark.parametrize("searched, filed, variant, ours", [
    ("Range Rover Sport", "Range Rover", "Sport 3.0d SE", True),
    ("Range Rover Sport", "Range Rover", "5.0 Vogue SE", False),
    ("Range Rover", "Range Rover", "Sport 3.0d SE", False),
    ("Range Rover", "Range Rover", "5.0 Vogue SE", True),
    ("Defender 110", "Defender", "110 2.2d", True),
    ("Defender 110", "Defender", "Puma 130 2.2d", False),
])
def test_an_advert_under_a_neighbours_name_is_told_apart(searched, filed, variant, ours):
    url = f"https://www.webuycars.co.za/car-for-sale/Land%20Rover/{filed.replace(' ', '%20')}/ABC1"
    assert ll.names_vehicle(url, "Land Rover", searched, variant) is ours


@pytest.mark.parametrize("filed_make, filed, variant, cars", [
    ("Omoda", "C5", "1.5T Style", ("C5",)),
    ("Omoda", "Omoda", "C5 1.5T Style", ("C5",)),
    ("Chery", "Omoda", "C5 1.5T Elegance S", ("C5",)),
    ("Omoda", "Omoda", "C7 1.6T Elegance", ("C7",)),
    ("Omoda", "C9", "2.0T Explore AWD", ("C9",)),
    ("Omoda", "Omoda", "1.5T", ("C5", "C7", "C9")),  # it doesn't say which: kept for each, as a plain "Golf" is
    ("Chery", "Tiggo 7", "1.5T", ()),
])
def test_an_omoda_is_found_wherever_it_is_filed_and_never_as_another(filed_make, filed, variant, cars):
    assert tuple(m for m in ("C5", "C7", "C9") if wm.is_car("Omoda", m, filed_make, filed, variant)) == cars
    # A phone that hasn't taken the update yet still asks for plain "Omoda".
    assert wm.is_car("Chery", "Omoda", filed_make, filed, variant) is (filed != "Tiggo 7")


@pytest.mark.parametrize("variant, car", [
    ("M Competition", "X5 M"), ("M", "X5 M"), ("M50d", "X5"), ("xDrive30d M Sport", "X5"),
    ("M Sport xDrive30d", "X5"), ("M-Sport xDrive40d", "X5"), ("MSport 30d", "X5"),
])
def test_an_x5_with_the_m_sport_trim_is_no_x5_m(variant, car):
    assert [m for m in ("X5", "X5 M") if wm.is_car("BMW", m, "BMW", "X5", variant)] == [car]


def test_a_golf_7_is_never_a_golf_8():
    assert wm.is_car("Volkswagen", "Golf 7", "Volkswagen", "Golf", "1.4 TSI")
    assert not wm.is_car("Volkswagen", "Golf 7", "Volkswagen", "Golf 8", "GTI 2.0")
    assert not wm.is_car("Volkswagen", "Golf 7", "Audi", "Golf 7", "")


def test_the_names_go_in_one_request(monkeypatch):
    sent = []

    async def fetch(site, method, url, **kw):
        sent.append(kw["json"])
        return json.dumps({"data": [], "total": {"value": 0}}).encode()

    monkeypatch.setattr(ll.net, "fetch", fetch)
    asyncio.run(ll._webuycars("Land Rover", "Range Rover Sport", DIESEL))
    assert [(b["Make"], b["Model"]) for b in sent] == [(["Land Rover"], ["Range Rover Sport", "Range Rover"])]


def test_an_up_keeps_its_exclamation_mark():
    assert "/volkswagen/up!?" in ll.autotrader_url("Volkswagen", "Up!", PETROL)


def test_an_adverts_features_have_the_shape_that_kept_results_are_checked_for():
    for make, variant in (("Land Rover", "D300 SE"), ("Toyota", "2.8 GD-6 110kW")):
        got = ll.advert_features({"variant": variant, "url": "", "body": None}, make, "X")[2]
        assert got.keys() == ll.feature_names(make)
        assert all(v is None or isinstance(v, str) for v in got.values())
