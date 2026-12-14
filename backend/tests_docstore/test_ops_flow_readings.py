"""Operations #1043. Isolated clocks, no provider credentials or external reads."""
import asyncio
from unittest.mock import AsyncMock

import httpx
import pytest

from core import ops_edge, ops_telemetry, ops_workflows
from routes.operations_thresholds import merged

END = 600_000
TH = merged(None)


def window():
    m = ops_telemetry.Meter(track_workflows=True)
    m.since = m.trends.since = END // 60 - 31
    return m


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
    assert ops_workflows.severity(dict(requests=40, failures=0, p95_ms=6000), TH) == "failed"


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
