"""Control-plane isolation, concurrent leases and content-free analytics."""
import asyncio

import pytest
from fastapi import HTTPException

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_operations_insights import _strong_token

URL = "/api/admin/ava"


@pytest.fixture(autouse=True)
def isolated_analytics(monkeypatch):
    from services import ava_metrics
    monkeypatch.setattr(ava_metrics, "_pending", {})
    monkeypatch.setattr(ava_metrics, "_writer", None)


def test_only_live_slots_and_daily_metrics_skip_the_write_trail(monkeypatch):
    async def scenario(api, tokens, db):
        import docstore
        import governance
        from services import ava_sessions as slots, ava_metrics

        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        monkeypatch.setattr(ava_metrics, "_pending", {})
        monkeypatch.setattr(ava_metrics, "_writer", None)
        identity = ("inspector", "site", "sign-in")
        ticket = await slots.acquire(identity, True)
        await slots.update(identity, ticket)
        for _ in range(3):
            await slots.update(identity, ticket, True)
            await slots.update(identity, ticket, False)
        await slots.release(identity, ticket)
        ava_metrics.note(guided=1)
        await ava_metrics.flush()
        assert sum(day["guided"] for day in await ava_metrics.history()) == 1
        audited = {"collection": {"$in": ["ai_usage", "operations_settings"]}}
        assert await db.audit_events.count_documents(audited) == 0

        # Mixed batches retain every other row, even when its key looks similar.
        await db.operations_settings.insert_many([{"_id": "ava-day-2020-01-01"}, {"_id": "ava-features"},
                                                  {"_id": "ava-terms:example"}, {"_id": "ava-day-summary"}])
        await db.ai_usage.insert_many([{"_id": "ava-live-7f"}, {"_id": "ava-live-80"}, {"id": "inspection_voice:total:all:1"}])
        rows = await db.audit_events.find(audited).to_list(10)
        assert sorted(row["entity_id"] for row in rows) == [
            "ava-day-summary", "ava-features", "ava-live-80", "ava-terms:example", "inspection_voice:total:all:1"]
        assert governance.change_entries("ai_usage", "drop", [({"count": 3}, None)])[0]["op"] == "drop"

    run(monkeypatch, scenario)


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
        from routes import inspection
        with monkeypatch.context() as override:
            override.setattr(inspection.config, "APP_STAGE", "production")
            production = (await api.get(URL, headers=strong)).json()
            assert production["voice_available"] is False
            assert production["days"][0]["busy"] == 1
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


def test_ten_slot_pressure_and_recovery(monkeypatch):
    async def scenario(api, tokens, db):
        from services import ava_metrics, ava_sessions as slots
        monkeypatch.setattr(slots, "TOTAL", 10)
        monkeypatch.setattr(slots, "PER_SITE", 4)
        people = [(f"user-{n}", f"site-{n}", "family") for n in range(20)]
        replies = await asyncio.gather(*(slots.acquire(p, False) for p in people), return_exceptions=True)
        admitted = [(p, ticket) for p, ticket in zip(people, replies) if isinstance(ticket, str)]
        assert len(admitted) == 10
        assert sum(isinstance(r, HTTPException) and r.status_code == 429 for r in replies) == 10
        assert (await slots.capacity())["active"] == 10
        await asyncio.gather(*(slots.release(*entry) for entry in admitted))
        assert (await slots.capacity())["active"] == 0
        await ava_metrics.flush()
        day = (await ava_metrics.history())[0]
        assert day["peak_slots"] == day["platform_full"] == 10 and day["site_full"] == 0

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
        from services import ava_metrics
        await ava_metrics.flush()
        counts = (await ava_metrics.history())[0]
        assert counts["site_full"] == 7 and counts["platform_full"] == 1 and counts["peak_slots"] == 6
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
        assert await inspection._still_allowed(current, identity, False) is None
        inspection.reload_user.side_effect = HTTPException(401)
        assert await inspection._still_allowed(current, identity, False) is False

    asyncio.run(check())


def test_restart_scoped_to_ready_call_and_peak_survives_flush(monkeypatch):
    async def scenario(api, tokens, db):
        from services import ava_sessions as slots, ava_metrics
        from routes import inspection
        me = ("inspector", "dealer", "family")
        ticket = await slots.acquire(me, False, greet=True)
        with pytest.raises(HTTPException, match="already"):
            await inspection._reserve_voice(me, False, False)
        assert await slots.update(me, ticket) is True
        with pytest.raises(HTTPException, match="expired"):
            await slots.update(me, ticket)
        assert not await slots.request_restart(("inspector", "dealer", "other"))
        assert await slots.renew(me, ticket)
        await slots.acquire(("another", "dealer", "family"), False)
        await ava_metrics.flush()
        assert (await ava_metrics.history())[0]["peak_slots"] == 2
        # A remote worker will drain at the next renewal. No second paid call meanwhile.
        with pytest.raises(HTTPException, match="closing"):
            await inspection._reserve_voice(me, False, False)
        assert not await slots.renew(me, ticket)
        await slots.release(me, ticket)
        ticket = await slots.acquire(me, False)
        assert await slots.update(me, ticket) is False
        drain = asyncio.Event()

        async def close():
            await drain.wait()
            await slots.release(me, ticket)
        pending = asyncio.create_task(close())
        monkeypatch.setattr(inspection, "_ready", {me: (ticket, asyncio.Event(), drain, pending)})
        replacement = await inspection._reserve_voice(me, False, False)
        assert replacement != ticket and await slots.release(me, ticket) is None
        await ava_metrics.flush()
        ava_metrics.note(peak_slots=1)
        await ava_metrics.flush()
        today = (await ava_metrics.history())[0]
        assert today["peak_slots"] == 2 and today["restarts"] == 2

    run(monkeypatch, scenario)
