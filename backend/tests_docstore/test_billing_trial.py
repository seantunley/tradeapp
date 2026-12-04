"""Lago billing trial (#328): off by default; usage read from the audit trail, allowlisted, idempotent and sent only
when Lago accepts it; a Lago outage never reaches the app; webhooks signed and kept once; status for admins only.
Lago is mocked (httpx.MockTransport); nothing leaves the machine."""
import asyncio
import base64
import hashlib
import hmac
import json

import httpx
import pytest
from fastapi import FastAPI

import docstore
import governance
from billing_trial import client as lago_client, install, sync, webhooks
from billing_trial import routes as _routes  # noqa: F401  imported now, so use_test_db points its `db` at each test's
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
SECRET = "test-hmac-key"


def _env(monkeypatch, **extra):
    for k, v in {"LAGO_TRIAL_ENABLED": "true", "LAGO_API_URL": "http://lago.test", "LAGO_API_KEY": "test-api-key",
                 "LAGO_WEBHOOK_HMAC_KEY": SECRET, "LAGO_TRIAL_DEALERSHIPS": "DA", **extra}.items():
        monkeypatch.setenv(k, v)


def _fresh_status(monkeypatch):
    monkeypatch.setattr(sync, "STATUS", {"last_pass_at": None, "last_pass_ok": None, "sent": 0, "failed": 0,
                                         "circuit": "closed", "last_error": None})
    monkeypatch.setattr(sync, "_last_log", {"at": 0.0})
    monkeypatch.setattr(sync, "SETTLE_S", 0)  # entries written a moment ago count
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)


class FakeLago:
    """Records every call; answers 200, or raises ConnectError while `down`."""

    def __init__(self):
        self.calls, self.down = [], False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("refused")
        self.calls.append((request.url.path, json.loads(request.content or b"{}"), request.headers.get("authorization")))
        return httpx.Response(200, json={})

    def lago(self):
        return lago_client.Lago("http://lago.test", "test-api-key", transport=httpx.MockTransport(self.handler))

    def paths(self):
        return [p for p, _, _ in self.calls]


async def _pass(fake):
    async with fake.lago() as lago:
        await sync.run_pass(lago)


