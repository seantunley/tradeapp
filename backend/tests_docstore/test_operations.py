from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.auth import require_admin
from routes import operations


def test_metrics_and_snapshot():
    operations._samples.clear()
    try:
        operations.observe(200, 10)
        operations.observe(503, 90)
        assert operations.request_metrics()["errors"] == 1
        assert operations.request_metrics()["p95_ms"] == 90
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
    finally:
        operations._samples.clear()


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
        assert client.get("/operations/deployments").status_code == 403
        assert client.post("/operations/incidents/close-retired",json={"incident_id":"a","reason":"confirmed retired"}).status_code == 403
        app.dependency_overrides[require_admin] = lambda: {"id":"admin","role":"admin"}
        with patch.object(operations, "database_probe", AsyncMock(return_value={"status":"failed"})), patch.object(operations.store,"read",AsyncMock(side_effect=RuntimeError("private"))):
            response = client.get("/operations/snapshot")
            assert response.status_code == 200
            assert response.json()["shared_status"] == "failed"
            assert "private" not in response.text
            assert client.get("/operations/ready").status_code == 503
        monkeypatch.setenv("OPS_DATABASE_URL","unused")
        with patch.object(operations.store,"acknowledge",AsyncMock(return_value=False)):
            assert client.post("/operations/incidents/acknowledge",json={"incident_id":"a"}).status_code == 409


def test_probe_configuration(monkeypatch):
    from core.operations_registry import configured_probes
    monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"billing":"http://example.com"}')
    assert configured_probes() == ({}, True)
    monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"database":"https://example.com"}')
    assert configured_probes() == ({}, True)
    monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"billing":"https://example.com/health"}')
    assert configured_probes() == ({"billing":"https://example.com/health"}, False)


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
