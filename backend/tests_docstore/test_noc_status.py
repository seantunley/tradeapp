"""#1468: one red, amber or green answer for each NOC panel, and the alerts that follow it."""
import asyncio
import time
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest

import push_direct
from core import backup_monitor, noc_alerts, noc_status as status
from core.running_costs.model import Preferences
from test_api_core import auth, pytestmark as database
from test_threat import with_governance

CLEAN = {"critical": 0, "high": 0}


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    """Nothing kept, told or tested by the test before."""
    from routes import noc_status as route
    for store in (status._kept, status._reading, status._warned, noc_alerts._told, noc_alerts._rung, route._tested):
        store.clear()
    monkeypatch.setattr(noc_alerts, "_devices", [])
    monkeypatch.setattr(noc_alerts, "_loaded", False)


def tones(reading):
    return {p["key"]: p["tone"] for p in reading["problems"]}


def incident(service, severity="P2", message="m"):
    return {"service": service, "severity": severity, "message": message}


def test_operations_counts_a_fault_once_and_leaves_backups_to_their_own_panel():
    found = {"reporting": True, "undelivered": 0, "incidents": [
        incident("database", "P1", "No answer"), incident("job:log_scan"), incident("job:log_scan"),
        incident("backup_db"), incident("backup_monitor"), incident("heartbeat", "P3")]}
    got = status.operations(found, {"requests": 40, "p95_ms": 212.4})
    assert tones(got) == {"database": "red", "job:log_scan": "red", "heartbeat": "amber"}
    assert got["tone"] == "red" and got["headline"] == "Database: open incident"
    assert got["problems"][0]["detail"] == "No answer"
    assert [f["value"] for f in got["figures"]] == ["3", "40", "212 ms"]
    quiet = status.operations({"reporting": True, "undelivered": 2, "incidents": []}, {"requests": None, "p95_ms": None})
    assert quiet["tone"] == "amber" and quiet["headline"] == "2 technical alerts never arrived in the last 7 days"


def test_a_failure_beside_one_a_server_left_behind_is_told():
    """M40 of #1499: a problem left open by a server that is gone hid the next one of the same kind."""
    def reading(*rows):
        return status.operations({"reporting": True, "undelivered": 0, "incidents": [
            {**incident("api"), "handed_over": left} for left in rows]}, {})
    told, kind, _ = noc_alerts.step({}, reading(True), 0, 600)
    assert kind == "red" and told["open"] == {"api": 1}
    told, kind, _ = noc_alerts.step(told, reading(True), 1000, 600)
    assert kind is None
    told, kind, fresh = noc_alerts.step(told, reading(True, False), 1100, 600)
    assert kind == "red" and [p["key"] for p in fresh] == ["api"]
    assert reading(False, False)["problems"][0]["n"] == 1  # two running servers with one fault: still one problem


def test_silence_is_unknown_never_green():
    got = status.operations({"reporting": False, "undelivered": 0, "incidents": []}, {})
    assert got["tone"] == "unknown"


def test_security_is_red_for_open_critical_findings_and_a_failed_audit_check():
    assert status.security(CLEAN, "ok", {})["tone"] == "green"
    assert tones(status.security({"critical": 2, "high": 1}, "failed", {"last_error": "TimeoutError"})) == {
        "critical": "red", "integrity": "red", "high": "amber", "scan": "amber"}


@pytest.mark.parametrize("verified, title", [(None, "The audit trail has not been checked yet"),
                                             ("incomplete", "The audit trail could not be fully checked")])
def test_an_audit_check_with_no_verdict_is_shown_on_its_own(verified, title):
    got = status.security(CLEAN, verified, {})
    assert got["tone"] == "amber" and got["headline"] == title and got["unsure"] == ["integrity"]
    assert tones(status.security({"critical": 1, "high": 0}, verified, {})) == {"critical": "red", "integrity": "amber"}


def billing(**changes):
    d = {"enabled": True, "anomalies": 0, "unallocated": 0, "pdf": {}, "marks": {}, "checks": {}, "mail": {},
         "hooks": {"available": True}, "backlog": {"rejected": 0, "late": 0, "late_failed": 0},
         "debt": {"held": 0, "at_risk": 0, "total": 500_00,
                  "buckets": {"current": {"amount": 200_00}, "unknown": {"amount": 0, "count": 0}}},
         "jobs": {"sync": {"health": "healthy"}, "checks": {"health": "healthy"}, "circuit_open": False,
                  "seller_ready": True, "webhook_ready": True}}
    for path, value in changes.items():
        at = d
        *parents, last = path.split("__")
        for part in parents:
            at = at[part]
        at[last] = value
    return status.billing(d)


