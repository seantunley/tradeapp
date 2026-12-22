"""#1459: the partner VIN service. An error never names our supplier or carries its text, one VIN is paid for once
however many ask at the same moment, a definite "no data" is remembered, and an outage is not taken for one."""
import asyncio
import json

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

VIN = "WVGZZZ5NZJW402485"
SPEC = {"status": "ok", "provider": "outvin", "vin": VIN, "model": "Touareg III", "available_requests": 14,
        "options": [{"code": "0YR", "description": "Panoramic sunroof", "source": "outvin"}],
        "raw": {"available_requests": 14, "data": {"vehicle": {"vin": VIN}}}}


def with_partner(monkeypatch, answers, scenario):
    """`answers`: what the supplier says, one per call (an exception is raised). Returns (scenario's result, calls)."""
    calls = []

    async def supplier(vin):
        calls.append(vin)
        await asyncio.sleep(0.3)  # long enough for every simultaneous request to arrive
        answer = answers[min(len(calls), len(answers)) - 1]
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def go(api, tokens, db):
        from routes import partner_api
        monkeypatch.setattr(partner_api, "fetch_outvin_spec", supplier)
        made = (await api.post("/api/admin/partner-clients", headers=auth(tokens["admin"]),
                               json={"name": "Valuer Co", "cost_zar_per_lookup": 10})).json()

        def look(vin=VIN):
            return api.get(f"/api/partner/v1/vin-lookup/{vin}", headers=auth(made["api_key"]))
        return await scenario(look, db)
    return run(monkeypatch, go), calls


def test_simultaneous_requests_for_one_vin_pay_once_and_hide_the_supplier(monkeypatch):
    async def scenario(look, db):
        answers = await asyncio.gather(*(look() for _ in range(4)))
        later = await look()
        rows = await db.partner_api_calls.find({}, {"_id": 0}).to_list(None)
        claims = await db.partner_api_rate.count_documents({"id": "vin:" + VIN})
        return answers, later, rows, claims

    (answers, later, rows, claims), calls = with_partner(monkeypatch, [SPEC], scenario)
    assert calls == [VIN] and [a.status_code for a in answers] == [200] * 4 and claims == 0
    assert sorted(a.json()["cached"] for a in answers) == [False, True, True, True] and later.json()["cached"] is True
    for answer in (*answers, later):
        assert "outvin" not in answer.text.lower() and "available_requests" not in answer.text
        assert answer.json()["data"] == {"status": "ok", "vin": VIN, "model": "Touareg III",
                                         "options": [{"code": "0YR", "description": "Panoramic sunroof"}]}
    assert sum(r["outvin_hit"] for r in rows) == 1 and [r["cost_billed_zar"] for r in rows] == [10] * 5


def test_no_data_is_remembered_and_asked_again_after_a_while(monkeypatch):
    async def scenario(look, db):
        first, again = await look(), await look()
        await db.outvin_vin_cache.update_one({"vin": VIN}, {"$set": {"no_data_at": "2026-01-01T00:00:00+00:00"}})
        later = await look()
        row = await db.outvin_vin_cache.find_one({"vin": VIN}, {"_id": 0})
        billed = [r["cost_billed_zar"] for r in await db.partner_api_calls.find({}, {"_id": 0}).sort("started_at", 1).to_list(None)]
        return first, again, later, row, billed, await db.outvin_vin_cache.count_documents({})

    out, calls = with_partner(monkeypatch, [{"status": "not_found", "error": "none on file"}, SPEC], scenario)
    first, again, later, row, billed, kept = out
    assert [first.status_code, again.status_code, later.status_code] == [404, 404, 200] and len(calls) == 2
    assert first.json() == again.json() == {"detail": "No factory data available for this VIN."}
    assert billed == [0, 0, 10] and "no_data_at" not in row and row["payload"]["model"] == "Touareg III" and kept == 1


def test_an_outage_is_a_plain_502_and_is_not_remembered(monkeypatch):
    secret = "outvin: 401 for user tradeapp at https://supplier.example"

    async def scenario(look, db):
        answers = [await look() for _ in range(4)]
        errors = [r["error"] for r in await db.partner_api_calls.find({}, {"_id": 0}).to_list(None)]
        return answers, errors, await db.outvin_vin_cache.count_documents({})

    out, calls = with_partner(monkeypatch, [RuntimeError(secret), {"status": "error", "error": secret},
                                            {"status": "not_found", "transient": True, "error": secret}, SPEC], scenario)
    answers, errors, kept = out
    assert [a.status_code for a in answers] == [502, 502, 502, 200] and len(calls) == 4 and kept == 1
    said = {json.dumps(a.json()) for a in answers[:3]}
    assert said == {json.dumps({"detail": "The VIN data service couldn't answer just now. Nothing was billed. "
                                          "Try again in a few minutes."})}
    assert "outvin" not in str(errors).lower() and "https" not in str(errors)


def test_a_request_waiting_on_one_that_stopped_takes_over_when_its_claim_runs_out(monkeypatch):
    from datetime import datetime, timedelta, timezone

    async def scenario(look, db):
        from routes import partner_api
        monkeypatch.setattr(partner_api, "WAIT_S", 2)
        now = datetime.now(timezone.utc)
        await db.partner_api_rate.insert_one({"id": "vin:" + VIN, "holder": "gone", "at": now})
        waiting = await look()  # still within the other request's time
        await db.partner_api_rate.update_one({"id": "vin:" + VIN},
                                             {"$set": {"at": now - timedelta(seconds=partner_api.CLAIM_S + 1)}})
        return waiting, await look()

    (waiting, after), calls = with_partner(monkeypatch, [SPEC], scenario)
    assert waiting.status_code == 503 and "still being looked up" in waiting.json()["detail"]
    assert after.status_code == 200 and calls == [VIN]
