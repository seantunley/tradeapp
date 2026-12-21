from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.auth import require_admin
from routes import operations


def test_metrics_and_snapshot():
    """The API figures are the last complete minute, exact past any number of requests (the old 2000-sample buffer
    silently dropped the rest); a minute before the server started is unknown, not zero."""
    import time
    from core import ops_telemetry
    meter, saved = ops_telemetry.Meter(), ops_telemetry.endpoints
    now = time.time()
    meter.since = int(now // 60) - 5
    ops_telemetry.endpoints = meter
    try:
        last = (int(now // 60) - 1) * 60 + 1
        for i in range(5000):
            meter.add("GET /api/x", 503 if i < 3 else 200, 10 if i < 4900 else 90, now=last)
        meter.add("GET /api/x", 200, 5, now=now)  # this minute: not counted until it is complete
        got = operations.request_metrics(now)
        assert (got["requests"], got["errors"]) == (5000, 3) and abs(got["p95_ms"] - 10) < 0.3
        meter.since = int(now // 60) - 1
        assert operations.request_metrics(now)["requests"] is None
        app = FastAPI()
        app.include_router(operations.router)
        with TestClient(app) as client:
            assert client.get("/operations/snapshot").status_code == 401
            app.dependency_overrides[require_admin] = lambda: {"role": "admin"}
            with patch.object(operations, "database_probe", AsyncMock(return_value={"status": "failed"})):
                response = client.get("/operations/snapshot")
                assert response.status_code == 200
                assert "no-store" in response.headers["cache-control"]
                assert response.json()["controls"]["mode"] == "read_only"
                assert response.json()["incidents"][0]["service"] == "database"
                timings = "/operations/snapshot?database_timings=true"
                assert "database_timings" not in client.get(timings).json()
                app.dependency_overrides[require_admin] = lambda: {"role": "admin", "security_operator": True}
                assert "database_timings" not in client.get("/operations/snapshot").json()
                measured = client.get(timings)
                assert "no-store" in measured.headers["cache-control"]
                assert "recent_acquire_failures" in measured.json()["database_timings"]
    finally:
        ops_telemetry.endpoints = saved


def test_store_failure_and_authorization(monkeypatch):
    from fastapi import HTTPException
    app = FastAPI()
    app.include_router(operations.router)
    with TestClient(app) as client:
        assert client.post("/operations/incidents/acknowledge", json={"incident_id":"a"}).status_code == 401
        def dealer():
            raise HTTPException(403)
        app.dependency_overrides[require_admin] = dealer
        assert client.get("/operations/history").status_code == 403
        assert client.get("/operations/deployments").status_code == 404  # the Vercel inventory is gone (#1265)
        assert client.post("/operations/incidents/close-retired",json={"incident_id":"a","reason":"confirmed retired"}).status_code == 403
        app.dependency_overrides[require_admin] = lambda: {"id":"admin","role":"admin"}
        with patch.object(operations, "database_probe", AsyncMock(return_value={"status":"failed"})), patch.object(operations.store,"read",AsyncMock(side_effect=RuntimeError("private"))):
            response = client.get("/operations/snapshot")
            assert response.status_code == 200
            assert response.json()["shared_status"] == "failed"
            assert "private" not in response.text  # readiness has its own tests (test_operations_status)
        monkeypatch.setenv("OPS_DATABASE_URL","unused")
        app.dependency_overrides[require_admin] = lambda: {"id":"admin","role":"admin","security_operator":True}
        with patch.object(operations.store,"acknowledge",AsyncMock(return_value=False)):
            # No current operator row or session behind this override: refused on the locked re-check (the full
            # path, 200/409, is test_operations_status.test_acknowledging_needs_an_operator_and_a_note_and_is_recorded).
            assert client.post("/operations/incidents/acknowledge",json={"incident_id":"a","note":"on it"}).status_code == 403


def test_probe_configuration(monkeypatch):
    from core.operations_registry import configured_probes
    monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"vendor":"http://example.com"}')
    assert configured_probes() == ({}, True)
    monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"database":"https://example.com"}')
    assert configured_probes() == ({}, True)
    monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"vendor":"https://example.com/health"}')
    assert configured_probes() == ({"vendor":"https://example.com/health"}, False)


def test_job_health_counts_only_exceptions_as_failures():
    """A task that returned normally (e.g. trash retention with TRASH_RETENTION_DAYS=0, the default) or was cancelled
    is stopped, not failed; only one that ended with an exception is failed."""
    import asyncio
    from routes import operations

    async def run():
        async def forever():
            await asyncio.sleep(3600)

        async def returns():
            return None

        async def raises():
            raise RuntimeError("boom")
        tasks = {"running": asyncio.create_task(forever()), "returned": asyncio.create_task(returns()),
                 "raised": asyncio.create_task(raises()), "cancelled": asyncio.create_task(forever())}
        tasks["cancelled"].cancel()
        await asyncio.sleep(0.05)
        saved = dict(operations._jobs)
        operations._jobs.clear()
        try:
            for name, task in tasks.items():
                operations.register_job(name, task)
            return {j["id"]: j["status"] for j in operations.job_health()}
        finally:
            operations._jobs.clear()
            operations._jobs.update(saved)
            tasks["running"].cancel()

    assert asyncio.run(run()) == {"running": "running", "returned": "stopped", "raised": "failed", "cancelled": "stopped"}


def test_topology_statuses_come_from_what_is_measured():
    """A provider card is coloured by its measured calls (or says there were none), never "not monitored" when
    calls were measured; the API and database say what their status rests on; a failing probe still wins."""
    from routes.operations_insights import measured_statuses
    from routes.operations_thresholds import merged
    th = merged(None)
    row = lambda key, n, e4=0, e5=0, p95=200, refused=0: {"key": key, "requests": n, "client_errors": e4,  # noqa: E731
                                                          "server_errors": e5, "p95_ms": p95, "failures": e5 + refused}
    snap = {"api": {"requests": None, "errors": None, "p95_ms": None},
            "database": {"status": "healthy", "latency_ms": 3.2},
            "services": [{"id": "api", "status": "unknown"}, {"id": "database", "status": "healthy"},
                         {"id": "email", "status": "failed", "source": "configured HTTPS probe"},
                         {"id": "ai", "status": "unknown", "source": "not monitored"}]}
    out = measured_statuses(snap, [row("Kredo", 90), row("TransUnion", 10, e5=1), row("OpenAI", 10, e4=3, refused=3),
                                   row("E-mail", 5)], th)
    # The card takes its worst provider: TransUnion 1 of 10 (10%) is failing although Kredo, busier, is fine.
    assert out["vehicle_reports"]["status"] == "failed"
    assert "Kredo 0 of 90 failed (healthy)" in out["vehicle_reports"]["source"]
    assert "TransUnion 1 of 10 failed (failed)" in out["vehicle_reports"]["source"]
    assert measured_statuses(snap, [row("Kredo", 90)], th)["vehicle_reports"]["status"] == "healthy"
    assert out["ai"]["status"] == "failed"                       # 3 of 10 refused (401/403/429 count; 404 would not)
    assert out["email"]["status"] == "failed" and "health probe failed" in out["email"]["source"]
    assert out["push"] == {"status": "unknown", "source": "no calls in the last 5 minutes"}
    assert out["api"]["source"].startswith("no app requests") and out["database"]["source"].startswith("Database probe")
    slow = measured_statuses(snap, [row("Kredo", 20, p95=3000)], th)
    assert slow["vehicle_reports"]["status"] == "degraded"       # nothing failed, but past the 2 s warning level


def test_unconfigured_health_checks_never_construct_http_client(monkeypatch):
    import asyncio
    from core import operations_registry as registry

    monkeypatch.setattr(registry, "_cache", None)
    monkeypatch.delenv("OPS_HEALTH_ENDPOINTS", raising=False)
    with patch.object(registry.httpx, "AsyncClient") as client:
        readings = asyncio.run(registry.provider_health())
        assert readings and all(row["status"] in ("unknown", "planned") for row in readings)
        client.assert_not_called()


def test_live_snapshot_starts_independent_probes_together(monkeypatch):
    import asyncio

    async def run():
        from core import recovery_status
        from routes import operations_thresholds
        from fastapi import Response

        started = set()
        ready = asyncio.Event()

        def probe(name, reading):
            async def read():
                started.add(name)
                if len(started) == 5:
                    ready.set()
                await asyncio.wait_for(ready.wait(), timeout=1)
                if name == "shared":
                    raise TimeoutError()
                return reading
            return read

        monkeypatch.setattr(operations_thresholds, "effective", probe("thresholds", (operations_thresholds.merged(None), {})))
        monkeypatch.setattr(operations, "database_probe", probe("db", {"status": "failed"}))
        monkeypatch.setattr(operations, "provider_health", probe("providers", []))
        monkeypatch.setattr(recovery_status, "configured", lambda: True)
        monkeypatch.setattr(recovery_status, "reading", probe("backup", {"id": "backups", "status": "unknown"}))
        monkeypatch.setattr(operations.store, "read", probe("shared", None))
        result = await operations.snapshot(Response(), {"security_operator": True})
        assert result["shared_status"] == "failed"
        assert result["controls"]["can_acknowledge"] is False
        assert result["services"][-1]["id"] == "backups"

    asyncio.run(run())