@pytest.mark.parametrize("change, key, tone", [
    ({"anomalies": 1}, "conflicts", "red"), ({"jobs__circuit_open": True}, "sync", "red"),
    ({"jobs__sync__health": "failed"}, "sync", "red"), ({"jobs__checks__health": "failed"}, "checks", "red"),
    ({"debt__held": 1}, "held", "red"), ({"marks__refused": 1}, "refused", "red"),
    ({"debt__at_risk": 1}, "at_risk", "amber"), ({"backlog__rejected": 1}, "rejected", "amber"),
    ({"backlog__late_failed": 1}, "late", "amber"), ({"pdf__blocked": 1}, "pdf", "amber"),
    ({"jobs__seller_ready": False}, "pdf", "amber"), ({"jobs__webhook_ready": False}, "hooks", "amber"),
    ({"hooks__available": False}, "hooks", "amber"), ({"mail__failed": 1}, "mail", "amber"),
    ({"unallocated": 5}, "lines", "amber"), ({"debt__buckets__unknown__count": 1}, "undated", "amber")])
def test_billing_follows_the_panels_own_list(change, key, tone):
    """The same conditions and colours as exceptions() in mobile billingWall/model.ts."""
    assert tones(billing(**change)) == {key: tone}


def test_billing_green_and_off():
    got = billing()
    assert got["tone"] == "green" and got["figures"][0] == {"label": "Overdue", "value": "R300"}
    assert status.billing({"enabled": False})["tone"] == "off"


def test_billing_checks_that_have_not_run_since_a_restart_are_unsure():
    assert billing()["unsure"] == []
    both = billing(jobs__sync__health="unknown", jobs__checks__health="unknown")
    assert both["unsure"] == ["sync", "checks"] and tones(both) == {"sync": "amber", "checks": "amber"}
    known = billing(jobs__sync__health="unknown", jobs__circuit_open=True)
    assert known["unsure"] == [] and tones(known) == {"sync": "red"}  # it is failing
    assert billing(jobs__sync__health="unknown", debt__held=1)["headline"] == "1 account on hold"  # red still comes first
    assert billing(jobs__sync__health="unknown", debt__at_risk=1)["headline"] == "1 account close to a hold"


def cost(total, budget=None, state="ok", unpriced=0):
    view = {"total": total, "ai": {"monthly": None}, "suppliers": {"monthly": 10., "unpriced": unpriced},
            "rows": [{"state": state}]}
    return status.costs(view, Preferences(fx=20, budget=budget))


def test_costs_compare_the_whole_estimate_with_the_budget_in_rand():
    assert cost(20, budget=1000)["tone"] == "green"  # (20 + 10) x 20 = R600
    assert cost(35, budget=1000)["tone"] == "amber"  # R900
    assert cost(41, budget=1000)["tone"] == "red"    # R1 020


def test_costs_say_how_many_suppliers_the_estimate_leaves_out():
    assert [f["label"] for f in cost(20, budget=1000)["figures"]] == ["This month's estimate", "Budget"]
    for got in (cost(20, budget=1000, unpriced=2), cost(20, unpriced=2)):
        assert {"label": "Suppliers with no price", "value": "2"} in got["figures"]


def test_costs_without_a_budget_or_a_reading():
    assert cost(20)["tone"] == "off"
    unread = cost(20, budget=1000, state="failed")
    assert tones(unread) == {"unread": "amber"} and unread["unsure"] == ["budget"]  # its cost is missing from the estimate


