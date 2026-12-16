import ssl
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from core import ops_jobs, ops_tls, ops_alerts
from routes.operations_thresholds import merged


class Transport:
    def __init__(self, tls):
        self.tls = tls

    def is_closing(self):
        return False

    def get_extra_info(self, name):
        assert name == "ssl_object"
        return self.tls


def connection(verified=True, encrypted=True):
    tls = SimpleNamespace(version=lambda: "TLSv1.3",
                          cipher=lambda: ("TLS_AES_256_GCM_SHA384", "TLSv1.3", 256),
                          context=SimpleNamespace(check_hostname=verified,
                                                  verify_mode=ssl.CERT_REQUIRED if verified else ssl.CERT_NONE))
    return SimpleNamespace(_transport=Transport(tls if encrypted else None))


def test_proxy_tls_is_not_overridden_by_postgresql_session():
    assert ops_tls.client_tls(connection())["status"] == "ok"
    assert ops_tls.server_tls({"ssl": False, "version": None, "cipher": None})["status"] == "provider"
    assert ops_tls.server_tls(None)["status"] == "not_measured"
    assert ops_tls.client_tls(connection(verified=False), required=True)["status"] == "fail"
    assert ops_tls.client_tls(connection(encrypted=False), required=True)["status"] == "fail"
    assert ops_tls.client_tls(None)["status"] == "not_measured"


def test_transport_alert_and_latency_denominator():
    def evaluate(tls):
        return ops_alerts.evaluate(db={"status": "healthy", "latency_ms": 5, "tls": tls},
                                   api={"requests": 11, "errors": 0, "p95_ms": 1055,
                                        "slowest_route": {"key": "POST /api/auth/login", "requests": 1, "p95_ms": 1100}},
                                   probes=[], jobs=[], flows=[], th=merged(None))
    incidents, clear = evaluate(ops_tls.client_tls(connection()))
    assert "database_tls" in clear
    assert any("11 requests" in i["message"] and "POST /api/auth/login" in i["message"] for i in incidents)
    incidents, clear = evaluate(ops_tls.client_tls(connection(encrypted=False), required=True))
    assert any(i["service"] == "database_tls" and i["severity"] == "P1" for i in incidents)
    assert "database_tls" not in clear
    _, clear = evaluate(ops_tls.client_tls(None))
    assert "database_tls" not in clear


def test_worker_success_not_replaced_by_failed_run(monkeypatch):
    monkeypatch.setattr(ops_jobs, "_readings", {})
    ops_jobs.start("example")
    assert ops_jobs.reading("example")["in_progress"]
    ops_jobs.finish("example", 900, backlog=0)
    success = ops_jobs.reading("example")["last_success"]
    ops_jobs.start("example")
    ops_jobs.finish("example", 900, error="RuntimeError", backlog=None)
    reading = ops_jobs.reading("example")
    assert reading["last_success"] == success
    assert reading["last_error"] == "RuntimeError"
    assert reading["backlog"] is None and reading["next_run"]


def test_tls_exemption_clears_obsolete_incident_after_confirmation(monkeypatch):
    for mode, host in [("development", "db.example"), ("production", "127.0.0.1"),
                       ("production", "localhost"), ("production", "[::1]")]:
        monkeypatch.setenv("APP_ENV", mode)
        monkeypatch.setenv("DATABASE_URL", f"postgresql://u:p@{host}/db")
        tls = ops_tls.client_tls(connection(encrypted=False))
        assert tls["status"] == "not_required"
        incidents, clear = ops_alerts.evaluate(db={"status": "healthy", "tls": tls},
                                               api={}, probes=[], jobs=[], flows=[], th=merged(None))
        assert not any(i["service"] == "database_tls" for i in incidents)
        assert "database_tls" in clear
        evidence = ops_alerts.Evidence()
        failure = {"service": "database_tls", "observation": "old-1"}
        evidence.update([failure], {})
        opened, _ = evidence.update([{**failure, "observation": "old-2"}], {})
        assert opened
        assert evidence.update([], {"database_tls": "new-1"})[1] == []
        assert evidence.update([], {"database_tls": "new-2"})[1] == ["database_tls"]
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@db.example/db?sslmode=verify-full")
    assert ops_tls.client_tls(connection(encrypted=False))["status"] == "fail"


def test_worker_hung_or_overdue_is_not_healthy():
    now = datetime.now(timezone.utc)
    old = (now - timedelta(hours=36)).isoformat()
    future = (now + timedelta(minutes=15)).isoformat()
    base = {"id": "collector", "status": "running", "last_success": old, "interval_seconds": 900}
    hung = {**base, "in_progress": True, "last_attempt": old}
    overdue = {**base, "in_progress": False, "next_run": old}
    good = {**base, "in_progress": False, "next_run": future}
    disabled = {"id": "trash_retention", "status": "disabled"}
    for row in (hung, overdue):
        assert ops_jobs.assess(row, now)[0] == "failed"
        incidents, clear = ops_alerts.evaluate(db={}, api={}, probes=[], jobs=[row, disabled], flows=[], th=merged(None))
        assert any(i["service"] == "job:collector" for i in incidents)
        assert "job:collector" not in clear
    assert ops_jobs.service_health([good, disabled], now) == "healthy"
    assert ops_jobs.service_health([disabled], now) == "unknown"


def test_job_evidence_is_independent_consecutive_and_uses_the_current_error():
    evidence = ops_alerts.Evidence()
    now = datetime.now(timezone.utc)
    healthy = {"id": "billing", "status": "running", "last_success": now.isoformat(),
               "interval_seconds": 60, "next_run": (now + timedelta(minutes=1)).isoformat()}
    failure = {**healthy, "last_error": "LagoError: HTTP 404"}
    unknown = {"id": "other", "status": "running"}

    def observe(n, *jobs):
        return evidence.update(*ops_alerts.evaluate(db={}, api={}, probes=[], jobs=list(jobs), flows=[],
                                                    th=merged(None), reading=str(n)))

    assert observe(1, failure, unknown) == ([], [])
    assert observe(1, failure, unknown) == ([], [])
    opened, _ = observe(2, failure, unknown)
    assert opened[0]["service"] == "job:billing"
    assert observe(3, {**failure, "last_error": "Timeout"}, unknown)[0][0]["message"] == "billing (Timeout)"
    assert observe(4, healthy, unknown) == ([], [])
    assert observe(5, {"id": "billing", "status": "running"}, unknown) == ([], [])
    assert observe(6, healthy, unknown) == ([], [])
    assert observe(6, healthy, unknown) == ([], [])
    assert observe(7, healthy, unknown) == ([], ["job:billing"])
    other = {**unknown, "status": "failed", "error": "KeyError"}
    assert observe(8, failure, other) == ([], [])
    assert observe(9, healthy, other)[0][0]["service"] == "job:other"
    opened, cleared = observe(10, healthy, other)
    assert [item["service"] for item in opened] == ["job:other"] and cleared == ["job:billing"]

