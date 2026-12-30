"""Scenarios ported from the retired backend/tests suite (ARCH-4), run in-process through the real app:
the submission lifecycle and its TransUnion valuation (#331), cover-offer gating, and the public valuation
state machine with its rate limits."""
import os

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
CAR = {"make": "VW", "fuel_type": "Petrol", "year_of_production": 2020, "transmission": "Manual", "model": "Polo",
       "derivative": "1.0 TSI", "year_registered": 2020, "manual_entry": True, "colour": "White", "photos": {},
       "mileage": 50000, "unseen": True}


def test_a_submission_is_valued_at_its_transunion_trade_value(monkeypatch):
    """#331 (review of #340): TradeAPP doesn't price. A car submitted with the dealer's own fresh TransUnion lookup of
    exactly this car (dealership, VIN, mileage, year, current guide and condition, a real trade value) is valued at
    that trade value at once. A named quote that doesn't fit is refused (409), never silently saved without a value.
    With no quote it goes straight to cover without a valuation. Never pending; legacy pending cars stay open."""
    monkeypatch.setenv("REWARDS_ENABLED", "1")  # the valued car's rewards point is checked below (#440)
    from datetime import datetime, timedelta, timezone

    from core import notify_outbox
    from core.deals import open_for_cover
    vin = "WVWZZZ6RZEY000001"
    car = {**CAR, "vin": vin, "license_number": "CA 123456"}  # the plate the dealer typed: the quote must match it

    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        now = datetime.now(timezone.utc)

        def quote(qid, **over):
            return {"id": qid, "user_id": "ua", "dealership_id": "DA", "vin": vin, "plate": "CA123456", "mileage": 50000,
                    "manufacture_year": 2020, "condition": "G", "guide_year": None, "guide_month": None,
                    "trade": 100000.0, "retail": 120000.0, "timestamp": now, "source": "tu-values-guide", **over}
        bad = {"q-b": {"user_id": "ub"}, "q-dealer": {"dealership_id": "DB"}, "q-old": {"timestamp": now - timedelta(hours=25)},
               "q-future": {"timestamp": now + timedelta(hours=1)}, "q-km": {"mileage": 60000},
               "q-car": {"vin": "WVWZZZ6RZEY000002"}, "q-year": {"manufacture_year": 2018}, "q-guide": {"guide_year": 2024},
               "q-cond": {"condition": "F"}, "q-none": {"trade": None}, "q-zero": {"trade": 0},
               "q-plate": {"plate": "ZZ999GP"}}
        await db.tu_lookup_log.insert_many([quote("q-ok")] + [quote(k, **v) for k, v in bad.items()])
        r = {}
        first = await api.post("/api/submissions", headers={**a, "Idempotency-Key": "k1"}, json={**car, "tu_quote_id": "q-ok"})
        again = await api.post("/api/submissions", headers={**a, "Idempotency-Key": "k1"}, json={**car, "tu_quote_id": "q-ok"})
        sid = first.json()["id"]
        r.update(first=first.status_code, again=again.json(), sid=sid, count=await db.submissions.count_documents({"dealer_id": "ua"}),
                 stored=await db.submissions.find_one({"id": sid}, {"_id": 0}))
        refused = {}
        for q in [*bad, "q-missing"]:
            resp = await api.post("/api/submissions", headers=a, json={**car, "tu_quote_id": q})
            refused[q] = (resp.status_code, resp.json().get("detail", ""))
        r["refused"] = refused
        r["refused stored"] = await db.submissions.count_documents({"dealer_id": "ua"})
        none = (await api.post("/api/submissions", headers=a, json=car)).json()["submission"]
        r["no quote"] = (none["status"], none["price"], none["price_history"][0]["action"])
        await db.submissions.insert_one({"id": "legacy", "dealership_id": "DA", "dealer_id": "ua", "status": "pending",
                                         "created_at": now.isoformat()})
        r["legacy"] = await db.submissions.find_one({"id": "legacy"}, {"_id": 0})
        r["admin prices"] = (await api.post(f"/api/admin/submissions/{sid}/price", headers=admin, json={"price": 1})).status_code
        r["declines"] = (await api.post("/api/admin/submissions/legacy/decline", headers=admin)).status_code
        # A car marked long ago, when TradeApp still priced cars: read as it is.
        await db.submissions.insert_one({"id": "old", "dealership_id": "DA", "dealer_id": "ua", "status": "declined", "price": None,
                                         "declined_at": now.isoformat(), "created_at": now.isoformat()})
        r["old view"] = (await api.get("/api/submissions/old", headers=a)).json()["submission"]
        r["old needs"] = (await api.get("/api/admin/submissions/counts", headers=admin)).json()["attention_reasons"]["check"]
        await db.submissions.delete_one({"id": "old"})
        r["owner view"] = (await api.get(f"/api/submissions/{sid}", headers=a)).json()
        r["other dealer"] = (await api.get(f"/api/submissions/{sid}", headers=auth(tokens["b"]))).status_code
        r["queued"] = await db.notify_outbox.count_documents({"channel": "reward_award"})
        await notify_outbox.drain()
        await db.notify_outbox.update_many({"channel": "reward_award"}, {"$set": {  # a redelivery
            "status": "pending", "lease_token": None, "lease_until": None, "next_at": "2000-01-01T00:00:00+00:00"}})
        await notify_outbox.drain()
        r["points"] = await db.reward_ledger.count_documents({"type": "earn", "user_id": "ua"})
        return r

    r = run(monkeypatch, scenario)
    assert r["first"] == 200 and r["again"]["duplicate"] is True and r["again"]["id"] == r["sid"]
    s = r["stored"]
    assert (s["status"], s["price"], s["price_source"], s["tu_quote_id"]) == ("priced", 100000.0, "transunion", "q-ok")
    assert (s["tu_values_trade"], s["tu_values_retail"]) == (100000.0, 120000.0) and s["priced_at"]
    assert [(h["action"], h["new_price"], h["admin_name"]) for h in s["price_history"]] == [("transunion", 100000.0, "TransUnion")]
    assert open_for_cover(s)  # straight to cover
    for q, (code, detail) in r["refused"].items():  # the dealer was shown a value: never saved without it
        assert code == 409 and "can't be used for this car" in detail, q
    assert r["refused stored"] == r["count"] == 1
    assert r["no quote"] == ("priced", None, "no_valuation")  # no quote named: to cover without a valuation
    assert r["legacy"]["status"] == "pending" and open_for_cover(r["legacy"])  # legacy pending: untouched, still open
    assert r["admin prices"] in (404, 405)  # TradeAPP no longer prices
    assert r["declines"] in (404, 405)  # nor declines to (#1614)
    assert r["old view"]["status"] == "declined" and not open_for_cover(r["old view"]) and r["old needs"] == 1
    sub = r["owner view"].get("submission", r["owner view"])
    assert sub["status"] == "priced" and sub["price"] == 100000.0 and sub["bucket"] == "priced"
    assert r["other dealer"] in (403, 404)
    assert r["queued"] == 1  # the point, queued with the valued car only
    assert r["points"] == 1  # and awarded once, even delivered twice


