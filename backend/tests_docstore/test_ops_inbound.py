"""Inbound measurements with isolated meters and a local database for signed webhook replays."""
from types import SimpleNamespace
import time

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from core import ops_telemetry
from core.ops_inbound import Inbound, classify
from routes import operations_insights
from routes.operations_thresholds import merged
from test_api_core import URL, auth, run

TH = merged(None)
NOW = 600_015
CARTRUST = "/api/kredo/cartrust/callback"
LAGO = "/api/billing/lago/webhook"


def test_api_sources_on_the_wall(monkeypatch):
    import server
    from billing import webhooks
    from routes import cartrust

    counter = Inbound()
    monkeypatch.setattr(server, "inbound", counter)
    monkeypatch.setattr(operations_insights, "inbound", counter)
    for name in ("modules", "endpoints", "outbound", "storage"):
        monkeypatch.setattr(ops_telemetry, name, ops_telemetry.Meter())
    monkeypatch.setattr(webhooks.config, "webhook_key", lambda: "")
    monkeypatch.setattr(cartrust, "_callback_ips", lambda: set())
    monkeypatch.setattr(cartrust, "_callback_secret", lambda: "test")
    app = FastAPI()
    app.middleware("http")(server._operations_metrics)
    router = APIRouter(prefix="/api")
    router.include_router(cartrust.router)
    app.include_router(router)
    app.include_router(webhooks.router)

    @app.get("/api/example")
    @app.get("/api/operations/example")
    def example():
        return {}

    with TestClient(app) as client:
        for os in ("ios", "android"):
            assert client.get("/api/example", headers={"X-TradeApp-Platform": os}).is_success
        web = {"sec-fetch-site": "same-origin", "sec-fetch-mode": "cors"}
        assert client.get("/api/example", headers=web).is_success
        assert client.get("/api/operations/example", headers=web).is_success
        assert client.post(CARTRUST, json={}, headers={"X-TradeApp-Platform": "ios"}).is_client_error
        assert client.post(LAGO, headers=web).status_code == 503
        assert client.get("/api/example").is_success

    snap = {"services": [], "api": {"requests": 0}, "database": {"status": "healthy", "latency_ms": 2},
            "instance": {"id": "here"}, "observed_at": "now"}
    graph = operations_insights.topology_reading(snap, TH, 5, detail=True, wall=True)
    traffic = graph["traffic"]
    sources = traffic["sources"]
    assert traffic["inbound"]["requests"] == 6
    assert {k: r["requests"] for k, r in sources.items()} == {"web": 1, "mobile": 2, "webhooks": 2}
    assert all(len(s["history"]) == len(traffic["series"]["api"]) == 15 for s in sources.values())
    assert "home" not in sources["web"]
    assert sources["mobile"]["breakdown"]["ios"]["requests"] == 1
    assert sources["mobile"]["breakdown"]["android"]["requests"] == 1
    assert sources["webhooks"]["breakdown"]["cartrust"]["client_errors"] == 1
    assert sources["webhooks"]["breakdown"]["cartrust"]["unverified_4xx"] == 1
    assert sources["webhooks"]["breakdown"]["cartrust"]["status"] == "unknown"
    assert sources["webhooks"]["breakdown"]["lago"]["server_errors"] == 1
    nodes = {node["id"]: node for node in graph["nodes"]}
    assert nodes["webhooks"]["status"] == "degraded"
    assert "1 API request" in nodes["web"]["source"]


@pytest.mark.skipif(not URL, reason="requires local PostgreSQL")
def test_signed_replays_reach_the_admin_snapshot_once_per_attempt(monkeypatch):
    import server
    from billing import webhooks
    from routes import cartrust
    from test_billing_payments import KEY, sign
    from test_cartrust_callback_hardening import BODY, signed_headers

    counter = Inbound()
    monkeypatch.setattr(server, "inbound", counter)
    monkeypatch.setattr(operations_insights, "inbound", counter)
    for name in ("modules", "endpoints", "outbound", "storage"):
        monkeypatch.setattr(ops_telemetry, name, ops_telemetry.Meter())
    monkeypatch.setenv("KREDO_CALLBACK_SECRET", "api-key")
    monkeypatch.delenv("KREDO_CARTRUST_SKIP_HMAC", raising=False)
    monkeypatch.delenv("KREDO_CALLBACK_IPS", raising=False)
    monkeypatch.setenv("LAGO_WEBHOOK_HMAC_KEY", KEY)

    async def scenario(api, tokens, db):
        # Billing is optional on the real server. Mount its actual receiver under the same
        # metrics middleware in isolation without changing the shared server's routes.
        app = FastAPI()
        app.middleware("http")(server._operations_metrics)
        app.include_router(webhooks.router)

        async def snapshot():
            response = await api.get("/api/operations/snapshot?wall=true", headers=auth(tokens["admin"]))
            assert response.status_code == 200
            return response.json()["topology"]["traffic"]["sources"]["webhooks"]

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as lago:
            body = b'{"webhook_type":"test.delivery"}'
            for client, path, data, headers in (
                (api, CARTRUST, BODY, signed_headers(cartrust)),
                (lago, LAGO, body, sign(body)),
            ):
                first = await client.post(path, content=data, headers=headers)
                again = await client.post(path, content=data, headers=headers)
                assert first.status_code == again.status_code == 200
                assert not first.json().get("duplicate")
                assert again.json() == {"ok": True, "duplicate": True}

            hooks = await snapshot()
            assert hooks["requests"] == 4 and hooks["duplicates"] == 2
            for row in hooks["breakdown"].values():
                assert row["requests"] == 2 and row["duplicates"] == 1
                assert row["server_errors"] == row["client_errors"] == 0
            assert await db.cartrust_unmatched_callbacks.count_documents({}) == 1
            assert await db.billing_webhook_deliveries.count_documents({}) == 1

            bad = b"not json"
            for client, path, headers in (
                (api, CARTRUST, signed_headers(cartrust, body=bad)),
                (lago, LAGO, sign(bad)),
            ):
                assert (await client.post(path, content=bad)).status_code == 401
                assert (await client.post(path, content=bad, headers=headers)).status_code == 400
            hooks = await snapshot()
            assert hooks["requests"] == 8 and hooks["duplicates"] == 2
            for row in hooks["breakdown"].values():
                assert row["client_errors"] == 2 and row["unverified_4xx"] == 1
                assert row["status"] == "degraded"

    run(monkeypatch, scenario)


