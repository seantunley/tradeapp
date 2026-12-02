import pytest

from core import economy
from docstore import _tls_options


def test_economy_defaults_and_reversal(monkeypatch):
    monkeypatch.delenv("APP_ECONOMY_MODE", raising=False)
    monkeypatch.setenv("BILLING_SCHEDULER_INTERVAL_SECONDS", "7200")
    assert economy.pool_options() == {"min_size": 1}
    assert economy.billing_interval() == 900
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert economy.pool_options() == {"min_size": 0, "max_inactive_connection_lifetime": 60}
    assert economy.billing_interval() == 7200
    monkeypatch.delenv("BILLING_SCHEDULER_INTERVAL_SECONDS")
    assert economy.billing_interval() == 3600
    monkeypatch.setenv("APP_ENV", "production")
    tls = _tls_options("postgresql://u:p@db.example/db?sslmode=verify-full")["ssl"]
    assert tls.check_hostname
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert economy.billing_interval() == 900 and economy.pool_options() == {"min_size": 1}


def test_invalid_economy_settings_fail_closed(monkeypatch):
    monkeypatch.setenv("APP_ECONOMY_MODE", "typo")
    with pytest.raises(RuntimeError):
        economy.enabled()
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    for invalid in ("0", "86401", "invalid"):
        monkeypatch.setenv("BILLING_SCHEDULER_INTERVAL_SECONDS", invalid)
        with pytest.raises(RuntimeError):
            economy.billing_interval()


def test_passive_collector_never_queries_primary_or_active_provider_probes(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    from core import config
    from routes import operations as ops, operations_thresholds as thresholds
    from routes.operations_insights import measured_statuses

    async def run():
        monkeypatch.setattr(config, "APP_ECONOMY_MODE", True)
        monkeypatch.setattr(thresholds, "_effective", None)
        settings = AsyncMock(side_effect=AssertionError("primary thresholds queried"))
        monkeypatch.setattr(thresholds, "db", type("DB", (), {"operations_settings": type("Settings", (), {"find_one": settings})()})())
        probe = AsyncMock(side_effect=AssertionError("primary probed"))
        monkeypatch.setattr(ops, "database_probe", probe)
        monkeypatch.setenv("OPS_HEALTH_ENDPOINTS", '{"external_readiness":"https://example.invalid/api/operations/ready"}')
        monkeypatch.setattr(ops, "_probe_cache", (0, {"status": "healthy", "observed_at": 1796209200, "latency_ms": 5, "tls": {"status": "ok"}}))
        snap = await ops.collect(background=True)
        probe.assert_not_awaited()
        settings.assert_not_awaited()
        assert snap["database"]["status"] == "unknown"
        assert snap["database"]["measurement"] == "on_demand_only"
        assert snap["database"]["last_checked_at"] == 1796209200
        assert snap["database"]["latency_ms"] is None and "tls" not in snap["database"]
        assert not snap["economy"]["background_database_probes"]
        assert not {"database", "database_tls", "database_pool"} & set(snap["clear"])
        assert not any(i["service"] in {"database", "database_tls", "database_pool"} for i in snap["incidents"])
        assert snap["limits_source"]["source"] == "defaults"
        node = measured_statuses(snap, [], thresholds.merged(None))["database"]
        assert node["status"] == "unknown"
        assert "On-demand probe" in node["source"] and "last checked at" in node["source"]
        provider = next(s for s in snap["services"] if s["id"] == "external_readiness")
        assert provider["status"] == "unknown"
        assert "on demand" in provider["source"]
        # A cached threshold revision remains usable without refreshing it.
        import time
        thresholds._effective = (0, thresholds.merged({"db_latency_ms": {"warn": 250, "crit": 750}}),
                                 {"source": "stored", "revision": 3, "read_at": time.monotonic() - 100})
        snap = await ops.collect(background=True)
        assert snap["limits"]["db_latency_ms"] == 750
        assert snap["limits_source"]["source"] == "last_known"
        settings.assert_not_awaited()

    asyncio.run(run())


def test_explicit_probes_and_normal_background_probes_still_run(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    from core import config
    from routes import operations as ops, operations_thresholds as thresholds
    from routes.operations_insights import measured_statuses

    async def run():
        probe = AsyncMock(return_value={"status": "healthy", "latency_ms": 12.5, "observed_at": 1796209200})
        monkeypatch.setattr(ops, "database_probe", probe)
        monkeypatch.setattr(ops, "provider_health", AsyncMock(return_value=[]))
        monkeypatch.setattr(thresholds, "effective", AsyncMock(return_value=(thresholds.merged(None), {"source": "stored"})))
        monkeypatch.setattr(config, "APP_ECONOMY_MODE", True)
        snap = await ops.collect()
        assert snap["database"]["status"] == "healthy"
        assert "On-demand probe" in measured_statuses(snap, [], thresholds.merged(None))["database"]["source"]
        assert "12.5 ms" in measured_statuses(snap, [], thresholds.merged(None))["database"]["source"]
        monkeypatch.setattr(config, "APP_ECONOMY_MODE", False)
        snap = await ops.collect(background=True)
        assert snap["economy"]["background_database_probes"]
        assert snap["database"]["status"] == "healthy"
        assert probe.await_count == 2

    asyncio.run(run())


def test_shared_compute_refused_only_in_economy_mode(monkeypatch):
    from core.operations_store import _url_problem
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@db.example/business?sslmode=verify-full")
    same = "postgresql://u:p@db.example/ops?sslmode=verify-full"
    separate = "postgresql://u:p@ops.example/ops?sslmode=verify-full"
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert "separate compute" in _url_problem(same)
    assert _url_problem(separate) is None
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert _url_problem(same) is None


def test_cold_start_budget_and_production_reversal(monkeypatch):
    import asyncio
    from core import ops_readiness
    from unittest.mock import AsyncMock

    async def run():
        state = AsyncMock(return_value=("writable", "present"))
        monkeypatch.setattr(ops_readiness, "_database_state", state)
        monkeypatch.setattr(ops_readiness, "STATE", {"started": True, "draining": False})
        budgets = []
        async def wait_for(coro, timeout):
            budgets.append(timeout)
            return await coro
        monkeypatch.setattr(ops_readiness.asyncio, "wait_for", wait_for)
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        assert economy.connection_budget(1) == 10
        assert economy.diagnostic_budget(4, 20) == 20
        assert (await ops_readiness.check())["ready"]
        monkeypatch.setenv("APP_ECONOMY_MODE", "false")
        assert economy.connection_budget(1) == 1
        assert economy.diagnostic_budget(4, 20) == 4
        assert (await ops_readiness.check())["ready"]
        assert budgets == [15.0, 2.0]

    asyncio.run(run())


def test_startup_warning_is_development_only(monkeypatch, caplog):
    from core import config, startup
    monkeypatch.setattr(config, "APP_ECONOMY_MODE", True)
    startup._report_configuration()
    assert "DEVELOPMENT ECONOMY MODE ENABLED" in caplog.text
    caplog.clear()
    monkeypatch.setattr(config, "APP_ECONOMY_MODE", False)
    startup._report_configuration()
    assert "DEVELOPMENT ECONOMY MODE ENABLED" not in caplog.text