def test_a_transunion_lookup_is_paid_once_per_car_and_capped(monkeypatch):
    """#331 (review of #340): the same person's lookup of the same car is reused while fresh (TransUnion is paid),
    a changed input is a new lookup, and fresh lookups are capped per person per hour."""
    from services import tu_supplier
    from services import tu_valuation
    calls = []

    class FakeKredo:
        async def tu_values(self, **kw):
            calls.append(kw)
            return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
                "TradePrice": "100000", "RetailPrice": "120000", "VehicleCode": "MM1", "ResultCode": "MSG000"}}}}

    monkeypatch.setattr(tu_supplier, "get_kredo_client", lambda: FakeKredo())
    monkeypatch.setattr(tu_valuation, "_lookups", __import__("collections").defaultdict(__import__("collections").deque))
    monkeypatch.setattr(tu_valuation, "LOOKUPS_PER_HOUR", 2)
    body = {"vin": "WVWZZZ6RZEY000001", "reg": "CA123456", "mileage": 50000, "manufacture_year": 2020}

    async def scenario(api, tokens, db):
        import asyncio
        a = auth(tokens["a"])
        # Two identical lookups at once (two tabs): one paid call, the second gets the first's quote.
        first, again = [r.json() for r in await asyncio.gather(
            api.post("/api/kredo/tu-values", headers=a, json=body), api.post("/api/kredo/tu-values", headers=a, json=body))]
        other = (await api.post("/api/kredo/tu-values", headers=a, json={**body, "mileage": 51000})).json()
        capped = await api.post("/api/kredo/tu-values", headers=a, json={**body, "mileage": 52000})
        return first, again, other, capped.status_code

    first, again, other, capped = run(monkeypatch, scenario)
    assert first["trade"] == 100000 and first["quote_id"] and first["dealership_id"] == "DA"
    assert {first["quote_id"]} == {again["quote_id"]}  # the same quote: one paid
    assert other["quote_id"] != first["quote_id"]  # another mileage: a new lookup
    assert len(calls) == 2 and capped == 429  # two paid lookups, then the hourly cap


def test_a_lookup_whose_quote_cant_be_recorded_shows_no_value(monkeypatch):
    """#331 (re-review of #340): a value is never returned without a recorded quote: the dealer would accept a value
    the submission can't carry. The lookup says so instead (503)."""
    from services import tu_supplier
    from services import tu_valuation

    class FakeKredo:
        async def tu_values(self, **kw):
            return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {"TradePrice": "100000", "RetailPrice": "120000"}}}}

    monkeypatch.setattr(tu_supplier, "get_kredo_client", lambda: FakeKredo())
    monkeypatch.setattr(tu_valuation, "_lookups", __import__("collections").defaultdict(__import__("collections").deque))

    async def scenario(api, tokens, db):
        coll_type = type(db.tu_lookup_log)
        original = coll_type.insert_one

        async def failing(self, document, **kw):
            if self.name == "tu_lookup_log":
                raise RuntimeError("database unavailable")
            return await original(self, document, **kw)
        monkeypatch.setattr(coll_type, "insert_one", failing)
        r = await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),
                           json={"vin": "WVWZZZ6RZEY000001", "reg": "CA123456", "mileage": 50000, "manufacture_year": 2020})
        return r.status_code, r.json()

    status, body = run(monkeypatch, scenario)
    assert status == 503 and "trade" not in body and "Couldn't record" in body.get("detail", "")


