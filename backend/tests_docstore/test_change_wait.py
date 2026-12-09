import asyncio

import pytest

from core import live_changes
from test_api_core import auth, run


def test_wait_wakes_only_for_authorized_audience_and_revocation():
    async def scenario():
        a = {"id": "wait-a", "role": "dealer", "dealership_id": "WAIT-A"}
        claims = {"sub": a["id"], "sv": 0, "iat": 10**12}
        live_changes.remember(a, 0, live_changes.fence())
        version = live_changes.version_for(claims)
        task = asyncio.create_task(live_changes.wait_for_change(claims, version, 1))
        await asyncio.sleep(0)
        live_changes.bump({"d:WAIT-B"})
        await asyncio.sleep(0)
        assert not task.done()
        with pytest.raises(live_changes.WaitBusy):
            await live_changes.wait_for_change(claims, version)
        live_changes.bump({"d:WAIT-A"})
        changed = await task
        assert changed != version
        task = asyncio.create_task(live_changes.wait_for_change(claims, changed, 1))
        await asyncio.sleep(0)
        live_changes.forget([a["id"]])
        assert await task is None
        assert a["id"] not in live_changes._waiters
    asyncio.run(scenario())


def test_wait_timeout_and_cancel_release_capacity():
    async def scenario():
        a = {"id": "wait-c", "role": "dealer", "dealership_id": "WAIT-C"}
        claims = {"sub": a["id"], "sv": 0, "iat": 10**12}
        live_changes.remember(a, 0, live_changes.fence())
        version = live_changes.version_for(claims)
        assert await live_changes.wait_for_change(claims, version, 0.001) == version
        task = asyncio.create_task(live_changes.wait_for_change(claims, version, 1))
        await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert a["id"] not in live_changes._waiters
        live_changes.forget([a["id"]])
    asyncio.run(scenario())


def test_wait_endpoint_disabled_auth_and_immediate_epoch_reconciliation(monkeypatch):
    async def scenario(api, tokens, db):
        path = "/api/changes/wait?since=00000000.0000000000000000"
        monkeypatch.setenv("CHANGE_WAIT_ENABLED", "false")
        disabled = await api.get(path, headers=auth(tokens["a"]))
        monkeypatch.setenv("CHANGE_WAIT_ENABLED", "true")
        unsigned = await api.get(path)
        await api.get("/api/submissions/my", headers=auth(tokens["a"]))
        ok = await api.get(path, headers=auth(tokens["a"]))
        return disabled, unsigned, ok
    disabled, unsigned, ok = run(monkeypatch, scenario)
    assert disabled.status_code == 404
    assert unsigned.status_code == 401
    assert ok.status_code == 200 and ok.json()["version"]
    assert "no-store" in ok.headers["cache-control"]