def test_a_backup_problem_waits_for_its_confirmed_incident(monkeypatch):
    monkeypatch.setattr(backup_monitor, "status", lambda values, now: [
        {"source": "db", "severity": "critical", "problem": "Snapshot overdue", "action": "Check it"},
        {"source": "web", "severity": "critical", "problem": "Frontend archive failed", "action": "Check it"},
        {"source": "spend", "severity": "warning", "problem": "Estimate not reported", "action": "Check it"}])
    got = status.backups({}, [incident("backup_web")], 1_800_000_000)
    assert tones(got) == {"db": "red", "web": "red", "spend": "amber"}
    assert {p["key"]: p["waiting"] for p in got["problems"]} == {"db": True, "web": False, "spend": False}
    assert got["headline"] == "Main database: Snapshot overdue"
    monkeypatch.setattr(backup_monitor, "status", lambda values, now: [])
    quiet = status.backups({}, [incident("backup_web_verify"), incident("backup_monitor"), incident("api")], 1_800_000_000)
    assert quiet["unsure"] == ["collector", "web"]  # nothing listed, but their incidents are still open
    assert tones(quiet) == {"collector": "amber", "web": "amber"}
    assert [p["title"] for p in quiet["problems"]][1] == "Web app: waiting for a confirmed recovery"
    assert quiet["figures"][0] == {"label": "Open problems", "value": "2"}
    monkeypatch.setattr(backup_monitor, "status", lambda values, now: [
        {"source": "web", "severity": "warning", "problem": "Copy is a day old", "action": "Check it"}])
    lesser = status.backups({}, [incident("backup_web")], 1_800_000_000)
    assert lesser["unsure"] == ["web"] and [p["title"] for p in lesser["problems"]] == ["Web app: Copy is a day old"]


def red(*problems, panel="security"):
    return status.panel(panel, [status.problem(key, "red", key, n) for key, n in problems])


GREEN = status.panel("security", [])


def test_an_alert_for_each_new_problem_and_one_when_all_have_gone():
    told, kind, fresh = noc_alerts.step({}, red(("a", 1)), 0)
    assert kind == "red" and [p["key"] for p in fresh] == ["a"]
    assert noc_alerts.step(told, red(("a", 1)), 1)[1] is None            # still there: said once
    told, kind, fresh = noc_alerts.step(told, red(("a", 2), ("b", 1)), 2)
    assert kind == "red" and [p["key"] for p in fresh] == ["a", "b"]     # one more of a, and b
    told, kind, _ = noc_alerts.step(told, red(("b", 1)), 3)
    assert kind is None and told["open"] == {"b": 1}                     # one of two gone: not clear yet
    told, kind, _ = noc_alerts.step(told, GREEN, 4)
    assert kind == "clear" and not told["open"]
    assert noc_alerts.step(told, GREEN, 5)[1] is None


def test_unknown_is_never_a_recovery_and_switched_off_says_nothing():
    told = {"open": {"a": 1}}
    assert noc_alerts.step(told, status.panel("security", [], tone="unknown"), 0) == (told, None, [])
    after, kind, _ = noc_alerts.step(told, status.panel("security", [], tone="off"), 0)
    assert kind is None and not after["open"]


def test_a_problem_this_reading_cannot_judge_stays_open():
    unsure = status.panel("security", [status.problem("critical", "red", "x")], unsure=("integrity",))
    told, kind, fresh = noc_alerts.step({"open": {"integrity": 1}}, unsure, 0)
    assert kind == "red" and [p["key"] for p in fresh] == ["critical"]  # an unrelated one is still told
    assert told["open"] == {"integrity": 1, "critical": 1}
    assert noc_alerts.step({}, status.panel("security", [], unsure=("integrity",)), 0)[0]["open"] == {}


def test_a_problem_that_comes_and_goes_is_told_once():
    told = noc_alerts.step({}, red(("a", 1)), 0, 600)[0]
    for now in (30, 60, 90):  # gone, back, gone
        told, kind, _ = noc_alerts.step(told, red(("a", 1)) if now == 60 else GREEN, now, 600)
        assert kind is None
    assert noc_alerts.step(told, GREEN, 90 + 599, 600)[1] is None
    assert noc_alerts.step(told, GREEN, 90 + 600, 600)[1] == "clear"


def test_a_waiting_problem_is_not_told_but_keeps_an_open_one_open():
    waiting = status.panel("backups", [status.problem("db", "red", "x", waiting=True)])
    assert noc_alerts.step({}, waiting, 0)[1] is None
    assert noc_alerts.step({"open": {"db": 1}}, waiting, 0)[0]["open"] == {"db": 1}


def test_every_title_may_show_on_a_lock_screen():
    assert all(push_direct.safe_title(title) == title for title in noc_alerts.TITLES)


