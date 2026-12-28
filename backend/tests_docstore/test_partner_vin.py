"""#1459: the partner VIN service. An error never names our supplier or carries its text, one VIN is paid for once
however many ask at the same moment, a definite "no data" is remembered, and an outage is not taken for one."""
import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from core import business_events
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

VIN = "WVGZZZ5NZJW402485"
SPEC = {"status": "ok", "provider": "outvin", "vin": VIN, "model": "Touareg III", "available_requests": 14,
        "options": [{"code": "0YR", "description": "Panoramic sunroof", "source": "outvin"}],
        "raw": {"available_requests": 14, "data": {"vehicle": {"vin": VIN}}}}


def with_partner(monkeypatch, answers, scenario):
    """`answers`: what the supplier says, one per call (an exception is raised). Returns (scenario's result, calls)."""
    calls = []

    async def supplier(vin, *, hold):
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


def test_a_partners_call_is_always_a_real_one_and_counted_once_each(monkeypatch):
    """Review of #1574: a dealer's failed order is held for five minutes, and the hold answered partners too. Each such
    answer was recorded as a supplier call that never happened, and an outage was kept for them."""
    from services import outvin_client
    monkeypatch.setattr(outvin_client, "OUTVIN_USERNAME", "u")
    monkeypatch.setattr(outvin_client, "OUTVIN_PASSWORD", "p")
    outvin_client._held.clear()
    asked = []

    async def raw(vin):
        asked.append(vin)
        if len(asked) == 4:
            return {"data": {"vehicle": {"vin": vin}}}
        return {"__outvin_status__": "not_found", "__outvin_transient__": True, "__upstream_status__": 503}
    monkeypatch.setattr(outvin_client, "_fetch_raw", raw)
    real = outvin_client.fetch_outvin_spec

    async def scenario(look, db):
        from routes import partner_api
        monkeypatch.setattr(partner_api, "fetch_outvin_spec", real)
        dealer = [await real(VIN), await real(VIN)]  # the second is the held answer
        partner = [(await look()).status_code for _ in range(3)]
        rows = await db.partner_api_calls.find({}, {"_id": 0}).to_list(None)
        return dealer, partner, rows

    (dealer, partner, rows), _ = with_partner(monkeypatch, [SPEC], scenario)
    assert dealer[0] == dealer[1] and dealer[0]["transient"] is True
    assert partner == [502, 502, 200] and asked == [VIN] * 4  # one for the dealer's two orders, one per partner call
    assert sum(r["outvin_hit"] for r in rows) == 3 and sorted(r["cost_billed_zar"] for r in rows) == [0, 0, 10]
    outvin_client._held.clear()


def test_a_request_waiting_on_one_that_stopped_takes_over_when_its_claim_runs_out(monkeypatch):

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


def _held_supplier(monkeypatch):
    """A supplier whose first answer waits for `answer`. Returns (its calls, `answer`, set once a second request waits)."""
    from routes import partner_api
    calls, answer, waiting, asked = [], asyncio.Event(), asyncio.Event(), []
    real = partner_api._stored_or_claimed

    async def supplier(vin, *, hold):
        calls.append(vin)
        if len(calls) == 1:
            await answer.wait()
        return SPEC

    async def seen(vin, holder):
        asked.append(holder)
        if len(asked) == 2:
            waiting.set()
        return await real(vin, holder)
    monkeypatch.setattr(partner_api, "fetch_outvin_spec", supplier)
    monkeypatch.setattr(partner_api, "_stored_or_claimed", seen)
    return calls, answer, waiting


async def _until(ready):
    for _ in range(100):
        if found := await ready():
            return found
        await asyncio.sleep(0.05)
    raise AssertionError("it never happened")


async def _cancelled(task):
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        return True
    return False


async def _handler_alone(db):
    from routes import partner_api
    from starlette.requests import Request
    request = Request({"type": "http", "method": "GET", "path": "/", "headers": [], "client": ("127.0.0.1", 1)})
    return await partner_api.partner_vin_lookup(VIN, request, await db.partner_api_clients.find_one({}, {"_id": 0}))


