"""Billing core (#863, part of #862): off unless switched on; items and prices set by an admin (none in code); clients and
payers (group or each dealership); charges written in the same transaction as the billable action, once per key, never for
an admin's order, a failed or empty order, an item that is off or a client that isn't billed; the Trust Report once per
car; the sync to Lago (retries, circuit, lease, refusals, nightly reconciliation); admin-only routes.
Lago is faked at the HTTP layer (httpx.MockTransport); nothing leaves the machine."""
import asyncio
import contextlib
import json
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI

from billing import capture, clients, config, items, routes as _routes, sync  # noqa: F401  loaded now, so
from billing import client as lago_client, install  # use_test_db points their `db` at each test's
from test_api_core import RECENT, URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
PORSCHE = {"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"}


def _on(monkeypatch):
    for k, v in {"BILLING_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "test-api-key"}.items():
        monkeypatch.setenv(k, v)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    items.forget()
    clients.forget()
    capture.WAKE["fn"] = None
    monkeypatch.setattr(sync, "STATUS", {"last_pass_at": None, "last_done_at": None, "last_pass_ok": None, "circuit": "closed",
                                         "last_error": None})
    monkeypatch.setattr(sync, "_last_log", {"at": 0.0})
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    yield
    items.forget()
    clients.forget()


async def bill(db, client_id="dlr-DA", *, mode="dealership", on=("vin_report", "ownership_report", "accident_report",
               "service_report", "trust_report"), synced=None, **rec):
    """Items on, and `client_id` started (as the admin's start does), its payers known to Lago unless `synced` says."""
    for code in on:
        await db.billing_items.update_one({"id": code}, {"$set": {"enabled": True}}, upsert=True)
    await db.billing_clients.update_one({"id": client_id}, {"$set": {"id": client_id, "active": True, "payer_mode": mode,
                                                                    "synced": synced if synced is not None else [client_id],
                                                                    **rec}}, upsert=True)
    items.forget()
    clients.forget()


async def charges(db) -> list:
    return await db.billing_charges.find({}, {"_id": 0}).sort("at", 1).to_list(None)


# ---------------------------------------------------------------- a fake Lago

class FakeLago:
    """Lago as far as billing uses it: taxes, metrics, plans with charges, customers, subscriptions (a subscription takes
    no plan overrides: those answer 403 on an unlicensed Lago, so any use of them fails here), and events kept once per
    transaction_id. Raises ConnectError while `down`, answers 503 for paths under `fail_prefix`, refuses the transaction
    ids in `reject` and the plan codes in `refuse_plans`."""

    def __init__(self):
        self.calls, self.down, self.fail_prefix, self.reject, self.refuse_plans = [], False, None, set(), set()
        self.taxes, self.metrics, self.plans, self.customers, self.subs, self.events = {}, {}, {}, {}, {}, {}
        self.clock = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")  # Lago's terminated_at

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("refused")
        path, body = request.url.path.removeprefix("/api/v1"), json.loads(request.content or b"{}")
        self.calls.append((request.method, path, body))
        if self.fail_prefix and path.startswith(self.fail_prefix):
            return httpx.Response(503, json={})
        m = request.method
        if path.startswith("/taxes"):
            return self._store(m, path, "/taxes/", "tax", self.taxes, body, "code")
        if path.startswith("/billable_metrics"):
            return self._store(m, path, "/billable_metrics/", "billable_metric", self.metrics, body, "code",
                               lambda o: {**o, "lago_id": "bm-" + o["code"]})
        if path.startswith("/plans"):
            return self._plan(m, path, body)
        if path.startswith("/customers"):
            c = body.get("customer") or {}
            c = {**self.customers.get(c["external_id"], {}), **c}  # as Lago: a field left out keeps its value, null empties it
            self.customers[c["external_id"]] = c
            return httpx.Response(200, json={"customer": c})
        if path.startswith("/subscriptions"):
            return self._sub(m, path, body)
        if path == "/events/batch":
            events = body["events"]
            bad = {str(i): {"code": ["does_not_exist"]} for i, e in enumerate(events) if e["transaction_id"] in self.reject}
            bad = bad or {str(i): {"transaction_id": ["value_already_exist"]} for i, e in enumerate(events)
                          if e["transaction_id"] in self.events}
            if bad:
                return httpx.Response(422, json={"status": 422, "error_details": bad})
            self.events.update({e["transaction_id"]: e for e in events})
        return httpx.Response(200, json={})

    def _store(self, m, path, prefix, root, store, body, key, shape=lambda o: o):
        if m == "GET":
            found = store.get(path.removeprefix(prefix))
            return httpx.Response(200, json={root: found}) if found else httpx.Response(404, json={})
        obj = shape(body[root])
        store[obj[key]] = obj
        return httpx.Response(200, json={root: obj})

    def _plan(self, m, path, body):
        if m == "GET":
            plan = self.plans.get(path.removeprefix("/plans/"))
            return httpx.Response(200, json={"plan": plan}) if plan else httpx.Response(404, json={})
        p = body["plan"]
        if p["code"] in self.refuse_plans:
            return httpx.Response(422, json={"status": 422, "error": "Unprocessable Entity"})
        old ={c["billable_metric_code"]: c for c in (self.plans.get(p["code"]) or {}).get("charges", [])}
        charges = []
        for c in p["charges"]:
            code = next(k for k, v in self.metrics.items() if v["lago_id"] == c["billable_metric_id"])
            charges.append({**c, "billable_metric_code": code, "lago_billable_metric_id": c["billable_metric_id"],
                            "lago_id": c.get("id") or (old.get(code) or {}).get("lago_id") or f"ch-{uuid.uuid4().hex[:6]}"})
        self.plans[p["code"]] = {**p, "charges": charges}
        return httpx.Response(200, json={"plan": self.plans[p["code"]]})

    def _sub(self, m, path, body):
        sid = path.removeprefix("/subscriptions/")
        if m == "GET":
            sub = self.subs.get(sid)
            return httpx.Response(200, json={"subscription": sub}) if sub else httpx.Response(404, json={})
        if m == "DELETE":
            if sid not in self.subs:
                return httpx.Response(404, json={})
            return httpx.Response(200, json={"subscription": {**self.subs.pop(sid), "status": "terminated",
                                                              "terminated_at": self.clock()}})
        s = body["subscription"]
        if m == "POST":
            plan = self.plans[s["plan_code"]]
            self.subs[s["external_id"]] = {**s, "plan": {**plan, "charges": [dict(c) for c in plan["charges"]]}}
            return httpx.Response(200, json={"subscription": self.subs[s["external_id"]]})
        return httpx.Response(403, json={"status": 403, "error": "Forbidden"})  # an update, which is where overrides would go

    def lago(self):
        return lago_client.Lago("https://lago.test", "test-api-key", transport=httpx.MockTransport(self.handler))

    def paths(self, method=None):
        return [p for m, p, _ in self.calls if method in (None, m)]


async def _pass(fake):
    async with fake.lago() as lago:
        await sync.run_pass(lago)


# ---------------------------------------------------------------- off, and the switch

@pytest.mark.parametrize("url,ok", [
    ("https://lago.example", True), ("https://lago.example:8443/", True),
    ("http://lago.example", False), ("https://user:pw@lago.example", False), ("https://lago.example/api/v1", False),
    ("https://lago.example?x=1", False), ("https://lago.example#f", False), ("https://", False),
    ("https://lago.example:99999", False), ("lago.example", False), ("", False)])
def test_only_a_plain_https_address_is_used(monkeypatch, url, ok):
    monkeypatch.setenv("LAGO_API_URL", url)
    assert bool(config.api_url()) is ok


def test_off_unless_switched_on_with_an_address_and_a_key(monkeypatch):
    for k in ("BILLING_ENABLED", "LAGO_API_URL", "LAGO_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    assert config.enabled() is False
    for env in ({"BILLING_ENABLED": "true"}, {"LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "k"},
                {"BILLING_ENABLED": "false", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "k"},
                {"BILLING_ENABLED": "true", "LAGO_API_URL": "http://lago.test", "LAGO_API_KEY": "k"},
                {"BILLING_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": ""}):
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        assert config.enabled() is False and install(FastAPI(), set()) is False
        for k in env:
            monkeypatch.delenv(k)
    _on(monkeypatch)
    assert config.enabled() is True
    app = FastAPI()
    assert install(app, set()) is True and "/api/admin/billing/items" in app.openapi()["paths"]
    assert app.router.on_startup  # the sync loop starts with the app


def test_billing_off_changes_nothing(monkeypatch):
    """Items on and a client started in the database, but billing off: no route, no transaction, no charge, no table."""
    for k in ("BILLING_ENABLED", "LAGO_API_URL", "LAGO_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    import server
    assert not [p for p in server.app.openapi()["paths"] if "/admin/billing" in p]
    assert isinstance(capture.atomic(), contextlib.nullcontext) and capture.tables() == ()

    async def scenario(api, tokens, db):
        await bill(db)
        order = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=PORSCHE)
        again = await capture.report("porsche_vin", "x", "DA", {"id": "ua"})
        status = await api.get("/api/admin/billing/items", headers=auth(tokens["admin"]))
        return order.status_code, again, status.status_code, await charges(db)

    order, again, status, rows = run(monkeypatch, scenario)
    assert order == 200 and again is False and status == 404 and rows == []


# ---------------------------------------------------------------- capture

def test_a_delivered_report_is_charged_in_the_same_transaction_and_only_once(monkeypatch):
    _on(monkeypatch)
    woken = []
    capture.WAKE["fn"] = lambda: woken.append(1)

    async def scenario(api, tokens, db):
        await bill(db)
        order = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json={**PORSCHE, "request_id": "press-0001"})
        replay = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json={**PORSCHE, "request_id": "press-0001"})
        first = await charges(db)
        # The same key again (a retry, a second path to the same delivery) is no second charge, even at once.
        order_id = order.json()["order"]["id"]
        again = await asyncio.gather(*[capture.report("porsche_vin", order_id, "DA", {"id": "ua"}) for _ in range(3)])
        return order, replay, first, again, await charges(db)

    order, replay, first, again, rows = run(monkeypatch, scenario)
    assert order.status_code == 200 and replay.json()["replayed"] is True
    assert len(first) == 1 and again == [False] * 3 and rows == first
    oid = order.json()["order"]["id"]
    assert first[0] | {"at": None} == {"id": f"report:{oid}", "item": "vin_report", "payer": "dlr-DA", "dealership_id": "DA",
                                       "actor_id": "ua", "at": None, "status": "pending"}
    assert woken == [1]  # the sync loop was woken once, after the commit


def test_the_charge_and_the_delivery_commit_together_or_not_at_all(monkeypatch):
    _on(monkeypatch)

    async def scenario(api, tokens, db):
        await bill(db)

        async def broken(*a, **kw):
            raise RuntimeError("the charge could not be written")
        monkeypatch.setattr(capture, "record", broken)
        try:
            await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=PORSCHE)
        except RuntimeError:
            pass
        return await db.vin_report_orders.find({}, {"_id": 0, "status": 1}).to_list(None), await charges(db)

    orders, rows = run(monkeypatch, scenario)
    assert rows == [] and [o["status"] for o in orders] != ["completed"]  # not delivered without its charge


