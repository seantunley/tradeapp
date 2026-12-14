"""Operations #1043. Isolated clocks, no provider credentials or external reads."""
import asyncio
import time
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from core import ops_alerts, ops_edge, ops_telemetry, ops_workflows
from routes.operations_thresholds import merged

END = 600_000
TH = merged(None)


def window():
    m = ops_telemetry.Meter(track_workflows=True)
    m.since = m.trends.since = END // 60 - 31
    return m


@pytest.mark.parametrize("count,http,ms,expected", [
    (0, 200, 100, "unknown"),
    (1, 200, 1400, "unknown"),
    (19, 200, 1400, "unknown"),
    (1, 500, 100, "degraded"),
    (4, 500, 100, "degraded"),
    (5, 500, 100, "failed"),
    (20, 200, 1400, "failed"),
    (20, 200, 100, "healthy"),
])
def test_sign_in_node_and_workflow_share_volume_rules(monkeypatch, count, http, ms, expected):
    from routes.operations_insights import measured_statuses

    meter = window()
    monkeypatch.setattr(ops_telemetry, "endpoints", meter)
    for _ in range(count):
        meter.add(ops_workflows.SIGN_IN[2], http, ms, END - 10)
    snap = {"services": [], "api": {"requests": 0}, "database": {"status": "healthy", "latency_ms": 2}}

    def node(minutes):
        return measured_statuses(snap, [], TH, minutes=minutes, now=END + 1)["authentication"]

    sign_in = next(r for r in ops_workflows.workflows(TH, now=END + 1)["rows"] if r["key"] == "sign_in")
    assert node(5)["status"] == node(15)["status"] == sign_in["status"] == expected
    assert (sign_in["p95_ms"] is not None) == (count >= 20)
    if 0 < count < 20:
        assert "too few samples for p95" in node(15)["source"]
    if expected == "healthy":
        meter.since = meter.trends.since = END // 60 - 1
        assert node(15)["status"] == "unknown"
    snap["services"].append({"id": "authentication", "source": "configured HTTPS probe", "status": "failed"})
    assert node(5)["status"] == "failed"


def test_home_samples_require_repeated_failures_and_ignore_server_latency():
    screens = window()
    def home():
        rows = ops_workflows.workflows(TH, client=screens, now=END + 1)["rows"]
        return next(r for r in rows if r["key"] == "home")

    screens.add("web/screen/home/first/failed", 500, 9000, END - 5)
    assert home()["server_errors"] == 1 and home()["status"] == "unknown"
    for _ in range(4):
        screens.add("ios/screen/home/first/failed", 500, 9000, END - 5)
    assert home()["status"] == "degraded"
    for _ in range(996):
        screens.add("android/screen/home/first/ok", 200, 9000, END - 5)
    assert home()["status"] == "unknown" and home()["p95_ms"] > 8000


