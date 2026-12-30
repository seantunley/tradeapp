"""Control-plane isolation, concurrent leases and content-free analytics."""
import asyncio

import pytest
from fastapi import HTTPException

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_operations_insights import _strong_token

URL = "/api/admin/ava"


def test_switches_and_aggregate_dashboard(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import ops_operator
        from services import ava_metrics

        monkeypatch.setattr(governance, "_db", db)
        assert "010202" not in str(governance.sanitize({"media": [{"recording": {"topics_v1": "010202"}}]}))
        dealer = auth(tokens["a"])
        assert (await api.get(URL, headers=dealer)).status_code == 403
        pwv = ops_operator.password_version((await db.users.find_one({"id": "adm"}))["password_hash"])
        strong = auth(_strong_token(pwv=pwv))
        original = await api.get(URL, headers=strong)
        assert "no-store" in original.headers["cache-control"]
        assert original.json()["features"] == dict.fromkeys(
            ["cross_checks", "recording_intelligence", "recon_voice", "live_video", "learning"], True)
        edit = dict(feature="live_video", enabled=False, revision=0, reason="Pause camera during checks")
        assert (await api.patch(URL, headers=strong, json=edit)).status_code == 403
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        stale = auth(_strong_token(minutes_ago=45, pwv=pwv))
        assert (await api.patch(URL, headers=stale, json=edit)).status_code == 403
        for bad in [{"enabled": 0}, {"feature": "guidance"}, {"reason": "       "}, {"revision": True}]:
            assert (await api.patch(URL, headers=strong, json={**edit, **bad})).status_code == 422
        assert (await api.patch(URL, headers=strong, json=edit)).status_code == 200
        assert (await api.patch(URL, headers=strong, json=edit)).status_code == 409
        event = await db.audit_events.find_one({"event": "ava.settings"})
        assert event["details"] == dict(feature="live_video", revision=1, before=True, after=False)
        assert edit["reason"] in str(event)
        ava_metrics.note(guided=2, busy=1, transcript=1)
        ava_metrics.closed({"seconds": 60, "paused_seconds": 0, "active_seconds": 60}, 30, None)
        ava_metrics.closed(None, None, None)
        await ava_metrics.flush()
        dashboard = (await api.get(URL, headers=strong)).json()
        assert dashboard["capacity"]["active"] == 0 and len(dashboard["days"]) == 30
        today = dashboard["days"][0]
        assert today["usd_micro"] == 60000 and today["video_seconds"] == 30
        assert today["unknown"] == 1 and today["busy"] == 1 and "transcript" not in today
        flags = await api.get("/api/inspection/features", headers=dealer)
        assert flags.json() == {**original.json()["features"], "live_video": False}
        assert "no-store" in flags.headers["cache-control"]
        # Simulate an audit failure and verify the update is rolled back too.
        record = governance.record

        async def fail(event, *args, **kwargs):
            if event == "ava.settings":
                raise HTTPException(503, "Test audit failure")
            return await record(event, *args, **kwargs)
        monkeypatch.setattr(governance, "record", fail)
        assert (await api.patch(URL, headers=strong, json={**edit, "revision": 1, "enabled": True})).status_code == 503
        assert not (await api.get(URL, headers=strong)).json()["features"]["live_video"]

    run(monkeypatch, scenario)


def test_parallel_slots_handoff_and_expiry(monkeypatch):
    async def scenario(api, tokens, db):
        from services import ava_sessions as slots
        from routes import inspection
        monkeypatch.setattr(slots, "TOTAL", 6)
        monkeypatch.setattr(slots, "PER_SITE", 3)
        monkeypatch.setattr(inspection, "_key", lambda: "fake")
        results = await asyncio.gather(*(slots.acquire((str(i), "branch", "family"), False)
                                         for i in range(10)), return_exceptions=True)
        winners = [(i, key) for i, key in enumerate(results) if isinstance(key, str)]
        assert len(winners) == 3 and sum(isinstance(r, HTTPException) and r.status_code == 429 for r in results) == 7
        with pytest.raises(HTTPException, match="already"):
            await slots.acquire((str(winners[0][0]), "other", "different-family"), True)
        me = ("ua", "DA", slots.digest(auth(tokens["a"])["Authorization"]))
        ticket = await slots.acquire(me, True)
        await slots.acquire(("user2", "DB", "b"), True)
        await slots.acquire(("user3", "DC", "c"), False)
        with pytest.raises(HTTPException):
            await slots.acquire(("user4", "DD", "d"), True)
        assert (await slots.capacity())["active"] == 6
        ready = "/api/inspection/voice/ready"
        assert (await api.post(ready, headers=auth(tokens["b"]), json={"ticket": ticket})).status_code == 409
        assert not await slots.confirmed(me, ticket)
        assert (await api.post(ready, headers=auth(tokens["a"]), json={"ticket": ticket})).status_code == 200
        await asyncio.wait_for(inspection._browser_ready(me, asyncio.Event(), ticket), 3)
        with pytest.raises(HTTPException):
            await slots.update(("ua", "DA", "another-sign-in"), ticket, True)
        assert not await slots.release(("ua", "DA", "another-sign-in"), ticket)
        await slots.update(me, ticket, True)
        await slots.update(me, ticket, True)
        await slots.update(me, ticket, False)
        assert await slots.release(me, ticket) > 0
        replacement = await slots.acquire(me, False)
        assert await slots.release(me, ticket) is None
        assert (await slots.capacity())["active"] == 6
        await db.ai_usage.update_one(slots.match(me, replacement), {"$set": {"until": 0}})
        assert (await slots.capacity())["active"] == 5
        await slots.acquire(me, False)
        assert (await slots.capacity())["active"] == 6

    run(monkeypatch, scenario)


def test_session_monitor_checks_dealer_and_camera_entitlement(monkeypatch):
    from unittest.mock import AsyncMock
    from routes import inspection
    current = {"id": "inspector", "dealership_id": "branch", "role": "dealer"}
    identity = ("inspector", "branch", "family")
    monkeypatch.setattr(inspection, "enabled", lambda: True)
    monkeypatch.setattr(inspection, "reload_user", AsyncMock(return_value=current))
    monkeypatch.setattr(inspection.ava_settings, "is_enabled", AsyncMock(return_value=False))

    async def check():
        assert await inspection._still_allowed(current, identity, False)
        assert not await inspection._still_allowed(current, identity, True)
        inspection.reload_user.return_value = {**current, "dealership_id": "another branch"}
        assert not await inspection._still_allowed(current, identity, False)
        inspection.reload_user.side_effect = TimeoutError()
        assert not await inspection._still_allowed(current, identity, False)

    asyncio.run(check())