async def admins(db):
    base = {"role": "admin", "active": True}
    await db.users.insert_many([
        {**base, "id": "boss", "email": "boss@example.com", "security_operator": True},
        {**base, "id": "quiet", "email": "quiet@example.com", "notification_preferences": {"noc_alerts": False}},
        {**base, "id": "gone", "email": "gone@example.com", "active": False}])
    await db.users.update_one({"id": "adm"}, {"$unset": {"email": ""}})
    await db.push_tokens.insert_one({"device_token": "phone", "user_id": "boss", "platform": "web",
                                     "updated_at": datetime.now(timezone.utc).isoformat()})


def answers(monkeypatch, **panels):
    async def read(keys):
        return {key: panels[key] for key in keys if key in panels}
    monkeypatch.setattr(status, "read", read)


async def queued(db, channel):
    return await db.notify_outbox.find({"channel": channel}, {"_id": 0}).to_list(50)


@database
def test_a_red_panel_is_queued_once_and_remembered_after_a_restart(monkeypatch):
    async def scenario(api, tokens, db):
        await admins(db)
        bill = status.panel("billing", [status.problem("held", "red", "1 account on hold")])
        answers(monkeypatch, billing=bill)
        await noc_alerts.check(["billing"])
        await noc_alerts.check(["billing"])
        push, = await queued(db, "push")
        assert set(push["to"]) == {"adm", "boss", "quiet"}  # each one's switch is read when it is sent
        assert push["payload"]["pref"] == "noc_alerts" and push["payload"]["title"] == "Billing: needs attention"
        assert push["payload"]["message"] == "1 account on hold." and push["payload"]["action_url"] == "/status"
        assert [m["to"] for m in await queued(db, "email")] == ["boss@example.com"]
        monkeypatch.setattr(noc_alerts, "_loaded", False)  # a restart
        noc_alerts._told.clear()
        await noc_alerts.check(["billing"])
        assert len(await queued(db, "push")) == 1
        answers(monkeypatch, billing=status.panel("billing", []))
        await noc_alerts.check(["billing"])
        assert [m["payload"]["title"] for m in await queued(db, "push")][-1] == "Billing: back to normal"
        assert len(await queued(db, "email")) == 2
    with_governance(monkeypatch, scenario)


@database
@pytest.mark.parametrize("restart", [False, True])
@pytest.mark.parametrize("panel, first, less", [
    ("security", [("critical", 2)], [("critical", 1)]),                    # one acknowledged, then a new finding
    ("billing", [("held", 1), ("checks", 1)], [("checks", 1)])])           # one of two gone, then back
def test_a_problem_that_returns_while_the_panel_stays_red_is_told_again(monkeypatch, panel, first, less, restart):
    async def scenario(api, tokens, db):
        await admins(db)
        sent = []
        for problems in (first, less, less, first, first):
            answers(monkeypatch, **{panel: red(*problems, panel=panel)})
            if restart:
                monkeypatch.setattr(noc_alerts, "_loaded", False)
                noc_alerts._told.clear()
            await noc_alerts.check([panel])
            sent.append(len(await queued(db, "push")))
        assert sent == [1, 1, 1, 2, 2]
        row = await db.operations_settings.find_one({"id": noc_alerts.ROW}, {"_id": 0})
        assert row["panels"][panel] == {"open": dict(first), "seq": 2}
    with_governance(monkeypatch, scenario)


@database
def test_a_failed_audit_check_stays_open_until_one_passes(monkeypatch):
    """Failed, a restart with no result yet, an incomplete check, then a pass: one alert and one "back to normal"."""
    async def scenario(api, tokens, db):
        await admins(db)
        sent = []
        for verified, found in (("failed", CLEAN), (None, CLEAN), ("incomplete", CLEAN), ("incomplete", {"critical": 1, "high": 0}),
                                (None, CLEAN), ("ok", CLEAN), ("ok", CLEAN), ("incomplete", CLEAN)):
            answers(monkeypatch, security=status.security(found, verified, {}))
            if verified is None:  # a restart
                monkeypatch.setattr(noc_alerts, "_loaded", False)
                noc_alerts._told.clear()
            await noc_alerts.check(["security"])
            sent.append([m["payload"]["title"].split(": ")[1] for m in await queued(db, "push")])
        red_, clear = "needs attention", "back to normal"
        assert sent == [[red_]] * 3 + [[red_, red_]] * 2 + [[red_, red_, clear]] * 3
    with_governance(monkeypatch, scenario)