def test_overall_condition_and_recon_area(monkeypatch):
    """#211 Submit wizard: the dealer's Overall word and each recon line's area are stored and reach other dealers;
    an area is one short line, never markup. An unseen car has no Overall word."""
    from core import cover_view
    seen = {**CAR, "unseen": False, "service_history": "Partial Service History", "overall_condition": "Very good",
            "reconditioning_items": [{"category": "Bodywork", "area": " Rear <b>bumper ", "amount_zar": 3800}]}

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        sid = (await api.post("/api/submissions", headers=a, json=seen)).json()["id"]
        long = (await api.post("/api/submissions", headers=a, json={**seen, "reconditioning_items": [
            {"category": "Tyres", "area": "x" * 61, "amount_zar": 1}]})).status_code
        unseen = (await api.post("/api/submissions", headers=a, json={**CAR, "overall_condition": "Fair"})).json()["id"]
        return (await db.submissions.find_one({"id": sid}), long, await db.submissions.find_one({"id": unseen}))

    stored, long, unseen = run(monkeypatch, scenario)
    assert stored["overall_condition"] == "Very good"
    assert stored["reconditioning_items"][0]["area"] == "Rear ‹b›bumper"
    agent = cover_view.for_cover_agent(stored)
    assert agent["overall_condition"] == "Very good" and agent["reconditioning_items"][0]["area"] == "Rear ‹b›bumper"
    assert long == 422 and unseen["overall_condition"] is None
    # #1330: covering dealers learn the car is unseen, so their app shows only "Subject to View"
    assert agent["unseen"] is False and cover_view.for_cover_agent(unseen)["unseen"] is True


ACCESS_FORM = {"first_name": "Dave", "surname": "Naidoo", "dealership": "Northcliff Motors & Co", "email": "Dave@North.co.za",
               "mobile": "082 555 0142", "province": "Gauteng", "role": "Used car manager", "referral_code": "north-4471"}


def test_request_dealer_access(monkeypatch):
    """#211 step 8: a dealer access request is stored and emailed to support, escaped; fields are plain one-liners;
    the same email can't flood the team. #241: the email goes through notify_outbox, so a failed send is retried, then
    kept as a dead letter and support is told once (key and error only); after the retention period a request, its
    email and the audit trail's copies of both are deleted."""
    sent, ok = [], [True]

    async def fake_send(**kw):
        sent.append(kw)
        return ok[0]
    form = ACCESS_FORM

    async def scenario(api, tokens, db):
        from datetime import datetime, timedelta, timezone
        import docstore
        import governance
        from core import notify_outbox, util
        from routes import access_requests
        monkeypatch.setattr(util, "send_email", fake_send)
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # delivery is driven by drain() below
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # the audit trail, as at server start
        r = {"ok": (await api.post("/api/access-requests", json=form)).status_code}
        r["markup"] = (await api.post("/api/access-requests", json={**form, "first_name": "<b>x</b>"})).status_code
        r["role"] = (await api.post("/api/access-requests", json={**form, "role": "Owner"})).status_code
        await notify_outbox.drain()
        ok[0] = False  # the provider refuses the next one
        r["second"] = (await api.post("/api/access-requests", json=form)).status_code
        r["third"] = (await api.post("/api/access-requests", json=form)).status_code
        await notify_outbox.drain()
        stored = await db.access_requests.find({"email": "dave@north.co.za"}, {"_id": 0}).sort("created_at", 1).to_list(None)
        r["stored"] = stored
        r["outbox"] = [await db.notify_outbox.find_one({"id": s["email_outbox_id"]}) for s in stored]
        # The failing one keeps being retried, then stays in the outbox as a dead letter and support is told, once.
        dead_key = stored[1]["email_outbox_id"]
        await db.notify_outbox.update_one({"id": dead_key}, {"$set": {"attempts": notify_outbox.MAX_ATTEMPTS - 1,
                                                                      "next_at": "2000-01-01T00:00:00+00:00"}})
        before = len(sent)
        await notify_outbox.drain()
        await notify_outbox.drain()
        r["dead"] = (await db.notify_outbox.find_one({"id": dead_key}))["status"]
        r["told"] = [m for m in sent[before:] if m["subject"].startswith("TradeApp notice not delivered")]
        r["dead key"] = dead_key
        # Retention: past its purge date, a request, its email and their audit entries are deleted; others are kept.
        old = (datetime.now(timezone.utc) - timedelta(days=access_requests.RETENTION_DAYS + 1)).isoformat()
        await db.access_requests.update_one({"id": stored[0]["id"]}, {"$set": {"purge_at": old}})
        await db.audit_events.insert_many([
            {"id": "req-old", "event": "api.request", "path": "/api/access-requests", "ip": "10.9.9.9", "at": old},
            {"id": "req-new", "event": "api.request", "path": "/api/access-requests", "ip": "10.9.9.8",
             "at": datetime.now(timezone.utc).isoformat()}])
        audited = lambda ids: db.audit_events.count_documents({"entity_id": {"$in": ids}})  # noqa: E731
        first_ids, second_ids = [stored[0]["id"], stored[0]["email_outbox_id"]], [stored[1]["id"], dead_key]
        r["audited before"] = await audited(first_ids)
        r["purged"] = await access_requests.purge_expired()
        r["audited after"] = (await audited(first_ids), await audited(second_ids))
        r["request entries"] = sorted(e["id"] for e in await db.audit_events.find({"event": "api.request"}).to_list(None))
        r["kept"] = [s["id"] for s in await db.access_requests.find({}, {"id": 1}).to_list(None)]
        r["kept outbox"] = [o["id"] for o in await db.notify_outbox.find({}, {"id": 1}).to_list(None)]
        return r

    r = run(monkeypatch, scenario)
    assert r["ok"] == 201 and r["second"] == 201 and r["third"] == 429
    assert r["markup"] == 422 and r["role"] == 422
    first, second = r["stored"]
    assert first["referral_code"] == "NORTH-4471" and first["status"] == "new"
    assert first["purge_at"] > first["created_at"]
    assert sent[0]["subject"] == "Dealer access request: Northcliff Motors & Co" and "Northcliff Motors &amp; Co" in sent[0]["html"]
    assert r["outbox"][0]["status"] == "sent"
    assert r["outbox"][1]["status"] == "pending" and r["outbox"][1]["last_error"] == "sender said no"
    assert r["dead"] == "dead" and len(r["told"]) == 1
    told = r["told"][0]
    assert r["dead key"] in told["html"] and "sender said no" in told["html"] and "north.co.za" not in told["html"]
    assert r["audited before"] > 0 and r["purged"] == 1
    assert r["audited after"][0] == 0 and r["audited after"][1] > 0
    assert r["request entries"] == ["req-new"]
    assert r["kept"] == [second["id"]] and r["kept outbox"] == [second["email_outbox_id"]]


