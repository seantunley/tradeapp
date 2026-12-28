"""Readiness is public, so a burst of calls must not become a burst of database work (5 December 2026 assessment,
item 1): concurrent calls share one check, a recent answer is reused for CACHE_S, a caller that goes away doesn't
cancel the check for the others, and draining is never answered from the cache. /live never touches the database."""
import asyncio

import pytest


@pytest.fixture
def r(monkeypatch):
    from core import ops_readiness
    monkeypatch.setattr(ops_readiness, "STATE", {"started": True, "draining": False})
    monkeypatch.setattr(ops_readiness, "_last", None)
    monkeypatch.setattr(ops_readiness, "_inflight", None)
    monkeypatch.setattr(ops_readiness, "CACHE_S", 60)
    calls = []

    async def state():
        calls.append(1)
        await asyncio.sleep(0.05)
        return "writable", "present"
    monkeypatch.setattr(ops_readiness, "_database_state", state)
    monkeypatch.setattr(ops_readiness, "calls", calls, raising=False)
    return ops_readiness


def test_a_burst_shares_one_database_check_and_reuses_it(r):
    async def go():
        burst = await asyncio.gather(*(r.check() for _ in range(50)))
        again = await r.check()
        return burst, again

    burst, again = asyncio.run(go())
    assert all(b["ready"] for b in burst) and again["ready"]
    assert len(r.calls) == 1


def test_the_answer_expires_and_a_failure_is_not_kept_forever(r, monkeypatch):
    monkeypatch.setattr(r, "CACHE_S", 0.1)

    async def down():
        r.calls.append(1)
        raise ConnectionError("database down")

    async def go():
        first = await r.check()
        monkeypatch.setattr(r, "_database_state", down)
        cached = await r.check()        # within CACHE_S: the earlier answer
        await asyncio.sleep(0.15)
        failed = await r.check()        # expired: asked again, and the failure is reported
        return first, cached, failed

    first, cached, failed = asyncio.run(go())
    assert first["ready"] and cached["ready"]
    assert not failed["ready"] and failed["checks"]["database"] == "unreachable"
    assert len(r.calls) == 2


def test_in_economy_mode_the_health_check_lets_the_database_sleep(r, monkeypatch):
    """#1577: Railway asks every 30 seconds all day. A good answer lasts six hours; a bad one does not."""
    from core import config, economy
    monkeypatch.setattr(r, "CACHE_S", 0)
    monkeypatch.setattr(config, "APP_STAGE", "development")
    clock = [1000.0]
    monkeypatch.setattr(r.time, "monotonic", lambda: clock[0])
    answer = [("unreachable", "unknown")]

    async def state():
        r.calls.append(1)
        return answer[0]
    monkeypatch.setattr(r, "_database_state", state)

    def polls(n):
        before = len(r.calls)
        for _ in range(n):
            clock[0] += 30
            asyncio.run(r.check())
        return len(r.calls) - before

    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert polls(3) == 3                                   # not good yet: asked every time
    answer[0] = ("writable", "present")
    assert polls(economy.SHARED_WAKE_S // 30) == 1         # six hours of polling, one look at the database
    assert polls(1) == 1
    assert asyncio.run(r.check(fresh=True))["ready"] and len(r.calls) == 6  # an admin's own check still looks
    monkeypatch.setattr(config, "APP_STAGE", "production")
    assert polls(3) == 3                                   # production, with the flag copied over by mistake
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert polls(3) == 3                                   # and as it is set


def test_an_admins_check_never_reuses_a_finished_answer(r, monkeypatch):
    """Review of #1578: within the normal two seconds the diagnostics repeated a public check's "ready"."""
    monkeypatch.setattr(r, "CACHE_S", 2.0)

    async def down():
        r.calls.append(1)
        raise ConnectionError("database down")

    async def go():
        public = await r.check()
        both = await asyncio.gather(r.check(fresh=True), r.check(fresh=True))  # a running check is still shared
        shared = len(r.calls)
        monkeypatch.setattr(r, "_database_state", down)
        return public, both, shared, await r.check(fresh=True)

    public, both, shared, after = asyncio.run(go())
    assert public["ready"] and all(b["ready"] for b in both) and shared == 2
    assert not after["ready"] and after["checks"]["database"] == "unreachable"


def test_a_cancelled_caller_does_not_cancel_the_shared_check(r):
    async def go():
        leaving = asyncio.ensure_future(r.check())
        staying = asyncio.ensure_future(r.check())
        await asyncio.sleep(0.01)
        leaving.cancel()
        return await staying, leaving.cancelled()

    stayed, cancelled = asyncio.run(go())
    assert cancelled and stayed["ready"] and len(r.calls) == 1


def test_draining_and_startup_override_a_cached_success(r):
    async def go():
        assert (await r.check())["ready"]
        r.STATE["draining"] = True
        draining = await r.check()
        r.STATE.update(draining=False, started=False)
        starting = await r.check()
        return draining, starting

    draining, starting = asyncio.run(go())
    assert not draining["ready"] and draining["checks"]["draining"] is True
    assert not starting["ready"] and starting["checks"]["started"] is False
    assert len(r.calls) == 1


def test_live_answers_while_the_database_is_down(r, monkeypatch):
    from fastapi import Response
    from routes import operations

    async def down():
        raise ConnectionError("database down")
    monkeypatch.setattr(r, "_database_state", down)
    assert asyncio.run(operations.live(Response())) == {"status": "alive"}


@pytest.mark.parametrize("draining", [False, True])
def test_a_failed_readiness_says_which_check_failed_once(r, monkeypatch, caplog, draining):
    """#1576: the log said only "returned 503", under the audit trail's name. A server shutting down is no error."""
    import governance
    from core.log_scans import _area
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from routes import operations_status
    r.STATE["draining"] = draining

    async def down():
        raise ConnectionResetError("postgresql://user:secret@host/db")
    monkeypatch.setattr(r, "_database_state", down)
    app = FastAPI()
    app.include_router(operations_status.router, prefix="/api")

    async def ask():
        async with AsyncClient(transport=ASGITransport(app=governance.GovernanceMiddleware(app)), base_url="http://test") as api:
            return await api.get("/api/operations/ready")

    assert asyncio.run(ask()).status_code == 503
    errors = [(x.name, x.getMessage()) for x in caplog.records if x.levelname == "ERROR"]
    assert errors == ([] if draining else [("readiness", "Not ready: started True, draining False, database unreachable, schema unknown")])
    assert draining or "The database check failed: ConnectionResetError" in caplog.text
    assert "secret" not in caplog.text
    assert (_area("readiness"), _area("governance.request"), _area("governance")) == (
        "The server's health check", "The API", "The audit trail")