def test_workflows_merge_histograms_not_percentiles_and_keep_current_minute_out(monkeypatch):
    server, screens = window(), window()
    monkeypatch.setattr(ops_telemetry, "endpoints", server)
    for i in range(20):
        server.add(ops_workflows.SIGN_IN[0], 200, 250, END - 1800)
        server.add(ops_workflows.SIGN_IN[0], 401 if i == 0 else 200, 50, END - 900)
        screens.add("web/screen/home/first/ok", 200, 1150, END - 3)
    server.add(ops_workflows.SIGN_IN[1], 200, 8000, END - 1)
    server.add("GET /api/auth/me", 500, 700, END - 2)
    server.add("POST /api/photo-uploads", 500, 10, END - 10)
    server.add("POST /api/submissions", 200, 10, END - 10)
    server.add(ops_workflows.SIGN_IN[0], 500, 9000, END)
    screens.add("web/screen/home/warm/ok", 200, 15, END - 2)
    r = {x["key"]: x for x in ops_workflows.workflows(TH, client=screens, now=END + 50)["rows"]}
    assert len(r) == 6 and r["home"]["requests"] == 20 and r["home"]["status"] == "unknown"
    assert r["sign_in"]["requests"] == 21 and r["sign_in"]["client_errors"] == 1
    assert r["sign_in"]["server_errors"] == 0 and r["sign_in"]["status"] == "healthy"
    assert abs(r["sign_in"]["p95_ms"] - 50) < 1.1 and abs(r["sign_in"]["previous_ms"] - 250) < 5.1
    assert r["photos"]["p95_ms"] is None and r["photos"]["status"] == "degraded"  # one failure warrants checking
    assert r["get_cover"]["p95_ms"] is None and r["get_cover"]["status"] == "unknown"
    assert r["give_cover"]["requests"] == 0 and r["give_cover"]["p95_ms"] is None
    assert len(r["sign_in"]["series"]) == 15 and r["sign_in"]["series"][-1]["p95_ms"] is None
    assert set(server.trends.minutes[END // 60 - 1]) == {"sign_in", "photos", "get_cover"}
    assert min(server.minutes) > END // 60 - 15  # no extra route history
    server.trends.since = END // 60 - 10
    subset = {x["key"]: x for x in ops_workflows.workflows(TH, now=END)["rows"]}
    assert "home" not in subset and subset["sign_in"]["previous_ms"] is None
    assert not subset["sign_in"]["complete"] and subset["sign_in"]["series"][0]["requests"] is None


def test_refusals_count_once_and_startup_gaps_remain_unknown():
    m = ops_telemetry.Meter(client_errors_fail=True)
    m.since = END // 60 - 2
    for status in (401, 403, 429, 404, 500, 200):
        m.add("A", status, 50, END)
    series = m.series("A", END, minutes=3)
    assert [p["failures"] for p in series] == [None, 0, 4]
    assert series[-1]["server_errors"] == 1 and m.summary(3, END)[0]["failures"] == 4
    assert ops_workflows.severity(dict(requests=40, failures=0, p95_ms=4999), TH) == "degraded"
    assert ops_workflows.severity(dict(requests=40, failures=0, p95_ms=5000), TH) == "failed"


def test_storage_times_logical_operations_and_never_changes_the_outcome(monkeypatch):
    from core.r2 import R2Blobs
    store = object.__new__(R2Blobs)
    monkeypatch.setattr(ops_telemetry, "storage", ops_telemetry.Meter(client_errors_fail=True))
    monkeypatch.setattr(ops_telemetry, "outbound", ops_telemetry.Meter(client_errors_fail=True))
    monkeypatch.setattr(store, "_dispatch", AsyncMock(side_effect=[42, ValueError("private"), asyncio.CancelledError(), 43]))
    assert asyncio.run(store._run(None, "key")) == 42
    with pytest.raises(ValueError, match="private"):
        asyncio.run(store._run(None, "key"))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(store._run(None, "key"))
    rows = ops_telemetry.traffic_rows(5, ops_telemetry.time.time())
    assert len(rows) == 1 and rows[0]["requests"] == 2 and rows[0]["failures"] == 1
    assert ops_telemetry.outbound.summary() == [] and "private" not in str(rows)
    monkeypatch.setattr(ops_telemetry.storage, "add", lambda *a: 1 / 0)
    assert asyncio.run(store._run(None)) == 43


def test_worker_query_bounded_scoped_redacted_and_single_flight(monkeypatch):
    monkeypatch.setattr(ops_edge, "_cache", None)
    monkeypatch.setattr(ops_edge, "_lock", asyncio.Lock())
    monkeypatch.delenv("OPS_CF_ANALYTICS_TOKEN", raising=False)
    assert asyncio.run(ops_edge.worker_metrics()) == {"status": "not_configured"}
    monkeypatch.setenv("OPS_CF_ACCOUNT_ID", "invalid")
    monkeypatch.setenv("OPS_CF_ANALYTICS_TOKEN", "test-only")
    monkeypatch.setenv("OPS_CF_WORKER", "demo")
    assert asyncio.run(ops_edge.worker_metrics()) == {"status": "invalid_configuration"}
    monkeypatch.setenv("OPS_CF_ACCOUNT_ID", "a" * 32)
    calls = []

    async def post(self, url, **kwargs):
        calls.append(kwargs["json"]["variables"])
        assert url == "https://api.cloudflare.com/client/v4/graphql"
        assert kwargs["extensions"]["ops_analytics"] and not self.follow_redirects
        await asyncio.sleep(0)
        if len(calls) > 1:
            raise httpx.TimeoutException("test-only")
        row = {"sum": {"requests": 44, "errors": 2, "subrequests": 15, "extra": "private"},
               "quantiles": {"cpuTimeP99": 1510}}
        return httpx.Response(200, request=httpx.Request("POST", url),
                              json={"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": [row]}]}}})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)

    async def check():
        first, second = await asyncio.gather(ops_edge.worker_metrics(), ops_edge.worker_metrics())
        assert len(calls) == 1 and first == second and calls[0]["name"] == "demo"
        assert first["status"] == "available" and first["cpu_p99_ms"] == 1.51
        assert first["requests"] == 44 and first["errors"] == 2 and first["subrequests"] == 15
        assert "private" not in str(first) and "test-only" not in str(first) and "a" * 32 not in str(first)
        monkeypatch.setenv("OPS_CF_ANALYTICS_TOKEN", "rotated")
        failed = await ops_edge.worker_metrics()
        assert failed["status"] == "unavailable" and "test-only" not in str(failed)
        assert len(calls) == 2
    asyncio.run(check())


