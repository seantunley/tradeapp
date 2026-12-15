"""#1120: TransUnion finds no car for some VINs (MSG039). Then, and only then, it is asked once more by the car's M&M
code, which it values instead of the VIN's match. The supplier is a fake that records what it was asked by: no live or
paid call is made."""
from collections import defaultdict, deque

from test_api_core import auth, pytestmark, run  # noqa: F401  # pyflakes: ignore (pytestmark: skip without a database)
from test_paid_lookups import MSG039, PRICED, VIN, car, lookup

MM = "29035470"
BY_CODE = {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
    "TradePrice": "658200", "RetailPrice": "741500", "NewListPrice": "1091200", "VehicleCode": MM}}}}


def supplier(monkeypatch, vin_reply):
    """Asked by the VIN: `vin_reply`. Asked by an M&M code: that code's values. Records the code of each call."""
    from routes import market_values
    from services import tu_valuation
    monkeypatch.setattr(tu_valuation, "_lookups", defaultdict(deque))
    asked = []

    class Supplier:
        async def tu_values(self, **kw):
            asked.append(kw.get("mm_code"))
            return BY_CODE if kw.get("mm_code") else vin_reply

    monkeypatch.setattr(market_values, "get_kredo_client", Supplier)
    return asked


def test_a_vin_with_no_car_is_asked_again_by_the_cars_code_once(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm1", mm_code=MM)
        tu = lookup(api, tokens, "mm1")
        first = (await tu(auto=True)).json()
        again = (await tu(auto=True)).json()
        stored = await db.submissions.find_one({"id": "mm1"})
        return first, again, stored

    first, again, stored = run(monkeypatch, scenario)
    assert asked == [None, MM]  # by the VIN, then by the code: and not again on the next open
    assert first["trade"] == 658200 and first["retail"] == 741500 and first["mm_code"] == MM
    assert again["reused"] and again["trade"] == 658200
    assert stored["tu_values_trade"] == 658200 and stored["tu_values_attempt"]["mm_used"] == MM


def test_a_code_stored_without_its_leading_zero_is_sent_as_transunion_knows_it(monkeypatch):
    from services.tu_valuation import mm_code_of
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm5", mm_code="5020560")
        await lookup(api, tokens, "mm5")(auto=True)

    run(monkeypatch, scenario)
    assert asked == [None, "05020560"]
    assert mm_code_of("29035470") == "29035470" and mm_code_of("FREETEXT") is None and mm_code_of("") is None


def test_the_code_is_never_sent_when_the_vin_finds_the_car(monkeypatch):
    asked = supplier(monkeypatch, PRICED)

    async def scenario(api, tokens, db):
        await car(db, "mm2", mm_code=MM)
        return (await lookup(api, tokens, "mm2")(auto=True)).json()

    reply = run(monkeypatch, scenario)
    assert asked == [None] and reply["trade"] == 250000 and reply["mm_code"] == "12345678"


def test_a_car_without_a_code_pays_once_as_before(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm3")
        return (await lookup(api, tokens, "mm3")(auto=True)).json()

    reply = run(monkeypatch, scenario)
    assert asked == [None] and reply["result_code"] == "MSG039" and reply["trade"] is None


def test_a_stored_no_car_answer_is_asked_again_by_the_code_and_a_changed_code_again(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm4")
        tu = lookup(api, tokens, "mm4")
        await tu(auto=True)                                  # stored "no car", before the car had a code
        await db.submissions.update_one({"id": "mm4"}, {"$set": {"mm_code": MM}})
        by_code = (await tu(auto=True)).json()               # straight to the code: the VIN is known to miss
        await db.submissions.update_one({"id": "mm4"}, {"$set": {"mm_code": "11112222"}})
        await tu(auto=True)                                  # another code: asked by it
        await tu(auto=True)                                  # and then reused
        return by_code

    by_code = run(monkeypatch, scenario)
    assert asked == [None, MM, "11112222"]
    assert by_code["trade"] == 658200


def test_a_quote_by_code_values_only_a_car_with_that_code(monkeypatch):
    from services import tu_valuation
    asked = supplier(monkeypatch, MSG039)
    body = {"vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020}

    async def scenario(api, tokens, db):
        miss = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=body)).json()
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),
                                json={**body, "mm_code": MM})).json()
        again = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),
                                json={**body, "mm_code": MM})).json()
        row = await db.tu_lookup_log.find_one({"id": quote["quote_id"]})
        return miss, quote, again, row

    miss, quote, again, row = run(monkeypatch, scenario)
    assert miss["trade"] is None and quote["trade"] == 658200 and again["reused"]
    assert asked == [None, MM]  # the known miss isn't paid for again: straight to the code, then reused
    doc = {"dealership_id": row["dealership_id"], "vin": VIN, "license_number": "CA123456", "mileage": 1000,
           "year_of_production": 2020, "mm_code": MM}
    assert row["mm_used"] == MM
    assert tu_valuation.quote_problem(row, doc, row["user_id"]) is None
    assert tu_valuation.quote_problem(row, {**doc, "mm_code": "11112222"}, row["user_id"]) == "the vehicle changed"
