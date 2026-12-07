"""#456: a typed VIN is 17 characters, letters and digits, never I, O or Q; spaces are dropped and lower case read as
upper. A wrong one is refused on a new submission and on a VIN report order; a VIN not yet known (TBC) still submits."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_lifecycle import CAR

BAD = ["WVWZZZ1KZAW00000", "WVWZZZ1KZAW0000011", "WVWZZZ1KZAW00000I", "WVWZZZ1KZAWO00001", "WVWZZZ1KZAW00000Q",
       "WVW-ZZ1KZAW000001"]


def test_a_wrong_vin_does_not_move_forward(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {  # a submission carries its dealer's details (as test_lifecycle)
            "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        submit = lambda vin: api.post("/api/submissions", headers=a, json={**CAR, "vin": vin})  # noqa: E731
        r = {"bad": [(await submit(v)).status_code for v in BAD]}
        good = await submit(" wvwzzz6rzey 000123 ")  # not sub-b's VIN
        assert good.status_code == 200, good.text
        r["good"] = (good.status_code, (await db.submissions.find_one({"id": good.json()["id"]}))["vin"])
        r["tbc"] = (await submit("TBC")).status_code
        order = lambda vin: api.post("/api/vin-reports/order", headers=a, json={  # noqa: E731
            "make": "VW", "vin": vin, "report_type": "vin_history", "request_id": f"r-{vin[:5]}-{len(vin)}"})
        r["orders"] = [((await order(v)).status_code, (await order(v)).json().get("detail")) for v in BAD[:2]]
        return r

    r = run(monkeypatch, scenario)
    assert r["bad"] == [422] * len(BAD)
    assert r["good"] == (200, "WVWZZZ6RZEY000123")
    assert r["tbc"] == 200
    assert {o for o in r["orders"]} == {(400, "A VIN is 17 characters: letters and numbers only, with no I, O or Q.")}


def test_the_rule_itself():
    from core.vin import VIN_RE, typed_vin
    assert VIN_RE.match(typed_vin(" ahtkb3cd70 2614573 "))
    assert not any(VIN_RE.match(typed_vin(v)) for v in BAD)