def test_access_request_limits_hold_in_parallel(monkeypatch):
    """#241: requests sent at the same moment can't pass the per-address, per-email or daily total limit; a refused
    request stores nothing and queues no email."""
    def post(api, i, ip, email):
        return api.post("/api/access-requests", headers={"X-Forwarded-For": ip},
                        json={**ACCESS_FORM, "email": email, "first_name": f"D{i}"})

    async def scenario(api, tokens, db):
        import asyncio
        from datetime import datetime, timezone
        import docstore
        from core import notify_outbox
        from routes import access_requests
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        await docstore.prepare(db, ["access_requests", "notify_outbox"])  # as server start does
        r = {"one address": [x.status_code for x in await asyncio.gather(
            *(post(api, i, "10.0.0.1", f"d{i}@a.co.za") for i in range(8)))]}
        r["one email"] = [x.status_code for x in await asyncio.gather(
            *(post(api, i, f"10.0.1.{i}", "same@b.co.za") for i in range(6)))]
        # Near the daily total: 3 places left, 6 different addresses and emails at once.
        r["before"] = await db.access_requests.count_documents({})
        now = datetime.now(timezone.utc).isoformat()
        seed = access_requests.ALL_PER_DAY - 3 - r["before"]
        await db.access_requests.insert_many([{"id": f"seed{i}", "ip": f"10.8.{i // 250}.{i % 250}",
                                               "email": f"s{i}@seed.co.za", "created_at": now} for i in range(seed)])
        r["total"] = [x.status_code for x in await asyncio.gather(
            *(post(api, i, f"10.0.2.{i}", f"t{i}@c.co.za") for i in range(6)))]
        r["stored"] = await db.access_requests.count_documents({})
        r["emails"] = await db.notify_outbox.count_documents({"id": {"$regex": "^access-request:"}})
        return r

    r = run(monkeypatch, scenario)
    assert sorted(r["one address"]) == [201] * 5 + [429] * 3
    assert sorted(r["one email"]) == [201] * 2 + [429] * 4
    assert sorted(r["total"]) == [201] * 3 + [429] * 3
    assert r["stored"] == 200 and r["emails"] == r["before"] + 3 == 5 + 2 + 3


def test_support_feedback(monkeypatch):
    """#211 step 8: feedback is emailed to support with who sent it, escaped; signed-in dealers only (#242: others get
    403); the daily quota is one database row per dealer per day, so simultaneous sends can't pass it, and old rows are
    deleted; a failed delivery is 502."""
    sent = []

    async def fake_send(**kw):
        sent.append(kw)
        return kw["to"] != "fail"

    async def scenario(api, tokens, db):
        import asyncio
        from datetime import datetime, timezone
        from core import util
        from routes import support
        monkeypatch.setattr(util, "send_email", fake_send)
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A"}}})

        def post(who, message="Hello there"):
            return api.post("/api/support/feedback", headers=auth(tokens[who]), json={"message": message})
        r = {"anon": (await api.post("/api/support/feedback", json={"message": "Hello there"})).status_code}
        r["ok"] = (await api.post("/api/support/feedback", headers=auth(tokens["a"]),
                                  json={"message": "Add <dark> mode\nplease", "page": "Valuation details",
                                        "vehicle_reference": "TA-0315"})).status_code
        r["empty"] = (await post("a", " ")).status_code
        r["admin"] = (await post("admin")).status_code
        await db.support_feedback_quota.insert_one({"id": "ub:2000-01-01", "user_id": "ub", "day": "2000-01-01", "count": 3})
        today = datetime.now(timezone.utc).date().isoformat()
        await db.support_feedback_quota.update_one({"id": f"ua:{today}"}, {"$set": {"count": support.PER_DAY - 2}})
        r["burst"] = sorted(p.status_code for p in await asyncio.gather(*(post("a") for _ in range(5))))
        r["count"] = (await db.support_feedback_quota.find_one({"id": f"ua:{today}"}))["count"]
        r["old row"] = await db.support_feedback_quota.count_documents({"day": "2000-01-01"})
        monkeypatch.setattr(support, "SUPPORT_EMAIL", "fail")
        r["undelivered"] = (await post("b")).status_code
        return r

    r = run(monkeypatch, scenario)
    from routes.support import PER_DAY
    assert (r["anon"], r["ok"], r["empty"], r["admin"]) == (401, 200, 422, 403)
    assert r["burst"] == [200, 200, 429, 429, 429] and r["count"] == PER_DAY  # five at once, two places left
    assert r["old row"] == 0 and r["undelivered"] == 502
    assert sent[0]["subject"] == "App feedback from Ann A" and "Add &lt;dark&gt; mode<br>please" in sent[0]["html"]
    assert "TA-0315" in sent[0]["html"] and "Valuation details" in sent[0]["html"]
    assert "Vehicle reference" not in sent[1]["html"]


