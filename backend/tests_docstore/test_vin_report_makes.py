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


def test_switched_off_makes_stay_off_for_dealers_and_spellings_collapse(monkeypatch):
    """#495 review: a make an admin switched off isn't offered to a dealer even when OutVIN or our decoders cover it;
    admins see it. One entry per make however the catalogue spells it. Suzuki offers the all-make reports."""
    async def scenario(api, tokens, db):
        from routes import vehicles
        await db.vehicle_specs.insert_many([
            {"id": "s1", "make": "Suzuki", "model": "Jimny", "derivative": "1.5 GLX", "year_of_production": 2021},
            {"id": "s2", "make": "SUZUKI ", "model": "Swift", "derivative": "1.2", "year_of_production": 2022},
            {"id": "b1", "make": "BMW", "model": "320i", "derivative": "M Sport", "year_of_production": 2021}])
        await db.catalogue_settings.insert_one({"_id": vehicles.CATALOGUE_SETTINGS_ID, "disabled_makes": ["bmw", "Ferrari"]})
        vehicles._VEHICLE_OPTIONS_CACHE.clear()
        dealer = (await api.get("/api/vin-reports/makes", headers=auth(tokens["a"]))).json()["makes"]
        admin = (await api.get("/api/vin-reports/makes", headers=auth(tokens["admin"]))).json()["makes"]
        suzuki = (await api.get("/api/vin-reports/available?make=Suzuki", headers=auth(tokens["a"]))).json()["reports"]
        return dealer, admin, [r["id"] for r in suzuki]

    dealer, admin, suzuki = run(monkeypatch, scenario)
    assert sum(m.upper() == "SUZUKI" for m in dealer) == 1                # one entry, whichever spelling sorts first
    assert not any(m.upper() in ("BMW", "FERRARI") for m in dealer)        # off for dealers, though vendors cover them
    assert {"BMW", "Ferrari"} <= set(admin)                                # admins see every make
    assert {"vin_history", "kredo_cartrust"} <= set(suzuki)
    assert "kredo_service_history" not in suzuki  # its provider (OutVIN, via Kredo) doesn't cover Suzuki (#496)


def test_service_history_only_for_makes_its_provider_covers(monkeypatch):
    """#496: Service History (Kredo's /vehicle/outvin) is offered for an OutVIN make and not for Suzuki; ordering it for
    Suzuki is refused before any supplier call, with nothing ordered or charged."""
    async def scenario(api, tokens, db):
        from routes import vin_reports
        called = []
        monkeypatch.setattr(vin_reports, "get_kredo_client", lambda: called.append("kredo") or 1 / 0)
        a = auth(tokens["a"])
        offered = {m: [r["id"] for r in (await api.get(f"/api/vin-reports/available?make={m}", headers=a)).json()["reports"]]
                   for m in ("BMW", "Suzuki")}
        refused = await api.post("/api/vin-reports/order", headers=a, json={
            "make": "Suzuki", "vin": "JSAGJB74V00164500", "report_type": "kredo_service_history", "request_id": "sh-suzuki-1"})
        return offered, refused.status_code, refused.json().get("detail"), called, await db.vin_report_orders.count_documents({})

    offered, status, detail, called, rows = run(monkeypatch, scenario)
    assert "kredo_service_history" in offered["BMW"] and "kredo_service_history" not in offered["Suzuki"]
    assert status == 400 and "Nothing was ordered or charged" in detail
    assert called == [] and rows == 0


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


def test_a_porsche_model_year_falls_in_the_years_the_model_was_built():
    """L8 (#1499): a 2011 or 2012 model 911 (997), Boxster or Cayman (987) was given as 1981 or 1982."""
    from services.porsche_vin import decode_porsche_vin
    year = lambda vin: (decode_porsche_vin(vin)["model_year"], decode_porsche_vin(vin)["warnings"])  # noqa: E731
    assert [year(f"WP0ZZZ{code}Z{letter}S7{serial}") for code, letter, serial in (
        ("99", "B", "01234"), ("99", "C", "01234"), ("98", "B", "01234"), ("98", "C", "01234"))] == [
        (2011, []), (2012, []), (2011, []), (2012, [])]
    # The rest is as before: the same models earlier, and an older 911 whose B and C really are 1981 and 1982.
    assert [year(v)[0] for v in ("WP0ZZZ99Z5S701234", "WP0ZZZ99Z9S701234", "WP0ZZZ99ZAS701234", "WP0ZZZ91ZBS101234",
                                 "WP0ZZZ91ZCS101234", "WP0ZZZ99ZDS101234")] == [2005, 2009, 2010, 1981, 1982, 2013]


def test_the_makes_the_supplier_dropped_are_offered_nowhere():
    """#1601: Volkswagen, Audi, Skoda and Seat; a report such a car already has stays in its Trust Report."""
    from core import trust_sections
    from core.report_catalog import REPORT_CATALOG
    from routes.vin_reports import _available_for_make
    from services.outvin_client import OUTVIN_SUPPORTED_MAKES
    listed = {m.upper() for m in [*OUTVIN_SUPPORTED_MAKES, *REPORT_CATALOG["outvin_spec"]["supported_makes"]]}
    assert not listed & {"VOLKSWAGEN", "VW", "AUDI", "SKODA", "SEAT"} and {"TOYOTA", "FORD", "KIA"} <= listed
    for make in ("Volkswagen", "VW", "Audi", "Skoda", "SEAT"):
        assert not {"outvin", "kredo_service_history"} & {r["id"] for r in _available_for_make(make)}, make
    car = {"make_name": "Volkswagen", "vin": "WVWZZZ1KZAM123456"}
    state = lambda orders: {r["code"]: r["state"] for r in trust_sections.view(car, orders, None)["sections"]}["spec"]  # noqa: E731
    assert state([]) == "unavailable"
    assert state([{"type": "outvin_spec", "status": "delivered", "result_data": {"status": "ok"}}]) == "included"
