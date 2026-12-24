"""#1019: the vehicle dropdowns hold 20 years of cars, worked out inside Postgres, and the derivatives come only once a
model is chosen. Synthetic rows only (the repo is public; never a vendor file)."""
import asyncio
from datetime import date

import pytest

from scripts.import_kredo_flatfile import convert_workbook_to_specs, workbook_from_csv
from test_api_core import URL, auth, run
from test_flatfile_csv import ROWS, to_csv

SPECS = [{"id": f"s{i}", "make": mk, "model": md, "derivative": d, "year_of_production": y, "fuel_type": f,
          "transmission": t, "mm_code": c, "spec_source": "kredo"}
         for i, (mk, md, d, y, f, t, c) in enumerate([
             ("Volkswagen", "GOLF", "GOLF VII 1.4 TSI", 2013, "Petrol", "Automatic", "9"),
             ("Volkswagen", "GOLF", "GOLF VII 1.4 TSI", 2014, "Petrol", "Automatic", "1"),
             ("Volkswagen", "GOLF", "GOLF VII 2.0 TDI", 2014, "Diesel", "Manual", "2"),
             ("Volkswagen", "POLO", "POLO 1.2", 2014, "Petrol", "Manual", None),
             ("Saab", "9-3", "9-3 2.0T", 2008, "Petrol", "Manual", "3")])]


def test_a_car_of_20_years_is_kept_and_an_older_one_is_not():
    this_year = date.today().year
    rows = [[*r[:4], y, *r[5:]] for r, y in ((ROWS[0], this_year), (ROWS[0], this_year - 20), (ROWS[0], this_year - 21))]
    specs, stats = convert_workbook_to_specs(workbook_from_csv(to_csv(rows=rows).encode()))
    assert [s["year_of_production"] for s in specs] == [this_year, this_year - 20]
    assert stats["skipped_older_than_min_year"] == 1 and stats["incomplete_variants"] == 0


