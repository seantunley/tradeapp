"""#494: VIN reports list every make in the vehicle catalogue (as Submit's picker does), not an empty legacy table;
a make an admin switched off isn't offered to a dealer; OutVIN's marques and Porsche/Ferrari stay."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_makes_come_from_the_vehicle_catalogue(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import vehicles
        vehicles._VEHICLE_OPTIONS_CACHE.clear()
        await db.vehicle_specs.insert_many([
            {"id": "s1", "make": "Suzuki", "model": "Jimny", "derivative": "1.5 GLX", "year_of_production": 2021},
            {"id": "s2", "make": "Hiddenmake", "model": "X", "derivative": "Y", "year_of_production": 2020}])
        await db.catalogue_settings.insert_one({"_id": vehicles.CATALOGUE_SETTINGS_ID, "disabled_makes": ["Hiddenmake"]})
        vehicles._VEHICLE_OPTIONS_CACHE.clear()
        r = await api.get("/api/vin-reports/makes", headers=auth(tokens["a"]))
        return r.status_code, r.json()["makes"]

    status, makes = run(monkeypatch, scenario)
    assert status == 200
    assert "Suzuki" in makes                 # in the catalogue only: listed (it wasn't before #494)
    assert "Hiddenmake" not in makes         # switched off by an admin: never offered to a dealer
    assert "Porsche" in makes and "Ferrari" in makes
    assert makes == sorted(makes, key=lambda s: s.upper())