def test_a_dealers_report_orders_are_charged_by_what_they_are(monkeypatch):
    _on(monkeypatch)
    assert [items.item_for_report(t) for t in ("kredo_cartrust", "vin_history", "kredo_vin_history", "kredo_service_history",
                                                "landrover_osh", "outvin", "porsche_vin", "bmw_options", None)] == [
        "ownership_report", "accident_report", "accident_report", "service_report", "service_report",
        "vin_report", "vin_report", "vin_report", "vin_report"]

    async def scenario(api, tokens, db):
        await bill(db, "dlr-DB")
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Porsche", "vin": "WP0ZZZ99ZTS392124"}})
        r = await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["b"]), json={"type": "porsche_vin"})
        return r.status_code, await charges(db), r.json()["order"]["id"]

    code, rows, oid = run(monkeypatch, scenario)
    assert code == 200 and [(r["id"], r["item"], r["payer"]) for r in rows] == [(f"report:{oid}", "vin_report", "dlr-DB")]


def test_not_charged_admin_failed_empty_off_or_unbilled(monkeypatch):
    _on(monkeypatch)
    import routes.vin_reports as vr

    async def scenario(api, tokens, db):
        await bill(db)                                   # DA is billed, vin_report on
        out = {}

        def car(n):  # another VIN each time: the same one again within a day is the stored answer (#1510)
            return {**PORSCHE, "vin": PORSCHE["vin"][:-1] + str(n)}
        # An admin's order (admins have no dealership, and are never charged).
        out["admin"] = (await api.post("/api/vin-reports/order", headers=auth(tokens["admin"]), json=PORSCHE)).status_code
        # A failed order, and an answer with nothing in it: both become failed orders in the route.
        real = vr.decode_porsche_vin
        monkeypatch.setattr(vr, "decode_porsche_vin", lambda vin: {"status": "error", "error": "bad"})
        out["failed"] = (await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=PORSCHE)).status_code
        monkeypatch.setattr(vr, "decode_porsche_vin", lambda vin: {"status": "ok", "make": "Porsche"})
        out["empty"] = (await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=car(2))).status_code
        monkeypatch.setattr(vr, "decode_porsche_vin", real)
        out["none so far"] = await charges(db)
        # The item switched off: the order is delivered and nothing is recorded.
        await db.billing_items.update_one({"id": "vin_report"}, {"$set": {"enabled": False}})
        items.forget()
        out["item off"] = (await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=car(3))).status_code
        # A dealership whose client was never started (DB), and one whose billing was stopped.
        await db.billing_items.update_one({"id": "vin_report"}, {"$set": {"enabled": True}})
        items.forget()
        out["unbilled"] = (await api.post("/api/vin-reports/order", headers=auth(tokens["b"]), json=PORSCHE)).status_code
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": False}})
        clients.forget()
        out["stopped"] = (await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=car(4))).status_code
        out["rows"] = await charges(db)
        out["orders"] = await db.vin_report_orders.count_documents({"status": "completed"})
        return out

    out = run(monkeypatch, scenario)
    assert out["admin"] == 200 and out["failed"] == 400 and out["empty"] == 404 and out["none so far"] == []
    assert out["item off"] == out["unbilled"] == out["stopped"] == 200
    assert out["rows"] == [] and out["orders"] == 4      # delivered all four times, charged none of them


