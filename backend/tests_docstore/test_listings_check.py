"""#663 review: the listings check never counts a search that didn't answer as zero adverts; over the search budget it
stops and says where to resume; a car the app searched uses the app's own site names."""
import argparse
import importlib.util
import pathlib

from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / "scripts" / "listings_check.py"


def _script():
    spec = importlib.util.spec_from_file_location("listings_check", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_unanswered_searches_are_never_zero_and_the_budget_stops_the_run(monkeypatch, capsys):
    from services import live_listings as ll
    check = _script()
    asked = []

    async def search(source, make, model, c, derivative="", **k):
        asked.append((k["submission_id"], source, make, model))
        if k["submission_id"] == "car-1":
            return {"status": "unavailable", "message": "Couldn't read AutoTrader's results right now."}
        if source == "autotrader":
            return {"status": "ok", "listings": [{"year": 2019, "match": "exact"}, {"year": 2019, "match": "wider"}]}
        return {"status": "unavailable", "message": "Live listings are busy. Please try again shortly."}
    monkeypatch.setattr(ll, "search", search)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "year": 2019, "make_name": "VOLKSWAGEN",
               "model_name": "POLO PLAYA / POLO", "derivative_name": "POLO 2.0 GTI DSG (147KW)", "fuel_type": "Petrol",
               "transmission": "Automatic"}
        await db.submissions.insert_many([{**car, "id": "car-1", "reference": "TA-1"}, {**car, "id": "car-2", "reference": "TA-2"},
                                          {**car, "id": "car-3", "reference": "TA-3"}])
        await db.market_searches.insert_one({"id": "car-2:autotrader", "submission_id": "car-2", "source": "autotrader",
                                             "make": "Volkswagen", "model": "Polo GTI"})
        await check.main(argparse.Namespace(limit=10, after="", pause=0, out=""))

    run(monkeypatch, scenario)
    out = capsys.readouterr().out
    assert "TA-1 | autotrader: unavailable | webuycars: unavailable" in out  # reported, not "0 adverts"
    assert "STOPPED over the search budget; resume with --after car-1" in out  # car-2's WeBuyCars read was refused
    assert ("car-2", "autotrader", "Volkswagen", "Polo GTI") in asked          # the app's own names for the car
    assert ("car-1", "webuycars", "Volkswagen", "Polo") in asked                # else the model the derivative names
    assert not any(a[0] == "car-3" for a in asked)                             # stopped before car-3
    assert "autotrader unavailable" in out and "nothing" not in out
