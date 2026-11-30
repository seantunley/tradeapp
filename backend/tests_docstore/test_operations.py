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