def test_accident_history_is_charged_when_something_is_found_and_again_on_a_later_refresh_only(monkeypatch):
    _on(monkeypatch)
    import routes.kredo_vin_history as kv
    # The supplier's own shape. Replacing the function that reads it would also reach routes.vin_reports when this test
    # is the first to import it, and break the VIN report tests after it (#1512 review).
    answers = [{"claim-history": {"result": {"claim": [{"@id": i} for i in ids]}}} for ids in (("c1", "c2"), (), ("c3",))]
    calls = []

    class Kredo:
        async def vin_history(self, vin):
            calls.append(vin)
            return answers[len(calls) - 1]
    monkeypatch.setattr(kv, "get_kredo_client", lambda: Kredo())

    async def scenario(api, tokens, db):
        await bill(db)
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua", "vin": "WVWZZZ1KZAW000001"})
        body = {"vin": "WVWZZZ1KZAW000001", "submission_id": "sub-a"}
        out = [(await api.post("/api/kredo/vin-history", headers=auth(tokens["a"]), json=body)).json()["source"]]  # charged
        out.append((await api.post("/api/kredo/vin-history", headers=auth(tokens["a"]), json=body)).json()["source"])  # cache
        for days in (2, 1):  # a refresh names the answer it replaces (#1499), which is a day old or more (#1509)
            seen = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
            await db.submissions.update_one({"id": "sub-a"}, {"$set": {"reports.kredo_vin_history.fetched_at": seen}})
            out.append((await api.post("/api/kredo/vin-history", headers=auth(tokens["a"]),
                                       json={**body, "refresh": True, "seen": seen})).json()["source"])
        # The same request again, its reply lost, and one from an older app version, which names none: the stored answer.
        for repeated in ({"seen": seen}, {}):
            out.append((await api.post("/api/kredo/vin-history", headers=auth(tokens["a"]),
                                       json={**body, "refresh": True, **repeated})).json()["source"])
        # Another car's VIN never reaches the supplier, and never replaces this car's history.
        other = await api.post("/api/kredo/vin-history", headers=auth(tokens["a"]),
                               json={**body, "vin": "WVWZZZ1KZAW000002", "refresh": True})
        kept = await db.submissions.find_one({"id": "sub-a"}, {"_id": 0, "reports.kredo_vin_history.result": 1})
        assert [c["id"] for c in kept["reports"]["kredo_vin_history"]["result"]["claims"]] == ["c3"]
        out.append(other.status_code)
        # An admin is only ever shown what a dealer ordered.
        out.append((await api.post("/api/kredo/vin-history", headers=auth(tokens["admin"]), json=body)).json()["source"])
        # Without a car there is no stored answer to show, so nobody may ask: an admin would reach the supplier.
        for who in ("admin", "a"):
            out.append((await api.post("/api/kredo/vin-history", headers=auth(tokens[who]),
                                       json={"vin": "WVWZZZ1KZAW000001"})).status_code)
        order = await db.report_orders.find_one({"submission_id": "sub-a"}, {"_id": 0, "id": 1})
        return out, await charges(db), order["id"]

    out, rows, oid = run(monkeypatch, scenario)
    assert out == ["kredo", "cache", "kredo", "kredo", "cache", "cache", 400, "cache", 400, 400] and len(calls) == 3
    # Paid twice with something in it (the clean answer between them is not charged), once per lookup.
    assert [r["id"] for r in rows][0] == f"report:{oid}" and len(rows) == 2 and {r["item"] for r in rows} == {"accident_report"}


# ---------------------------------------------------------------- the ownership report (the supplier's callback)

def _callback(monkeypatch, scenario, status="completed", ownership=None):
    """Runs `scenario(db, post)`, where post(guid) delivers a signed callback for that order (the PDF fetch faked)."""
    import test_cartrust_callback_hardening as t
    from routes import cartrust
    monkeypatch.setenv("KREDO_API_KEY", "api-key")
    for k in ("KREDO_CALLBACK_SECRET", "KREDO_CARTRUST_SKIP_HMAC", "KREDO_CALLBACK_IPS"):
        monkeypatch.delenv(k, raising=False)

    async def fetch(_ref, url):
        return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
    monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fetch)
    if ownership:
        async def derived(*a, **kw):
            return (ownership, None, None)
        monkeypatch.setattr(cartrust, "derive_bounded", derived)

    async def go(db, api):
        async def post(guid, status=status):
            body = json.dumps({"client_guid": guid, "status": status, "download_url": "https://x.s3.amazonaws.com/r.pdf"}).encode()
            return await api.post("/api/kredo/cartrust/callback", content=body, headers=t.signed_headers(cartrust, body=body))
        return await scenario(db, post)
    return t.run_app(monkeypatch, go)


def test_the_ownership_report_is_charged_when_it_arrives_once(monkeypatch):
    _on(monkeypatch)

    async def scenario(db, post):
        await bill(db, "dlr-D1", synced=["dlr-D1"])
        await db.vin_report_orders.insert_one({"id": "o1", "report_type": "kredo_cartrust", "kredo_client_guid": "g-1",
                                               "status": "pending", "dealership_id": "D1", "user_id": "u1"})
        await db.submissions.insert_one({"id": "s9", "dealership_id": "D1", "reports": {"kredo_cartrust": {
            "status": "pending", "ack": {"client_guid": "g-2"}, "vin": "", "ordered_by_id": "u2"}}})
        await db.vin_report_orders.insert_one({"id": "o3", "report_type": "kredo_cartrust", "kredo_client_guid": "g-3",
                                               "status": "pending", "dealership_id": "D1", "user_id": "u1"})
        await db.vin_report_orders.insert_one({"id": "o4", "report_type": "kredo_cartrust", "kredo_client_guid": "g-4",
                                               "status": "pending", "user_id": "adm"})  # an admin's order: no dealership
        before = await charges(db)
        out = [(await post("g-1")).status_code, (await post("g-2")).status_code]
        mid = await charges(db)
        later = await post("g-1")                      # the supplier sends the same report again: no second charge
        failed = await post("g-3", "failed")           # a failed order is never charged
        admin = await post("g-4")
        return before, mid, out, (later.status_code, failed.status_code, admin.status_code), await charges(db)

    before, mid, out, rest, rows = _callback(monkeypatch, scenario)
    assert before == [] and out == [200, 200] and rest == (200, 200, 200)
    assert sorted((r["id"], r["item"], r["payer"], r["actor_id"]) for r in rows) == [
        ("report:g-1", "ownership_report", "dlr-D1", "u1"), ("report:g-2", "ownership_report", "dlr-D1", "u2")]
    assert rows == mid


def test_an_ownership_report_an_admin_ordered_is_not_charged_even_for_a_dealership(monkeypatch):
    """The order records who placed it and their role: an admin ordering on a dealership's car (or VIN) is free to it."""
    _on(monkeypatch)

    async def scenario(db, post):
        await bill(db, "dlr-D1", synced=["dlr-D1"])
        await db.vin_report_orders.insert_one({"id": "o1", "report_type": "kredo_cartrust", "kredo_client_guid": "g-1",
                                               "status": "pending", "dealership_id": "D1", "user_id": "adm", "user_role": "admin"})
        await db.submissions.insert_one({"id": "s9", "dealership_id": "D1", "reports": {"kredo_cartrust": {
            "status": "pending", "ack": {"client_guid": "g-2"}, "vin": "", "ordered_by_id": "adm", "ordered_by_role": "admin"}}})
        await db.vin_report_orders.insert_one({"id": "o3", "report_type": "kredo_cartrust", "kredo_client_guid": "g-3",
                                               "status": "pending", "dealership_id": "D1", "user_id": "u1", "user_role": "dealer"})
        out = [(await post(g)).status_code for g in ("g-1", "g-2")]
        free = await charges(db)
        await post("g-3")                              # the same order by a dealer is charged
        return out, free, await charges(db)

    out, free, rows = _callback(monkeypatch, scenario)
    assert out == [200, 200] and free == []
    assert [(r["id"], r["actor_id"]) for r in rows] == [("report:g-3", "u1")]


