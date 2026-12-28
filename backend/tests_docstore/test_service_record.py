"""The services in a car's service book (#1569): what is accepted, what is saved, and who is shown it."""
import pytest
from pydantic import ValidationError

from core import cover_view
from core.deal_log import VEHICLE_FIELDS
from models.submission import Inspection, ServiceRecord
from pdf_valuation.service import _services
from routes.regional_cars import _VIEW
from services.submission_builder import inspection_fields

FULL = "Full Service History with Agents"
RECORD = {"interval_km": 15000, "done": [15000, 30000]}
CAR = {"id": "car-1", "mileage": 47300, "service_history": FULL, "service_record": RECORD}
FROM_10 = {"interval_km": 15000, "first_km": 10000, "done": [10000, 40000]}  # 10 000, then 25 000 and 40 000


def test_only_services_the_interval_gives_are_accepted():
    assert ServiceRecord(interval_km=15000, done=[30000, 15000, 30000]).done == [15000, 30000]
    assert ServiceRecord(**FROM_10).done == [10000, 40000]
    assert ServiceRecord(interval_km=5000, done=range(5000, 1_000_001, 5000)).done[-1] == 1_000_000  # the most a car can have
    for bad in ({"interval_km": 15000, "done": []}, {"interval_km": 15000, "done": [20000]}, {"interval_km": 15000, "done": [0]},
                {"interval_km": 15000, "done": [-15000]}, {"interval_km": 0, "done": [1]}, {"interval_km": 60000, "done": [60000]},
                {"interval_km": 5000, "done": [1_005_000]}, {"interval_km": 15000, "done": [15000] * 201},
                {**FROM_10, "done": [15000]}, {**FROM_10, "done": [-5000]}, {**FROM_10, "first_km": 0}, {**RECORD, "note": "typed"}):
        with pytest.raises(ValidationError):
            ServiceRecord(**bad)


def test_it_is_saved_with_the_service_history_and_never_against_it():
    def saved(**answers):
        return inspection_fields(Inspection(**{"service_history": FULL, "service_record": RECORD, **answers}))["service_record"]
    assert saved() == RECORD
    assert saved(service_record=FROM_10) == FROM_10
    assert saved(service_record=None) is None                      # skipped
    assert saved(service_history="No Service History") is None
    assert saved(unseen=True) is None


def test_everyone_who_sees_the_service_history_sees_it():
    assert cover_view.for_cover_agent(CAR)["service_record"] == RECORD
    assert cover_view.for_share(CAR)["service_record"] == RECORD
    assert "service_record" in cover_view.SHARE_INPUTS and "service_record" in cover_view.COVER_INPUTS and "service_record" in _VIEW
    assert VEHICLE_FIELDS["service_record"][0] == "Services in the service book"
    odd = {**CAR, "service_record": {"interval_km": 15000, "done": [15000, "<b>x</b>"], "by": "a person"}}
    assert cover_view.for_share(odd)["service_record"] == {"interval_km": 15000, "done": [15000]}
    for view in (cover_view.for_cover_agent, cover_view.for_share):
        assert view({**CAR, "service_record": FROM_10})["service_record"] == FROM_10
        for nothing in ({"service_record": None}, {"service_history": "No Service History"}):  # one saved against it, too
            assert not view({**CAR, **nothing}).get("service_record")


def test_the_report_says_what_the_screens_say():
    assert _services(CAR) == [["Services done", "2 of 3"], ["Not in the book", "45,000 km"]]
    assert _services({**CAR, "service_record": {"interval_km": 15000, "done": [15000, 30000, 45000]}}) == [["Services done", "3 of 3"]]
    assert _services({**CAR, "service_record": FROM_10}) == [["Services done", "2 of 3"], ["Not in the book", "25,000 km"]]
    for nothing in ({"service_record": None}, {"mileage": None}, {"mileage": 9000}, {"mileage": 1_005_000},
                    {"service_history": "No Service History"}):
        assert _services({**CAR, **nothing}) == []