@database
@pytest.mark.parametrize("panel, failed, waiting, passed", [
    ("billing", lambda: billing(jobs__sync__health="failed"), lambda: billing(jobs__sync__health="unknown"), lambda: billing()),
    ("backups", lambda: status.backups({"web": "critical"}, [incident("backup_web_verify")], 1_800_000_000),
     lambda: status.backups({}, [incident("backup_web_verify")], 1_800_000_000),
     lambda: status.backups({}, [], 1_800_000_000))])
def test_the_page_never_says_all_clear_before_a_recovery_is_confirmed(monkeypatch, panel, failed, waiting, passed):
    """The route and the alert agree: red, amber while nothing confirms the recovery, then green with one message."""
    monkeypatch.setattr(backup_monitor, "status", lambda values, now: [
        {"source": key, "severity": value, "problem": "Release check failed", "action": "Check it"} for key, value in values.items()])

    async def scenario(api, tokens, db):
        await admins(db)
        monkeypatch.setattr(noc_alerts, "HOLD_S", {})
        for build, tone, messages in ((failed, "red", 1), (waiting, "amber", 1), (passed, "green", 2)):
            answers(monkeypatch, **{panel: build()})
            await noc_alerts.check([panel])
            reply = await api.get("/api/operations/panels", headers=auth(tokens["admin"]))
            shown, = reply.json()["panels"]
            assert shown["tone"] == tone and (shown["headline"] == "All clear") == (tone == "green")
            assert "unsure" not in shown and len(await queued(db, "push")) == messages
    with_governance(monkeypatch, scenario)


@database
def test_a_panel_switched_off_and_on_again_tells_what_is_red(monkeypatch):
    async def scenario(api, tokens, db):
        await admins(db)
        bill = red(("held", 1), panel="billing")
        for reading, pushes in ((bill, 1), (status.panel("billing", [], tone="off"), 1), (bill, 2)):
            answers(monkeypatch, billing=reading)
            await noc_alerts.check(["billing"])
            assert len(await queued(db, "push")) == pushes
    with_governance(monkeypatch, scenario)


@database
def test_the_row_is_written_only_when_what_is_open_changes(monkeypatch):
    async def scenario(api, tokens, db):
        await admins(db)
        told = AsyncMock(wraps=noc_alerts._tell)
        monkeypatch.setattr(noc_alerts, "_tell", told)
        for problems, writes in (([], 0), ([("held", 2)], 1), ([("held", 2)], 1), ([("held", 1)], 2), ([("held", 1)], 2),
                                 ([], 3), ([], 3)):
            answers(monkeypatch, billing=red(*problems, panel="billing"))
            await noc_alerts.check(["billing"])
            assert told.await_count == writes
    with_governance(monkeypatch, scenario)


@database
def test_another_server_that_already_told_it_stops_a_second_message(monkeypatch):
    async def scenario(api, tokens, db):
        await admins(db)
        answers(monkeypatch, security=red(("critical", 1)))
        await noc_alerts.check([])  # loaded: nothing told yet
        await db.operations_settings.update_one({"id": noc_alerts.ROW}, {"$set": {
            "id": noc_alerts.ROW, "panels.security": {"open": {"critical": 1}, "seq": 4}}}, upsert=True)
        await noc_alerts.check(["security"])
        assert not await queued(db, "push") and noc_alerts._told["security"]["open"] == {"critical": 1}
    with_governance(monkeypatch, scenario)


@database
def test_security_and_costs_reach_only_whom_they_should(monkeypatch):
    async def scenario(api, tokens, db):
        await admins(db)
        monkeypatch.setenv("COST_OWNER_USER_ID", "boss")
        answers(monkeypatch, security=red(("critical", 1)), costs=red(("budget", 1), panel="costs"))
        await noc_alerts.check(["security"])
        assert len(await queued(db, "push")) == 1 and not await queued(db, "email")  # the finding has its own email
        await noc_alerts.check(["costs"])
        assert (await queued(db, "push"))[-1]["to"] == ["boss"]
        assert [m["to"] for m in await queued(db, "email")] == ["boss@example.com"]
    with_governance(monkeypatch, scenario)