@pytest.mark.parametrize("through_the_app", [False, True])  # its middleware cancels again at every await
def test_a_cancelled_waiter_is_never_charged_and_the_owner_is_charged_once(monkeypatch, through_the_app):
    """PR 1462 review: a request cancelled while it waited for another one's answer was recorded as a paid success."""
    async def scenario(look, db):
        calls, answer, waiting = _held_supplier(monkeypatch)
        owner = asyncio.create_task(look())
        await _until(lambda: db.partner_api_rate.count_documents({"id": "vin:" + VIN}))
        waiter = asyncio.create_task(look() if through_the_app else _handler_alone(db))
        await waiting.wait()
        await asyncio.sleep(0.2)  # inside its wait
        dropped = await _cancelled(waiter)
        await _until(lambda: db.partner_api_calls.count_documents({}))
        still_held = await db.partner_api_rate.count_documents({"id": "vin:" + VIN})
        answer.set()
        first = await owner
        rows = await db.partner_api_calls.find({}, {"_id": 0}).sort("completed_at", 1).to_list(None)
        return dropped, still_held, first, rows, await db.partner_api_rate.count_documents({"id": "vin:" + VIN}), calls

    (dropped, still_held, first, rows, claims, calls), _ = with_partner(monkeypatch, [SPEC], scenario)
    assert dropped and first.status_code == 200 and calls == [VIN]
    assert still_held == 1 and claims == 0  # the waiter leaves the owner's claim alone; the owner releases it
    assert [(r["status_code"], r["cost_billed_zar"], r["outvin_hit"]) for r in rows] == [(499, 0, False), (200, 10, True)]


def test_a_cancelled_owner_is_not_charged_and_hands_its_claim_on(monkeypatch):
    async def scenario(look, db):
        calls, _answer, _waiting = _held_supplier(monkeypatch)
        owner = asyncio.create_task(look())
        await _until(lambda: db.partner_api_rate.count_documents({"id": "vin:" + VIN}))
        await _until(lambda: asyncio.sleep(0, bool(calls)))
        dropped = await _cancelled(owner)
        await _until(lambda: db.partner_api_calls.count_documents({}))
        claims = await db.partner_api_rate.count_documents({"id": "vin:" + VIN})
        after = await look()
        rows = await db.partner_api_calls.find({}, {"_id": 0}).sort("completed_at", 1).to_list(None)
        return dropped, claims, after, rows, calls

    (dropped, claims, after, rows, calls), _ = with_partner(monkeypatch, [SPEC], scenario)
    assert dropped and claims == 0 and after.status_code == 200 and len(calls) == 2
    assert [(r["status_code"], r["cost_billed_zar"]) for r in rows] == [(499, 0), (200, 10)]


def test_a_limit_of_zero_is_unlimited_and_no_limit_saved_is_thirty_a_minute(monkeypatch):
    """#1499: 0 is what the cockpit saves for "Unlimited"; it was read as 30."""
    async def scenario(look, db):
        await db.outvin_vin_cache.insert_one({"vin": VIN, "payload": {"model": "Touareg III"}})
        await db.partner_api_clients.update_one({"name": "Valuer Co"}, {"$set": {"rate_limit_per_min": 0}})
        unlimited = [(await look()).status_code for _ in range(32)]
        await db.partner_api_rate.delete_many({})
        await db.partner_api_clients.update_one({"name": "Valuer Co"}, {"$unset": {"rate_limit_per_min": ""}})
        default = [(await look()).status_code for _ in range(31)]
        return unlimited, default

    (unlimited, default), calls = with_partner(monkeypatch, [SPEC], scenario)
    assert unlimited == [200] * 32 and default == [200] * 30 + [429] and calls == []


