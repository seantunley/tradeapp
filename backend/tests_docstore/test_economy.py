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


def _runs_over(days, normal_s, start, early=0.0):
    """Pass times of a job loop that runs, then sleeps economy.interval(normal_s), on a fake clock. `early`: each
    sleep ends that many seconds before it should (timer or clock drift)."""
    now, runs = start, []
    while now < start + days * DAY and len(runs) <= 10 * days:  # bounded: a repeat-run bug fails, not hangs
        runs.append(now)
        now += economy.interval(normal_s, now=now) - early
    return runs


@pytest.mark.parametrize("early", [0.0, 0.05, 30.0])
def test_economy_jobs_keep_their_own_rate_on_the_shared_wake_up(monkeypatch, early):
    """#559: a daily job runs once a day in economy mode, not at every six-hourly wake-up; shorter jobs still wake
    with the shared wake-up (four times a day), and every pass after the first lands on a shared wake-up. A sleep
    that ends a moment early still runs the job once for that wake-up, never again just after the boundary."""
    start = 1796169600 + 1234  # 00:20:34 UTC, a restart part-way through a slot
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    for normal_s, per_day in ((300, 4), (3600, 4), (6 * 3600, 4), (12 * 3600, 2), (DAY, 1)):
        runs = _runs_over(7, normal_s, start, early)
        assert len(runs) == 1 + 7 * per_day, normal_s  # the start-up pass, then per_day a day
        # Neon still wakes only at the shared times (or `early` before them)
        assert all((t + early) % economy.SHARED_WAKE_S == pytest.approx(0, abs=1e-3) for t in runs[1:])
        assert all(b - a == pytest.approx(max(normal_s, economy.SHARED_WAKE_S)) for a, b in zip(runs[1:], runs[2:]))
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert len(_runs_over(7, DAY, start)) == 7  # normal mode: the plain interval, unchanged
    assert economy.interval(DAY) == DAY and economy.interval(300) == 300


def test_a_wake_up_50_ms_early_is_that_wake_up(monkeypatch):
    six = economy.SHARED_WAKE_S
    noon = 1796169600 + 2 * six
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert economy.interval(300, now=noon - 0.05) == pytest.approx(six + 0.05)  # the next one, not 50 ms from now
    assert economy.interval(DAY, now=noon - 0.05) == pytest.approx(DAY + 0.05)
    assert economy.interval(300, now=noon - 61) == 61  # a minute and more before: still this wake-up
    assert economy.interval(300, now=noon) == six  # on the boundary: the next one, never zero


@pytest.mark.parametrize("early", [0.0, 0.05])
def test_market_recheck_runs_once_a_day_in_economy_mode(monkeypatch, early):
    """The real re-check loop on a fake clock: 18 searches a pass, so 18 a day (was 72); a sleep ending 50 ms
    before the wake-up still runs it once."""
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
        clock["now"] += seconds - early
        if clock["now"] >= passes[0] + 3 * DAY or len(passes) > 20:  # bounded: a repeat-run bug fails, not hangs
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
    assert [b - a for a, b in zip(passes[1:], passes[2:])] == pytest.approx([DAY, DAY])
    assert ml.ops_jobs.reading(ml.JOB)["interval_seconds"] <= DAY + early  # the cockpit's next run is the real one


