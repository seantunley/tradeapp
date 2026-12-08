import pytest

from core import economy
from docstore import _tls_options


def test_economy_defaults_and_reversal(monkeypatch):
    monkeypatch.delenv("APP_ECONOMY_MODE", raising=False)
    assert economy.pool_options() == {"min_size": 1}
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert economy.pool_options() == {"min_size": 0, "max_inactive_connection_lifetime": 60}
    monkeypatch.setenv("APP_ENV", "production")
    tls = _tls_options("postgresql://u:p@db.example/db?sslmode=verify-full")["ssl"]
    assert tls.check_hostname
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert economy.pool_options() == {"min_size": 1}


def test_invalid_economy_settings_fail_closed(monkeypatch):
    monkeypatch.setenv("APP_ECONOMY_MODE", "typo")
    with pytest.raises(RuntimeError):
        economy.enabled()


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
        monkeypatch.setattr(ops_readiness, "CACHE_S", 0)  # each check asks the database (no reuse)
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


DAY = 24 * 3600


def _runs_over(days, normal_s, start):
    """Pass times of a job loop that runs, then sleeps economy.interval(normal_s), on a fake clock."""
    now, runs = start, []
    while now < start + days * DAY:
        runs.append(now)
        now += economy.interval(normal_s, now=now)
    return runs


def test_economy_jobs_keep_their_own_rate_on_the_shared_wake_up(monkeypatch):
    """#559: a daily job runs once a day in economy mode, not at every six-hourly wake-up; shorter jobs still wake
    with the shared wake-up (four times a day), and every pass after the first lands on a shared wake-up."""
    start = 1796169600 + 1234  # 00:20:34 UTC, a restart part-way through a slot
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    for normal_s, per_day in ((300, 4), (3600, 4), (6 * 3600, 4), (12 * 3600, 2), (DAY, 1)):
        runs = _runs_over(7, normal_s, start)
        assert len(runs) == 1 + 7 * per_day, normal_s  # the start-up pass, then per_day a day
        assert all(t % economy.SHARED_WAKE_S == 0 for t in runs[1:])  # Neon still wakes only at the shared times
        assert all(b - a == max(normal_s, economy.SHARED_WAKE_S) for a, b in zip(runs[1:], runs[2:]))
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert len(_runs_over(7, DAY, start)) == 7  # normal mode: the plain interval, unchanged
    assert economy.interval(DAY) == DAY and economy.interval(300) == 300


def test_market_recheck_runs_once_a_day_in_economy_mode(monkeypatch):
    """The real re-check loop on a fake clock: 18 searches a pass, so 18 a day (was 72)."""
    import asyncio
    from services import live_listings as ll, market_listings as ml

    clock = {"now": 1796169600 + 1234}
    passes = []

    class Stop(Exception):
        pass

    async def fake_pass(now=None):
        passes.append(clock["now"])
        return {}

    async def fake_sleep(seconds):
        clock["now"] += seconds
        if clock["now"] >= passes[0] + 3 * DAY:
            raise Stop

    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    monkeypatch.setattr(economy.time, "time", lambda: clock["now"])
    monkeypatch.setattr(ml, "run_pass", fake_pass)
    monkeypatch.setattr(ml.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(ll, "on_fresh_read", ll.on_fresh_read)  # start() rebinds it; restored afterwards

    async def run():
        with pytest.raises(Stop):
            await ml.start(set())

    asyncio.run(run())
    assert len(passes) == 1 + 3  # the start-up pass, then one a day
    assert [b - a for a, b in zip(passes[1:], passes[2:])] == [DAY, DAY]
    assert ml.ops_jobs.reading(ml.JOB)["interval_seconds"] <= DAY  # the cockpit's next run is the real one
