"""#529: a car's name without the catalogue's production years, and without the model twice."""
from core.car_name import car_name, model_label


def test_model_label_drops_production_years():
    assert model_label("RANGER 2007 - 2022") == "RANGER"
    assert model_label("RANGER 2007 -") == "RANGER"
    assert model_label("HILUX 2016 ON") == "HILUX"
    assert model_label("POLO (2018 - )") == "POLO"
    assert model_label("3 SERIES") == "3 SERIES" and model_label(None) == ""


def test_car_name_names_the_model_once():
    assert car_name(2021, "SUZUKI", "JIMNY", "JIMNY 1.5 GLX") == "2021 SUZUKI JIMNY 1.5 GLX"
    assert car_name(2021, "Ford", "RANGER 2007 - 2022", "RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C") == \
        "2021 Ford RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C"
    assert car_name(2020, "Toyota", "Hilux", "2.8 GD-6 Raider") == "2020 Toyota Hilux 2.8 GD-6 Raider"
    assert car_name(2021, "Ford", "RANGER 2007 - 2022") == "2021 Ford RANGER"
    assert car_name(None, "BMW", "X5", "X50I") == "BMW X5 X50I"
