"""Inbound source measurements for the operations wall, with no database or network."""
from types import SimpleNamespace
import time

from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from core import ops_telemetry
from core.ops_inbound import Inbound, classify
from routes import operations_insights
from routes.operations_thresholds import merged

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
    assert sources["webhooks"]["breakdown"]["lago"]["server_errors"] == 1
    nodes = {node["id"]: node for node in graph["nodes"]}
    assert nodes["webhooks"]["status"] == "degraded"
    assert "1 API request" in nodes["web"]["source"]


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
    assert hooks["status"] == "degraded" and hooks["p95_ms"] is None and not hooks["complete"]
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
