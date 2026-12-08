"""#663 reviews: the listings check never counts a search that didn't answer as zero adverts; the real search budget's
refusal (search() reason "busy") stops the run with a resume point kept in the snapshot, past a car without a year;
it searches the app's own current names (--names), never the names saved by an earlier search."""
import argparse
import importlib.util
import json
import pathlib
from collections import OrderedDict

from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / "scripts" / "listings_check.py"


def _script():
    spec = importlib.util.spec_from_file_location("listings_check", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_real_budget_stops_the_run_and_unanswered_searches_are_never_zero(monkeypatch, capsys, tmp_path):
    from services import live_listings as ll
    from services import live_listings_net as net
    check = _script()
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "1")
    for name, empty in (("_cache", OrderedDict()), ("_failed", {}), ("_inflight", {})):
        monkeypatch.setattr(ll, name, empty)
    monkeypatch.setattr(net, "_budgets", {})
    monkeypatch.setattr(net, "USER_SEARCHES", (3, 600))  # the real budget, smaller: 3 fresh searches
    asked = []

    async def fetch(source, make, model, c, submission_id=None):
        asked.append((submission_id, source, make, model))
        if submission_id == "car-1":
            raise net.SiteUnavailable("AutoTrader answered 503")
        ad = lambda variant, fuel, n: ll._listing(  # noqa: E731
            year=2019, variant=variant, price=380000, mileage=60000, colour="Red", location="Pretoria", fuel=fuel,
            transmission="Automatic", site=source, url=f"https://www.autotrader.co.za/car-for-sale/volkswagen/polo/{n}")
        return {"listings": [ad("2.0 GTI", "Petrol", 1), ad("GTI", None, 2)], "total_on_site": 2, "read": 2,
                "left_out": {}, "fetched_at": ""}
    monkeypatch.setattr(ll, "_fetch", fetch)

    names = tmp_path / "names.json"
    names.write_text(json.dumps({"car-2": {s: {"make": "Volkswagen", "model": "Polo"} for s in ("autotrader", "webuycars")}}))
    out, cars = tmp_path / "snap.json", tmp_path / "cars.json"

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "year": 2019, "make_name": "VOLKSWAGEN",
               "model_name": "POLO PLAYA / POLO", "derivative_name": "POLO 2.0 GTI DSG (147KW)", "fuel_type": "Petrol",
               "transmission": "Automatic"}
        await db.submissions.insert_many([{**car, "id": "car-0", "reference": "TA-0", "year": None},
                                          # another fuel: its own search (a failed search is remembered per names
                                          # and criteria, so car-2 must not share car-1's)
                                          {**car, "id": "car-1", "reference": "TA-1", "fuel_type": "Diesel"},
                                          {**car, "id": "car-2", "reference": "TA-2"},
                                          {**car, "id": "car-3", "reference": "TA-3"}])
        await db.market_searches.insert_one({"id": "car-2:autotrader", "submission_id": "car-2", "source": "autotrader",
                                             "make": "Volkswagen", "model": "Polo Playa"})  # an earlier search's names
        base = dict(limit=10, after="", pause=0, out="", names="", export_cars="")
        await check.main(argparse.Namespace(**{**base, "export_cars": str(cars)}))
        await check.main(argparse.Namespace(**{**base, "out": str(out), "names": str(names)}))

    run(monkeypatch, scenario)
    printed = capsys.readouterr().out
    exported = [c["id"] for c in json.loads(cars.read_text())]  # the fixture's own cars are there too
    assert [i for i in exported if i.startswith("car-")] == ["car-0", "car-1", "car-2", "car-3"]
    assert "TA-1 | autotrader: unavailable | webuycars: unavailable" in printed  # reported, never "0 adverts"
    assert "You've run many live-listing searches" in printed                 # the real budget's refusal
    assert "resume with --after car-1" in printed
    assert ("car-1", "autotrader", "Volkswagen", "Polo") in asked              # no app names: approx
    assert ("car-2", "autotrader", "Volkswagen", "Polo") in asked              # the app's current names, not "Polo Playa"
    assert not any(a[3] == "Polo Playa" for a in asked)
    assert not any(a[0] in ("car-2", "car-3") and a[1] == "webuycars" for a in asked) and not any(a[0] == "car-3" for a in asked)
    snap = json.loads(out.read_text())
    assert snap["stopped"] is True and snap["resume_after"] == "car-1" and snap["scanned"] == 1
    assert snap["eligible"] == len(exported)  # every car with a make and model, the fixture's included
    rows = {(r["car"], r["site"]): r for r in snap["rows"]}
    assert rows[("car-1", "autotrader")]["how"] == "approx" and rows[("car-1", "autotrader")]["status"] == "unavailable"
    two = rows[("car-2", "autotrader")]
    assert two["how"] == "app" and (two["exact"], two["close"]) == (1, 1)
    assert two["saved_historical"] == {"make": "Volkswagen", "model": "Polo Playa"}  # recorded beside, never searched
    assert rows[("car-2", "webuycars")]["status"] == "busy"