def test_indexed_market_recheck_keeps_advert_history_cleanup_daily(monkeypatch):
    import asyncio
    from datetime import datetime, timedelta, timezone
    from unittest.mock import AsyncMock
    from services import live_listings as ll, market_listings as ml, market_snapshots as snapshots

    class Stop(Exception):
        pass

    clock = datetime(2026, 12, 16, 18, tzinfo=timezone.utc)  # 20:00 SAST
    waits = []

    async def sleep(seconds):
        nonlocal clock
        waits.append(seconds)
        if len(waits) == 10:
            raise Stop
        clock += timedelta(seconds=seconds)

    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    monkeypatch.setenv("MARKET_LOCAL_READS", "1")
    monkeypatch.setattr(ml, "_now", lambda: clock)
    monkeypatch.setattr(snapshots, "claim_slot", AsyncMock(side_effect=lambda slot: (slot.hour == 5, True)))
    monkeypatch.setattr(snapshots, "enabled", lambda: True)
    monkeypatch.setattr(snapshots, "expire", AsyncMock())
    monkeypatch.setattr(ml, "expire_old", AsyncMock(return_value=0))
    monkeypatch.setattr(ml, "recheck_pass", AsyncMock(return_value={}))
    monkeypatch.setattr(ml.asyncio, "sleep", sleep)
    monkeypatch.setattr(ll, "on_fresh_read", ll.on_fresh_read)

    async def run():
        with pytest.raises(Stop):
            await ml.start(set())

    asyncio.run(run())
    assert waits == [9 * 3600] + [7200] * 7 + [10 * 3600, 7200]
    assert [c.args[0].hour for c in snapshots.claim_slot.await_args_list] == [5, 7, 9, 11, 13, 15, 17, 19, 5]
    assert ml.recheck_pass.await_count == snapshots.expire.await_count == 9
    assert ml.expire_old.await_count == 2
    assert ml.ops_jobs.reading(ml.JOB)["last_error"] is None


def test_market_recheck_snapshot_cleanup_is_optional_and_isolated(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    from services import market_listings as ml, market_snapshots as snapshots

    monkeypatch.setattr(ml, "recheck_pass", AsyncMock(return_value={"searched": 1}))
    monkeypatch.setattr(ml, "expire_old", AsyncMock(return_value=0))
    monkeypatch.setattr(snapshots, "expire", AsyncMock(side_effect=PermissionError))
    monkeypatch.setattr(snapshots, "claim_slot", AsyncMock(return_value=(False, True)))
    monkeypatch.setattr(snapshots, "enabled", lambda: False)
    assert asyncio.run(ml.run_pass())["searched"] == 1
    snapshots.expire.assert_not_awaited()
    monkeypatch.setattr(snapshots, "enabled", lambda: True)
    assert asyncio.run(ml._indexed_pass(None))["searched"] == 1
    snapshots.expire.assert_awaited_once()
    assert ml.recheck_pass.await_count == 2


@pytest.mark.parametrize("early", [0.0, 0.05])
def test_a_daily_job_on_job_loop_runs_once_a_day_in_economy_mode(monkeypatch, early):
    """The shared job runner (access-request retention, the daily audit check) waits economy.interval(every_s):
    once a day on a shared wake-up, and once only when its sleep ends 50 ms early."""
    import asyncio
    import logging
    from core import job_loop

    clock = {"now": 1796169600 + 1234}
    passes = []

    class Stop(Exception):
        pass

    async def once():
        passes.append(clock["now"])

    async def fake_wait(seconds, *events):
        clock["now"] += seconds - early
        if clock["now"] >= passes[0] + 3 * DAY or len(passes) > 20:  # bounded: a repeat-run bug fails, not hangs
            raise Stop
        return False

    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    monkeypatch.setattr(economy.time, "time", lambda: clock["now"])
    monkeypatch.setattr(job_loop, "_wait", fake_wait)
    with pytest.raises(Stop):
        asyncio.run(job_loop.run_tracked("t_daily", DAY, once, logging.getLogger("t.daily")))
    assert len(passes) == 1 + 3  # the start-up pass, then one a day (was four a day)
    assert [b - a for a, b in zip(passes[1:], passes[2:])] == pytest.approx([DAY, DAY])


def test_refusal_warnings_reach_the_system_log_hourly_in_economy_mode(monkeypatch, caplog):
    """Bots refused at the edge of a public development address must not keep the database awake: each warning is a
    system-log write. Outside economy mode it stays once a minute; the counts are kept either way."""
    import logging
    from core import economy, edge_refusals
    assert economy.warn_every(60) == 60
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert economy.warn_every(60) == economy.QUIET_WARN_S
    edge_refusals.reset()
    clock = [1_000_000.0]
    monkeypatch.setattr(edge_refusals.time, "time", lambda: clock[0])
    with caplog.at_level(logging.WARNING, logger="edge"):
        for _ in range(30):  # one refusal a minute for half an hour
            edge_refusals.note("origin_gate", 403)
            clock[0] += 60
    assert len([r for r in caplog.records if r.name == "edge"]) == 1
    assert edge_refusals.snapshot()["origin_gate"]["count"] == 30
    edge_refusals.reset()