def test_cover_offer_gating(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        b = auth(tokens["b"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"purchase_price_zar": 1}, "admin_pricing": {"x": 1}}})
        r = {"not an agent": (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})).status_code}
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "dealer_info": {"first_name": "Ann", "last_name": "A"}}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        r["own stock"] = (await api.post("/api/submissions/sub-b/covers", headers=b, json={"price_zar": 1})).status_code
        r["zero"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 0})).status_code
        r["first"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})).json()
        r["update"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 92000})).json()
        r["owner covers"] = (await api.get("/api/submissions/sub-b/covers", headers=b)).json()["covers"]
        r["fee rows"] = await db.report_orders.count_documents({})
        r["agent view"] = (await api.get("/api/cover/submissions/sub-b", headers=a)).json()["submission"]
        await db.users.update_one({"id": "ua"}, {"$set": {"active": False}})
        r["suspended"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 93000})).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["not an agent"] == 403 and r["own stock"] == 403 and r["zero"] == 400
    assert r["first"]["cover"]["price_zar"] == 90000 and "billed_zar" not in r["first"]
    assert r["update"]["cover"]["price_zar"] == 92000 and r["update"]["cover"]["history"][0]["price_zar"] == 90000
    assert [(c["agent_user_id"], c["agent_name"]) for c in r["owner covers"]] == [("ua", "Ann A")]
    assert r["fee rows"] == 0                                                          # a cover carries no fee
    assert "deal" not in r["agent view"] and "admin_pricing" not in r["agent view"]   # agents price without anchoring
    assert r["suspended"] in (401, 403)


def test_public_valuation_state_machine_and_rate_limits(monkeypatch):
    monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")  # the module is off by default (#1459)
    import server
    from core import turnstile
    monkeypatch.setattr(turnstile, "TURNSTILE_SECRET", "")
    sent = []

    async def fake_send_email(to, subject, html):
        sent.append(to)
        return True
    import core.util
    monkeypatch.setattr(core.util, "send_email", fake_send_email)

    def lead(phone, **seller):
        return {"seller": {"full_name": "Thandi M", "phone": phone, "email": "seller@example.com", "consent_accepted": True, **seller},
                "vehicle": {"year": 2019, "make": "Toyota", "model": "Corolla", "mileage": 80000},
                "condition": {"overall": "Good", "service_history": "Full"},
                "photos": {s: PNG for s in ("front", "rear", "left", "right", "interior", "dash")}}

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        r = {"no consent": (await api.post("/api/public/valuation", json=lead("0821111111", consent_accepted=False))).status_code,
             "no photos": (await api.post("/api/public/valuation", json={**lead("0821111111"), "photos": {}})).status_code}
        # One caller rotating a spoofed X-Forwarded-For: the proxy's own entry (right-most) is what counts.
        codes = [(await api.post("/api/public/valuation", json=lead(f"08200000{i:02d}"),
                                 headers={"X-Forwarded-For": f"10.0.0.{i}, 203.0.113.7"})).status_code for i in range(4)]
        r["spoofed ip"] = codes
        # The same phone from different addresses is limited too.
        r["phone"] = [(await api.post("/api/public/valuation", json=lead("0839999999"),
                                      headers={"X-Forwarded-For": f"198.51.100.{i}"})).status_code for i in range(4)]
        ref = (await db.public_submissions.find_one({"seller.phone": "+27839999999"}))["reference"]
        r["pdf before price"] = (await api.get(f"/api/public/valuation/{ref}/pdf?t=x")).status_code
        r["deliver before price"] = (await api.post(f"/api/admin/public-submissions/{ref}/deliver", headers=admin,
                                                    json={"whatsapp_message": "Your valuation: {{pdf_url}}"})).status_code
        r["dealer prices"] = (await api.post(f"/api/admin/public-submissions/{ref}/price", headers=auth(tokens["a"]), json={"price": 1})).status_code
        r["price"] = (await api.post(f"/api/admin/public-submissions/{ref}/price", headers=admin, json={"price": 150000})).status_code
        d = (await api.post(f"/api/admin/public-submissions/{ref}/deliver", headers=admin,
                            json={"whatsapp_message": "Your valuation: {{pdf_url}}"})).json()
        token = d["pdf_url"].split("t=")[1]
        r["deliver"] = d
        r["pdf bad token"] = (await api.get(f"/api/public/valuation/{ref}/pdf?t=wrong")).status_code
        pdf = await api.get(f"/api/public/valuation/{ref}/pdf?t={token}")
        r["pdf"] = (pdf.status_code, pdf.content[:5])
        r["delete delivered"] = (await api.delete(f"/api/admin/public-submissions/{ref}", headers=admin)).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["no consent"] == 400 and r["no photos"] == 400
    assert r["spoofed ip"] == [200, 200, 200, 429]
    assert r["phone"] == [200, 200, 200, 429]
    assert r["pdf before price"] == 400 and r["deliver before price"] == 400
    assert r["dealer prices"] == 403 and r["price"] == 200
    assert r["deliver"]["delivered"] is True and r["deliver"]["email_sent"] is True and sent == ["seller@example.com"]
    assert r["pdf bad token"] == 403 and r["pdf"] == (200, b"%PDF-")
    assert r["delete delivered"] == 409                                  # the delivery ledger is locked