@database
def test_with_the_database_down_known_devices_ring_once_and_the_message_follows(monkeypatch):
    async def scenario(api, tokens, db):
        await admins(db)
        rung = AsyncMock(return_value=1)
        monkeypatch.setattr(push_direct, "ring", rung)
        down = status.panel("operations", [status.problem("database", "red", "Database: open incident")])
        answers(monkeypatch, operations=down)
        await noc_alerts.check([])  # while it still answers
        real = noc_alerts._tell
        monkeypatch.setattr(noc_alerts, "_tell", AsyncMock(side_effect=ConnectionError("no")))
        await noc_alerts.check(["operations"])
        await noc_alerts.check(["operations"])
        rung.assert_awaited_once_with([{"device_token": "phone", "platform": "web"}], "Operations: needs attention")
        assert not await queued(db, "push")
        monkeypatch.setattr(noc_alerts, "_tell", real)
        await noc_alerts.check(["operations"])
        assert len(await queued(db, "push")) == 1
    with_governance(monkeypatch, scenario)


@database
def test_a_queue_that_fails_never_rings_for_a_private_panel(monkeypatch):
    """Running costs is its owner's alone, and the devices kept in memory are every administrator's."""
    async def scenario(api, tokens, db):
        await admins(db)
        await db.push_tokens.insert_one({"device_token": "other", "user_id": "adm", "platform": "web",
                                         "updated_at": datetime.now(timezone.utc).isoformat()})
        monkeypatch.setenv("COST_OWNER_USER_ID", "boss")
        rung = AsyncMock(return_value=1)
        monkeypatch.setattr(push_direct, "ring", rung)
        answers(monkeypatch, costs=red(("budget", 1), panel="costs"), security=red(("critical", 1)),
                billing=red(("held", 1), panel="billing"), operations=red(("database", 1), panel="operations"))
        await noc_alerts.check([])
        assert {d["device_token"] for d in noc_alerts._devices} == {"phone", "other"}
        real = noc_alerts._tell
        monkeypatch.setattr(noc_alerts, "_tell", AsyncMock(side_effect=TimeoutError()))
        await noc_alerts.check(["costs", "security", "billing"])
        rung.assert_not_awaited()
        await noc_alerts.check(["operations"])
        assert rung.await_count == 1 and rung.await_args.args[1] == "Operations: needs attention"
        monkeypatch.setattr(noc_alerts, "_tell", real)
        await noc_alerts.check(["costs"])  # the next pass gets through, to the owner only
        push, = await queued(db, "push")
        assert push["to"] == ["boss"] and rung.await_count == 1
        assert [m["to"] for m in await queued(db, "email")] == ["boss@example.com"]
    with_governance(monkeypatch, scenario)