def test_worker_response_distinguishes_empty_and_invalid_from_zero():
    def payload(rows):
        return {"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": rows}]}}}
    assert ops_edge._read({"errors": [{"message": "secret"}]}) == {"status": "unavailable"}
    assert ops_edge._read(payload([])) == {"status": "no_data"}
    row = {"sum": {"requests": 0, "errors": 0, "subrequests": 0}}
    assert ops_edge._read(payload([row]))["requests"] == 0
    row["sum"]["requests"] = -1
    assert ops_edge._read(payload([row])) == {"status": "unavailable"}


def test_outbound_kredo_products_count_once_and_last_success_outlives_window(monkeypatch):
    meter = ops_telemetry.Meter(client_errors_fail=True)
    monkeypatch.setattr(ops_telemetry, "outbound", meter)
    monkeypatch.setattr(ops_telemetry, "storage", ops_telemetry.Meter(client_errors_fail=True))
    monkeypatch.setattr(httpx.AsyncClient, "send", httpx.AsyncClient.send)
    ops_telemetry.install_outbound()
    ops_telemetry.install_outbound()

    async def scenario():
        transport = httpx.MockTransport(lambda req: httpx.Response(200))
        async with httpx.AsyncClient(transport=transport, base_url="https://api.kredo.co.za") as api:
            await api.post("/private/client/user/auth")
            await api.post("/public/tu_values?ignored=private")
            await api.post("/public/cartrust_pdf")
            await api.get("https://www.outvin.com/api/v1/vehicle/private")

    asyncio.run(scenario())
    now = ops_telemetry.time.time()
    rows = ops_telemetry.traffic_rows(5, now)
    assert {r["key"]: r["requests"] for r in rows} == {"Kredo": 1, "TransUnion": 1, "CarTrust": 1, "OutVIN": 1}
    assert ops_telemetry.provider("invalid.example", "/public/tu_values") == "Other"
    assert ops_telemetry.provider("api.kredo.co.za", "/public/cartrust_pdf_extra") == "Kredo"
    first = ops_telemetry.provider_successes()
    assert set(first) == {"Kredo", "TransUnion", "CarTrust", "OutVIN"}
    meter.add("TransUnion", 503, 20, now + 60)
    meter.add("CarTrust", 404, 20, now + 60)
    meter.add("private", 200, 10, now + 60)
    assert not ops_telemetry.traffic_rows(5, now + 1200)
    assert ops_telemetry.provider_successes() == first
    monkeypatch.setattr(ops_telemetry, "outbound", ops_telemetry.Meter(client_errors_fail=True))
    assert ops_telemetry.provider_successes() == {}


