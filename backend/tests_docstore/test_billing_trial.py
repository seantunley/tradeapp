"""Lago billing trial (#328): off by default and never on the commercial service; a no-charge contract checked
against Lago before anything is sent; usage read from the audit trail (delivered orders only), allowlisted, once per
record, under a lease, with a forward-only cursor, a durable ledger of refused events and a daily reconciliation;
a Lago outage never reaches the app; webhooks signed and kept once per body; status for admins only.
Lago is mocked (httpx.MockTransport); nothing leaves the machine."""
import asyncio
import base64
import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI

import docstore
import governance
from billing_trial import client as lago_client, config, install, sync, webhooks
from billing_trial import routes as _routes  # noqa: F401  imported now, so use_test_db points its `db` at each test's
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
SECRET = "test-hmac-key"
ORG = "org-trial"


def _env(monkeypatch, **extra):
    from core import config as app
    monkeypatch.setattr(app, "APP_STAGE", "development")
    for k, v in {"LAGO_TRIAL_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "test-api-key",
                 "LAGO_TRIAL_ORGANIZATION_ID": ORG, "LAGO_WEBHOOK_HMAC_KEY": SECRET, "LAGO_TRIAL_DEALERSHIPS": "DA",
                 **extra}.items():
        monkeypatch.setenv(k, v)


def _fresh_status(monkeypatch):
    monkeypatch.setattr(sync, "STATUS", {"last_pass_at": None, "last_pass_ok": None, "circuit": "closed",
                                         "last_error": None})
    monkeypatch.setattr(sync, "_last_log", {"at": 0.0})
    monkeypatch.setattr(sync, "SETTLE_S", 0)  # entries written a moment ago count
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)


def no_charge_plan() -> dict:
    return {"code": "tradeapp_trial", "amount_cents": 0, "amount_currency": "ZAR", "minimum_commitment": None,
            "fixed_charges": [], "usage_thresholds": [], "applicable_usage_thresholds": [], "taxes": [],
            "charges": [{"billable_metric_code": c, "charge_model": "standard", "properties": {"amount": "0"},
                         "min_amount_cents": 0, "filters": [], "taxes": []} for c in config.METRIC_CODES]}


class FakeLago:
    """A Lago that keeps each transaction_id once (as Lago does), answers the contract reads with a no-charge set-up
    unless told otherwise, refuses the events in `reject`, and raises ConnectError while `down`."""

    def __init__(self):
        self.calls, self.down, self.events, self.reject = [], False, {}, set()
        self.org_id, self.plan = ORG, no_charge_plan()
        self.customer = {"email": None, "billing_configuration": {"payment_provider": None}}
        self.sub = {"plan_code": "tradeapp_trial", "plan_amount_cents": 0}
        self.usage = {"amount_cents": 0, "total_amount_cents": 0}

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("refused")
        path, body = request.url.path.removeprefix("/api/v1"), json.loads(request.content or b"{}")
        self.calls.append((request.method, path, body, request.headers.get("authorization")))
        if request.method == "GET":
            if path == "/organizations":
                return httpx.Response(200, json={"organization": {"lago_id": self.org_id, "name": "Trial"}})
            if path.startswith("/plans/"):
                return httpx.Response(200, json={"plan": self.plan})
            if path.endswith("/current_usage"):
                return httpx.Response(200, json={"customer_usage": self.usage})
            if path.startswith("/customers/"):
                return httpx.Response(200, json={"customer": self.customer})
            if path.startswith("/subscriptions/"):
                return httpx.Response(200, json={"subscription": self.sub})
        if path == "/events/batch":
            events = body["events"]
            bad = {str(i): {"code": ["does_not_exist"]} for i, e in enumerate(events) if e["transaction_id"] in self.reject}
            bad = bad or {str(i): {"transaction_id": ["value_already_exist"]} for i, e in enumerate(events)
                          if e["transaction_id"] in self.events}
            if bad:
                return httpx.Response(422, json={"status": 422, "code": "validation_errors", "error_details": bad})
            self.events.update({e["transaction_id"]: e for e in events})
        return httpx.Response(200, json={})

    def lago(self):
        return lago_client.Lago("https://lago.test", "test-api-key", transport=httpx.MockTransport(self.handler))

    def posts(self):
        return [p for m, p, _, _ in self.calls if m == "POST"]