def test_an_ownership_report_that_found_no_record_is_not_charged(monkeypatch):
    _on(monkeypatch)

    async def scenario(db, post):
        await bill(db, "dlr-D1", synced=["dlr-D1"])
        await db.vin_report_orders.insert_one({"id": "o1", "report_type": "kredo_cartrust", "kredo_client_guid": "g-1",
                                               "status": "pending", "dealership_id": "D1", "user_id": "u1"})
        r = await post("g-1")
        return r.status_code, (await db.vin_report_orders.find_one({"id": "o1"}, {"_id": 0, "status": 1}))["status"], await charges(db)

    code, status, rows = _callback(monkeypatch, scenario, ownership="no_record")
    assert code == 200 and status == "completed" and rows == []


# ---------------------------------------------------------------- the Trust Report: once per car

def test_the_trust_report_is_charged_once_per_car_for_its_own_dealership(monkeypatch):
    _on(monkeypatch)
    import routes.submission_pdfs as sp
    built = []

    async def stored(sub_id, kind, aud, fp, build, **kw):
        built.append((sub_id, kind))
        if sub_id == "sub-bad":
            raise RuntimeError("the build failed")
        return b"%PDF-1.4"
    monkeypatch.setattr(sp, "stored_pdf", stored)

    async def scenario(api, tokens, db):
        await bill(db)
        for sid in ("sub-a", "sub-bad"):
            await db.submissions.insert_one({"id": sid, "reference": sid, "dealership_id": "DA", "dealer_id": "ua", "status": "pending",
                                             "vin": "WVWZZZ1KZAW000001", "created_at": RECENT, "deal": {"dealer_offer_zar": 150000}})
        h = auth(tokens["a"])
        out = {}
        out["failed build"] = (await api.get("/api/submissions/sub-bad/valuation.pdf", headers=h)).status_code
        out["after failed"] = len(await charges(db))
        out["standard"] = (await api.get("/api/submissions/sub-a/valuation.pdf", headers=h)).status_code
        out["one"] = len(await charges(db))
        out["again"] = (await api.get("/api/submissions/sub-a/valuation.pdf", headers=h)).status_code
        out["offer"] = (await api.get("/api/submissions/sub-a/valuation-with-offer.pdf", headers=h)).status_code
        out["file"] = (await api.get("/api/submissions/sub-a/valuation-dealer-file.pdf", headers=h)).status_code
        out["other dealer"] = (await api.get("/api/submissions/sub-a/valuation.pdf", headers=auth(tokens["b"]))).status_code
        out["admin"] = (await api.get("/api/submissions/sub-a/valuation.pdf", headers=auth(tokens["admin"]))).status_code
        out["rows"] = await charges(db)
        return out

    out = run(monkeypatch, scenario)
    assert out["failed build"] == 500 and out["after failed"] == 0      # nothing delivered, nothing charged
    assert out["standard"] == out["again"] == out["offer"] == out["file"] == 200 and out["one"] == 1
    assert out["other dealer"] in (403, 404)
    assert [(r["id"], r["item"], r["payer"], r["dealership_id"], r["actor_id"]) for r in out["rows"]] == [
        ("trust:sub-a", "trust_report", "dlr-DA", "DA", "ua")]


def test_a_covering_dealers_copy_of_the_trust_report_is_free(monkeypatch):
    _on(monkeypatch)
    import routes.submission_pdfs as sp

    async def stored(sub_id, kind, aud, fp, build, **kw):
        return b"%PDF-1.4"

    async def cover(sub_id, user):
        return "agent", "fp", lambda: b"%PDF", {"id": sub_id, "dealership_id": "DA"}
    monkeypatch.setattr(sp, "stored_pdf", stored)
    monkeypatch.setattr(sp, "_cover_valuation", cover)

    async def scenario(api, tokens, db):
        await bill(db)
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua"})
        r = await api.get("/api/cover/submissions/sub-a/trust-report.pdf", headers=auth(tokens["b"]))
        return r.status_code, await charges(db)

    code, rows = run(monkeypatch, scenario)
    assert code == 200 and rows == []


# ---------------------------------------------------------------- clients and payers

def test_who_pays_follows_the_clients_setting(monkeypatch):
    _on(monkeypatch)

    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA", "DB"]})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        out = {}
        out["not started"] = [await clients.payer_for(d) for d in ("DA", "DB", "DC", None, "nobody")]
        await bill(db, "grp-G1", mode="group", synced=["grp-G1"])
        out["group pays"] = [await clients.payer_for(d) for d in ("DA", "DB", "DC")]
        await db.billing_clients.update_one({"id": "grp-G1"}, {"$set": {"payer_mode": "dealership"}})
        clients.forget()
        out["each pays"] = [await clients.payer_for(d) for d in ("DA", "DB")]
        # Only the group is the client of a dealership in it: a record of its own for DA means nothing.
        await bill(db, "dlr-DA")
        await db.billing_clients.update_one({"id": "grp-G1"}, {"$set": {"active": False}})
        clients.forget()
        out["in a group, group stopped"] = await clients.payer_for("DA")
        await bill(db, "dlr-DC", mode="dealership", synced=[])
        out["lone, Lago not told yet"] = await clients.payer_for("DC")
        out["flagged for set-up"] = (await db.billing_clients.find_one({"id": "dlr-DC"}, {"_id": 0, "sync_pending": 1}))["sync_pending"]
        return out

    out = run(monkeypatch, scenario)
    assert out["not started"] == [None] * 5
    assert out["group pays"] == ["grp-G1", "grp-G1", None]            # DC is no part of the group
    assert out["each pays"] == ["dlr-DA", "dlr-DB"]
    assert out["in a group, group stopped"] is None
    assert out["lone, Lago not told yet"] == "dlr-DC" and out["flagged for set-up"] is True


# ---------------------------------------------------------------- the admin API

ADMIN_ROUTES = [("get", "/api/admin/billing/items", None), ("put", "/api/admin/billing/items", {"items": []}),
                ("get", "/api/admin/billing/clients", None), ("patch", "/api/admin/billing/clients/dlr-DA", {"vat_no": "1"}),
                ("post", "/api/admin/billing/clients/dlr-DA/start", None), ("post", "/api/admin/billing/clients/dlr-DA/stop", None),
                ("get", "/api/admin/billing/status", None), ("post", "/api/admin/billing/sync", None)]


def _admin_app_scenario(monkeypatch, scenario):
    """`scenario(api, tokens, db)` against an app with the billing routes installed (as server.py does when it is on)."""
    _on(monkeypatch)

    async def go(_api, tokens, db):
        app = FastAPI()
        assert install(app, set())
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")
        try:
            return await scenario(api, tokens, db)
        finally:
            await api.aclose()
    return run(monkeypatch, go)