def test_kredo_outage_and_recovery_stay_together_in_collector(monkeypatch):
    from routes import operations, operations_thresholds

    meter = ops_telemetry.Meter(client_errors_fail=True)
    meter.since = END // 60 - 10
    monkeypatch.setattr(ops_telemetry, "outbound", meter)
    monkeypatch.setattr(ops_telemetry, "storage", ops_telemetry.Meter(client_errors_fail=True))
    monkeypatch.setattr(operations, "time", Mock(wraps=time))
    monkeypatch.setattr(operations_thresholds, "effective", AsyncMock(return_value=(TH, "test")))
    monkeypatch.setattr(operations, "database_probe", AsyncMock(return_value={"status": "healthy", "latency_ms": 1}))
    monkeypatch.setattr(operations, "provider_health", AsyncMock(return_value=[]))
    monkeypatch.setattr(operations, "job_health", lambda: [])
    monkeypatch.setattr(operations, "_cert_hosts", lambda: [])
    paths = ["/private/client/user/auth"] + ["/public/tu_values", "/public/cartrust_pdf"] * 2
    evidence = ops_alerts.Evidence()
    for i, status in enumerate([503, 503, 200, 200]):
        end = END + i * 300
        operations.time.time.return_value = end
        for path in paths:
            meter.add(ops_telemetry.provider("api.kredo.co.za", path, status), status, 100, end - 10)
        # Direct supplier traffic shares a wall row but cannot dilute or clear a gateway outage.
        for _ in range(100):
            meter.add(ops_telemetry.provider("api.transunion.co.za"), 200, 10, end - 10)
        snap = asyncio.run(operations.collect())
        assert {r["key"]: r["requests"] for r in snap["flows"]} == {"Kredo": 5, "TransUnion": 100}
        rows = ops_telemetry.traffic_rows(5, end - 1)
        assert {r["key"]: r["requests"] for r in rows} == {"Kredo": 1, "TransUnion": 102, "CarTrust": 2}
        assert ops_telemetry.traffic_series("TransUnion", end - 1, 5)[-1]["requests"] == 102
        opened, cleared = evidence.update(snap["incidents"], snap["clear"])
        assert ("provider:Kredo" in {r["service"] for r in opened}) == (i == 1)
        assert ("provider:Kredo" in cleared) == (i == 3)


def test_gateway_token_refusal_manual_valuation_and_retry_attribution(monkeypatch):
    meter = ops_telemetry.Meter(client_errors_fail=True)
    monkeypatch.setattr(ops_telemetry, "outbound", meter)
    monkeypatch.setattr(ops_telemetry, "storage", ops_telemetry.Meter(client_errors_fail=True))
    monkeypatch.setattr(httpx.AsyncClient, "send", httpx.AsyncClient.send)
    ops_telemetry.install_outbound()

    async def scenario():
        statuses = iter([401, 200, 200, 200, 401, 200])
        transport = httpx.MockTransport(lambda req: httpx.Response(next(statuses)))
        async with httpx.AsyncClient(transport=transport, base_url="https://api.kredo.co.za") as api:
            await api.post("/public/tu_values")
            await api.post("/private/client/user/auth")
            await api.post("/public/tu_values")
            await api.post("/public/vehicle_value/valuation/value")
            await api.post("/public/cartrust_pdf")
            await api.post("/public/cartrust_pdf")

    asyncio.run(scenario())
    now = time.time()
    rows = ops_telemetry.traffic_rows(5, now)
    assert {r["key"]: (r["requests"], r["failures"]) for r in rows} == {
        "Kredo": (4, 2), "TransUnion": (1, 0), "CarTrust": (1, 0)}
    gateway, = ops_telemetry.gateway_rows(5, now)
    assert (gateway["key"], gateway["requests"], gateway["failures"]) == ("Kredo", 6, 2)
