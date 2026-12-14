"""#1019: the vehicle dropdowns hold 20 years of cars, worked out inside Postgres, and the derivatives come only once a
model is chosen. Synthetic rows only (the repo is public; never a vendor file)."""
from datetime import date

import pytest

from scripts.import_kredo_flatfile import convert_workbook_to_specs, workbook_from_csv
from test_api_core import URL, auth, run
from test_flatfile_csv import ROWS, to_csv

SPECS = [{"id": f"s{i}", "make": mk, "model": md, "derivative": d, "year_of_production": y, "fuel_type": f,
          "transmission": t, "mm_code": c, "spec_source": "kredo"}
         for i, (mk, md, d, y, f, t, c) in enumerate([
             ("Volkswagen", "GOLF", "GOLF VII 1.4 TSI", 2013, "Petrol", "Automatic", "1"),
             ("Volkswagen", "GOLF", "GOLF VII 1.4 TSI", 2014, "Petrol", "Automatic", "1"),
             ("Volkswagen", "GOLF", "GOLF VII 2.0 TDI", 2014, "Diesel", "Manual", "2"),
             ("Volkswagen", "POLO", "POLO 1.2", 2014, "Petrol", "Manual", None),
             ("Saab", "9-3", "9-3 2.0T", 2008, "Petrol", "Manual", "3")])]


def test_a_car_of_20_years_is_kept_and_an_older_one_is_not():
    this_year = date.today().year
    rows = [[*r[:4], y, *r[5:]] for r, y in ((ROWS[0], this_year), (ROWS[0], this_year - 20), (ROWS[0], this_year - 21))]
    specs, stats = convert_workbook_to_specs(workbook_from_csv(to_csv(rows=rows).encode()))
    assert [s["year_of_production"] for s in specs] == [this_year, this_year - 20]
    assert stats["skipped_older_than_min_year"] == 1


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_each_dropdown_step_and_what_an_admin_hides(monkeypatch):
    from routes import vehicles
    monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})

    async def scenario(api, tokens, db):
        await db.vehicle_specs.insert_many([dict(r) for r in SPECS])

        async def ask(who="a", **q):
            r = await api.get("/api/vehicles/options", headers=auth(tokens[who]), params=q)
            assert r.status_code == 200
            return r.json()

        first = await ask()
        assert first["years"] == [2014, 2013, 2008] and first["makes"] == ["Saab", "Volkswagen"]
        assert first["count"] == 5 and first["derivatives"] == [] and first["derivative_mm_codes"] == {}
        assert (await ask(year_of_production=2014, make="Volkswagen"))["models"] == ["GOLF", "POLO"]
        golf = await ask(year_of_production=2014, make="Volkswagen", model="GOLF")
        assert golf["derivatives"] == ["GOLF VII 1.4 TSI", "GOLF VII 2.0 TDI"]
        assert golf["derivative_mm_codes"] == {"GOLF VII 1.4 TSI": "1", "GOLF VII 2.0 TDI": "2"}
        one = await ask(make="Volkswagen", model="GOLF", derivative="GOLF VII 1.4 TSI")
        assert one["years"] == [2014, 2013] and one["fuel_types"] == ["Petrol"]  # the years it was made
        assert (await ask(make="\x00"))["count"] == 0

        admin = auth(tokens["admin"])
        shown = (await api.get("/api/admin/makes-catalogue", headers=admin)).json()
        assert [(m["name"], [x["name"] for x in m["models"]]) for m in shown["makes"]] == [
            ("Saab", ["9-3"]), ("Volkswagen", ["GOLF", "POLO"])]
        hidden = (await api.patch("/api/admin/makes-catalogue", headers=admin, json={
            "disabled_makes": ["Saab", "Gone"], "disabled_models": {"Volkswagen": ["POLO", "Gone"], "Gone": ["X"]}})).json()
        assert hidden["disabled_makes"] == ["Saab"] and hidden["disabled_models"] == {"Volkswagen": ["POLO"]}
        dealer = await ask()
        assert dealer["makes"] == ["Volkswagen"] and dealer["models"] == ["GOLF"] and dealer["count"] == 3
        assert (await ask("admin"))["makes"] == ["Saab", "Volkswagen"]

    run(monkeypatch, scenario)