def test_every_billing_route_is_for_admins_only(monkeypatch):
    async def scenario(api, tokens, db):
        out = {}
        for who in ("a", "b"):
            for method, path, body in ADMIN_ROUTES:
                out[(who, method, path)] = (await api.request(method, path, headers=auth(tokens[who]), json=body)).status_code
        out["anonymous"] = [(await api.request(m, p, json=b)).status_code for m, p, b in ADMIN_ROUTES]
        return out

    out = _admin_app_scenario(monkeypatch, scenario)
    assert {v for k, v in out.items() if k != "anonymous"} == {403} and set(out["anonymous"]) <= {401, 403}


def test_prices_and_items_are_set_by_an_admin_and_start_off_at_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        out = {"start": (await api.get("/api/admin/billing/items", headers=a)).json()}
        bad = [{"items": [{"code": "nope", "price_cents": 1}]}, {"items": [{"code": "vin_report", "price_cents": -1}]},
               {"subscription_cents": 10 ** 12}, {"items": [{"code": "vin_report", "price_cents": 1.5}]}]
        out["bad"] = [(await api.put("/api/admin/billing/items", headers=a, json=b)).status_code for b in bad]
        out["nothing stored by those"] = await db.billing_items.count_documents({})
        out["saved"] = (await api.put("/api/admin/billing/items", headers=a, json={
            "subscription_cents": 49900, "items": [{"code": "vin_report", "enabled": True, "price_cents": 2500},
                                                   {"code": "trust_report", "price_cents": 7500}]})).json()
        out["read"] = (await api.get("/api/admin/billing/items", headers=a)).json()
        out["on"] = [await items.is_on(c) for c in ("vin_report", "trust_report", "nope")]
        out["dirty"] = (await db.billing_settings.find_one({"id": "plan"}, {"_id": 0}))["catalogue_dirty"]
        return out

    out = _admin_app_scenario(monkeypatch, scenario)
    assert out["start"]["subscription_cents"] == 0 and out["start"]["vat_percent"] == "15" and out["start"]["lago_pending"] is True
    # One item per report and the Trust Report fee (#1479); each starts off, at R0 and 0 credits.
    assert [(i["code"], i["name"], i["enabled"], i["price_cents"], i["credit_price"]) for i in out["start"]["items"]] == [
        ("ownership_report", "Ownership history report", False, 0, 0),
        ("accident_report", "Accident and claims history report", False, 0, 0),
        ("service_report", "Service history report", False, 0, 0), ("vin_report", "Spec data report", False, 0, 0),
        ("finance_history", "Finance history", False, 0, 0), ("tyres_recall", "Tyres and recall analysis", False, 0, 0),
        ("trust_report", "Trust Report fee", False, 0, 0)]
    assert out["bad"] == [400, 400, 400, 422] and out["nothing stored by those"] == 0
    assert out["read"] == {**out["saved"], **{"currency": "ZAR", "vat_percent": "15", "lago_synced_at": None, "lago_pending": True}}
    assert out["read"]["subscription_cents"] == 49900
    by = {i["code"]: i for i in out["read"]["items"]}
    assert (by["vin_report"]["enabled"], by["vin_report"]["price_cents"]) == (True, 2500)
    assert (by["trust_report"]["enabled"], by["trust_report"]["price_cents"]) == (False, 7500)
    assert out["on"] == [True, False, False] and out["dirty"] is True


def test_clients_payer_mode_details_and_own_prices(monkeypatch, sent):
    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA"]})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        listed = {c["id"]: c for c in (await api.get("/api/admin/billing/clients", headers=a)).json()["clients"]}
        patch = lambda cid, body: api.patch(f"/api/admin/billing/clients/{cid}", headers=a, json=body)  # noqa: E731
        out = {"listed": sorted(listed), "group": listed["grp-G1"], "lone": listed["dlr-DC"]}
        out["unknown"] = (await patch("grp-nope", {"vat_no": "1"})).status_code
        out["grouped dealership"] = (await patch("dlr-DA", {"vat_no": "1"})).status_code
        out["lone pays by group"] = (await patch("dlr-DC", {"payer_mode": "group"})).status_code
        out["bad price"] = [(await patch("dlr-DC", {"overrides": o})).status_code
                            for o in ({"nope": 1}, {"vin_report": -5}, {"vin_report": 10 ** 12})]
        out["set"] = (await patch("grp-G1", {"payer_mode": "dealership", "billing_email": " pay@group.example ", "vat_no": "4123456789",
                                             "overrides": {"vin_report": 900, "subscription": 20000}})).status_code
        out["trim override"] = (await patch("grp-G1", {"overrides": {"vin_report": None}})).status_code
        out["stop before start"] = (await api.post("/api/admin/billing/clients/grp-G1/stop", headers=a)).status_code
        out["start"] = (await api.post("/api/admin/billing/clients/grp-G1/start", headers=a)).status_code
        out["start twice"] = (await api.post("/api/admin/billing/clients/grp-G1/start", headers=a)).status_code
        out["change payer while billed"] = (await patch("grp-G1", {"payer_mode": "group"})).status_code
        out["same payer while billed"] = (await patch("grp-G1", {"payer_mode": "dealership", "vat_no": "4999"})).status_code
        out["rec"] = await db.billing_clients.find_one({"id": "grp-G1"}, {"_id": 0, "updated_at": 0, "started_at": 0})
        out["stop"] = (await api.post("/api/admin/billing/clients/grp-G1/stop", headers=a)).status_code
        out["stopped rec"] = await db.billing_clients.find_one({"id": "grp-G1"}, {"_id": 0, "active": 1, "sync_pending": 1})
        sent.clear()
        out["after"] = {c["id"]: c for c in (await api.get("/api/admin/billing/clients", headers=a)).json()["clients"]}["grp-G1"]
        assert len(sent) == 2, sent  # sign-in, then the groups, dealerships and clients together (#1444)
        return out

    out = _admin_app_scenario(monkeypatch, scenario)
    assert out["listed"] == ["dlr-DB", "dlr-DC", "grp-G1"]          # DA is part of the group, so it is no client of its own
    assert out["group"]["dealerships"] == [{"id": "DA", "name": "A Motors"}] and out["group"]["payer_mode"] == "group"
    assert out["lone"]["payer_mode"] == "dealership" and out["lone"]["active"] is False and out["lone"]["overrides"] == {}
    assert out["unknown"] == 404 and out["grouped dealership"] == 400 and out["lone pays by group"] == 400
    assert out["bad price"] == [400, 400, 400]
    assert out["set"] == out["trim override"] == out["start"] == out["stop"] == 200
    assert out["stop before start"] == out["start twice"] == 409 and out["change payer while billed"] == 409
    assert out["same payer while billed"] == 200
    assert out["rec"] == {"id": "grp-G1", "payer_mode": "dealership", "billing_email": "pay@group.example",
                          "vat_no": "4999", "overrides": {"subscription": 20000}, "active": True, "sync_pending": True,
                          "lago_error": None}
    assert out["stopped rec"] == {"active": False, "sync_pending": True}
    assert out["after"]["active"] is False and out["after"]["stopped_at"]


def test_status_shows_the_sync_and_never_a_secret(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db)
        await db.billing_charges.insert_one({"_id": "k1", "id": "k1", "status": "pending"})
        await db.billing_charges.insert_one({"_id": "k2", "id": "k2", "status": "rejected"})
        r = await api.get("/api/admin/billing/status", headers=auth(tokens["admin"]))
        return r.headers["cache-control"], r.json(), r.text

    cache, body, text = _admin_app_scenario(monkeypatch, scenario)
    assert cache == "no-store" and body["enabled"] is True and body["pending"] == 1 and body["rejected_now"] == 1
    assert "test-api-key" not in text and "lago.test" not in text