def test_off_by_default(monkeypatch):
    for k in ("LAGO_TRIAL_ENABLED", "LAGO_API_URL", "LAGO_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    import server
    assert not [p for p in server.app.openapi()["paths"] if "billing-trial" in p]
    assert not [h for h in server.app.router.on_startup if "billing_trial" in getattr(h, "__module__", "")]  # no loop
    for env in ({}, {"LAGO_TRIAL_ENABLED": "true", "LAGO_API_URL": "http://lago.test"},
                {"LAGO_TRIAL_ENABLED": "false", "LAGO_API_URL": "http://lago.test", "LAGO_API_KEY": "k"}):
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


def test_pass_maps_allowlisted_usage_and_moves_the_cursor_on_success(monkeypatch):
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
        await db.submissions.update_one({"id": "s1"}, {"$set": {"status": "x"}})  # an update isn't usage
        await db.report_orders.insert_one({"id": "r1", "dealership_id": "DA", "type": "outvin_spec"})
        await db.vin_report_orders.insert_one({"id": "v1", "dealership_id": "DA", "report_type": "kredo_vin"})
        await db.cover_offers.insert_one({"id": "c1", "agent_dealership_id": "DA", "submission_id": "s2"})
        audit = await db.audit_events.find({"op": "insert", "entity_id": {"$in": ["s1", "r1", "v1", "c1"]}},
                                           {"_id": 0, "id": 1, "entity_id": 1}).to_list(None)
        await _pass(fake)
        after = await sync.cursor()
        await _pass(fake)  # nothing new: no calls
        top = (await sync._fetch("SELECT max(seq) AS seq FROM {tbl}"))[0]["seq"]
        return start, after, top, {a["entity_id"]: a["id"] for a in audit}

    start, after, top, audit_ids = run(monkeypatch, scenario)
    assert fake.paths() == ["/api/v1/customers", "/api/v1/subscriptions", "/api/v1/events/batch"]
    assert all(a == "Bearer test-api-key" for _, _, a in fake.calls)
    customer = fake.calls[0][1]["customer"]
    assert customer == {"external_id": "DA", "name": "A Motors", "currency": "ZAR", "country": "ZA"}  # nothing personal
    subscription = fake.calls[1][1]["subscription"]
    started = subscription.pop("subscription_at")
    assert subscription == {"external_customer_id": "DA", "plan_code": "tradeapp_trial", "external_id": "trial-DA"}
    # It starts no later than any event sent for it: Lago ignores events dated before a subscription's start.
    from datetime import datetime
    assert all(datetime.fromisoformat(started.replace("Z", "+00:00")).timestamp() <= e["timestamp"]
               for e in fake.calls[2][1]["events"])
    events = {e["transaction_id"]: e for e in fake.calls[2][1]["events"]}
    assert set(events) == set(audit_ids.values())  # transaction_id = the audit entry's id; DB's car is not sent
    by_entity = {k: events[v] for k, v in audit_ids.items()}
    assert {k: e["code"] for k, e in by_entity.items()} == {
        "s1": "submission_created", "r1": "vehicle_report_ordered", "v1": "vin_report_ordered", "c1": "cover_placed"}
    assert by_entity["r1"]["properties"] == {"report_type": "outvin_spec"}
    assert by_entity["v1"]["properties"] == {"report_type": "kredo_vin"}
    # Millisecond timestamps: a whole second could fall just before a subscription made in the same second.
    assert all(e["external_subscription_id"] == "trial-DA" and isinstance(e["timestamp"], float) for e in events.values())
    assert start < after and after <= top
    assert sync.STATUS["sent"] == 4 and sync.STATUS["circuit"] == "closed"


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
        return start, down, await sync.cursor(), dict(sync.STATUS)

    start, (cursor_down, status_down), cursor_up, status_up = run(monkeypatch, scenario)
    assert cursor_down == start
    assert status_down["circuit"] == "open" and status_down["last_pass_ok"] is False
    assert status_down["last_error"] == "LagoError: ConnectError" and status_down["sent"] == 0
    assert cursor_up > start and status_up["circuit"] == "closed" and status_up["sent"] == 1
    assert fake.paths()[-1] == "/api/v1/events/batch"


def test_events_lago_already_has_count_as_sent():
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
        async with lago_client.Lago("http://lago.test", "k", transport=httpx.MockTransport(handler)) as lago:
            return await lago.send_events([{"transaction_id": t} for t in ("a", "b", "c")])

    assert asyncio.run(go()) == (2, 1)  # a (already there) and b accepted, c rejected
    assert seen == [["a", "b", "c"], ["b"]]


def test_setup_creates_metrics_and_a_no_charge_plan_once(capsys):
    from billing_trial import setup_lago
    have, posts = {}, []

    def handler(request):
        path = request.url.path.removeprefix("/api/v1")
        if request.method == "GET":
            return httpx.Response(200, json=have[path]) if path in have else httpx.Response(404, json={})
        body = json.loads(request.content)
        posts.append((path, body))
        root = next(iter(body))
        code = body[root]["code"]
        have[f"/{root}s/{code}"] = {root: {"lago_id": f"id-{code}", "code": code}}
        return httpx.Response(200, json=have[f"/{root}s/{code}"])

    async def go():
        for _ in range(2):
            async with lago_client.Lago("http://lago.test", "k", transport=httpx.MockTransport(handler)) as lago:
                await setup_lago.setup(lago)

    asyncio.run(go())
    assert [p for p, _ in posts] == ["/billable_metrics"] * 4 + ["/plans"]  # the second run creates nothing
    assert all(b["billable_metric"]["aggregation_type"] == "count_agg" for _, b in posts[:4])
    plan = posts[4][1]["plan"]
    assert (plan["code"], plan["interval"], plan["amount_cents"], plan["amount_currency"]) == ("tradeapp_trial", "monthly", 0, "ZAR")
    assert len(plan["charges"]) == 4 and all(c["properties"] == {"amount": "0"} and c["charge_model"] == "standard"
                                             for c in plan["charges"])
    assert "k" not in capsys.readouterr().out.split()


def _signed(body: bytes, key: str = SECRET, unique: str = "wh-1", algo: str = "hmac") -> dict:
    sig = base64.b64encode(hmac.new(key.encode(), body, hashlib.sha256).digest()).decode()
    return {"X-Lago-Signature": sig, "X-Lago-Signature-Algorithm": algo, "X-Lago-Unique-Key": unique,
            "Content-Type": "application/json"}


def _trial_app(monkeypatch):
    _env(monkeypatch)
    app = FastAPI()
    assert install(app, set()) is True and len(app.router.on_startup) == 1
    assert sorted(app.openapi()["paths"]) == ["/api/admin/billing-trial/status", "/api/billing-trial/lago/webhooks"]
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


def test_webhook_signature_replay_and_size(monkeypatch):
    body = json.dumps({"webhook_type": "invoice.created", "object_type": "invoice", "organization_id": "org",
                       "invoice": {"lago_id": "inv-1", "customer": {"email": "a@b.example"}}}).encode()

    async def scenario(api, tokens, db):
        trial = _trial_app(monkeypatch)
        url = "/api/billing-trial/lago/webhooks"
        try:
            codes = {
                "valid": (await trial.post(url, content=body, headers=_signed(body))).json(),
                "replay": (await trial.post(url, content=body, headers=_signed(body))).json(),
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
        return codes, await db[webhooks.COLL].find({}, {"_id": 0}).to_list(None)

    codes, stored = run(monkeypatch, scenario)
    assert codes["valid"] == {"ok": True, "duplicate": False}
    assert codes["replay"] == {"ok": True, "duplicate": True}
    assert codes["wrong key"] == codes["tampered"] == codes["jwt"] == codes["unsigned"] == 401
    assert codes["too big"] == 413 and codes["no key"] == 400
    assert len(stored) == 1
    assert set(stored[0]) == {"id", "webhook_type", "object_type", "lago_id", "received_at"}
    assert (stored[0]["webhook_type"], stored[0]["object_type"], stored[0]["lago_id"]) == ("invoice.created", "invoice", "inv-1")


def test_status_is_admin_only_and_holds_no_secrets(monkeypatch):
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
    body = admin.json()
    assert body["enabled"] is True and body["allowlist_size"] == 1 and body["circuit"] == "closed"
    assert {"cursor", "last_pass_at", "sent", "failed", "last_error", "recent_webhooks"} <= set(body)
    assert "test-api-key" not in admin.text and SECRET not in admin.text and "lago.test" not in admin.text


def test_a_production_server_needs_https_to_lago(monkeypatch):
    from billing_trial import config
    _env(monkeypatch, APP_ENV="production", LAGO_API_URL="http://lago.example")
    assert config.enabled() is False  # the API key would travel unencrypted
    monkeypatch.setenv("LAGO_API_URL", "https://lago.example")
    assert config.enabled() is True
