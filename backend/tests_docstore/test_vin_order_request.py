"""Review #229 / #244: a VIN report order is made once per request_id. A repeat of the same press returns that order
without a second vendor call; a new press makes a new order; the app can look an order up by its request_id."""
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
    assert second.status_code == 200 and second.json()["order"]["id"] != first.json()["order"]["id"]
    assert len(calls) == 2 and count == 2           # one vendor call and one order per press
    assert found["order"]["id"] == first.json()["order"]["id"] and found["order"]["status"] == "completed"
    assert missing == 404 and not_theirs == 404      # none yet, and never another user's