# ---------------------------------------------------------------- the sync to Lago

async def _seed_prices(db):
    await db.billing_settings.insert_one({"id": "plan", "subscription_cents": 49900, "catalogue_dirty": True})
    for code, cents in (("vin_report", 2500), ("ownership_report", 6000), ("trust_report", 7500)):
        await db.billing_items.insert_one({"id": code, "enabled": True, "price_cents": cents})


def test_a_pass_sets_up_lago_then_sends_each_charge_once(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"address": "1 Main Rd, Cape Town", "vat_no": "4123456789",
                                                               "accounts_contact": {"email": "accounts@a.example"}}})
        await bill(db, synced=[], sync_pending=True)
        # Charges before Lago knows the payer wait, and are sent once it does.
        await capture.record("report:r1", "vin_report", "DA", {"id": "ua"})
        await capture.record("trust:s1", "trust_report", "DA", {"id": "ua"})
        await _pass(fake)
        first = await charges(db)
        await _pass(fake)
        return first, await charges(db), await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0}), await sync.counters(), \
            (await db.billing_settings.find_one({"id": "plan"}, {"_id": 0}))

    first, rows, rec, counts, plan = run(monkeypatch, scenario)
    # The catalogue: tax, one metric per item; the payer's own plan holds their prices (rand strings) and the monthly amount.
    assert fake.taxes["vat_za"]["rate"] == "15" and sorted(fake.metrics) == sorted(items.ITEMS)
    assert sorted(fake.plans) == ["tradeapp_monthly__dlr-DA"]
    p = fake.plans[config.plan_code("dlr-DA")]
    assert (p["amount_cents"], p["amount_currency"], p["interval"], p["pay_in_advance"]) == (49900, "ZAR", "monthly", False)
    assert {c["billable_metric_code"]: c["properties"]["amount"] for c in p["charges"]} == {
        "ownership_report": "60.00", "accident_report": "0.00", "service_report": "0.00", "vin_report": "25.00",
        "finance_history": "0.00", "tyres_recall": "0.00", "trust_report": "75.00"}
    assert {c["invoice_display_name"] for c in p["charges"]} == set(items.ITEMS.values())  # plain names on the invoice
    # The customer: one per payer, with what TradeAPP knows; the subscription: calendar billing, from before the first charge.
    cust = fake.customers["dlr-DA"]
    assert cust["name"] == "A Motors" and cust["tax_identification_number"] == "4123456789" and cust["email"] == "accounts@a.example"
    assert cust["address_line1"] == "1 Main Rd, Cape Town" and (cust["currency"], cust["timezone"]) == ("ZAR", "Africa/Johannesburg")
    sub = fake.subs["sub-dlr-DA"]
    assert (sub["external_customer_id"], sub["plan_code"], sub["billing_time"]) == ("dlr-DA", "tradeapp_monthly__dlr-DA", "calendar")
    assert sub["subscription_at"] <= datetime.fromisoformat(first[0]["at"]).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    assert "plan_overrides" not in sub and fake.paths("PUT") == []  # prices live on the plan, never as overrides
    # The events: the key is Lago's transaction_id; sent once, however often a pass runs.
    assert sorted(fake.events) == ["report:r1", "trust:s1"]
    e = fake.events["report:r1"]
    assert (e["code"], e["external_subscription_id"], e["properties"]) == ("vin_report", "sub-dlr-DA", {"dealership_id": "DA"})
    assert isinstance(e["timestamp"], float) and [r["status"] for r in first] == ["sent", "sent"] == [r["status"] for r in rows]
    assert fake.paths("POST").count("/events/batch") == 1 and counts["sent"] == 2
    assert rec["synced"] == ["dlr-DA"] and rec["sync_pending"] is False and rec["lago_error"] is None
    assert plan["catalogue_dirty"] is False and plan["synced_at"]


def test_a_group_pays_as_one_customer_or_each_dealership_as_its_own(monkeypatch):
    _on(monkeypatch)

    async def scenario(api, tokens, db, mode):
        fake = FakeLago()
        await _seed_prices(db)
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group (Pty) Ltd", "dealership_ids": ["DA", "DB"]})
        await bill(db, "grp-G1", mode=mode, synced=[], sync_pending=True, billing_email="pay@group.example", vat_no="4999")
        await capture.record("report:r1", "vin_report", "DA", {"id": "ua"})
        await capture.record("report:r2", "vin_report", "DB", {"id": "ub"})
        await _pass(fake)
        return fake, await db.billing_clients.find_one({"id": "grp-G1"}, {"_id": 0, "synced": 1})

    group, _ = run(monkeypatch, lambda a, t, d: scenario(a, t, d, "group"))
    assert sorted(group.customers) == ["grp-G1"] and sorted(group.subs) == ["sub-grp-G1"]
    assert sorted(group.plans) == ["tradeapp_monthly__grp-G1"]
    assert group.customers["grp-G1"]["name"] == "The Group (Pty) Ltd" and group.customers["grp-G1"]["email"] == "pay@group.example"
    assert group.customers["grp-G1"]["tax_identification_number"] == "4999"
    assert {e["external_subscription_id"] for e in group.events.values()} == {"sub-grp-G1"} and len(group.events) == 2

    items.forget()
    clients.forget()
    each, rec = run(monkeypatch, lambda a, t, d: scenario(a, t, d, "dealership"))
    assert sorted(each.customers) == ["dlr-DA", "dlr-DB"] and sorted(rec["synced"]) == ["dlr-DA", "dlr-DB"]
    assert sorted(each.plans) == ["tradeapp_monthly__dlr-DA", "tradeapp_monthly__dlr-DB"]
    assert {e["transaction_id"]: e["external_subscription_id"] for e in each.events.values()} == {
        "report:r1": "sub-dlr-DA", "report:r2": "sub-dlr-DB"}
    assert each.customers["dlr-DB"]["name"] == "B Motors" and each.customers["dlr-DB"]["email"] == "pay@group.example"  # the fallback


def test_a_clients_own_prices_land_on_its_own_plan_without_plan_overrides(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, "dlr-DA", synced=[], sync_pending=True, overrides={"vin_report": 900, "subscription": 20000})
        await bill(db, "dlr-DB", synced=[], sync_pending=True)
        await _pass(fake)
        created = fake.paths("POST").count("/plans")
        await db.billing_clients.update_many({}, {"$set": {"sync_pending": True}})
        await _pass(fake)                       # nothing changed: the same prices are not sent again
        same = fake.paths("POST").count("/plans") == created and fake.paths("PUT") == []
        # An admin changes the standard price of an item and the catalogue goes out again: each plan follows, with the
        # client's own prices still over the catalogue's.
        await db.billing_items.update_one({"id": "trust_report"}, {"$set": {"price_cents": 8000}})
        await db.billing_settings.update_one({"id": "plan"}, {"$set": {"catalogue_dirty": True}})
        await _pass(fake)
        return created, same, await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0, "lago_prices": 1, "overrides": 1})

    created, same, rec = run(monkeypatch, scenario)
    assert created == 2 and same
    assert fake.paths("PUT") == ["/plans/tradeapp_monthly__dlr-DA", "/plans/tradeapp_monthly__dlr-DB"]  # changed in place
    assert all("plan_overrides" not in json.dumps(body) for _, _, body in fake.calls)
    mine, other = fake.plans["tradeapp_monthly__dlr-DA"], fake.plans["tradeapp_monthly__dlr-DB"]
    assert fake.subs["sub-dlr-DA"]["plan_code"] == "tradeapp_monthly__dlr-DA"
    assert mine["amount_cents"] == 20000 and other["amount_cents"] == 49900
    assert {c["billable_metric_code"]: c["properties"]["amount"] for c in mine["charges"]} == {
        "ownership_report": "60.00", "accident_report": "0.00", "service_report": "0.00",
        "vin_report": "9.00", "finance_history": "0.00", "tyres_recall": "0.00",
        "trust_report": "80.00"}                                         # its own vin price, the new standard trust price
    assert other["charges"][3]["properties"]["amount"] == "25.00" and len(rec["lago_prices"]) == 1
    assert {c["lago_id"] for c in mine["charges"]} and len({c["lago_id"] for c in mine["charges"]}) == len(items.ITEMS)  # by id


