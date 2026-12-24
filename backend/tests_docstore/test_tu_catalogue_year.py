"""#654: a TransUnion lookup names the car from the catalogue row for its own year. One M&M code is listed for several
model years; the first row (here 2018) used to name a 2019 car."""
import collections

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
ROWS = [{"id": f"mm1-{y}", "make": "Volkswagen", "model": "POLO PLAYA / POLO", "derivative": "POLO 2.0 GTI DSG (147KW)",
         "year_of_production": y, "mm_code": "MM1", "new_list_price_zar": price, "spec_source": "kredo"}
        for y, price in ((2018, 381500), (2019, 398400), (2020, 437300), (2021, 466500))]


def test_the_car_is_named_from_its_own_years_row(monkeypatch):
    from routes import market_values
    from services import tu_valuation

    class FakeKredo:
        async def tu_values(self, **kw):
            return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
                "TradePrice": "285000", "RetailPrice": "321600", "VehicleCode": "MM1", "ResultCode": "MSG000"}}}}

    monkeypatch.setattr(market_values, "get_kredo_client", lambda: FakeKredo())
    monkeypatch.setattr(tu_valuation, "_lookups", collections.defaultdict(collections.deque))

    async def scenario(api, tokens, db):
        await db.vehicle_specs.insert_many([dict(r) for r in ROWS])
        a = auth(tokens["a"])
        body = {"vin": "WVWZZZ6RZKY000001", "reg": "CA123456", "mileage": 180000}
        own = (await api.post("/api/kredo/tu-values", headers=a, json={**body, "manufacture_year": 2019})).json()
        unlisted = (await api.post("/api/kredo/tu-values", headers=a, json={**body, "manufacture_year": 2023})).json()
        logged = await db.tu_lookup_log.find_one({"id": own["quote_id"]}, {"_id": 0, "year": 1})
        return own, unlisted, logged

    own, unlisted, logged = run(monkeypatch, scenario)
    assert (own["year"], own["model"], own["derivative"]) == (2019, "POLO PLAYA / POLO", "POLO 2.0 GTI DSG (147KW)")
    assert logged == {"year": 2019}  # the audit record too
    # No row for the car's year: the code's names, and no year rather than another year's
    assert unlisted["year"] is None and unlisted["model"] == "POLO PLAYA / POLO"


def test_a_lookup_never_goes_out_with_a_guessed_year_or_none(monkeypatch):
    """M1 (#1499): the Home lookup sent no year, and the server worked one out by a North American rule: a 2014 Polo went
    to TransUnion as 1984, a BMW as 0. The year is asked for; without it, only a VIN that can mean one year is used."""
    from routes import market_values
    from services import tu_valuation
    sent = []

    class FakeKredo:
        async def tu_values(self, **kw):
            sent.append(kw["manufacture_year"])
            return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
                "TradePrice": "285000", "RetailPrice": "321600", "VehicleCode": "MM1", "ResultCode": "MSG000"}}}}

    monkeypatch.setattr(market_values, "get_kredo_client", lambda: FakeKredo())
    monkeypatch.setattr(tu_valuation, "_lookups", collections.defaultdict(collections.deque))

    async def scenario(api, tokens, db):
        a, out = auth(tokens["a"]), {}
        async def look(vin, **more):
            r = await api.post("/api/kredo/tu-values", headers=a, json={"vin": vin, "reg": "CA123456", "mileage": 90000, **more})
            return r.status_code, r.text if r.status_code != 200 else sent[-1]
        for name, vin in (("polo 2014", "AAVZZZ6RZEU012345"), ("golf 2010", "WVWZZZ1KZAW000001"), ("golf 2005", "WVWZZZ1KZ5W000001"),
                          ("bmw", "WBACV62080LN45065"), ("1994 or 2024", "WVWZZZ1KZRW000001")):
            out[name] = await look(vin)
        out["asked"] = await look("WBACV62080LN45065", manufacture_year=2020)
        # A car saved without a year: no paid lookup for it either, and it can be looked up once it has one.
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 1, "license_number": "CA1234"}, "$unset": {"year": ""}})
        car = await api.post("/api/kredo/tu-values", headers=auth(tokens["b"]), json={"submission_id": "sub-b"})
        out["car"] = (car.status_code, car.text)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"year": 2020}})
        out["car with a year"] = (await api.post("/api/kredo/tu-values", headers=auth(tokens["b"]), json={"submission_id": "sub-b"})).status_code
        return out

    out = run(monkeypatch, scenario)
    assert (out["polo 2014"], out["golf 2010"], out["golf 2005"], out["asked"]) == ((200, 2014), (200, 2010), (200, 2005), (200, 2020))
    for name in ("bmw", "1994 or 2024", "car"):
        assert out[name][0] == 400 and "year of production" in out[name][1], out[name]
    assert sent == [2014, 2010, 2005, 2020, 2020] and out["car with a year"] == 200
