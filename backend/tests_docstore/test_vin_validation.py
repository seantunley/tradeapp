"""#456: a typed VIN is 17 characters, letters and digits, never I, O or Q; spaces are dropped and lower case read as
upper (ASCII only). Format check only: no check-digit test, and it can't prove a VIN belongs to the car. A wrong one is
refused on a new submission, a re-submission and a VIN report order; a VIN not yet known (blank or "TBC" in any case
or spacing) is stored as "TBC". A car whose stored VIN is malformed is never sent to a paid supplier."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_lifecycle import CAR

RECENT = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()

RULE = "A VIN is 17 characters: letters and numbers only, with no I, O or Q."
BAD = ["WVWZZZ1KZAW00000", "WVWZZZ1KZAW0000011", "WVWZZZ1KZAW00000I", "WVWZZZ1KZAWO00001", "WVWZZZ1KZAW00000Q",
       "WVW-ZZ1KZAW000001", "WVWZZZ1KZAW00000ß", "ＷＶＷZZZ1KZAW00001"]  # sharp s, full-width letters


def test_a_wrong_vin_does_not_move_forward(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {  # a submission carries its dealer's details (as test_lifecycle)
            "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        submit = lambda vin: api.post("/api/submissions", headers=a, json={**CAR, "vin": vin})  # noqa: E731
        stored = lambda resp: db.submissions.find_one({"id": resp.json()["id"]})  # noqa: E731
        r = {"bad": [(await submit(v)).status_code for v in BAD]}
        good = await submit(" wvwzzz6rzey 000123 ")  # not sub-b's VIN
        assert good.status_code == 200, good.text
        r["good"] = (await stored(good))["vin"]
        r["unknown"] = [(await stored(await submit(v)))["vin"] for v in ("TBC", "tbc", " t b c ", "   ")]

        # Re-submitting a priced car with a wrong VIN is refused, and the original stays as it was.
        await db.submissions.insert_one({"id": "old-car", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                         "vin": "WVWZZZ6RZEY000124", "created_at": RECENT})
        r["resubmit"] = (await api.post("/api/submissions/old-car/resubmit", headers=a,
                                        json={**CAR, "vin": BAD[0]})).status_code
        r["original"] = (await db.submissions.find_one({"id": "old-car"})).get("retracted")

        orders = [await api.post("/api/vin-reports/order", headers=a, json={
            "make": "VW", "vin": v, "report_type": "vin_history", "request_id": f"bad-vin-{i}"}) for i, v in enumerate(BAD)]
        r["orders"] = {(o.status_code, o.json().get("detail")) for o in orders}
        r["order rows"] = await db.vin_report_orders.count_documents({})

        # A car stored with a malformed VIN (from before #456): no paid report goes out for it.
        from routes import cartrust
        called = []
        monkeypatch.setattr(cartrust, "get_kredo_client", lambda: called.append("supplier") or 1 / 0)
        await db.submissions.insert_one({"id": "bad-vin", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                         "vin": "ABC-123", "make_name": "VW", "created_at": RECENT})
        r["paid"] = ((await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": "bad-vin"})).status_code,
                     (await api.post("/api/submissions/bad-vin/reports", headers=a, json={"type": "kredo_vin_history"})).status_code,
                     await db.report_orders.count_documents({"submission_id": "bad-vin"}), called)
        return r

    r = run(monkeypatch, scenario)
    assert r["bad"] == [422] * len(BAD)
    assert r["good"] == "WVWZZZ6RZEY000123"
    assert r["unknown"] == ["TBC"] * 4
    assert r["resubmit"] == 422 and not r["original"]
    assert r["orders"] == {(400, RULE)} and r["order rows"] == 0
    assert r["paid"] == (400, 400, 0, [])


def test_the_rule_itself():
    from core.vin import VIN_RE, typed_vin, vin_unknown
    assert VIN_RE.match(typed_vin(" ahtkb3cd70 2614573 "))
    assert not any(VIN_RE.match(typed_vin(v)) for v in BAD)
    assert typed_vin("wvwzzz1kzaw00000ß") == "wvwzzz1kzaw00000ß"  # non-ASCII is never upper-cased into a pass
    assert vin_unknown(" t b c ") and vin_unknown("") and not vin_unknown("WVWZZZ1KZAW000001")