def test_a_car_without_a_fuel_type_or_gearbox_is_kept_as_it_is_and_counted():
    from routes.vehicles import catalogue_notes
    this_year = date.today().year
    rows = [[*ROWS[0][:4], this_year, *ROWS[0][5:]] for _ in range(3)]
    rows[1][3], rows[1][7] = "POLO NO FUEL", None
    rows[2][3], rows[2][8] = "POLO NO GEARBOX", None
    specs, stats = convert_workbook_to_specs(workbook_from_csv(to_csv(rows=rows).encode()))
    assert [(s["fuel_type"], s["transmission"]) for s in specs] == [("Petrol", "Manual"), (None, "Manual"), ("Petrol", None)]
    assert stats["incomplete_variants"] == 2
    assert catalogue_notes(stats)[0].startswith("2 vehicles in this file have no fuel type or no transmission.")
    assert catalogue_notes({"incomplete_variants": 0}) == []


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
        assert (await ask(year_of_production=2013, make="Volkswagen", model="GOLF"))["derivative_mm_codes"] == {"GOLF VII 1.4 TSI": "9"}
        # No year yet and the years' codes differ: the name can be picked, and no code is given for it (#1021 review).
        any_year = await ask(make="Volkswagen", model="GOLF")
        assert any_year["derivatives"] == golf["derivatives"] and any_year["derivative_mm_codes"] == {"GOLF VII 2.0 TDI": "2"}
        one = await ask(make="Volkswagen", model="GOLF", derivative="GOLF VII 1.4 TSI")
        assert one["years"] == [2014, 2013] and one["fuel_types"] == ["Petrol"]  # the years it was made
        assert (await ask(make="\x00"))["count"] == 0

        admin = auth(tokens["admin"])
        shown = (await api.get("/api/admin/makes-catalogue", headers=admin)).json()
        assert [(m["name"], [x["name"] for x in m["models"]]) for m in shown["makes"]] == [
            ("Saab", ["9-3"]), ("Volkswagen", ["GOLF", "POLO"])]
        # How many cars dealers loaded of each: the counts were always 0, and read every car's whole record (#1459).
        car = {"dealership_id": "DA", "make_name": "Volkswagen"}
        await db.submissions.insert_many([{**car, "id": f"m{i}", **more} for i, more in enumerate(
            [{"model_name": "GOLF"}, {"model_name": "GOLF"}, {"model_name": "POLO"}, {}, {"make_name": None}])])
        shown = (await api.get("/api/admin/makes-catalogue", headers=admin)).json()
        assert [(m["name"], m["submission_count"], [x["submission_count"] for x in m["models"]]) for m in shown["makes"]] == [
            ("Saab", 0, [0]), ("Volkswagen", 4, [2, 1])]
        hidden = (await api.patch("/api/admin/makes-catalogue", headers=admin, json={
            "disabled_makes": ["Saab", "Gone"], "disabled_models": {"Volkswagen": ["POLO", "Gone"], "Gone": ["X"]}})).json()
        assert hidden["disabled_makes"] == ["Saab"] and hidden["disabled_models"] == {"Volkswagen": ["POLO"]}
        dealer = await ask()
        assert dealer["makes"] == ["Volkswagen"] and dealer["models"] == ["GOLF"] and dealer["count"] == 3
        assert (await ask("admin"))["makes"] == ["Saab", "Volkswagen"]

    run(monkeypatch, scenario)


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_catalogue_changes_add_to_what_others_hid(monkeypatch):
    """#1499: every tick sent the complete hidden list, so an admin's page opened earlier put back what another admin,
    or their own last tick, had hidden. The complete list beside `changes` is for an older server and is ignored."""
    async def scenario(api, tokens, db):
        await db.vehicle_specs.insert_many([dict(r) for r in SPECS])

        async def save(*changes, **stale):
            r = await api.patch("/api/admin/makes-catalogue", headers=auth(tokens["admin"]), json={
                "changes": [dict(zip(("make", "model", "enabled"), c)) for c in changes], **stale})
            return r.json()["disabled_makes"], r.json()["disabled_models"]
        await save(("Saab", None, False))
        second = await save(("Volkswagen", "POLO", False), ("Gone", None, False), disabled_makes=[], disabled_models={})
        both = await asyncio.gather(save(("Volkswagen", "GOLF", False)), save(("Volkswagen", None, False)))
        offered = await save(("Saab", None, True), ("Volkswagen", "GOLF", True))
        return second, both, offered

    second, both, offered = run(monkeypatch, scenario)
    assert second == (["Saab"], {"Volkswagen": ["POLO"]})
    assert (["Saab", "Volkswagen"], {"Volkswagen": ["GOLF", "POLO"]}) in both
    assert offered == (["Volkswagen"], {"Volkswagen": ["POLO"]})


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_an_answer_read_before_a_change_is_not_kept_after_it(monkeypatch):
    """#1021 review: the read is held while the hidden list is saved, and while the catalogue is replaced."""
    import docstore
    from routes import vehicles
    monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
    read, let_go = asyncio.Event(), asyncio.Event()
    real = docstore.Collection.distinct_rows

    async def held(self, fields, *a, **k):
        rows = await real(self, fields, *a, **k)
        if "fuel_type" in fields and not let_go.is_set():  # a dropdown's read, not the admin page's
            read.set()
            await let_go.wait()
        return rows

    async def scenario(api, tokens, db):
        await db.vehicle_specs.insert_many([dict(r) for r in SPECS])

        async def makes(who="admin"):
            return (await api.get("/api/vehicles/options", headers=auth(tokens[who]))).json()["makes"]

        async def while_reading(change):
            read.clear()
            let_go.clear()
            slow = asyncio.create_task(makes())
            await read.wait()
            await change
            let_go.set()
            return await slow

        before = vehicles._options_generation
        saved = await while_reading(api.patch("/api/admin/makes-catalogue", headers=auth(tokens["admin"]), json={
            "disabled_makes": ["Saab"], "disabled_models": {}}))
        assert saved == ["Saab", "Volkswagen"] and vehicles._VEHICLE_OPTIONS_CACHE == {}
        assert vehicles._options_generation == before + 1 and await makes("a") == ["Volkswagen"]

        vehicles._VEHICLE_OPTIONS_CACHE.clear()
        new = [{**SPECS[-1], "id": "n1", "make": "Volvo", "spec_generation": "g2"}]
        old = await while_reading(vehicles._swap_kredo_specs(new, "g2", preview=False, validate=False, baseline=None, before_commit=None))
        assert old == ["Saab", "Volkswagen"]
        assert await makes() == ["Volvo"]

    monkeypatch.setattr(docstore.Collection, "distinct_rows", held)
    run(monkeypatch, scenario)