def test_a_lago_that_refuses_a_clients_plan_stops_only_that_client(monkeypatch):
    """That client is marked, its charges wait (they are never sent at the standard price), and another client carries on."""
    _on(monkeypatch)
    fake = FakeLago()
    fake.refuse_plans = {"tradeapp_monthly__dlr-DA"}

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, "dlr-DA", synced=[], sync_pending=True, overrides={"vin_report": 900})
        await bill(db, "dlr-DB", synced=[], sync_pending=True)
        await capture.record("report:a", "vin_report", "DA", {"id": "ua"})
        await capture.record("report:b", "vin_report", "DB", {"id": "ub"})
        await _pass(fake)
        return ({c["id"]: c for c in await db.billing_clients.find({}, {"_id": 0}).to_list(None)},
                {r["id"]: r["status"] for r in await charges(db)})

    recs, status = run(monkeypatch, scenario)
    assert recs["dlr-DA"]["lago_error"] == "Lago refused: HTTP 422" and recs["dlr-DA"]["sync_pending"] is True
    assert recs["dlr-DB"]["lago_error"] is None and recs["dlr-DB"]["synced"] == ["dlr-DB"]
    assert status == {"report:a": "pending", "report:b": "sent"} and sorted(fake.events) == ["report:b"]
    assert sync.STATUS["last_pass_ok"] is True


def test_stopping_a_client_sends_its_usage_then_ends_its_subscription(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=[], sync_pending=True)
        await _pass(fake)
        await capture.record("report:late", "vin_report", "DA", {"id": "ua"})
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": False, "sync_pending": True}})
        clients.forget()
        await capture.record("report:after", "vin_report", "DA", {"id": "ua"})     # no longer billed: not recorded
        await _pass(fake)
        return await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0}), await charges(db)

    rec, rows = run(monkeypatch, scenario)
    assert [r["id"] for r in rows] == ["report:late"] and rows[0]["status"] == "sent"
    calls = [(m, p) for m, p, _ in fake.calls]
    assert calls.index(("POST", "/events/batch")) < calls.index(("DELETE", "/subscriptions/sub-dlr-DA"))
    assert "sub-dlr-DA" not in fake.subs and rec["synced"] == [] and rec["sync_pending"] is False


def test_an_ending_is_recorded_before_lago_is_asked_and_confirmed_with_lagos_own_time(monkeypatch):
    """The Balances tab (#1188) waits for the final invoice of every ended subscription. The client keeps one ending per
    subscription lifecycle: written before Lago's DELETE (so a failed DELETE never loses it), kept as it was when that
    DELETE is tried again, and confirmed with Lago's own termination time once it works. A DELETE that fails on the 31st
    and works on the 2nd is confirmed at the 2nd, which the final invoice's period ends at, not at the first attempt."""
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=[], sync_pending=True)
        await _pass(fake)
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": False, "sync_pending": True}})
        clients.forget()
        fake.fail_prefix = "/subscriptions"                 # Lago can't end it this time (the 31st)
        await _pass(fake)
        first = await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0, "ended": 1, "synced": 1})
        fake.fail_prefix, fake.clock = None, lambda: "2027-01-02T08:00:00Z"  # it works on the 2nd
        await _pass(fake)
        after = await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0, "ended": 1, "synced": 1})
        # Restarted, then stopped again with the DELETE failing once: a second lifecycle, so a second ending, once.
        fake.clock = lambda: "2027-01-20T09:00:00Z"
        for active, fail in ((True, None), (False, "/subscriptions"), (False, None)):
            await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": active, "sync_pending": True}})
            clients.forget()
            fake.fail_prefix = fail
            await _pass(fake)
        return first, after, await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0, "ended": 1, "started": 1})

    first, after, again = run(monkeypatch, scenario)
    [asked] = first["ended"]["dlr-DA"]
    assert first["synced"] == ["dlr-DA"] and asked["asked"] and asked["at"] is None  # written before the DELETE that failed
    assert after["ended"]["dlr-DA"] == [{"asked": asked["asked"], "at": "2027-01-02T08:00:00Z"}]  # Lago's time, not ours
    assert after["synced"] == [] and "sub-dlr-DA" not in fake.subs
    one, two = again["ended"]["dlr-DA"]
    assert one == after["ended"]["dlr-DA"][0] and one["asked"] < again["started"]["dlr-DA"] < two["asked"]
    assert two["at"] == "2027-01-20T09:00:00Z" and "sub-dlr-DA" not in fake.subs


def test_a_pass_records_when_it_finished_so_sync_now_can_wait_for_it(monkeypatch):
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        r = await api.post("/api/admin/billing/sync", headers=auth(tokens["admin"]))
        asked = r.json()["requested_at"]
        await _pass(fake)
        st = (await api.get("/api/admin/billing/status", headers=auth(tokens["admin"]))).json()
        return asked, st

    asked, st = _admin_app_scenario(monkeypatch, scenario)
    assert st["last_pass_at"] >= asked and st["last_done_at"] >= st["last_pass_at"] and st["last_pass_ok"] is True


def test_a_stopped_client_keeps_its_subscription_until_every_charge_is_sent(monkeypatch):
    """A pass sends at most MAX_PAGES batches: hitting that limit is not 'all sent', so the subscription waits."""
    _on(monkeypatch)
    monkeypatch.setattr(sync, "MAX_PAGES", 1)
    monkeypatch.setattr(sync, "BATCH_MAX", 1)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=[], sync_pending=True)
        await _pass(fake)
        await capture.record("report:one", "vin_report", "DA", {"id": "ua"})
        await capture.record("report:two", "vin_report", "DA", {"id": "ua"})
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": False, "sync_pending": True}})
        clients.forget()
        await _pass(fake)                       # one charge sent; one left, so the subscription stays
        mid = ("sub-dlr-DA" in fake.subs, await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0}))
        await _pass(fake)                       # the last one sent, then the subscription ends
        return mid, await db.billing_clients.find_one({"id": "dlr-DA"}, {"_id": 0}), await charges(db)

    (sub_mid, rec_mid), rec, rows = run(monkeypatch, scenario)
    assert sub_mid and rec_mid["synced"] == ["dlr-DA"] and rec_mid["sync_pending"] is True
    assert [r["status"] for r in rows] == ["sent", "sent"] and sorted(fake.events) == ["report:one", "report:two"]
    assert "sub-dlr-DA" not in fake.subs and rec["synced"] == [] and rec["sync_pending"] is False