async def _pass(fake):
    async with fake.lago() as lago:
        await sync.run_pass(lago)


def test_off_by_default_and_never_on_the_commercial_service(monkeypatch):
    for k in ("LAGO_TRIAL_ENABLED", "LAGO_API_URL", "LAGO_API_KEY", "LAGO_TRIAL_ORGANIZATION_ID"):
        monkeypatch.delenv(k, raising=False)
    import server
    assert not [p for p in server.app.openapi()["paths"] if "billing-trial" in p]
    assert not [h for h in server.app.router.on_startup if "billing_trial" in getattr(h, "__module__", "")]  # no loop
    for env in ({}, {"LAGO_TRIAL_ENABLED": "true", "LAGO_API_URL": "https://lago.test"},
                {"LAGO_TRIAL_ENABLED": "false", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "k"}):
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        app = FastAPI()
        assert install(app, set()) is False
        assert not app.router.on_startup and not app.openapi()["paths"]

    async def scenario(api, tokens, db):
        status = await api.get("/api/admin/billing-trial/status", headers=auth(tokens["admin"]))
        hook = await api.post("/api/billing-trial/lago/webhooks", content=b"{}")
        return status.status_code, hook.status_code

    status, hook = run(monkeypatch, scenario)
    assert status == 404 and hook in (404, 405)

    from core import config as app
    _env(monkeypatch)
    assert config.enabled() is True
    monkeypatch.delenv("LAGO_TRIAL_ORGANIZATION_ID")
    assert config.enabled() is False  # no organisation to check the key against
    _env(monkeypatch)
    monkeypatch.setattr(app, "_HOSTED", True)
    monkeypatch.setattr(app, "APP_STAGE", "production")
    assert config.enabled() is False  # the commercial service: never
    monkeypatch.setattr(app, "APP_STAGE", "development")
    assert config.enabled() is True  # the hosted development site


@pytest.mark.parametrize("url,ok", [
    ("https://lago.example", True), ("https://lago.example:8443/", True),
    ("http://lago.example", False), ("https://user:pw@lago.example", False), ("https://lago.example/api/v1", False),
    ("https://lago.example?x=1", False), ("https://lago.example#f", False), ("https://", False),
    ("https://lago.example:99999", False), ("lago.example", False), ("", False)])
def test_only_a_plain_https_address_is_used(monkeypatch, url, ok):
    monkeypatch.setenv("LAGO_API_URL", url)
    assert bool(config.api_url()) is ok


