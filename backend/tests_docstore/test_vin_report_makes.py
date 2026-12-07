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


def test_porsche_and_ferrari_keep_their_decoders(monkeypatch):
    """The owner asked that Porsche and Ferrari aren't broken: listed once each even when the catalogue spells them in
    capitals, and each still offers its own rule-based decoder, whatever the case."""
    async def scenario(api, tokens, db):
        from routes import vehicles
        await db.vehicle_specs.insert_many([
            {"id": "p1", "make": "PORSCHE", "model": "911", "derivative": "Carrera", "year_of_production": 2020},
            {"id": "f1", "make": "FERRARI", "model": "Roma", "derivative": "V8", "year_of_production": 2022}])
        vehicles._VEHICLE_OPTIONS_CACHE.clear()
        a = auth(tokens["a"])
        makes = (await api.get("/api/vin-reports/makes", headers=a)).json()["makes"]
        offered = {}
        for make in ("PORSCHE", "Porsche", "FERRARI", "Ferrari"):
            r = await api.get(f"/api/vin-reports/available?make={make}", headers=a)
            offered[make] = [x["id"] for x in r.json().get("reports", [])]
        return makes, offered

    makes, offered = run(monkeypatch, scenario)
    assert sum(m.upper() == "PORSCHE" for m in makes) == 1 and sum(m.upper() == "FERRARI" for m in makes) == 1
    assert all("porsche_vin" in offered[m] for m in ("PORSCHE", "Porsche"))
    assert all("ferrari_vin" in offered[m] for m in ("FERRARI", "Ferrari"))