def test_changing_who_pays_ends_the_old_payers_subscription(monkeypatch):
    """Stop, switch the group to per-dealership billing and start again, all before a pass: the group's own subscription
    ends (after its usage is sent) and only the dealerships' remain."""
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group (Pty) Ltd", "dealership_ids": ["DA", "DB"]})
        await bill(db, "grp-G1", mode="group", synced=[], sync_pending=True, billing_email="pay@group.example")
        await _pass(fake)
        await capture.record("report:g", "vin_report", "DA", {"id": "ua"})     # billed to the group
        await db.billing_clients.update_one({"id": "grp-G1"}, {"$set": {"active": False, "sync_pending": True}})
        await db.billing_clients.update_one({"id": "grp-G1"}, {"$set": {"payer_mode": "dealership"}})
        await db.billing_clients.update_one({"id": "grp-G1"}, {"$set": {"active": True, "sync_pending": True}})
        clients.forget()
        await _pass(fake)                       # the group's charge still goes out; its subscription waits for that
        mid = sorted(fake.subs)
        await _pass(fake)
        rec = await db.billing_clients.find_one({"id": "grp-G1"}, {"_id": 0})
        for mode in ("group", "dealership"):    # switched back and forth again: one ending per payer per lifecycle
            await db.billing_clients.update_one({"id": "grp-G1"}, {"$set": {"payer_mode": mode, "sync_pending": True}})
            clients.forget()
            await _pass(fake)
            await _pass(fake)
        switched = await db.billing_clients.find_one({"id": "grp-G1"}, {"_id": 0, "ended": 1, "synced": 1})
        return mid, rec, await charges(db), switched

    mid, rec, rows, switched = run(monkeypatch, scenario)
    assert {p: len(t) for p, t in rec["ended"].items()} == {"grp-G1": 1}  # the old payer's ending, no usage needed (#1188)
    assert {p: len(t) for p, t in switched["ended"].items()} == {"grp-G1": 2, "dlr-DA": 1, "dlr-DB": 1}
    assert sorted(switched["synced"]) == ["dlr-DA", "dlr-DB"]
    assert "sub-grp-G1" in mid and {"sub-dlr-DA", "sub-dlr-DB"} <= set(mid)
    assert sorted(fake.subs) == ["sub-dlr-DA", "sub-dlr-DB"] and sorted(rec["synced"]) == ["dlr-DA", "dlr-DB"]
    assert rec["sync_pending"] is False and fake.events["report:g"]["external_subscription_id"] == "sub-grp-G1"
    assert [r["status"] for r in rows] == ["sent"]


def test_a_lago_that_is_down_never_reaches_a_dealer_and_loses_nothing(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=["dlr-DA"])
        fake.down = True
        order = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=PORSCHE)  # the dealer's request
        await _pass(fake)                                                       # the pass fails quietly
        down = (sync.STATUS["last_pass_ok"], sync.STATUS["circuit"], sync.STATUS["last_error"], await charges(db))
        fake.down, fake.fail_prefix = False, "/events"
        before = len(fake.calls)
        await _pass(fake)                                                       # 5xx: retried 3 times, then the circuit opens
        flaky = (len([1 for m, p, _ in fake.calls[before:] if p == "/events/batch"]), sync.STATUS["circuit"], await charges(db))
        fake.fail_prefix = None
        await _pass(fake)                                                       # back: the queue drains
        return order.status_code, down, flaky, await charges(db), (await db.billing_state.find_one({"_id": "lease"}))["until"]

    order, down, flaky, rows, lease = run(monkeypatch, scenario)
    assert order == 200
    assert down[0] is False and down[1] == "open" and down[2] == "LagoError: ConnectError" and [r["status"] for r in down[3]] == ["pending"]
    assert flaky[0] == 3 and flaky[1] == "open" and [r["status"] for r in flaky[2]] == ["pending"]
    assert [r["status"] for r in rows] == ["sent"] and sync.STATUS["circuit"] == "closed" and lease == ""


def test_a_refused_charge_is_kept_with_the_reason_and_the_rest_are_sent(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=["dlr-DA"])
        for k in ("report:ok1", "report:bad", "report:ok2"):
            await capture.record(k, "vin_report", "DA", {"id": "ua"})
        fake.reject = {"report:bad"}
        await _pass(fake)
        first = {r["id"]: r for r in await charges(db)}
        fake.reject = set()
        # The nightly reconciliation: a refused charge goes back to pending and is sent when Lago accepts it.
        await db.billing_state.update_one({"id": "reconcile"}, {"$set": {"at": (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()}}, upsert=True)
        await _pass(fake)
        return first, {r["id"]: r["status"] for r in await charges(db)}, await sync.counters()

    first, after, counts = run(monkeypatch, scenario)
    assert {k: v["status"] for k, v in first.items()} == {"report:ok1": "sent", "report:bad": "rejected", "report:ok2": "sent"}
    assert first["report:bad"]["reason"] == "code: does_not_exist" and first["report:bad"]["attempts"] == 1
    assert after == {"report:ok1": "sent", "report:bad": "sent", "report:ok2": "sent"} and sorted(fake.events) == sorted(after)
    assert counts["rejected"] == 1 and counts["sent"] >= 3


def test_reconciliation_sends_again_what_lago_lost_and_a_retry_is_not_a_second_charge(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=["dlr-DA"])
        await capture.record("report:k1", "vin_report", "DA", {"id": "ua"})
        await capture.record("report:k2", "vin_report", "DA", {"id": "ua"})
        await _pass(fake)
        # Lago lost one (a restore from a backup); the row says "sent". The next pass within the day leaves it, the
        # reconciliation (once a day) puts it back, and one already there is counted by Lago once.
        del fake.events["report:k1"]
        await _pass(fake)
        none_yet = sorted(fake.events)
        await db.billing_state.update_one({"id": "reconcile"}, {"$set": {"at": (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()}})
        await _pass(fake)
        # A retry whose first answer was lost: the row is pending again though Lago has it.
        await db.billing_charges.update_one({"id": "report:k2"}, {"$set": {"status": "pending"}})
        await _pass(fake)
        return none_yet, await sync.counters(), {r["id"]: r["status"] for r in await charges(db)}

    none_yet, counts, status = run(monkeypatch, scenario)
    assert none_yet == ["report:k2"] and sorted(fake.events) == ["report:k1", "report:k2"]
    assert counts["reconciled"] == 1 and counts["duplicates"] >= 1 and set(status.values()) == {"sent"}


def test_only_one_server_runs_a_pass(monkeypatch):
    _on(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=["dlr-DA"])
        await capture.record("report:k1", "vin_report", "DA", {"id": "ua"})
        until = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
        await db.billing_state.insert_one({"_id": "lease", "id": "lease", "holder": "another-server", "until": until})
        await _pass(fake)
        held = (len(fake.calls), (await charges(db))[0]["status"], sync.STATUS["circuit"])
        await db.billing_state.update_one({"_id": "lease"}, {"$set": {"until": "2000-01-01T00:00:00+00:00"}})  # it ran out
        await _pass(fake)
        return held, (await charges(db))[0]["status"]

    held, after = run(monkeypatch, scenario)
    assert held[:2] == (0, "pending") and "another server" in held[2] and after == "sent"