def test_the_partner_and_the_admin_see_the_same_south_african_month(monkeypatch):
    """#1499: a call at 00:30 on the 1st in South Africa is in that month for both, although it is still the last day
    of the month before in UTC, and the admin's answer is labelled with the month it is for."""
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 11, 30, 22, 45, tzinfo=timezone.utc).astimezone(tz)

    async def scenario(api, tokens, db):
        from routes import partner_api
        admin = auth(tokens["admin"])
        made = (await api.post("/api/admin/partner-clients", headers=admin, json={"name": "Kay"})).json()
        monkeypatch.setattr(partner_api, "datetime", Clock)
        await db.partner_api_calls.insert_many([
            {"id": at, "client_id": made["client_id"], "status_code": 200, "cost_billed_zar": cost, "started_at": at}
            for at, cost in (("2026-11-30T21:30:00+00:00", 7), ("2026-11-30T22:30:00+00:00", 10))])
        theirs = (await api.get("/api/partner/v1/usage/current-month", headers=auth(made["api_key"]))).json()
        url = f"/api/admin/partner-clients/{made['client_id']}/usage"
        ours = [(await api.get(url + query, headers=admin)).json() for query in ("", "?month=2026-12", "?month=2026-11")]
        bad = [(await api.get(f"{url}?month={month}", headers=admin)).status_code for month in ("2026-13", "0000-01", "2026", "x-y")]
        return theirs, ours, bad

    theirs, ours, bad = run(monkeypatch, scenario)
    assert (theirs["month"], theirs["amount_zar"], theirs["successful_lookups"]) == ("2026-12", 10, 1)
    assert [(o["month"], o["stats"]["amount_zar"]) for o in ours] == [("2026-12", 10), ("2026-12", 10), ("2026-11", 7)]
    assert bad == [400] * 4


def test_a_revoked_partner_comes_back_only_with_a_new_key(monkeypatch):
    """#1499: a rotation for a revoked partner gave out a key that answered 401, and switching it on again made the
    revoked key work until somebody replaced it."""
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await db.outvin_vin_cache.insert_one({"vin": VIN, "payload": {"model": "Touareg III"}})
        made = (await api.post("/api/admin/partner-clients", headers=admin, json={"name": "Kay"})).json()
        url = f"/api/admin/partner-clients/{made['client_id']}"

        async def look(key):
            return (await api.get(f"/api/partner/v1/vin-lookup/{VIN}", headers=auth(key))).status_code

        async def stored():
            return await db.partner_api_clients.find_one({"id": made["client_id"]}, {"_id": 0, "active": 1, "api_key_hash": 1})
        await api.post(url + "/revoke", headers=admin)
        before, old = await stored(), []
        refused = [await api.post(url + "/rotate-key", headers=admin), await api.patch(url, headers=admin, json={"active": True})]
        old.append(await look(made["api_key"]))

        # The event can't be recorded: nothing of the change stays, and no key is given out.
        real = business_events.emit

        async def broken(name, *a, **k):
            if name == "partner.client_changed":
                raise RuntimeError("no trail")
            return await real(name, *a, **k)
        monkeypatch.setattr(business_events, "emit", broken)
        try:
            failed = (await api.post(url + "/rotate-key", headers=admin, json={"restore": True})).text
        except RuntimeError as e:
            failed = str(e)
        monkeypatch.setattr(business_events, "emit", real)
        kept = await stored() == before
        old.append(await look(made["api_key"]))

        back = await api.post(url + "/rotate-key", headers=admin, json={"restore": True})
        old.append(await look(made["api_key"]))
        twice = await api.post(url + "/rotate-key", headers=admin, json={"restore": True})
        shown = (await api.get("/api/admin/partner-clients", headers=admin)).text
        new = back.json()["api_key"]
        return refused, failed, kept, old, await look(new), twice, new in shown

    refused, failed, kept, old, new, twice, shown = run(monkeypatch, scenario)
    assert [r.status_code for r in refused] == [409, 409] and not any("api_key" in r.text for r in refused)
    assert "fbp_" not in failed and kept
    assert old == [401, 401, 401] and new == 200
    assert twice.status_code == 409 and "api_key" not in twice.text and not shown
