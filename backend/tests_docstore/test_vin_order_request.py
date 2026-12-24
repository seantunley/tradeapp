"""Review #229 / #244: a VIN report order is made once per request_id. A repeat of the same press returns that order
without a second vendor call; the app can look an order up by its request_id. A new press for the same report within a
day is answered with the order already there and belongs to it for good (#1510, #1513 review)."""
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

ORDER = {"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"}


def test_one_order_and_one_vendor_call_per_request(monkeypatch):
    import routes.vin_reports as vr
    calls = []
    real = vr.decode_porsche_vin

    def counted(vin):
        calls.append(vin)
        return real(vin)
    monkeypatch.setattr(vr, "decode_porsche_vin", counted)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        summary = {**a, "Accept": "application/json; view=summary"}
        first = await api.post("/api/vin-reports/order", headers=summary, json={**ORDER, "request_id": "press-0001"})
        again = await api.post("/api/vin-reports/order", headers=summary, json={**ORDER, "request_id": "press-0001"})
        assert "result_data" not in first.json()["order"] and first.json()["order"] == again.json()["order"]
        assert (await db.vin_report_orders.find_one({"request_id": "press-0001"}))["result_data"]
        other_report = await api.post("/api/vin-reports/order", headers=a,
                                      json={**ORDER, "vin": "WP0ZZZ99ZTS392125", "request_id": "press-0001"})
        second = await api.post("/api/vin-reports/order", headers=a, json={**ORDER, "request_id": "press-0002"})
        found = (await api.get("/api/vin-reports/request/press-0001", headers=a)).json()
        recovered = await api.get("/api/vin-reports/request/press-0001", headers=summary)
        assert recovered.json()["order"] == first.json()["order"]
        assert "result_data" not in recovered.json()["order"]
        denied = await api.get("/api/vin-reports/request/press-0001", headers={
            **auth(tokens["b"]), "Accept": "application/json; view=summary"})
        assert denied.status_code == 404
        missing = (await api.get("/api/vin-reports/request/press-9999", headers=a)).status_code
        not_theirs = (await api.get("/api/vin-reports/request/press-0001", headers=auth(tokens["b"]))).status_code
        count = await db.vin_report_orders.count_documents({})
        return first, again, other_report.status_code, second, found, missing, not_theirs, count

    first, again, other_report, second, found, missing, not_theirs, count = run(monkeypatch, scenario)
    assert first.status_code == 200 and again.status_code == 200
    assert again.json()["replayed"] is True and again.json()["order"]["id"] == first.json()["order"]["id"]
    assert other_report == 409                       # a key is bound to the report it was made for
    # Another press the same day: the order already there, and the supplier isn't called again.
    assert second.status_code == 200 and second.json()["replayed"] is True
    assert second.json()["order"]["id"] == first.json()["order"]["id"]
    assert len(calls) == 1 and count == 1
    assert found["order"]["id"] == first.json()["order"]["id"] and found["order"]["status"] == "completed"
    assert missing == 404 and not_theirs == 404      # none yet, and never another user's


def test_a_repeat_whose_answer_was_lost_never_orders_again(monkeypatch):
    """The second press came just inside the day and its answer was lost. The app asks again by that press's own key
    once the day is over: it must find the first order, not buy another."""
    import routes.vin_reports as vr
    calls, answer = [], {}

    async def supplier(vin):
        calls.append(vin)
        return answer["now"]
    monkeypatch.setattr(vr, "outvin_configured", lambda: True)
    monkeypatch.setattr(vr, "fetch_outvin_spec", supplier)
    body = {"make": "BMW", "vin": "WBA12345678901234", "report_type": "outvin"}

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])

        async def press(key, headers=a, **changed):
            r = await api.post("/api/vin-reports/order", headers=headers, json={**body, "request_id": key, **changed})
            return r.status_code, (r.json().get("order") or {}).get("id")

        async def aged(**by):
            at = (datetime.now(timezone.utc) - timedelta(**by)).isoformat()
            await db.vin_report_orders.update_many({}, {"$set": {"ordered_at": at}})

        async def look(key, headers=a):
            r = await api.get(f"/api/vin-reports/request/{key}", headers=headers)
            return r.status_code, (r.json().get("order") or {}).get("id")

        out = {}
        answer["now"] = {"status": "ok", "options": [{"code": "205", "description": "Automatic"}]}
        status, first = await press("press-0001")
        assert status == 200 and first
        await aged(hours=23, minutes=59)
        out["repeat"] = await press("press-0002") == (200, first)
        await aged(hours=24, minutes=1)
        out["looked up"] = await look("press-0002") == await look("press-0001") == (200, first)
        out["same key after the day"] = await press("press-0002") == (200, first)
        out["same key, another report"] = (await press("press-0002", report_type="vin_history"))[0]
        out["same key, another VIN"] = (await press("press-0002", vin="WBA12345678901235"))[0]
        out["another user's look"] = (await look("press-0002", b))[0]
        out["paid once"] = len(calls)
        status, other = await press("press-0002", headers=b)  # another user's key of the same name is their own press
        out["another user's press"] = status == 200 and other != first and len(calls) == 2
        status, fresh = await press("press-0003")             # a new press after the day is a new order
        out["new press after the day"] = status == 200 and fresh not in (first, other) and len(calls) == 3
        kept = await db.vin_report_orders.find_one({"id": first}, {"_id": 0, "request_id": 1, "repeat_request_ids": 1})
        assert kept == {"request_id": "press-0001", "repeat_request_ids": ["press-0002"]}

        # The same for "no records": the repeat's key is kept although its answer is a 404.
        await db.vin_report_orders.delete_many({})
        calls.clear()
        answer["now"] = {"status": "not_found", "error": "nothing"}
        out["no records"] = [(await press(k))[0] for k in ("press-0004", "press-0005")]
        await aged(hours=24, minutes=1)
        out["no records, looked up"] = (await look("press-0005"))[1] == (await look("press-0004"))[1] is not None
        await press("press-0005")
        out["no records, paid once"] = len(calls)
        return out

    assert run(monkeypatch, scenario) == {
        "repeat": True, "looked up": True, "same key after the day": True, "same key, another report": 409,
        "same key, another VIN": 409, "another user's look": 404, "paid once": 1, "another user's press": True,
        "new press after the day": True, "no records": [404, 404], "no records, looked up": True,
        "no records, paid once": 1}