def test_usage_counts_delivered_orders_once_each_for_allowlisted_dealerships(monkeypatch):
    _env(monkeypatch)
    _fresh_status(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # the audit trail, as at server start
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"email": "boss@a.example", "phone": "0821234567",
                                                                "vat_number": "4123456789", "owner_name": "Ann Owner"}})
        await _pass(fake)  # first pass: sets up DA in Lago, and the cursor at the end of the trail
        start = await sync.cursor()
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA", "dealer_id": "ua"})
        await db.submissions.insert_one({"id": "s2", "dealership_id": "DB", "dealer_id": "ub"})  # not allowlisted
        await db.submissions.update_one({"id": "s1"}, {"$set": {"status": "x"}})  # an update isn't a new submission
        # A vehicle report: processing, then delivered (counted once); another that failed and went to the trash.
        await db.report_orders.insert_one({"id": "r1", "dealership_id": "DA", "type": "outvin_spec", "status": "processing"})
        await db.report_orders.update_one({"id": "r1"}, {"$set": {"status": "delivered"}})
        await db.report_orders.update_one({"id": "r1"}, {"$set": {"status": "delivered", "note": "x"}})
        await db.report_orders.insert_one({"id": "r2", "dealership_id": "DA", "type": "outvin_spec", "status": "processing"})
        await db.report_orders.delete_one({"id": "r2"})
        await db.report_orders.insert_one({"id": "r3", "dealership_id": "DA", "type": "kredo_vin_history",
                                           "status": "delivered"})  # delivered at once (routes/kredo_vin_history.py)
        # A VIN report: pending, then completed; another that failed.
        await db.vin_report_orders.insert_one({"id": "v1", "dealership_id": "DA", "report_type": "kredo_vin", "status": "pending"})
        await db.vin_report_orders.update_one({"id": "v1"}, {"$set": {"status": "completed"}})
        await db.vin_report_orders.insert_one({"id": "v2", "dealership_id": "DA", "report_type": "kredo_vin", "status": "pending"})
        await db.vin_report_orders.update_one({"id": "v2"}, {"$set": {"status": "failed"}})
        await db.cover_offers.insert_one({"id": "c1", "agent_dealership_id": "DA", "submission_id": "s2", "status": "active"})
        await _pass(fake)
        after = await sync.cursor()
        posts = len(fake.posts())
        await _pass(fake)  # nothing new: no more POSTs
        top = (await sync._fetch("SELECT max(seq) AS seq FROM {tbl}"))[0]["seq"]
        return start, after, top, posts, len(fake.posts()), await sync.counters()

    start, after, top, posts, posts_later, counts = run(monkeypatch, scenario)
    assert fake.calls[0][:2] == ("GET", "/organizations")  # the contract is checked before anything is sent
    assert fake.posts() == ["/customers", "/subscriptions", "/events/batch"] and posts == posts_later
    assert all(a == "Bearer test-api-key" for *_, a in fake.calls)
    customer = next(b for m, p, b, _ in fake.calls if p == "/customers")["customer"]
    assert customer == {"external_id": "DA", "name": "A Motors", "currency": "ZAR", "country": "ZA"}  # nothing personal
    subscription = next(b for m, p, b, _ in fake.calls if p == "/subscriptions")["subscription"]
    started = subscription.pop("subscription_at")
    assert subscription == {"external_customer_id": "DA", "plan_code": "tradeapp_trial", "external_id": "trial-DA"}
    # It starts no later than any event sent for it: Lago ignores events dated before a subscription's start.
    assert all(datetime.fromisoformat(started.replace("Z", "+00:00")).timestamp() <= e["timestamp"]
               for e in fake.events.values())
    assert {t: e["code"] for t, e in fake.events.items()} == {
        "submissions:s1": "submission_created", "report_orders:r1": "vehicle_report_ordered",
        "report_orders:r3": "vehicle_report_ordered", "vin_report_orders:v1": "vin_report_ordered",
        "cover_offers:c1": "cover_placed"}  # DB's car, the failed orders and the repeat update are not usage
    assert fake.events["report_orders:r1"]["properties"] == {"report_type": "outvin_spec"}
    assert fake.events["vin_report_orders:v1"]["properties"] == {"report_type": "kredo_vin"}
    # Millisecond timestamps: a whole second could fall just before a subscription made in the same second.
    assert all(e["external_subscription_id"] == "trial-DA" and isinstance(e["timestamp"], float)
               for e in fake.events.values())
    assert start < after <= top
    assert counts["sent"] == 5 and sync.STATUS["circuit"] == "closed"


def test_a_real_report_order_is_metered_only_when_delivered(monkeypatch):
    """Through the real route: a failed OutVIN lookup is moved to the trash and isn't usage; the retry that
    delivers is."""
    import services.outvin_client as outvin
    _env(monkeypatch, LAGO_TRIAL_DEALERSHIPS="DB")
    _fresh_status(monkeypatch)
    fake = FakeLago()
    answers = [{"status": "error", "error": "vendor down"},
               {"status": "ok", "make": "VW", "options": [{"code": "PJ4", "description": "Alloy wheels"}]}]

    async def lookup(_vin):
        return answers.pop(0)
    monkeypatch.setattr(outvin, "fetch_outvin_spec", lookup)

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await _pass(fake)
        url, h = "/api/submissions/sub-b/reports", auth(tokens["b"])
        failed = (await api.post(url, headers=h, json={"type": "outvin_spec"})).status_code
        delivered = (await api.post(url, headers=h, json={"type": "outvin_spec"})).status_code
        await _pass(fake)
        return failed, delivered

    failed, delivered = run(monkeypatch, scenario)
    assert (failed, delivered) == (502, 200)
    assert [(e["code"], e["properties"]) for e in fake.events.values()] == [
        ("vehicle_report_ordered", {"report_type": "outvin_spec"})]


