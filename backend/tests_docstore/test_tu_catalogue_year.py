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
