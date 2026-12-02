import ssl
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
    assert ops_tls.client_tls(connection(verified=False))["status"] == "fail"
    assert ops_tls.client_tls(connection(encrypted=False))["status"] == "fail"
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
    incidents, clear = evaluate(ops_tls.client_tls(connection(encrypted=False)))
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