def test_failed_report_order_goes_to_trash_and_can_be_retried(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Porsche", "vin": "XXXZZZ00000000000"}})
        b = auth(tokens["b"])
        order = {"type": "porsche_vin"}
        first = await api.post("/api/submissions/sub-b/reports", headers=b, json=order)
        again = await api.post("/api/submissions/sub-b/reports", headers=b, json=order)
        trash = await db.trash.find({}, {"_id": 0}).to_list(10)
        left = await db.report_orders.count_documents({"submission_id": "sub-b"})
        return first, again, trash, left

    first, again, trash, left = run(monkeypatch, scenario)
    assert first.status_code == 400 and again.status_code == 400   # undecodable VIN; the retry is not blocked (no 409)
    assert left == 0                                                 # no order left behind
    assert len(trash) == 2 and all("lookup failed" in t["reason"] for t in trash)  # each attempt kept, with why


def test_client_ip_ignores_caller_supplied_addresses(monkeypatch):
    import governance
    h = {"x-forwarded-for": "6.6.6.6, 203.0.113.7"}
    assert governance.client_ip(h, "10.1.1.1") == "203.0.113.7"          # the entry our proxy added
    assert governance.client_ip({}, "10.1.1.1") == "10.1.1.1"
    monkeypatch.setattr(governance, "TRUSTED_PROXY_HOPS", 0)
    assert governance.client_ip(h, "10.1.1.1") == "10.1.1.1"             # no proxy: the header is ignored
    monkeypatch.setattr(governance, "TRUSTED_PROXY_HOPS", 2)
    assert governance.client_ip(h, "10.1.1.1") == "6.6.6.6"


def test_production_refuses_test_bypasses():
    import subprocess
    import sys
    env = {**os.environ, "APP_ENV": "production", "TURNSTILE_TEST_BYPASS_TOKEN": "x", "DATABASE_URL": "postgresql://u",
           "DB_NAME": "x", "JWT_SECRET": "x", "ADMIN_PASSWORD": "x"}
    r = subprocess.run([sys.executable, "-c", "import core.config"], env=env, capture_output=True, text=True,
                       cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert r.returncode != 0 and "Refusing to start in production" in r.stderr
    r2 = subprocess.run([sys.executable, "-c", "import core.config"], env={**env, "APP_ENV": "development"},
                        capture_output=True, text=True, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert r2.returncode == 0, r2.stderr
    # A typo is refused rather than treated as "not production" (#37 RR-8).
    for typo in ("prod", "staging", "Production-1"):
        r3 = subprocess.run([sys.executable, "-c", "import core.config"], env={**env, "APP_ENV": typo},
                            capture_output=True, text=True, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        assert r3.returncode != 0 and "APP_ENV must be one of" in r3.stderr, typo


def test_production_requires_a_real_pdf_link_secret():
    """#37 RR-11: production refuses the well-known fallback (or a short secret) for signing public PDF links."""
    import subprocess
    import sys
    base = {**os.environ, "APP_ENV": "production", "DATABASE_URL": "postgresql://u?sslmode=verify-full", "DB_NAME": "x",
            "JWT_SECRET": "k" * 20 + "abcdefghij12",
            "ADMIN_PASSWORD": "x" * 12, "PUBLIC_PDF_SECRET": "", "SECRET_KEY": "", "TURNSTILE_TEST_BYPASS_TOKEN": "",
            "WEBAUTHN_RP_ID": "tradeapp.co.za", "WEBAUTHN_ORIGINS": "https://www.tradeapp.co.za",
            "MFA_ENCRYPTION_KEY": "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=",
            "FIELD_ENCRYPTION_KEY": "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA="}
    cwd = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

    def start(**env):
        return subprocess.run([sys.executable, "-c", "import routes.public_valuation"], env={**base, **env},
                              capture_output=True, text=True, cwd=cwd)
    for weak in ("", "short", "dev-only-secret-change-me"):
        r = start(PUBLIC_PDF_SECRET=weak)
        assert r.returncode != 0 and "PUBLIC_PDF_SECRET" in r.stderr, weak
    assert start(PUBLIC_PDF_SECRET="k" * 40).returncode == 0
    assert start(SECRET_KEY="s" * 40).returncode == 0
    assert start(APP_ENV="development").returncode == 0          # local runs keep the fallback


def test_production_public_form_fails_closed_without_turnstile(monkeypatch):
    monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")  # the module is off by default (#1459)
    from core import turnstile
    monkeypatch.setattr(turnstile, "TURNSTILE_SECRET", "")
    monkeypatch.setattr(turnstile, "IS_PRODUCTION", True)

    async def scenario(api, tokens, db):
        lead = {"seller": {"full_name": "Thandi M", "phone": "0821234567", "email": "s@example.com", "consent_accepted": True},
                "vehicle": {"year": 2019, "make": "Toyota", "model": "Corolla", "mileage": 80000},
                "condition": {"overall": "Good", "service_history": "Full"},
                "photos": {s: PNG for s in ("front", "rear", "left", "right", "interior", "dash")}}
        return (await api.post("/api/public/valuation", json=lead)).status_code

    assert run(monkeypatch, scenario) == 503

def test_unverified_catalogue_gates_only_catalogue_picked_submissions(monkeypatch):
    """#37 RR-20: while the shared marker says unverified, a vehicle picked from the catalogue is refused (manual
    entry still works); a reload by any server lifts it at once."""
    async def scenario(api, tokens, db):
        from routes import vehicles
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        await db.catalogue_versions.insert_one({"_id": "vehicle_specs", "rows": 2, "digest": "x", "verified": False})
        picked = {**CAR, "manual_entry": False}
        out = {"status_before": (await api.get("/api/admin/vehicle-specs/status", headers=admin)).json()["verified"],
               "picked": (await api.post("/api/submissions", headers={**a, "Idempotency-Key": "c1"}, json=picked)).status_code,
               "manual": (await api.post("/api/submissions", headers={**a, "Idempotency-Key": "c2"},
                                         json=CAR)).status_code}
        monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
        await vehicles._replace_kredo_specs([{"make": "VW", "model": "Polo"}])      # another server reloads it
        out["status_after"] = (await api.get("/api/admin/vehicle-specs/status", headers=admin)).json()["verified"]
        out["picked_after"] = (await api.post("/api/submissions", headers={**a, "Idempotency-Key": "c3"}, json=picked)).status_code
        return out

    out = run(monkeypatch, scenario)
    assert out["status_before"] is False and out["picked"] == 503 and out["manual"] == 200
    assert out["status_after"] is True and out["picked_after"] == 200


def test_catalogue_gate_fails_closed_in_production(monkeypatch):
    """#37 RR-26: in production a catalogue-picked write needs a marker recording a complete load; a missing or
    unknown marker refuses it too. Outside production only an explicit verified=false does (the mock catalogue).
    #37 RR-32: catalogue_status() reports exactly what the gate does, in every state."""
    async def scenario(api, tokens, db):
        from fastapi import HTTPException
        from core import startup

        mismatches = []

        async def allowed():
            status = await startup.catalogue_status()
            try:
                await startup.require_verified_catalogue("Picking a vehicle")
                ok = True
            except HTTPException as e:
                assert e.status_code == 503
                ok = False
            if status["picking_blocked"] == ok:
                mismatches.append(status)
            return ok

        out = {"dev, no marker": await allowed()}
        monkeypatch.setattr(startup, "IS_PRODUCTION", True)
        out["prod, no marker"] = await allowed()
        await db.catalogue_versions.insert_one({"_id": "vehicle_specs"})                       # unknown: records no load
        out["prod, unknown"] = await allowed()
        for marker, label in (({"verified": False, "digest": "x"}, "prod, unverified"),
                              ({"digest": "x", "rows": 2}, "prod, before the flag"),
                              ({"verified": True, "digest": "x", "rows": 2}, "prod, verified")):
            await db.catalogue_versions.replace_one({"_id": "vehicle_specs"}, {"_id": "vehicle_specs", **marker})
            out[label] = await allowed()
        out["status disagrees with the gate"] = mismatches
        return out

    out = run(monkeypatch, scenario)
    assert out == {"dev, no marker": True, "prod, no marker": False, "prod, unknown": False, "prod, unverified": False,
                   "prod, before the flag": True, "prod, verified": True, "status disagrees with the gate": []}

def test_push_carries_nothing_and_devices_release_without_a_session(monkeypatch):
    """R3-2 and #37 RR-7: a notification carries only a generic title and body and an opaque event id; the details
    reach only the signed-in recipient; a device releases itself with its own secret, no session needed."""
    import push_direct
    sent = []

    async def fake_fcm(client, token, title, body, extra):
        sent.append((token, title, body, dict(extra)))
        return True
    monkeypatch.setattr(push_direct, "_send_fcm", fake_fcm)

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        reg = (await api.post("/api/register-push", headers=a, json={"platform": "android", "device_token": "phone-a"})).json()
        await db.push_tokens.insert_one({"device_token": "stale", "user_id": "ua", "platform": "android",
                                         "updated_at": "2020-01-01T00:00:00+00:00"})
        await push_direct.send(db, ["ua"], {"title": "Price Offer Received", "action_url": "/submission/s1",
                                            "message": "Your 2019 Toyota Corolla has been priced at R185,000",
                                            "dealership_id": "DA"})
        event_id = sent[0][3]["event_id"]
        mine = (await api.get(f"/api/push/events/{event_id}", headers=a)).json()
        other = (await api.get(f"/api/push/events/{event_id}", headers=b)).status_code    # phone now signed in as B
        wrong = (await api.post("/api/push/release", json={"device_token": "phone-a", "device_secret": "x" * 20})).json()
        right = (await api.post("/api/push/release", json={"device_token": "phone-a",            # no session at all
                                                            "device_secret": reg["device_secret"]})).json()
        sent.clear()
        await push_direct.send(db, ["ua"], {"title": "Another", "message": "R1", "dealership_id": "DA"})
        return reg, mine, other, wrong, right, list(sent)

    reg, mine, other, wrong, right, after = run(monkeypatch, scenario)
    assert len(reg["device_secret"]) >= 32
    assert mine == {"title": "Price Offer Received", "action_url": "/submission/s1",
                    "message": "Your 2019 Toyota Corolla has been priced at R185,000"}
    assert other == 404                                    # another account (or a late delivery after a switch): nothing
    assert wrong["status"] == "not_registered" and right["status"] == "released"
    assert after == []                                     # released: nothing more reaches that phone; stale skipped


def test_push_device_has_one_binding(monkeypatch):
    """#37 RR-21: concurrent first registrations of one device, and an account switch, leave one binding."""
    import asyncio

    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        await db.push_tokens.insert_many([  # duplicates from before the rule: the newest is kept
            {"device_token": "dup", "user_id": "ua", "updated_at": "2026-01-01T00:00:00+00:00"},
            {"device_token": "dup", "user_id": "ub", "updated_at": "2026-06-01T00:00:00+00:00"}])
        assert await ensure_unique_indexes(db) == []
        kept = await db.push_tokens.find({"device_token": "dup"}, {"_id": 0}).to_list(None)
        reg = lambda who: api.post("/api/register-push", headers=auth(tokens[who]),  # noqa: E731
                                   json={"platform": "android", "device_token": "new-phone"})
        await asyncio.gather(*(reg("a") for _ in range(4)))                       # concurrent first registrations
        first = await db.push_tokens.find({"device_token": "new-phone"}, {"_id": 0}).to_list(None)
        await reg("b")                                                              # the phone switches account
        after = await db.push_tokens.find({"device_token": "new-phone"}, {"_id": 0}).to_list(None)
        return kept, first, after

    kept, first, after = run(monkeypatch, scenario)
    assert [k["user_id"] for k in kept] == ["ub"]
    assert len(first) == 1 and first[0]["user_id"] == "ua"
    assert len(after) == 1 and after[0]["user_id"] == "ub"


def test_push_payload_holds_no_account_data(monkeypatch):
    import push_direct
    sent = []

    async def fake(client, token, title, body, extra):
        sent.append((token, title, body, dict(extra)))
        return True
    # Every transport gets the same lock-screen text (#1399 review).
    for name, mod in (("_send_fcm", push_direct), ("_send_apns", push_direct), ("send", push_direct.web_push)):
        monkeypatch.setattr(mod, name, fake)

    async def scenario(api, tokens, db):
        for tok, platform in (("t-android", "android"), ("t-ios", "ios"), ("t-web", "web")):
            await db.push_tokens.insert_one({"device_token": tok, "user_id": "ua", "platform": platform,
                                             "updated_at": "2099-01-01T00:00:00+00:00"})
        await db.submissions.insert_one({"id": "s1", "reference": "TA-000123", "dealership_id": "DA"})
        await db.submissions.insert_one({"id": "s2", "reference": "Sipho 0821234567", "dealership_id": "DA"})
        await push_direct.send(db, ["ua"], {"title": "New Cover Offer", "action_url": "/vehicle/s1",
                                            "message": "Sipho · Fourbuy placed a cover of R92,000 on TA-000123",
                                            "dealership_id": "DA"})
        await push_direct.send(db, ["ua"], {"message": "R92,000 cover on your BMW", "dealership_id": "DA"})
        # A saved-search name is the dealer's own text: it may hold a customer's name.
        await push_direct.send(db, ["ua"], {"title": "New match · Mr Naidoo's X5", "action_url": "/vehicle/s1",
                                            "dealership_id": "DA"})
        await push_direct.send(db, ["ua"], {"title": "Call Sipho on 0821234567", "dealership_id": "DA"})
        await push_direct.send(db, ["ua"], {"title": "Cover raised", "action_url": "/vehicle/s2", "dealership_id": "DA"})

    run(monkeypatch, scenario)
    shown = {}
    for tok, title, body, extra in sent:
        shown.setdefault(tok, []).append((title, body))
        assert list(extra) == ["event_id"]  # no message, amount or link on the wire
    generic = (push_direct.NOTIFICATION_TITLE, push_direct.LOCK_SCREEN_BODY)
    # What happened and the car, never who or how much (owner, 20 Dec 2026, #1399).
    expected = [("New Cover Offer", "On TA-000123. Tap to see it."), generic,
                ("New match", "On TA-000123. Tap to see it."), generic, ("Cover raised", "Tap to see it.")]
    assert shown == {"t-android": expected, "t-ios": expected, "t-web": expected}
    text = repr(shown)  # not the random event ids
    assert "92" not in text and "Sipho" not in text and "Naidoo" not in text and "0821" not in text


def test_stale_report_completions_are_dropped(monkeypatch):
    """#37 RR-23: a synchronous report whose order was cancelled while the vendor was answering is refused when it
    completes, for VIN reports and reports on a submission."""
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Porsche", "vin": "WP0ZZZ99ZTS392124"}})

        def released_on_insert(coll, release):
            real = coll.insert_one

            async def insert(doc, *a, **kw):
                res = await real(doc, *a, **kw)
                await release(doc["id"])       # release_stale_in_flight() lands while the vendor answers
                return res
            monkeypatch.setattr(coll, "insert_one", insert)
        released_on_insert(db.vin_report_orders, lambda oid: db.vin_report_orders.update_one(
            {"id": oid}, {"$set": {"status": "failed", "error": "Interrupted before the vendor answered."}}))
        released_on_insert(db.report_orders, lambda oid: db.report_orders.delete_one({"id": oid}))
        vin = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]),
                             json={"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"})
        sub = await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["b"]),
                             json={"type": "porsche_vin"})
        orders = await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)
        left = await db.report_orders.count_documents({})
        return vin.status_code, sub.status_code, orders, left

    vin, sub, orders, left = run(monkeypatch, scenario)
    assert vin == 409 and sub == 409
    assert [o["status"] for o in orders] == ["failed"] and left == 0


def test_dealer_writes_work_with_a_pool_of_one(monkeypatch):
    """#37 RR-28: a submission and a VIN report (each written inside write_guard's transaction) complete with a
    pool of one connection."""
    import asyncio
    monkeypatch.setenv("DB_POOL_SIZE", "1")

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})

        async def step(call):
            try:
                return (await asyncio.wait_for(call, 20)).status_code
            except asyncio.TimeoutError:
                return "timed out"
        out = {
            "submission": await step(api.post("/api/submissions", headers={**a, "Idempotency-Key": "s1"}, json=CAR)),
            "report": await step(api.post("/api/vin-reports/order", headers=a,
                                          json={"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"})),
        }
        return out

    out = run(monkeypatch, scenario)
    assert out == {"submission": 200, "report": 200}