@database
def test_the_route_is_for_admins_and_keeps_costs_private(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(status, "READERS", {key: AsyncMock(return_value=status.panel(key, [])) for key in status.PANELS})
        assert (await api.get("/api/operations/panels", headers=auth(tokens["a"]))).status_code == 403
        reply = await api.get("/api/operations/panels", headers=auth(tokens["admin"]))
        assert "no-store" in reply.headers["cache-control"]
        assert [p["id"] for p in reply.json()["panels"]] == ["operations", "security", "billing", "backups"]
        monkeypatch.setenv("COST_OWNER_USER_ID", "adm")
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        again = await api.get("/api/operations/panels", headers=auth(tokens["admin"]))
        assert [p["id"] for p in again.json()["panels"]] == list(status.PANELS)
        assert status.READERS["billing"].await_count == 1  # shared for a few seconds
    with_governance(monkeypatch, scenario)


@database
def test_the_real_readers_answer(monkeypatch):
    async def scenario(api, tokens, db):
        for name in ("OPS_DATABASE_URL", "BILLING_ENABLED", "BACKUP_NOC"):
            monkeypatch.delenv(name, raising=False)
        await db.audit_findings.insert_one({"id": "f", "category": "security", "severity": "high", "status": "open",
                                            "first_seen": "2026-12-01T00:00:00+00:00"})
        found = {p["id"]: p["tone"] for p in (await api.get(
            "/api/operations/panels", headers=auth(tokens["admin"]))).json()["panels"]}
        assert found == {"operations": "off", "security": "amber", "billing": "off", "backups": "off"}
    with_governance(monkeypatch, scenario)


@database
def test_open_incidents_come_from_the_operations_store(monkeypatch):
    from core import operations_store as ops
    from test_operations_store import _fresh_database, _snap

    async def go():
        monkeypatch.setenv("OPS_DATABASE_URL", await _fresh_database())
        store = ops.OperationsStore()
        try:
            silent = await store.open_incidents()
            await store.publish(_snap(ops, [("P2", "api"), ("P1", "database")]))
            async with store.pool.acquire() as conn:  # one technical alert given up on yesterday, one last week
                await conn.execute("""UPDATE ops.alert_events SET dead_at=now()-CASE WHEN id=(SELECT min(id)
                    FROM ops.alert_events) THEN interval '1 day' ELSE interval '8 days' END""")
            return silent, await store.open_incidents()
        finally:
            await store.close()
    silent, found = asyncio.run(go())
    assert silent == {"incidents": [], "reporting": False, "undelivered": 0}
    assert found["undelivered"] == 1
    assert found["reporting"] and [i["service"] for i in found["incidents"]] == ["database", "api"]
    assert found["incidents"][0] == {"service": "database", "severity": "P1", "message": "m", "handed_over": False}


def test_ringing_without_the_database_sends_the_label_alone(monkeypatch):
    sent = []

    async def web(client, token, title, body, data):
        sent.append((token, title, body, data))
        if token == "bad":
            raise RuntimeError("refused")
        return True
    monkeypatch.setattr(push_direct.web_push, "send", web)
    rows = [{"device_token": "bad", "platform": "web"}, {"device_token": "good", "platform": "web"}]
    assert asyncio.run(push_direct.ring(rows, "Operations: needs attention")) == 1
    assert sent[1] == ("good", "Operations: needs attention", push_direct.LOCK_SCREEN_BODY, {})


def test_a_slow_push_service_doesnt_hold_up_the_other_administrators_without_the_database(monkeypatch):
    """#1499: the devices are rung together, two at once here, with one limit for all of them."""
    sent, busy, most = [], set(), []

    async def web(client, token, title, body, data):
        busy.add(token)
        most.append(len(busy))
        try:
            await asyncio.sleep(60 if token == "slow" else 0)
            sent.append(token)
            return True
        finally:
            busy.discard(token)
    monkeypatch.setattr(push_direct.web_push, "send", web)
    monkeypatch.setattr(push_direct, "AT_ONCE", 2)
    monkeypatch.setattr(push_direct, "SEND_S", .3)
    rows = [{"device_token": t, "platform": "web"} for t in ("slow", "a", "b", "c")]
    assert asyncio.run(asyncio.wait_for(push_direct.ring(rows, "Operations: needs attention"), 5)) == 3
    assert sent == ["a", "b", "c"] and max(most) == 2 and not busy


def test_one_panel_that_fails_or_hangs_is_unknown_and_hides_nothing(monkeypatch):
    monkeypatch.setattr(status.economy, "diagnostic_budget", lambda normal: .05)
    monkeypatch.setitem(status.READERS, "security", AsyncMock(side_effect=RuntimeError("secret address")))
    monkeypatch.setitem(status.READERS, "billing", lambda: asyncio.sleep(5))
    monkeypatch.setitem(status.READERS, "backups", AsyncMock(return_value=status.panel("backups", [])))
    started = time.monotonic()
    got = asyncio.run(status.read(["security", "billing", "backups"]))
    assert {k: v["tone"] for k, v in got.items()} == {"security": "unknown", "billing": "unknown", "backups": "green"}
    assert "secret" not in str(got) and time.monotonic() - started < 2


@database
def test_a_test_alert_goes_to_the_caller_once_a_minute(monkeypatch):
    async def scenario(api, tokens, db):
        sent = AsyncMock(return_value={"devices": 1, "delivered": 1})
        monkeypatch.setattr(push_direct, "send", sent)
        await db.users.update_one({"id": "adm"}, {"$set": {"email": "adm@example.com"}})
        reply = await api.post("/api/operations/panels/test-alert", headers=auth(tokens["admin"]))
        assert reply.json() == {"devices": 1, "delivered": 1, "email": True}
        assert sent.await_args.args[1] == ["adm"]
        assert (await api.post("/api/operations/panels/test-alert", headers=auth(tokens["admin"]))).status_code == 429
    with_governance(monkeypatch, scenario)


@database
def test_only_administrators_see_the_switch(monkeypatch):
    async def scenario(api, tokens, db):
        dealer = (await api.get("/api/notifications/preferences", headers=auth(tokens["a"]))).json()
        admin = (await api.get("/api/notifications/preferences", headers=auth(tokens["admin"]))).json()
        assert "noc_alerts" not in dealer["catalog"] and "noc_alerts" in admin["catalog"]
        assert admin["preferences"]["noc_alerts"] is True and admin["email"]["noc_alerts"] is True
    with_governance(monkeypatch, scenario)