def test_lago_down_raises_nothing_keeps_the_cursor_and_opens_the_circuit(monkeypatch):
    _env(monkeypatch)
    _fresh_status(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await _pass(fake)
        start = await sync.cursor()
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA", "dealer_id": "ua"})
        fake.down = True
        await _pass(fake)  # must not raise
        down = (await sync.cursor(), dict(sync.STATUS))
        fake.down = False
        await _pass(fake)
        return start, down, await sync.cursor(), dict(sync.STATUS), await sync.counters()

    start, (cursor_down, status_down), cursor_up, status_up, counts = run(monkeypatch, scenario)
    assert cursor_down == start
    assert status_down["circuit"] == "open" and status_down["last_pass_ok"] is False
    assert status_down["last_error"] == "LagoError: ConnectError"
    assert cursor_up > start and status_up["circuit"] == "closed" and counts["sent"] == 1
    assert list(fake.events) == ["submissions:s1"]


def test_a_lago_set_up_that_could_charge_sends_nothing(monkeypatch):
    """The no-charge contract, checked on every pass against what Lago actually has: a priced plan, a charge, a fixed
    charge, another organisation's key, a customer Lago could email or collect from, another plan, or any amount."""
    _env(monkeypatch)
    _fresh_status(monkeypatch)
    breaks = {
        "plan amount": lambda f: f.plan.update(amount_cents=10000),
        "charge price": lambda f: f.plan["charges"][0]["properties"].update(amount="5"),
        "charge minimum": lambda f: f.plan["charges"][0].update(min_amount_cents=100),
        "graduated charge": lambda f: f.plan["charges"][0].update(charge_model="graduated"),
        "extra charge": lambda f: f.plan["charges"].append({**f.plan["charges"][0], "billable_metric_code": "other"}),
        "fixed charge": lambda f: f.plan.update(fixed_charges=[{"code": "fee"}]),
        "commitment": lambda f: f.plan.update(minimum_commitment={"amount_cents": 100}),
        "taxes": lambda f: f.plan.update(taxes=[{"code": "vat"}]),
        "charges hidden": lambda f: f.plan.pop("charges"),
        "other organisation": lambda f: setattr(f, "org_id", "org-live"),
        "customer email": lambda f: f.customer.update(email="boss@a.example"),
        "payment provider": lambda f: f.customer["billing_configuration"].update(payment_provider="stripe"),
        "other plan": lambda f: f.sub.update(plan_code="pro"),
        "usage amount": lambda f: f.usage.update(amount_cents=500, total_amount_cents=575),
    }

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await _pass(FakeLago())  # set up, cursor placed
        start = await sync.cursor()
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA", "dealer_id": "ua"})
        seen = {}
        for name, breaking in breaks.items():
            fake = FakeLago()
            breaking(fake)
            await _pass(fake)
            seen[name] = (fake.posts(), sync.STATUS["circuit"], sync.STATUS["last_error"], await sync.cursor())
        good = FakeLago()
        await _pass(good)
        return start, seen, list(good.events)

    start, seen, sent_when_good = run(monkeypatch, scenario)
    for name, (posts, circuit, error, cursor) in seen.items():
        assert posts == [] and circuit == "refused" and error.startswith("Refused: ") and cursor == start, name
    assert sent_when_good == ["submissions:s1"]


def test_one_server_at_a_time_and_the_cursor_only_moves_forward(monkeypatch):
    _env(monkeypatch)
    _fresh_status(monkeypatch)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        soon = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
        await db[sync.STATE].insert_one({"_id": "lease", "id": "lease", "holder": "another-server", "until": soon})
        await _pass(fake)
        held = (len(fake.calls), await sync.cursor())
        await db[sync.STATE].update_one({"_id": "lease"}, {"$set": {"until": "2000-01-01T00:00:00+00:00"}})  # expired
        await _pass(fake)
        top = await sync.cursor()
        await sync._save_cursor(top - 1)  # a slower server finishing an older page
        lease = await db[sync.STATE].find_one({"_id": "lease"}, {"_id": 0})
        return held, top, await sync.cursor(), lease

    (calls, cursor), top, after, lease = run(monkeypatch, scenario)
    assert calls == 0 and cursor is None  # the other server's pass: this one did nothing
    assert top is not None and after == top
    assert lease["holder"] == sync.HOLDER and lease["until"] == ""  # taken over once expired, released after


def test_an_entry_that_commits_behind_the_cursor_is_sent_by_the_reconciliation(monkeypatch):
    _env(monkeypatch)
    _fresh_status(monkeypatch)
    monkeypatch.setattr(sync, "RECONCILE_EVERY_S", 0)
    fake = FakeLago()

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await _pass(fake)
        inserted, gate = asyncio.Event(), asyncio.Event()

        async def slow():  # a transaction still open while a pass reads
            async with docstore.transaction(db):
                await db.submissions.insert_one({"id": "late", "dealership_id": "DA", "dealer_id": "ua"})
                inserted.set()
                await gate.wait()
        task = asyncio.create_task(slow())
        await inserted.wait()
        await db.submissions.insert_one({"id": "early", "dealership_id": "DA", "dealer_id": "ua"})
        await _pass(fake)
        before_commit = (list(fake.events), await sync.cursor())
        gate.set()
        await task
        seqs = {r["entity_id"]: r["seq"] for r in await sync._fetch(
            "SELECT seq, doc->>'entity_id' AS entity_id FROM {tbl} WHERE doc->>'collection' = 'submissions'"
            " AND doc->>'op' = 'insert'")}
        await _pass(fake)
        return before_commit, seqs, list(fake.events), await sync.counters()

    (sent_before, cursor), seqs, sent, counts = run(monkeypatch, scenario)
    assert seqs["late"] < seqs["early"] <= cursor  # it really did commit behind the cursor
    assert sent_before == ["submissions:early"]
    assert sent == ["submissions:early", "submissions:late"] and counts["reconciled"] == 1


def test_refused_events_are_kept_and_retried_and_bulk_writes_are_not_lost_silently(monkeypatch):
    _env(monkeypatch)
    _fresh_status(monkeypatch)
    fake = FakeLago()
    fake.reject = {"submissions:s1"}

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await _pass(fake)  # also the first reconciliation: it only places its mark
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA", "dealer_id": "ua"})
        await db.submissions.insert_one({"id": "s2", "dealership_id": "DA", "dealer_id": "ua"})
        await db.submissions.insert_many([{"id": f"b{i}", "dealership_id": "DA"} for i in range(governance.BULK_THRESHOLD + 1)])
        await _pass(fake)
        first = (await db[sync.REJECTED].find({}, {"_id": 0}).to_list(None), await sync.counters())
        fake.reject = set()  # fixed in Lago
        monkeypatch.setattr(sync, "RECONCILE_EVERY_S", 0)  # a day later
        await _pass(fake)
        return first, await db[sync.REJECTED].find({}, {"_id": 0}).to_list(None), await sync.counters()

    (ledger, counts), ledger_after, counts_after = run(monkeypatch, scenario)
    refused = next(r for r in ledger if r["status"] == "open")
    assert refused["id"] == "submissions:s1" and refused["reason"] == "code: does_not_exist"
    assert refused["event"]["external_subscription_id"] == "trial-DA" and refused["attempts"] == 1
    omitted = next(r for r in ledger if r["status"] == "omitted")
    assert omitted["reason"] == "bulk insert of submissions: not metered"
    assert (counts["sent"], counts["rejected"], counts["omitted"]) == (1, 1, 1)  # s2 went; s1 kept; the bulk seen
    assert {r["id"]: r["status"] for r in ledger_after}["submissions:s1"] == "resolved"
    assert counts_after["retried"] == 1 and counts_after["omitted"] == 1  # each bulk write counted once
    assert set(fake.events) == {"submissions:s1", "submissions:s2"}


def _lago(handler):
    return lago_client.Lago("https://lago.test", "k", transport=httpx.MockTransport(handler))


def test_events_lago_already_has_are_not_new_and_refused_ones_come_back_with_the_reason():
    """A batch re-sent after a crash: Lago refuses the whole batch (422) naming the duplicates; the rest is re-sent."""
    seen = []

    def handler(request):
        events = json.loads(request.content)["events"]
        seen.append([e["transaction_id"] for e in events])
        if len(seen) == 1:
            return httpx.Response(422, json={"status": 422, "code": "validation_errors", "error_details": {
                "0": {"transaction_id": ["value_already_exist"]}, "2": {"timestamp": ["invalid_format"]}}})
        return httpx.Response(200, json={})

    async def go():
        async with _lago(handler) as lago:
            return await lago.send_events([{"transaction_id": t} for t in ("a", "b", "c")])

    assert asyncio.run(go()) == (1, 1, [({"transaction_id": "c"}, "timestamp: invalid_format")])
    assert seen == [["a", "b", "c"], ["b"]]


def test_a_retry_whose_first_answer_was_lost_counts_once(monkeypatch):
    """The first POST reached Lago but its answer timed out: the retry finds every event already there."""
    stored = set()

    def handler(request):
        events = json.loads(request.content)["events"]
        if not stored:
            stored.update(e["transaction_id"] for e in events)
            raise httpx.ReadTimeout("answer lost")
        return httpx.Response(422, json={"error_details": {
            str(i): {"transaction_id": ["value_already_exist"]} for i, _ in enumerate(events)}})

    async def go():
        async with _lago(handler) as lago:
            return await lago.send_events([{"transaction_id": t} for t in ("a", "b")])

    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    assert asyncio.run(go()) == (0, 2, [])


def test_setup_creates_metrics_and_a_no_charge_plan_once_and_refuses_a_priced_one(capsys):
    from billing_trial import setup_lago
    have, posts = {"/organizations": {"organization": {"lago_id": ORG, "name": "Trial"}}}, []

    def handler(request):
        path = request.url.path.removeprefix("/api/v1")
        if request.method == "GET":
            return httpx.Response(200, json=have[path]) if path in have else httpx.Response(404, json={})
        body = json.loads(request.content)
        posts.append((path, body))
        root = next(iter(body))
        code = body[root]["code"]
        stored = {**body[root], "lago_id": f"id-{code}"}
        if root == "plan":
            stored["charges"] = [{"billable_metric_code": c["billable_metric_id"].removeprefix("id-"), "charge_model":
                                  c["charge_model"], "properties": c["properties"], "min_amount_cents": 0, "filters": []}
                                 for c in body[root]["charges"]]
        have[f"/{root}s/{code}"] = {root: stored}
        return httpx.Response(200, json=have[f"/{root}s/{code}"])

    async def go():
        results = []
        for _ in range(2):
            async with _lago(handler) as lago:
                results.append(await setup_lago.setup(lago))
        have["/plans/tradeapp_trial"]["plan"]["amount_cents"] = 9900  # priced by hand in Lago
        async with _lago(handler) as lago:
            results.append(await setup_lago.setup(lago))
        return results

    assert asyncio.run(go()) == [True, True, False]
    assert [p for p, _ in posts] == ["/billable_metrics"] * 4 + ["/plans"]  # later runs create nothing
    assert all(b["billable_metric"]["aggregation_type"] == "count_agg" for _, b in posts[:4])
    plan = posts[4][1]["plan"]
    assert (plan["code"], plan["interval"], plan["amount_cents"], plan["amount_currency"]) == ("tradeapp_trial", "monthly", 0, "ZAR")
    assert len(plan["charges"]) == 4 and all(c["properties"] == {"amount": "0"} and c["charge_model"] == "standard"
                                             for c in plan["charges"])
    out = capsys.readouterr().out
    assert f"LAGO_TRIAL_ORGANIZATION_ID={ORG}" in out and "REFUSED: plan amount is not 0" in out
    assert "k" not in out.split()


def test_setup_refuses_an_address_that_is_not_https(monkeypatch, capsys):
    from billing_trial import setup_lago
    monkeypatch.setenv("LAGO_API_KEY", "k")
    monkeypatch.setenv("LAGO_API_URL", "http://lago.example")
    assert asyncio.run(setup_lago.main()) == 2  # nothing sent: the key would travel unencrypted


def _signed(body: bytes, key: str = SECRET, unique: str = "wh-1", algo: str = "hmac") -> dict:
    sig = base64.b64encode(hmac.new(key.encode(), body, hashlib.sha256).digest()).decode()
    return {"X-Lago-Signature": sig, "X-Lago-Signature-Algorithm": algo, "X-Lago-Unique-Key": unique,
            "Content-Type": "application/json"}


def _trial_app(monkeypatch):
    _env(monkeypatch)
    monkeypatch.setattr(governance, "NOT_AUDITED", set(governance.NOT_AUDITED))  # install adds to it; restored after
    app = FastAPI()
    assert install(app, set()) is True and len(app.router.on_startup) == 1
    assert sorted(app.openapi()["paths"]) == ["/api/admin/billing-trial/status", "/api/billing-trial/lago/webhooks"]
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


def test_webhook_signature_replay_and_size(monkeypatch):
    body = json.dumps({"webhook_type": "invoice.created", "object_type": "invoice", "organization_id": "org",
                       "invoice": {"lago_id": "inv-1", "customer": {"email": "a@b.example"}}}).encode()

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        trial = _trial_app(monkeypatch)
        url = "/api/billing-trial/lago/webhooks"
        try:
            codes = {
                "valid": (await trial.post(url, content=body, headers=_signed(body))).json(),
                "retry": (await trial.post(url, content=body, headers=_signed(body))).json(),
                # The key isn't signed: the same captured body under a new key is still the same webhook.
                "new key": (await trial.post(url, content=body, headers=_signed(body, unique="wh-forged"))).json(),
                "wrong key": (await trial.post(url, content=body, headers=_signed(body, key="other"))).status_code,
                "tampered": (await trial.post(url, content=body + b" ", headers=_signed(body))).status_code,
                "jwt": (await trial.post(url, content=body, headers=_signed(body, algo="jwt"))).status_code,
                "unsigned": (await trial.post(url, content=body, headers={"X-Lago-Unique-Key": "wh-2"})).status_code,
                "too big": (await trial.post(url, content=b"x" * (webhooks.MAX_BYTES + 1),
                                             headers=_signed(b"x" * (webhooks.MAX_BYTES + 1), unique="wh-3"))).status_code,
                "no key": (await trial.post(url, content=body, headers={**_signed(body), "X-Lago-Unique-Key": ""})).status_code,
            }
        finally:
            await trial.aclose()
        stored = await db[webhooks.COLL].find({}, {"_id": 0}).to_list(None)
        old = (datetime.now(timezone.utc) - timedelta(days=webhooks.RETAIN_DAYS + 1)).isoformat()
        await db[webhooks.COLL].update_many({}, {"$set": {"received_at": old}})
        await webhooks.prune()
        audited = await db.audit_events.count_documents({"collection": webhooks.COLL})
        return codes, stored, await db[webhooks.COLL].count_documents({}), audited

    codes, stored, left, audited = run(monkeypatch, scenario)
    assert codes["valid"] == {"ok": True, "duplicate": False}
    assert codes["retry"] == codes["new key"] == {"ok": True, "duplicate": True}
    assert codes["wrong key"] == codes["tampered"] == codes["jwt"] == codes["unsigned"] == 401
    assert codes["too big"] == 413 and codes["no key"] == 400
    assert len(stored) == 1
    assert set(stored[0]) == {"id", "unique_key", "webhook_type", "object_type", "lago_id", "received_at"}
    assert stored[0]["id"] == hashlib.sha256(body).hexdigest() and stored[0]["unique_key"] == "wh-1"
    assert (stored[0]["webhook_type"], stored[0]["object_type"], stored[0]["lago_id"]) == ("invoice.created", "invoice", "inv-1")
    assert left == 0 and audited == 0  # pruned after RETAIN_DAYS, and never copied onto the audit trail


def test_status_is_admin_only_not_cached_and_holds_no_secrets(monkeypatch):
    _fresh_status(monkeypatch)

    async def scenario(api, tokens, db):
        trial = _trial_app(monkeypatch)
        url = "/api/admin/billing-trial/status"
        try:
            return ((await trial.get(url)).status_code, (await trial.get(url, headers=auth(tokens["a"]))).status_code,
                    await trial.get(url, headers=auth(tokens["admin"])))
        finally:
            await trial.aclose()

    anon, dealer, admin = run(monkeypatch, scenario)
    assert anon == 401 and dealer == 403 and admin.status_code == 200
    assert admin.headers["cache-control"] == "no-store"
    body = admin.json()
    assert body["enabled"] is True and body["allowlist_size"] == 1 and body["circuit"] == "closed"
    assert {"cursor", "last_pass_at", "last_error", "recent_webhooks", "rejected_open", "last_reconciled_at",
            *sync.COUNTERS} <= set(body)
    assert "test-api-key" not in admin.text and SECRET not in admin.text and "lago.test" not in admin.text