def test_public_4xx_cannot_change_health_latency_or_dilute_real_failures():
    counter = Inbound()
    counter.meter.since = NOW // 60 - 100
    request = SimpleNamespace(method="POST", headers={}, scope={})
    for _ in range(100):
        for status in (400, 401, 403, 413):
            counter.record(request, CARTRUST, [], status, 10_000, NOW)
    hooks = counter.readings(5, NOW, TH, history=5)["webhooks"]
    assert hooks["status"] == "unknown" and hooks["p95_ms"] is None
    assert hooks["requests"] == hooks["unverified_4xx"] == hooks["client_errors"] == 400
    assert hooks["history"][-1] == 400 and hooks["per_minute"] == 80
    counter.record(request, CARTRUST, [], 503, 80, NOW)
    assert counter.readings(5, NOW, TH)["webhooks"]["status"] == "degraded"
    for _ in range(19):
        counter.record(request, CARTRUST, [], 200, 80, NOW)
    hooks = counter.readings(5, NOW, TH)["webhooks"]
    assert hooks["status"] in ("degraded", "failed") and 78 < hooks["p95_ms"] < 82
    for _ in range(20):
        counter.record(request, LAGO, [], 200, 90, NOW)
        counter.record(request, LAGO, [], 401, 10_000, NOW)
    lago = counter.readings(5, NOW, TH, history=5)["webhooks"]["breakdown"]["lago"]
    assert lago["status"] == "healthy" and 88 < lago["p95_ms"] < 92


def test_only_fixed_labels_and_matched_posts():
    for path in (CARTRUST, LAGO):
        assert classify("GET", path, {"x-tradeapp-platform": "ios"}, []) == "other"
        assert classify("OPTIONS", path, {"x-session-transport": "cookie"}, []) == "other"
    assert classify("POST", "", {"x-tradeapp-platform": "android"}, []) == "other"
    assert classify("GET", "/api/x", {"x-tradeapp-platform": "webhooks"}, []) == "other"
    assert classify("GET", "/api/x", {"authorization": "Bearer something"}, []) == "other"
    bearer = {"authorization": "Bearer example"}
    assert classify("GET", "/api/x", {**bearer, "user-agent": "TradeAPP/42 CFNetwork/1"}, []) == "ios"
    assert classify("GET", "/api/x", {**bearer, "user-agent": "okhttp/4.12"}, []) == "android"
    assert classify("GET", "/api/x", {"user-agent": "okhttp/4.12"}, []) == "other"
    assert classify("GET", "/api/x", {"x-session-transport": "cookie"}, []) == "web"
    assert classify("GET", "/api/x", {"origin": "https://app"}, ["https://app"]) == "web"


def test_retries_partial_minutes_quiet_windows_and_sampled_home():
    counter = Inbound()
    counter.meter.since = NOW // 60 - 2
    req = SimpleNamespace(method="POST", headers={}, scope={"state": {"webhook_duplicate": True}})
    counter.record(req, CARTRUST, [], 200, 10, NOW - 60)
    req.scope.clear()
    counter.record(req, LAGO, [], 401, 20, NOW)
    hooks = counter.readings(5, NOW, TH, history=5)["webhooks"]
    assert hooks["history"] == [None, None, None, 1, 1]
    assert hooks["requests"] == 2 and hooks["duplicates"] == 1 and hooks["client_errors"] == 1
    assert hooks["breakdown"]["cartrust"]["duplicates"] == 1
    assert hooks["status"] == "unknown" and hooks["p95_ms"] is None and not hooks["complete"]
    assert hooks["unverified_4xx"] == 1
    now = NOW + 960
    samples = ops_telemetry.Meter()
    req.headers = {"x-session-transport": "cookie"}
    for _ in range(20):
        counter.record(req, "/api/example", [], 200, 85, now)
        samples.add("web/screen/home/first/ok", 200, 800, now)
    rows = counter.readings(5, now, TH, history=15, client=samples)
    assert rows["webhooks"]["history"] == [0] * 15 and rows["webhooks"]["duplicates"] == 0
    assert rows["webhooks"]["last_at"] == time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(NOW))
    assert rows["webhooks"]["status"] == "unknown" and rows["webhooks"]["complete"]
    assert rows["web"]["status"] == "healthy" and rows["web"]["per_minute"] == 4
    assert 80 < rows["web"]["p95_ms"] < 90
    assert 780 < rows["web"]["home"]["p95_ms"] < 820
    assert rows["mobile"]["home"]["samples"] == 0


def test_busy_healthy_source_cannot_mask_a_failing_peer():
    counter = Inbound()
    counter.meter.since = NOW // 60 - 100
    for _ in range(500):
        counter.meter.add("ios", 200, 10, NOW)
    for _ in range(5):
        counter.meter.add("android", 503, 10, NOW)
    mobile = counter.readings(5, NOW, TH, history=15)["mobile"]
    assert mobile["status"] == "failed"
    assert mobile["breakdown"]["ios"]["status"] == "healthy"
    assert mobile["breakdown"]["android"]["status"] == "failed"
