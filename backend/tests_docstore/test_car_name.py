"""#529: a car's name without the catalogue's production years, and without the model twice."""
from core.car_name import car_name, model_label, model_name


def test_model_label_drops_production_years():
    assert model_label("RANGER 2007 - 2022") == "RANGER"
    assert model_label("RANGER 2007 -") == "RANGER"
    assert model_label("HILUX 2016 ON") == "HILUX"
    assert model_label("POLO (2018 - )") == "POLO"
    assert model_label("ACCENT 2000 - ON") == "ACCENT" and model_label("CIVIC 5Dr 2006 - ON") == "CIVIC 5Dr"
    assert model_label("BT-50 - 2021 ON") == "BT-50"  # real catalogue forms (#530 review)
    assert model_label("E CLASS 2002 - ON / CLS") == "E CLASS / CLS" and model_label("DAILY 1995 - CURRENT") == "DAILY"
    assert model_label("X5 E70 2010 - ON (F15) (G05)") == "X5 E70 (F15) (G05)"
    assert model_label("3 SERIES") == "3 SERIES" and model_label("CL 2000") == "CL 2000" and model_label(None) == ""


def test_car_name_names_the_model_once():
    assert car_name(2021, "SUZUKI", "JIMNY", "JIMNY 1.5 GLX") == "2021 SUZUKI JIMNY 1.5 GLX"
    assert car_name(2021, "Ford", "RANGER 2007 - 2022", "RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C") == \
        "2021 Ford RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C"
    assert car_name(2020, "Toyota", "Hilux", "2.8 GD-6 Raider") == "2020 Toyota Hilux 2.8 GD-6 Raider"
    assert car_name(2021, "Ford", "RANGER 2007 - 2022") == "2021 Ford RANGER"
    assert car_name(None, "BMW", "X5", "X50I") == "BMW X5 X50I"
    assert car_name(2021, "Abarth", "124", "ABARTH 124 1.4T SPIDER") == "2021 Abarth 124 1.4T SPIDER"  # make repeated too
    assert car_name(2021, "Omoda", "C5", "OMODA C5 1.5T ELEGANCE") == "2021 Omoda C5 1.5T ELEGANCE"


def test_the_shared_cases_name_each_car_as_the_app_does():
    """#662: the cases the app checks too (fixtures/car_names.json): one set of naming rules, backend and app. A model
    naming two ("POLO PLAYA / POLO") is the one the derivative names."""
    import json
    import pathlib
    cases = json.loads((pathlib.Path(__file__).parent / "fixtures" / "car_names.json").read_text(encoding="utf-8"))["cases"]
    for year, make, model, derivative, expected in cases:
        assert car_name(year, make, model, derivative) == expected, (model, derivative)
    assert model_label("POLO PLAYA / POLO", "POLO 2.0 GTI") == "POLO"


def test_a_leading_make_on_the_derivative_is_read_past():
    """#663 review: the halves of a model naming two are matched against the derivative without its make."""
    assert model_label("500/695", "ABARTH 695 1.4T BIPOSTO", "Abarth") == "695"
    assert model_label("500/695", "ABARTH 595 1.4T", "Abarth") == "500/695"  # names neither: kept whole


def test_the_model_on_its_own_is_one_model_not_the_list():
    """#1020: a "Model" row or a heading says the car's own model. The label the searches use is unchanged."""
    for model, derivative, make, expected in (
            ("GOLF 4 / 5 / 6/ 7/ 8", "GOLF VII 1.4 TSI", "Volkswagen", "GOLF"),
            ("3 SERIES E90 / 91 / 92 / 93", "320i (E90)", "BMW", "3 SERIES"),
            ("E CLASS 2002 - ON / CLS", "E 200", "Mercedes-Benz", "E CLASS"),
            ("POLO PLAYA / POLO", "POLO 1.2", "Volkswagen", "POLO"),
            ("VITO / VIANO / ML / GL", "GLS 450d", "Mercedes-Benz", "VITO / VIANO / ML / GL"),
            ("X1 (F48)", "X1 sDRIVE18i", "BMW", "X1 (F48)"),
            ("GOLF 4 / 5 / 6/ 7/ 8", None, "Volkswagen", "GOLF 4 / 5 / 6/ 7/ 8"),
    ):
        assert model_name(model, derivative, make) == expected
    assert model_label("GOLF 4 / 5 / 6/ 7/ 8", "GOLF VII 1.4 TSI") == "GOLF 4 / 5 / 6/ 7/ 8"
