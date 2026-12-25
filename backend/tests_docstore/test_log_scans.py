"""Log scans (#293): each rule finds the pattern planted for it, a finding stays open until acknowledged, serious
ones are e-mailed once, the same thing is not raised twice, and a rule that fails is itself a finding."""
import asyncio
import logging
import pathlib
import re
import time
import uuid
from datetime import datetime, timedelta, timezone

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness

NOW = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)  # a Wednesday, midday in Johannesburg


def at(minutes_ago: float) -> str:
    return (NOW - timedelta(minutes=minutes_ago)).isoformat()


async def plant(db, **fields):
    entry = {"id": uuid.uuid4().hex, "at": at(1), "op": "event", "actor_type": "user", **fields}
    await db.audit_events.insert_one(entry)
    return entry


def setup(monkeypatch, db):
    from core import audit_integrity, edge_refusals, log_scans, notify_outbox
    monkeypatch.setattr(notify_outbox, "db", db)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    monkeypatch.setattr(audit_integrity, "STATE", {**audit_integrity.STATE, "guard": "installed", "last_verify": None})
    edge_refusals.reset()
    import governance
    for field, value in governance.HEALTH.items():  # counters other tests left behind are not this scenario's
        if isinstance(value, int):
            governance.HEALTH[field] = 0
    governance._pending.clear()
    # this process's own state between tests: counter baselines, what has been said, and how long it has been up
    log_scans._BASELINE.clear()
    log_scans._SAID.clear()
    monkeypatch.setattr(log_scans, "_STARTED", time.monotonic())

    async def none_overdue(*_a, **_k):  # entries are planted without seals here; the overdue rule has its own test
        return 0
    monkeypatch.setattr(audit_integrity, "overdue", none_overdue)
    return log_scans


async def titles(db, **flt):
    return sorted(f["rule"] for f in await db.audit_findings.find(flt, {"_id": 0}).to_list(None))


def test_security_rules_find_what_is_planted(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        night = datetime(2026, 12, 2, 0, 30, tzinfo=timezone.utc)  # 02:30 in Johannesburg
        await scans.scan(db, night - timedelta(minutes=5))  # the first pass only learns
        await plant(db, event="api.request", actor_role="admin", actor_id="adm", actor_name="Ann Admin", method="POST",
                    path="/api/admin/dealers/ub/active", summary="POST /api/admin/dealers/ub/active → 200", details={"status": 200},
                    at=night.isoformat())
        await plant(db, event="api.request", actor_role="admin", actor_id="adm", actor_name="Ann Admin", method="POST",
                    path="/api/auth/renew", details={"status": 200}, at=night.isoformat())
        await scans.scan(db, night + timedelta(minutes=1))
        for i in range(5):  # one address, five accounts
            await plant(db, event="auth.login_failed", ip="203.0.113.9", entity_id=f"u{i}", details={"email": f"d{i}@example.com"})
        for i in range(4):  # one account, four addresses
            await plant(db, event="auth.login_failed", ip=f"198.51.100.{i}", entity_id="victim", details={"email": "v@example.com"})
        await plant(db, event="auth.login", actor_role="admin", actor_id="adm", entity_id="adm", ip="192.0.2.1", at=at(60 * 24 * 3))
        await plant(db, event="auth.login", actor_role="admin", actor_id="adm", entity_id="adm", ip="192.0.2.77", actor_name="Ann Admin")
        await plant(db, event="security.admin_created", summary="Staff account created", actor_name="Ann Admin")
        result = await scans.scan(db, NOW)
        return result, await db.audit_findings.find({}, {"_id": 0}).to_list(None)

    result, findings = run(monkeypatch, scenario)
    by_rule = {f["rule"]: f for f in findings}
    assert set(by_rule) == {"signin_spray", "signin_many_addresses", "staff_new_address", "privilege_change", "admin_outside_hours"}
    assert by_rule["signin_spray"]["severity"] == "high" and {k: v for k, v in by_rule["signin_spray"]["evidence"].items() if k != "window_end"} == {"ip": "203.0.113.9", "accounts": 5}
    assert by_rule["staff_new_address"]["title"] == "Ann Admin signed in from an address not seen before"
    assert by_rule["privilege_change"]["severity"] == "high" and by_rule["admin_outside_hours"]["evidence"]["changes"] == 1
    evidence = by_rule["admin_outside_hours"]["evidence"]
    assert evidence["methods"] == ["POST"] and evidence["first_at"] == evidence["last_at"]
    assert evidence["work_zone"] == "Africa/Johannesburg"
    assert evidence["paths"] == ["/api/admin/dealers/ub/active"]  # exclude the renewal
    assert all(f["status"] == "open" and f["category"] == "security" for f in findings) and result["rules_failed"] == []


def test_helpdesk_and_regional_staff_are_watched_like_admins(monkeypatch):
    from core.helpdesk_access import HELPDESK_ROLES
    roles = sorted(HELPDESK_ROLES) + ["regional_manager"]

    async def scenario(db, governance):
        from core import audit_reports
        scans = setup(monkeypatch, db)
        night = datetime(2026, 12, 2, 0, 30, tzinfo=timezone.utc)  # 02:30 in Johannesburg
        await db.users.insert_one({"id": "desk", "role": "helpdesk_agent", "email": "desk@example.com",
                                   "dealer_info": {"first_name": "Dina", "last_name": "Desk"}})
        await scans.scan(db, night - timedelta(minutes=5))  # the first pass only learns
        for who in [*roles, "dealer"]:
            person = dict(actor_role=who, actor_id=who, entity_id=who, actor_name=who)
            await plant(db, event="auth.login", ip="192.0.2.1", at=(night - timedelta(days=3)).isoformat(), **person)
            await plant(db, event="auth.login", ip="192.0.2.77", at=night.isoformat(), **person)
            await plant(db, event="api.request", method="POST", path="/api/helpdesk/tickets/1", details={"status": 200},
                        at=night.isoformat(), **person)
        by = dict(actor_id="adm", actor_name="Ann Admin", actor_role="admin", collection="users", entity_id="desk", at=night.isoformat())
        await plant(db, event="security.helpdesk_created", details={"role": "helpdesk_agent"}, **by)
        await plant(db, event="security.helpdesk_changed", details={"previous_role": "helpdesk_agent", "previous_active": True,
                                                                    "role": "helpdesk_manager", "active": False}, **by)
        await plant(db, event="security.operator_removed", **by)
        await scans.scan(db, night + timedelta(minutes=1))
        found = await db.audit_findings.find({}, {"_id": 0}).to_list(None)
        report = await audit_reports.run(db, "admin_actions", "2026-12-01", "2026-12-03")
        return found, {s["title"]: s["rows"] for s in report["sections"]}

    found, report = run(monkeypatch, scenario)
    for rule, field in (("staff_new_address", "user_id"), ("admin_outside_hours", "actor_id")):
        assert sorted(f["evidence"][field] for f in found if f["rule"] == rule) == sorted(roles)
    changes = {f["evidence"]["event"]: (f["severity"], f["title"], f["detail"]) for f in found if f["rule"] == "privilege_change"}
    assert {k: v[:2] for k, v in changes.items()} == {
        "security.helpdesk_created": ("medium", "Ann Admin created a helpdesk account for Dina Desk"),
        "security.helpdesk_changed": ("low", "Ann Admin changed Dina Desk's helpdesk access"),
        "security.operator_removed": ("medium", "Ann Admin removed Dina Desk's security operator rights")}
    assert "It is now helpdesk manager, switched off. Before: helpdesk agent, active." in changes["security.helpdesk_changed"][2]
    assert sorted(r[0] for r in report["Requests to change something, by admin and staff accounts"]) == sorted(roles)
    assert sorted({r[0] for r in report["Admin and staff sign-ins, by address"]}) == sorted(roles)


def test_system_rules_find_new_repeated_and_rising_errors(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})

        async def log(message, scope="kredo", minutes_ago=1.0, level="ERROR"):
            await db.system_logs.insert_one({"id": uuid.uuid4().hex, "at": at(minutes_ago), "level": level, "scope": scope,
                                             "message": message, "where": "kredo_client.py:190 in call"})
        await log("lookup 4411 timed out", minutes_ago=60 * 24)  # already normal before the first pass
        learned = await scans.scan(db, NOW - timedelta(minutes=5))
        await log("lookup 9001 timed out")  # the same error with another number: known
        await log("TLS handshake failed for order 77")  # never seen before
        for i in range(25):
            await log(f"queue full, dropped job {i}", scope="worker")
        for _ in range(20):
            await log("App crash on android 1.0.7: boom", scope="client.android", level="WARNING")
        from core import edge_refusals
        for _ in range(60):
            edge_refusals.note("origin_gate", 403)
        first = await scans.scan(db, NOW)
        again = await scans.scan(db, NOW + timedelta(minutes=1))
        return learned, first, again, await db.audit_findings.find({}, {"_id": 0}).to_list(None)

    learned, first, again, findings = run(monkeypatch, scenario)
    assert learned["new"] == []  # the first pass raises nothing it merely learned
    rules = sorted(f["rule"] for f in findings)
    assert rules == ["app_errors", "error_rise", "new_error", "new_error", "refusals", "repeated_error"]
    new_errors = sorted(f["evidence"]["signature"] for f in findings if f["rule"] == "new_error")
    assert new_errors == ["kredo: TLS handshake failed for order #", "worker: queue full, dropped job #"]
    refusals = next(f for f in findings if f["rule"] == "refusals")
    assert refusals["severity"] == "high" and "secret may not match" in refusals["detail"]
    assert again["new"] == [] and len(first["new"]) == 6  # the same things are not raised twice


def test_data_handling_rules_and_the_email_digest(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        await db.users.insert_many([{"id": "adm", "role": "admin", "email": "admin@example.com", "active": True},
                                    {"id": "adm2", "role": "admin", "email": "second@example.com", "active": True}])
        await db.dealer_groups.insert_one({"id": "g1", "dealership_ids": ["DA", "DC"]})
        await scans.scan(db, datetime.now(timezone.utc) - timedelta(minutes=5))  # this scenario writes real changes, so it runs at the real time
        ctx = {"request_id": "r1", "method": "POST", "path": "/api/x", "ip": "1.2.3.4", "user_agent": "t", "actor": None}
        token = governance._request.set(ctx)
        governance.set_actor({"id": "ua", "email": "a@example.com", "role": "dealer", "dealership_id": "DA"})
        try:
            await db.covers.insert_many([{"id": f"c{i}"} for i in range(60)])
            await db.covers.delete_many({})  # a person deleting 60 records at once
            await db.submissions.insert_one({"id": "s-b", "dealership_id": "DB"})
            await db.submissions.insert_one({"id": "s-c", "dealership_id": "DC"})
            await db.submissions.update_one({"id": "s-b"}, {"$set": {"price": 1}})  # another dealership's car
            await db.submissions.update_one({"id": "s-c"}, {"$set": {"price": 1}})  # their own group's: fine
            await db.scratch.insert_one({"id": "x"})
            await db.scratch.drop()
        finally:
            governance._request.reset(token)
        after = datetime.now(timezone.utc) + timedelta(seconds=1)
        first = await scans.scan(db, after)
        again = await scans.scan(db, after + timedelta(minutes=5))
        findings = await db.audit_findings.find({}, {"_id": 0}).to_list(None)
        mail = await db.notify_outbox.find({"channel": "email"}, {"_id": 0}).to_list(None)
        return first, again, findings, mail

    first, again, findings, mail = run(monkeypatch, scenario)
    by_rule = {f["rule"]: f for f in findings}
    assert set(by_rule) == {"bulk_delete", "collection_dropped", "cross_dealership_change"}
    assert by_rule["bulk_delete"]["severity"] == "high" and by_rule["bulk_delete"]["evidence"]["count"] == 60
    assert by_rule["collection_dropped"]["severity"] == "critical"
    assert by_rule["cross_dealership_change"]["evidence"]["entity_id"] == "s-b"  # not s-c: same dealer group
    assert sorted(m["to"] for m in mail) == ["admin@example.com", "second@example.com"]  # one digest each, once
    assert mail[0]["payload"]["subject"] == "TradeApp: 3 serious finding(s) in the logs"
    assert all(f["emailed"] for f in findings) and again["emails_queued"] == 0 and first["emails_queued"] == 2


def test_a_finding_stays_open_until_acknowledged_and_a_failed_rule_is_a_finding(monkeypatch, caplog):
    async def scenario(db, governance):
        from core import audit_integrity
        from routes import governance as gov_routes
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(gov_routes, "db", db)

        async def broken(_pass):
            raise RuntimeError("rule bug")
        monkeypatch.setattr(scans, "RULES", (broken, scans.trail_integrity))
        monkeypatch.setattr(audit_integrity, "STATE", {"guard": "installed", "last_verify": {
            "ok": False, "at": NOW.isoformat(), "altered": ["e1"], "altered_count": 1, "missing": [], "missing_count": 0,
            "chain_breaks": 0, "checked": 10}})
        result = await scans.scan(db, NOW)
        listed = await gov_routes.admin_findings(status="open", limit=100, current={})
        summary = await gov_routes.admin_findings_summary(current={})
        tampered = next(f for f in listed["items"] if f["rule"] == "trail_tampered")
        admin = {"id": "adm", "email": "admin@example.com"}
        done = await gov_routes.admin_acknowledge_finding(tampered["id"], gov_routes.AcknowledgeBody(note="Restored from backup"), current=admin)
        await scans.scan(db, NOW + timedelta(minutes=5))  # the same finding again: stays acknowledged, not reopened
        after = await gov_routes.admin_findings(status="open", limit=100, current={})
        events = [e["event"] for e in await db.audit_events.find({"collection": "audit_findings"}, {"_id": 0}).sort("at", 1).to_list(None)]
        return result, listed["items"], summary, done["finding"], after["items"], events

    caplog.set_level(logging.ERROR, logger="audit.scans")
    result, listed, summary, done, after, events = run(monkeypatch, scenario)
    assert result["rules_failed"] == ["broken"] and sorted(f["rule"] for f in listed) == ["scan_rule_failed", "trail_tampered"]
    assert summary["open"] == 2 and summary["by_severity"]["critical"] == 1 and summary["by_category"]["security"] == 1
    assert (done["status"], done["note"], done["acknowledged_by"]["email"]) == ("acknowledged", "Restored from backup", "admin@example.com")
    assert [f["rule"] for f in after] == ["scan_rule_failed"]
    assert events == ["finding.raised", "finding.raised", "finding.acknowledged"]
    assert any("Log scan rule broken failed" in r.getMessage() for r in caplog.records)  # logged too, with its stack


# ----------------------------------------------------------------------------- review of #309

def _restart(monkeypatch, scans, governance):
    """As a deploy does: a new process, so its counters, baselines and name start again."""
    from core import edge_refusals
    edge_refusals.reset()
    for field, value in governance.HEALTH.items():
        if isinstance(value, int):
            governance.HEALTH[field] = 0
    scans._BASELINE.clear()
    monkeypatch.setattr(scans, "BOOT", uuid.uuid4().hex[:8])


def test_counters_from_before_a_restart_do_not_hide_new_failures(monkeypatch):
    async def scenario(db, governance):
        from core import edge_refusals
        scans = setup(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        for _ in range(40):
            edge_refusals.note("origin_gate", 403)
        governance.HEALTH["events_lost"] = 3
        before = await scans.scan(db, NOW - timedelta(minutes=10))
        _restart(monkeypatch, scans, governance)
        for _ in range(55):  # more than the threshold since the restart, though only 15 more than the old total
            edge_refusals.note("origin_gate", 403)
        governance.HEALTH["events_lost"] = 2  # fewer than the old total of 3
        after = await scans.scan(db, NOW)
        quiet = await scans.scan(db, NOW + timedelta(minutes=5))  # nothing new on this server since: nothing raised
        state = await db.log_scan_state.find_one({"id": "state"}, {"_id": 0})
        return before, after, quiet, state, await db.audit_findings.find({}, {"_id": 0}).sort("first_seen", 1).to_list(None)

    before, after, quiet, state, findings = run(monkeypatch, scenario)
    assert [f["title"] for f in before["new"]] == ["Audit events were lost"]  # 40 refusals is under the threshold
    assert sorted(f["title"] for f in after["new"]) == ["55 requests refused by the origin gate", "Audit events were lost"]
    lost = [f for f in findings if f["rule"] == "trail_events_lost"]
    assert [f["evidence"]["count"] for f in lost] == [3, 2] and lost[0]["evidence"]["server"] != lost[1]["evidence"]["server"]
    assert quiet["new"] == []
    assert "health" not in state and "refusals" not in state  # no counter reading is stored for another server to misread


def test_two_passes_at_once_run_one_and_skip_the_other(monkeypatch):
    async def scenario(db, governance):
        from routes import governance as gov_routes
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(gov_routes, "db", db)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        # the endpoint scans at the real time, so this scenario runs at the real time too: whichever of the three
        # passes gets the lock must find the same thing
        moment = datetime.now(timezone.utc)
        await scans.scan(db, moment - timedelta(minutes=5))
        await db.system_logs.insert_one({"id": "l1", "at": (moment - timedelta(minutes=1)).isoformat(), "level": "ERROR", "scope": "kredo",
                                         "message": "TLS handshake failed", "where": "kredo_client.py:190 in call"})
        real = scans.errors

        async def slow_errors(p):
            await asyncio.sleep(0.3)  # long enough for the second pass to arrive while this one holds the lock
            return await real(p)
        monkeypatch.setattr(scans, "RULES", (slow_errors,))
        skipped_before = scans.COUNTS["passes_skipped"]
        results = await asyncio.gather(scans.scan(db, moment), gov_routes.admin_scan_now(current={}), scans.scan(db, moment))
        known = await db.log_scan_known_errors.find({}, {"_id": 0}).to_list(None)
        return results, await db.audit_findings.find({}, {"_id": 0}).to_list(None), known, scans.COUNTS["passes_skipped"] - skipped_before

    results, findings, known, skipped = run(monkeypatch, scenario)
    assert sorted("skipped" in r for r in results) == [False, True, True] and skipped == 2
    assert next(r for r in results if "skipped" in r)["skipped"] == "another scan pass is running"
    assert [f["rule"] for f in findings] == ["new_error"]  # found once, and no false "a scan rule failed"
    assert len(known) == 1 and known[0]["count"] == 1  # counted once


def test_an_email_that_could_not_be_queued_is_owed_until_it_is(monkeypatch, caplog):
    async def scenario(db, governance):
        from core import notify_outbox
        scans = setup(monkeypatch, db)
        await scans.scan(db, NOW - timedelta(minutes=10))
        await plant(db, event="security.admin_created", summary="Staff account created", actor_name="Ann Admin", at=at(7))
        nobody = await scans.scan(db, NOW - timedelta(minutes=5))  # a serious finding, and no admin to tell
        nobody_again = await scans.scan(db, NOW - timedelta(minutes=4))
        await db.users.insert_many([{"id": "adm", "role": "admin", "email": "admin@example.com", "active": True},
                                    {"id": "adm2", "role": "admin", "email": "second@example.com", "active": True}])
        real = notify_outbox.enqueue

        async def flaky(key, channel, to, payload):
            if to == "second@example.com":
                raise ConnectionError("outbox unreachable")
            return await real(key, channel, to, payload)
        monkeypatch.setattr(notify_outbox, "enqueue", flaky)
        partial = await scans.scan(db, NOW)
        half = await db.audit_findings.find_one({"rule": "privilege_change"}, {"_id": 0})
        monkeypatch.setattr(notify_outbox, "enqueue", real)
        rest = await scans.scan(db, NOW + timedelta(minutes=5))
        done = await scans.scan(db, NOW + timedelta(minutes=10))
        mail = await db.notify_outbox.find({"channel": "email"}, {"_id": 0}).to_list(None)
        # queued is not delivered: the finding follows what the outbox says became of its e-mails
        await db.notify_outbox.update_one({"to": "admin@example.com"}, {"$set": {"status": "sent"}})
        await scans.scan(db, NOW + timedelta(minutes=15))
        one_sent = (await db.audit_findings.find_one({"rule": "privilege_change"}, {"_id": 0}))["notice_state"]
        await db.notify_outbox.update_one({"to": "second@example.com"}, {"$set": {"status": "sent"}})
        await scans.scan(db, NOW + timedelta(minutes=20))
        final = await db.audit_findings.find_one({"rule": "privilege_change"}, {"_id": 0})
        return nobody, nobody_again, partial, half, rest, done, mail, one_sent, final

    caplog.set_level(logging.ERROR, logger="audit.scans")
    nobody, nobody_again, partial, half, rest, done, mail, one_sent, final = run(monkeypatch, scenario)
    assert nobody["coverage"]["notices_owed"] == 1 and nobody["coverage"]["complete"] is True and nobody["emails_queued"] == 0
    assert sum("nobody to e-mail" in r.getMessage() for r in caplog.records) == 1  # said once, not on every pass
    assert (partial["emails_queued"], partial["emails_failed"]) == (1, 1) and partial["new"] == []  # owed from an earlier pass
    assert [n["to"] for n in half["notices"]] == ["admin@example.com"] and half["notice_state"] == "queued"
    assert half["notice_complete"] is False  # one success never marks the other done
    assert (rest["emails_queued"], rest["emails_failed"]) == (1, 0) and done["emails_queued"] == 0
    assert sorted(m["to"] for m in mail) == ["admin@example.com", "second@example.com"]  # each once
    assert one_sent == "partly delivered"
    assert final["notice_state"] == "delivered" and final["notice_complete"] is True and final["notices_open"] is False
    assert sorted((n["to"], n["state"]) for n in final["notices"]) == [("admin@example.com", "delivered"), ("second@example.com", "delivered")]


def test_a_pass_that_fails_part_way_leaves_nothing_half_done(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        await scans.scan(db, NOW - timedelta(minutes=10))
        await plant(db, event="security.admin_created", summary="Staff account created", actor_name="Ann Admin", at=at(7))
        real = scans.queue_notices

        async def crash(*_a, **_k):
            raise ConnectionError("the server stopped here")
        monkeypatch.setattr(scans, "queue_notices", crash)
        try:
            await scans.scan(db, NOW - timedelta(minutes=5))
            crashed = False
        except ConnectionError:
            crashed = True
        between = (await db.audit_findings.count_documents({}), await db.notify_outbox.count_documents({}),
                   (await db.log_scan_state.find_one({"id": "state"}, {"_id": 0}))["last_run_at"])
        monkeypatch.setattr(scans, "queue_notices", real)
        later = await scans.scan(db, NOW + timedelta(hours=3))  # well past one interval: the rule reads on from its place
        return crashed, between, later, await db.notify_outbox.count_documents({"channel": "email"})

    crashed, between, later, mail = run(monkeypatch, scenario)
    assert crashed and between[:2] == (0, 0)  # no finding without its e-mail queued
    assert between[2] == (NOW - timedelta(minutes=10)).isoformat()  # and the scan's place did not move
    assert [f["title"] for f in later["new"]] == ["Ann Admin created an admin or staff account"] and later["emails_queued"] == 1 and mail == 1


def test_a_rule_keeps_its_place_through_a_failure_downtime_and_more_events_than_one_pass_reads(monkeypatch):
    async def scenario(db, governance):
        from routes import governance as gov_routes
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(gov_routes, "db", db)
        monkeypatch.setattr(scans, "READ_LIMIT", 3)
        real = scans.privilege_changes
        broken = {"on": True}

        async def privilege_changes(p):
            if broken["on"]:
                raise RuntimeError("rule bug")
            return await real(p)
        monkeypatch.setattr(scans, "RULES", (privilege_changes, scans.failed_signins))
        start = NOW - timedelta(hours=30)
        await plant(db, event="security.admin_created", summary="while the rule was broken", at=(start - timedelta(minutes=2)).isoformat())
        failed = await scans.scan(db, start)  # the first pass ever, and the rule fails on it
        broken["on"] = False
        # then the server is down for 30 hours, and seven more events are waiting when it is back
        for i in range(7):
            await plant(db, event="security.admin_created", summary=f"during downtime {i}", at=(NOW - timedelta(hours=10) + timedelta(minutes=10 * i)).isoformat())
        passes = [await scans.scan(db, NOW + timedelta(minutes=5 * i)) for i in range(5)]
        summary = await gov_routes.admin_findings_summary(current={})
        found = await db.audit_findings.find({"rule": "privilege_change"}, {"_id": 0}).sort("evidence.at", 1).to_list(None)
        behind = await db.audit_findings.count_documents({"rule": "scan_behind"})
        return failed, passes, summary, found, behind

    failed, passes, summary, found, behind = run(monkeypatch, scenario)
    assert failed["rules_failed"] == ["privilege_changes"] and failed["coverage"]["complete"] is False
    assert [p["rules_behind"] for p in passes[:2]] == [["privilege_changes"], ["privilege_changes"]]
    assert passes[0]["coverage"]["complete"] is False  # incomplete coverage is in the result
    assert passes[-1]["rules_behind"] == [] and passes[-1]["coverage"]["complete"] is True
    # nothing skipped: the event from before the failure, and every one from the 30 hours down, oldest first
    assert [f["evidence"]["summary"] for f in found] == ["while the rule was broken"] + [f"during downtime {i}" for i in range(7)]
    assert all(f["count"] == 1 for f in found)  # and each read once: nothing is re-read between passes
    assert behind >= 1 and summary["coverage"]["complete"] is True and summary["coverage"]["rules"] == 2


def test_many_events_at_the_same_instant_are_each_read_once_and_reading_never_stalls(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "READ_LIMIT", 3)
        monkeypatch.setattr(scans, "RULES", (scans.privilege_changes, scans.bulk_and_destructive_changes))
        await scans.scan(db, NOW - timedelta(minutes=10))
        same = at(5)
        for i in range(10):  # more than one pass reads, all with one timestamp: a time-only place would loop on them
            await plant(db, event="security.admin_created", summary=f"same instant {i}", at=same)
        # the second rule reads four streams: one has more than a pass reads, the others a little
        for i in range(7):
            await plant(db, op="bulk_delete", event="covers.bulk_delete", collection="covers", count=60, actor_name="Ann", at=at(4))
        await plant(db, event="audit.maintenance", summary="Audit trail maintenance: retention", actor_name="system", at=at(4))
        for i in range(2):
            await plant(db, event="dealers.delete", op="delete", collection="dealers", actor_type="system",
                        actor_name="script:purge-test-dealers (run by root)", at=at(4))
        passes = []
        for i in range(20):  # until neither rule is behind: the pass's own writes are new rows too, so allow for them
            passes.append(await scans.scan(db, NOW + timedelta(minutes=5 * i)))
            if not passes[-1]["rules_behind"]:
                break
        return passes, await db.audit_findings.find({}, {"_id": 0}).to_list(None)

    passes, findings = run(monkeypatch, scenario)
    privilege = [f for f in findings if f["rule"] == "privilege_change"]
    assert sorted(f["evidence"]["summary"] for f in privilege) == sorted(f"same instant {i}" for i in range(10))
    assert all(f["count"] == 1 for f in privilege)
    assert passes[0]["rules_behind"] == ["privilege_changes", "bulk_and_destructive_changes"] and passes[-1]["rules_behind"] == []
    assert len(passes) < 20  # it caught up: a full stream never stalls on one position
    assert sum(1 for f in findings if f["rule"] == "bulk_delete") == 7 and sum(1 for f in findings if f["rule"] == "trail_maintenance") == 1
    script = next(f for f in findings if f["rule"] == "script_ran")
    assert script["evidence"]["entries"] == 2 and script["count"] == 1  # the quiet streams were not read again while the busy one caught up


def test_an_event_whose_transaction_commits_after_the_pass_is_read_by_the_next_one_not_passed_over(monkeypatch):
    """The late commit the time cursor missed: a transaction that writes an event with an old time, still open while
    a pass runs (and while later events commit and are read), commits afterwards. The next pass reads it."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.privilege_changes, scans.errors))
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        await scans.scan(db, NOW - timedelta(minutes=5))
        pool = await db.client._pool.get()
        slow = await pool.acquire()
        tx = slow.transaction()
        await tx.start()
        try:
            old = (NOW - timedelta(hours=2)).isoformat()  # its time is long before the pass's position
            await slow.execute(f"INSERT INTO {db.audit_events._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                               *_raw_row({"id": "slow", "at": old, "op": "event", "event": "security.admin_created",
                                          "summary": "committed late", "actor_name": "Ann Admin", "actor_type": "user"}))
            await plant(db, event="security.admin_created", summary="committed on time", at=at(1))
            await db.system_logs.insert_one({"id": uuid.uuid4().hex, "at": at(1), "level": "ERROR", "scope": "kredo", "message": "lookup 1 timed out"})
            while_open = await scans.scan(db, NOW)
        finally:
            await tx.commit()
            await pool.release(slow)
        after = await scans.scan(db, NOW + timedelta(minutes=5))
        again = await scans.scan(db, NOW + timedelta(minutes=10))
        known = await db.log_scan_known_errors.find({}, {"_id": 0}).to_list(None)
        return while_open, after, again, known

    while_open, after, again, known = run(monkeypatch, scenario)
    admin = "created an admin or staff account"
    # While it is open, nothing committed after it is read from a position either: held, not lost (reading past it
    # is what lost rows). Counts over a fixed window of time still see whatever has committed.
    assert [f["title"] for f in while_open["new"] if f["title"].endswith(admin)] == []
    # the late one (by Ann Admin), and the one behind it (planted with no actor name)
    assert sorted(f["title"] for f in after["new"] if f["title"].endswith(admin)) == [f"Ann Admin {admin}", f"Someone {admin}"]
    assert "New error in Kredo: lookup 1 timed out" in [f["title"] for f in while_open["new"] + after["new"]]
    assert again["new"] == [] and [k["count"] for k in known] == [1]  # each row read once


def test_an_audit_event_written_late_by_the_retry_queue_with_its_original_time_is_still_scanned(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.privilege_changes,))
        await scans.scan(db, NOW - timedelta(minutes=5))

        class Down:
            def __getitem__(self, name):
                return self

            async def insert_one(self, doc):
                raise ConnectionError("database unreachable")
        await governance.record("security.admin_created", "Staff account created while the database was down", db=Down())
        kept = governance._pending[0][1]["at"]
        await scans.scan(db, NOW)                                  # the scan moves on while the event waits
        governance._pending[0] = (db, governance._pending[0][1])   # the database is back for the retry
        written = await governance.retry_pending()
        later = await scans.scan(db, NOW + timedelta(minutes=5))
        return kept, written, later, await db.audit_events.find_one({"event": "security.admin_created"}, {"_id": 0})

    kept, written, later, stored = run(monkeypatch, scenario)
    assert written == 1 and stored["at"] == kept                 # written with its original time, after the scan moved on
    assert [f["title"] for f in later["new"]] == ["TradeApp created an admin or staff account"]  # recorded outside a request


def scans_come_back(result) -> bool:
    from core import log_scans
    return log_scans.come_back_in(result) == log_scans.SCAN_EVERY_S


def _raw_row(doc: dict) -> tuple:
    import docstore
    return docstore.values._key(doc["id"]), docstore._dump(doc) if hasattr(docstore, "_dump") else docstore.values._dump(doc), \
        docstore.values._jsonb_text(docstore.values._dump(doc))


def test_an_incident_that_came_and_went_while_scans_were_not_running_is_still_found(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.failed_signins,))
        await scans.scan(db, NOW - timedelta(hours=6))  # the last pass before scans stopped running
        for i in range(5):  # three hours ago: one address, five accounts, over in a few minutes
            await plant(db, event="auth.login_failed", ip="203.0.113.9", entity_id=f"u{i}", details={"email": f"d{i}@example.com"},
                        at=(NOW - timedelta(hours=3, minutes=i)).isoformat())
        back = await scans.scan(db, NOW)
        again = await scans.scan(db, NOW + timedelta(minutes=5))
        return back, again, await db.audit_findings.find({}, {"_id": 0}).to_list(None)

    back, again, findings = run(monkeypatch, scenario)
    assert [f["title"] for f in back["new"]] == ["Failed sign-ins on 5 accounts from one address"]
    assert back["coverage"]["complete"] is True and again["new"] == []
    spray = findings[0]
    assert "The window ended at" in spray["detail"] and spray["evidence"]["window_end"] < NOW.isoformat()
    assert spray["count"] == 1  # found once


async def _late_rows(db, collection: str, docs: list[dict]) -> None:
    """Write rows the way a slow or retried writer does: inserted now, with the times they really happened."""
    for d in docs:
        await db[collection].insert_one({"id": uuid.uuid4().hex, **d})


def test_a_late_sign_in_spray_is_found_after_the_scan_has_moved_on_on_schedule(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.failed_signins,))
        for i in range(6):  # scans run every five minutes and find nothing
            await scans.scan(db, NOW - timedelta(minutes=30 - 5 * i))
        burst = NOW - timedelta(hours=2)  # long outside the 15-minute window of any pass from now on
        await _late_rows(db, "audit_events", [
            {"at": (burst + timedelta(minutes=i)).isoformat(), "op": "event", "event": "auth.login_failed", "ip": "198.51.100.7",
             "entity_id": f"u{i}", "details": {"email": f"d{i}@example.com"}, "actor_type": "anonymous"} for i in range(5)])
        found = await scans.scan(db, NOW)
        return found

    found = run(monkeypatch, scenario)
    assert [f["title"] for f in found["new"]] == ["Failed sign-ins on 5 accounts from one address"]


def test_a_late_event_completes_a_window_whose_other_events_were_read_on_time(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.failed_signins,))
        await scans.scan(db, NOW - timedelta(hours=1))
        t = NOW - timedelta(minutes=40)
        await _late_rows(db, "audit_events", [
            {"at": (t + timedelta(minutes=i)).isoformat(), "op": "event", "event": "auth.login_failed", "ip": "198.51.100.8",
             "entity_id": f"u{i}", "details": {"email": f"d{i}@example.com"}} for i in range(3)])
        on_time = await scans.scan(db, NOW - timedelta(minutes=30))  # three accounts: under the threshold
        await _late_rows(db, "audit_events", [  # two more from the same minutes, committed only now
            {"at": (t + timedelta(minutes=3 + i)).isoformat(), "op": "event", "event": "auth.login_failed", "ip": "198.51.100.8",
             "entity_id": f"v{i}", "details": {"email": f"e{i}@example.com"}} for i in range(2)])
        late = await scans.scan(db, NOW)
        return on_time, late

    on_time, late = run(monkeypatch, scenario)
    assert on_time["new"] == []
    assert [f["title"] for f in late["new"]] == ["Failed sign-ins on 5 accounts from one address"]


def test_events_spread_wider_than_the_window_are_not_counted_together(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.failed_signins,))
        await scans.scan(db, NOW - timedelta(hours=1))
        t = NOW - timedelta(minutes=50)
        await _late_rows(db, "audit_events", [  # five accounts from one address, but never more than three in 15 minutes
            {"at": (t + timedelta(minutes=m)).isoformat(), "op": "event", "event": "auth.login_failed", "ip": "198.51.100.9",
             "entity_id": f"u{i}", "details": {"email": f"d{i}@example.com"}} for i, m in enumerate((0, 1, 2, 20, 21))])
        return await scans.scan(db, NOW)

    assert run(monkeypatch, scenario)["new"] == []


def test_late_download_and_error_bursts_are_found(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.unusual_downloads, scans.errors))
        await scans.scan(db, NOW - timedelta(minutes=10))
        await scans.scan(db, NOW - timedelta(minutes=5))
        two_days = NOW - timedelta(days=2)
        await _late_rows(db, "audit_events", [
            {"at": (two_days + timedelta(minutes=i)).isoformat(), "op": "event", "event": "api.request", "method": "GET",
             "actor_type": "user", "actor_id": "ud", "actor_name": "Dee Dealer", "path": f"/api/vin-reports/{i}/pdf",
             "details": {"status": 200}} for i in range(31)])
        three_hours = NOW - timedelta(hours=3)
        await _late_rows(db, "system_logs", [
            {"at": (three_hours + timedelta(minutes=i)).isoformat(), "level": "ERROR", "scope": "kredo",
             "message": f"lookup {i} timed out"} for i in range(20)])
        await _late_rows(db, "system_logs", [
            {"at": (three_hours + timedelta(minutes=i)).isoformat(), "level": "WARNING", "scope": "client.ios",
             "message": f"request {i} failed"} for i in range(20)])
        return await scans.scan(db, NOW)

    titles = sorted(f["title"] for f in run(monkeypatch, scenario)["new"])
    assert "Dee Dealer downloaded 31 documents in 24 hours" in titles
    assert "The same error 20 times in an hour" in titles
    assert "The app reported 20 errors in an hour" in titles
    assert "Errors are up: 20 in an hour" in titles


def test_old_findings_are_not_starved_of_their_email_and_an_acknowledged_one_is_still_owed(monkeypatch):
    async def scenario(db, governance):
        from core import notify_outbox
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", ())
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})

        def finding(i, **extra):
            return {"id": f"f{i:04d}", "key": f"k{i}", "rule": "bulk_delete", "category": "data", "severity": "high", "status": "open",
                    "title": f"finding {i}", "detail": "d", "evidence": {}, "first_seen": (NOW - timedelta(days=40, minutes=-i)).isoformat(),
                    "last_seen": NOW.isoformat(), "count": 1, "notices": [], "notices_open": False, "notice_complete": False,
                    "notice_state": "none", "emailed": False, **extra}
        done = {"notices": [{"to": "admin@example.com", "key": "old", "state": "delivered"}], "notice_complete": True, "notice_state": "delivered"}
        # 20 old findings never e-mailed, then 230 newer ones already done: "the newest 200 open" would never reach the old ones
        await db.audit_findings.insert_many([finding(i) for i in range(20)] + [finding(i, **done) for i in range(20, 250)])
        await db.audit_findings.update_one({"id": "f0003"}, {"$set": {"status": "acknowledged", "note": "looked at it"}})
        real = notify_outbox.enqueue

        async def down(*_a, **_k):
            raise ConnectionError("outbox unreachable")
        monkeypatch.setattr(notify_outbox, "enqueue", down)
        failed = await scans.scan(db, NOW)
        monkeypatch.setattr(notify_outbox, "enqueue", real)
        sent = await scans.scan(db, NOW + timedelta(minutes=5))
        mail = await db.notify_outbox.find({"channel": "email"}, {"_id": 0}).to_list(None)
        acked = await db.audit_findings.find_one({"id": "f0003"}, {"_id": 0})
        still_owed = await db.audit_findings.count_documents({"notice_complete": {"$ne": True}})
        # a very old finding whose e-mail is still in the outbox is not forgotten: its state follows the outbox
        await db.notify_outbox.update_many({}, {"$set": {"status": "dead"}})
        await scans.scan(db, NOW + timedelta(minutes=10))
        dead = (await db.audit_findings.find_one({"id": "f0000"}, {"_id": 0}))["notice_state"]
        await db.audit_findings.update_one({"id": "f0001"}, {"$set": {"notices": [{"to": "admin@example.com", "key": "purged-long-ago", "state": "queued"}],
                                                                       "notices_open": True, "notice_state": "queued"}})
        await scans.scan(db, NOW + timedelta(minutes=15))
        gone = await db.audit_findings.find_one({"id": "f0001"}, {"_id": 0})
        return failed, sent, mail, acked, still_owed, dead, gone

    failed, sent, mail, acked, still_owed, dead, gone = run(monkeypatch, scenario)
    assert (failed["emails_queued"], failed["emails_failed"], failed["coverage"]["notices_owed"]) == (0, 1, 20)
    assert sent["emails_queued"] == 1 and len(mail) == 1 and mail[0]["payload"]["subject"] == "TradeApp: 20 serious finding(s) in the logs"
    assert "finding 0" in mail[0]["payload"]["html"] and "finding 3 (already acknowledged)" in mail[0]["payload"]["html"]
    assert acked["notice_complete"] is True and acked["status"] == "acknowledged" and still_owed == 0
    assert dead == "undeliverable"
    assert gone["notice_state"] == "unknown" and gone["notices_open"] is False  # its outbox row is gone: said, not left as queued


def test_each_recipients_delivery_is_tracked_separately(monkeypatch):
    from core import log_scans
    summary = log_scans.notice_summary
    assert summary([]) == "none"
    assert summary([{"state": "queued"}, {"state": "queued"}]) == "queued"
    assert summary([{"state": "delivered"}, {"state": "queued"}]) == "partly delivered"
    assert summary([{"state": "delivered"}, {"state": "undeliverable"}]) == "partly delivered"
    assert summary([{"state": "delivered"}, {"state": "delivered"}]) == "delivered"
    assert summary([{"state": "undeliverable"}, {"state": "unknown"}]) == "undeliverable"
    assert summary([{"state": "unknown"}]) == "unknown"


def test_in_production_a_trail_that_is_not_yet_protected_is_one_standing_finding(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.trail_integrity,))
        monkeypatch.delenv("AUDIT_SEAL_KEY", raising=False)
        elsewhere = await scans.scan(db, NOW)
        monkeypatch.setenv("APP_ENV", "production")
        monkeypatch.setattr(audit_integrity, "STATE", {**audit_integrity.STATE, "app_role_can_remove_guard": True})
        first = await scans.scan(db, NOW + timedelta(minutes=5))
        next_day = await scans.scan(db, NOW + timedelta(days=1))
        return elsewhere, first, next_day, await db.audit_findings.find({"rule": "trail_not_production_ready"}, {"_id": 0}).to_list(None)

    elsewhere, first, next_day, findings = run(monkeypatch, scenario)
    assert elsewhere["new"] == []  # development: not a finding
    assert [f["title"] for f in first["new"]] == ["The audit trail is not yet protected as production needs"]
    assert next_day["new"] == [] and len(findings) == 1 and findings[0]["count"] == 2  # one finding, not one a day
    assert len(findings[0]["evidence"]["gaps"]) == 2 and "#325" in findings[0]["detail"]


def test_a_new_gap_beside_an_acknowledged_one_is_told_and_a_fixed_one_closes(monkeypatch):
    """L46: one acknowledged "not yet protected" finding took every later gap in silence, and stayed open for good
    after the gaps were closed. Rows stored before this (one fixed key) are carried on, not raised again."""
    async def scenario(db, governance):
        from core import audit_integrity
        scans = setup(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        monkeypatch.setattr(scans, "RULES", (scans.trail_integrity,))
        monkeypatch.setenv("APP_ENV", "production")
        gaps = []
        monkeypatch.setattr(audit_integrity, "production_gaps", lambda: list(gaps))
        await db.audit_findings.insert_one({"_id": "old", "id": "old", "rule": "trail_not_production_ready", "category": "security",
                                            "key": "trail_not_production_ready:standing", "severity": "high", "title": "t", "detail": "one.",
                                            "status": "acknowledged", "note": "known", "first_seen": at(60), "last_seen": at(60), "count": 1,
                                            "evidence": {"gaps": ["one"]}, "emailed": True, "notice_complete": True, "wording": 2})

        async def scan(hours, *now_wrong):
            gaps[:] = now_wrong
            new = await scans.scan(db, NOW + timedelta(hours=hours))
            rows = await db.audit_findings.find({}, {"_id": 0}).sort("first_seen", 1).to_list(None)
            return len(new["new"]), new["emails_queued"], [(f["status"], f["detail"]) for f in rows]
        seen = [await scan(0, "one"), await scan(1, "one", "two"), await scan(2, "one", "two"), await scan(3, "one"),
                await scan(4, "one", "two"), await scan(5), await scan(40, "two"),
                await scan(41, "two", f"independent anchor (#641): {audit_integrity.FIRST_COMPARISON}")]
        monkeypatch.setattr(scans, "_STARTED", time.monotonic() - 3600)
        seen.append(await scan(42, "two", f"independent anchor (#641): {audit_integrity.FIRST_COMPARISON}"))
        closed = await db.audit_findings.find_one({"status": "acknowledged", "detail": "two."}, {"_id": 0})
        return seen, closed, await db.audit_events.count_documents({"event": "finding.cleared"})

    seen, closed, cleared = run(monkeypatch, scenario)
    known = ("acknowledged", "one.")
    assert seen[0] == (0, 0, [known])                                    # the old row goes on covering its gap
    assert seen[1] == (1, 1, [known, ("open", "two.")])                  # the new gap is a finding of its own, e-mailed
    assert seen[2] == (0, 0, [known, ("open", "two.")])                  # and stays one
    assert seen[3] == (0, 0, [known, ("acknowledged", "two.")])          # fixed: closed
    assert seen[4] == (0, 0, [known, ("open", "two.")])                  # back within the day: open again, not e-mailed again
    assert seen[5] == (0, 0, [known, ("acknowledged", "two.")])
    assert seen[6] == (1, 1, [known, ("acknowledged", "two."), ("open", "two.")])  # back days later: told again
    # Not yet compared with the outside copy: a gap only once the server is no longer starting (beside "not verified").
    assert seen[7][0] == 0 and [d for _, d in seen[8][2] if "first comparison" in d]
    assert closed["note"].startswith("Closed by the log scan") and closed["acknowledged_by"]["email"] == "the log scan"
    assert cleared == 3


def test_old_arrivals_using_up_the_window_budget_leave_a_spray_pending_and_a_quiet_pass_still_finds_it(monkeypatch):
    """The reviewer's case: a pass's window reads are used up by unrelated old events that arrived late, ahead of a
    new sign-in spray. The spray's window is saved, coverage says so, and the next pass, with nothing new, reads it."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "WINDOW_BUDGET", 7)
        monkeypatch.setattr(scans, "PAGE", 3)
        await scans.scan(db, NOW - timedelta(minutes=5))
        old = NOW - timedelta(days=60)
        for i in range(10):  # late arrivals from long ago: one account, another address
            await plant(db, event="auth.login_failed", ip="198.51.100.4", entity_id="u-old",
                        details={"email": "old@example.com"}, at=(old + timedelta(seconds=i)).isoformat())
        for i in range(8):
            await plant(db, event="auth.login_failed", ip="203.0.113.9", entity_id=f"u{i}", details={"email": f"d{i}@example.com"})
        passes = [await scans.scan(db, NOW)]
        for n in range(1, 5):  # nothing new from here on
            passes.append(await scans.scan(db, NOW + timedelta(minutes=n)))
            if passes[-1]["coverage"]["complete"]:
                break
        return passes, await db.log_scan_pending.count_documents({})

    passes, left = run(monkeypatch, scenario)
    first = passes[0]
    assert first["coverage"]["windows_pending"] > 0 and first["coverage"]["complete"] is False
    assert scans_come_back(first)
    assert "Failed sign-ins on 8 accounts from one address" not in [f["title"] for f in first["new"]]
    later = [f["title"] for p in passes[1:] for f in p["new"]]
    assert "Failed sign-ins on 8 accounts from one address" in later  # found by a pass that read nothing new
    assert passes[-1]["coverage"]["complete"] is True and left == 0


def test_a_late_arrival_reads_only_its_own_key_around_it(monkeypatch):
    """Other addresses' events in the same hours are not read for a key's window, so they can't crowd it out."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        await scans.scan(db, NOW - timedelta(minutes=5))
        for i in range(40):  # busy hours on other addresses, already scanned
            await plant(db, event="auth.login_failed", ip=f"192.0.2.{i}", entity_id=f"o{i}", details={"email": f"o{i}@example.com"})
        await scans.scan(db, NOW - timedelta(minutes=4))
        reads = []
        real = scans._slide

        async def counting(p, *a, **k):
            n = await real(p, *a, **k)
            reads.append(n)
            return n
        monkeypatch.setattr(scans, "_slide", counting)
        await plant(db, event="auth.login_failed", ip="203.0.113.50", entity_id="solo", details={"email": "solo@example.com"})
        await scans.scan(db, NOW)
        return reads

    reads = run(monkeypatch, scenario)
    assert reads and max(reads) == 1  # each window read its key's one event, not the 40 around it


def test_acknowledging_needs_a_real_note_and_does_not_hide_the_same_thing_coming_back(monkeypatch):
    async def scenario(db, governance):
        from fastapi import HTTPException
        from routes import governance as gov_routes
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(gov_routes, "db", db)
        await scans.scan(db, NOW - timedelta(days=200))

        async def sign_in(when, ip):
            await plant(db, event="auth.login", actor_role="admin", actor_id="adm", entity_id="adm", ip=ip, actor_name="Ann Admin", at=when.isoformat())
        t1 = NOW - timedelta(days=150)
        await sign_in(t1 - timedelta(days=3), "192.0.2.1")
        await sign_in(t1, "192.0.2.77")  # a new address
        await scans.scan(db, t1 + timedelta(minutes=1))
        first = await db.audit_findings.find_one({"rule": "staff_new_address"}, {"_id": 0})
        admin = {"id": "adm", "email": "admin@example.com"}
        try:
            await gov_routes.admin_acknowledge_finding(first["id"], gov_routes.AcknowledgeBody(note="      "), current=admin)
            spaces = "accepted"
        except HTTPException as e:
            spaces = e.status_code
        still_open = (await db.audit_findings.find_one({"id": first["id"]}, {"_id": 0}))["status"]
        await gov_routes.admin_acknowledge_finding(first["id"], gov_routes.AcknowledgeBody(note="  Ann was travelling  "), current=admin)
        noted = (await db.audit_findings.find_one({"id": first["id"]}, {"_id": 0}))["note"]
        # five months later the address has aged out of the 90 days, and turns up again
        await sign_in(NOW - timedelta(days=2), "192.0.2.1")
        await sign_in(NOW - timedelta(minutes=1), "192.0.2.77")
        await db.log_scan_state.update_one({"id": "state"}, {"$set": {"cursors": {}}})
        await scans.scan(db, NOW)
        return spaces, still_open, noted, await db.audit_findings.find({"rule": "staff_new_address"}, {"_id": 0}).sort("first_seen", 1).to_list(None)

    spaces, still_open, noted, findings = run(monkeypatch, scenario)
    assert spaces == 422 and still_open == "open" and noted == "Ann was travelling"
    assert [f["status"] for f in findings] == ["acknowledged", "open"]  # the earlier acknowledgement doesn't cover it


def test_a_setting_that_cannot_be_read_is_a_finding_and_the_rule_still_works(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "WORK_HOURS", "banana")
        monkeypatch.setattr(scans, "TIMEZONE", "Mars/Olympus")
        night = datetime(2026, 12, 2, 0, 30, tzinfo=timezone.utc)  # 02:30 in Johannesburg
        await scans.scan(db, night - timedelta(minutes=5))
        await plant(db, event="api.request", actor_role="admin", actor_id="adm", actor_name="Ann Admin", method="POST", path="/api/x",
                    summary="POST /api/x → 200", details={"status": 200}, at=night.isoformat())
        await scans.scan(db, night + timedelta(minutes=1))
        return {f["rule"]: f for f in await db.audit_findings.find({}, {"_id": 0}).to_list(None)}

    by_rule = run(monkeypatch, scenario)
    assert set(by_rule) == {"scan_setting_invalid", "admin_outside_hours"}
    assert "AUDIT_WORK_HOURS is 'banana'" in by_rule["scan_setting_invalid"]["detail"] and "Mars/Olympus" in by_rule["scan_setting_invalid"]["detail"]
    assert "6:00 to 20:00 (Africa/Johannesburg)" in by_rule["admin_outside_hours"]["detail"]  # the default was used, and said


FOUND_IN_OTHER_TESTS = {"signin_spray", "signin_many_addresses", "staff_new_address", "privilege_change", "admin_outside_hours",
                        "trail_tampered", "new_error", "repeated_error", "error_rise", "app_errors", "refusals", "bulk_delete",
                        "collection_dropped", "cross_dealership_change", "scan_rule_failed", "scan_behind", "scan_setting_invalid",
                        "trail_not_production_ready", "scan_held_back"}
COUNTER_FIELDS = ("events_lost", "degraded_entries", "event_write_failures", "system_log_write_failures", "system_log_lines_lost",
                  "early_log_records_dropped")


def test_every_other_kind_of_finding_is_raised_by_what_it_looks_for(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        from routes import operations
        scans = setup(monkeypatch, db)
        await scans.scan(db, NOW - timedelta(minutes=5))
        stale = (NOW - timedelta(hours=60)).isoformat()
        monkeypatch.setattr(audit_integrity, "STATE", {
            **audit_integrity.STATE, "guard": "incomplete: audit_events: the trigger refusing UPDATE and DELETE is disabled",
            "sealing": "stopped: 2 seal(s) were removed from the end of the chain",
            "last_verify": {"status": "incomplete", "ok": False, "at": stale, "checked": 10, "problems": ["3 entries are overdue for a seal"],
                            "unsealed_overdue": 3}})

        async def four_overdue(*_a, **_k):
            return 4
        monkeypatch.setattr(audit_integrity, "overdue", four_overdue)
        for field in COUNTER_FIELDS:
            governance.HEALTH[field] = 1
        monkeypatch.setattr(operations, "job_health", lambda: [
            {"id": "cover_expiry", "health": "failed", "status": "failed", "health_error": "RuntimeError", "last_success": None},
            {"id": "log_scan", "health": "ok", "status": "running"}])
        await db.notify_outbox.insert_one({"id": "k1", "channel": "email", "status": "dead", "dead_at": at(1), "last_error": "bounced"})
        await plant(db, op="bulk_update", event="submissions.bulk_update", collection="submissions", count=60, changed_fields=["price"], actor_name="Ann")
        await plant(db, event="trash.purged", summary="Dealer user x purged", actor_name="Ann")
        await plant(db, event="audit.maintenance", summary="Audit trail maintenance: retention", actor_name="system")
        await plant(db, event="dealers.delete", op="delete", collection="dealers", actor_type="system", actor_name="script:purge-test-dealers (run by root)")
        for i in range(31):
            await plant(db, event="api.request", method="GET", actor_id="ud", actor_name="Dee Dealer", path=f"/api/vin-reports/{i}/pdf",
                        details={"status": 200}, at=at(30 + i))
        result = await scans.scan(db, NOW)
        return result, {f["rule"]: f for f in await db.audit_findings.find({}, {"_id": 0}).to_list(None)}

    result, by_rule = run(monkeypatch, scenario)
    assert result["rules_failed"] == []
    expected = {"trail_unguarded", "trail_sealing_stopped", "trail_unverified", "trail_verify_stale", "trail_unsealed", "job_failed",
                "notices_given_up", "bulk_update", "trash_purged", "trail_maintenance", "script_ran", "downloads",
                *(f"trail_{field}" for field in COUNTER_FIELDS)}
    assert set(by_rule) == expected
    assert by_rule["trail_sealing_stopped"]["severity"] == "critical" and by_rule["trail_unsealed"]["evidence"]["overdue"] == 4
    assert by_rule["trail_verify_stale"]["detail"].startswith("The last verification was 60 hours ago")
    assert by_rule["downloads"]["evidence"]["count"] == 31 and by_rule["job_failed"]["evidence"]["job"] == "cover_expiry"
    # and between them the tests raise every kind of finding the module can: a new kind needs a test that raises it
    source = (pathlib.Path(__file__).resolve().parent.parent / "core" / "log_scans.py").read_text()
    kinds = set(re.findall(r'_finding\(\s*"([a-z_]+)"', source)) | {f"trail_{field}" for field in COUNTER_FIELDS}
    assert 'f"trail_{field}"' in source
    assert kinds == expected | FOUND_IN_OTHER_TESTS


def test_restarts_with_nothing_to_do_add_no_finding_and_real_changes_still_do(monkeypatch):
    """#934: start-up's two clean-ups recorded maintenance at every restart, whether or not they changed anything."""
    async def scenario(db, governance):
        from core import audit_integrity
        from routes import access_requests
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(access_requests, "db", db)
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "sa_id_number": "x", "role": "dealer"})
        await db.dealerships.insert_one({"id": "d1", "name": "D1"})
        await scans.scan(db, NOW)
        for _ in range(2):  # two restarts
            await db.users.update_one({"id": "u1"}, {"$set": {"phone": uuid.uuid4().hex}})
            assert await governance.scrub_history(db) == 0 and await access_requests.purge_expired() == 0
        await scans.scan(db, NOW + timedelta(minutes=5))
        quiet = await db.audit_findings.find({"rule": "trail_maintenance"}, {"_id": 0}).to_list(None)
        events = await db.audit_events.count_documents({"event": "audit.maintenance"})
        # An entry from before the redaction, and one past its retention, are still changed, recorded and found.
        await db.audit_events.insert_one({"id": "old", "at": at(1), "collection": "users", "op": "update",
                                          "changes": {"sa_id_number": [None, "8001015009087"]}})
        scrubbed = await governance.scrub_history(db)
        removed = await audit_integrity.remove_entries(db, {"id": "old"}, "retention: test")
        await scans.scan(db, NOW + timedelta(minutes=10))
        return quiet, events, scrubbed, removed, await titles(db, rule="trail_maintenance")

    quiet, events, scrubbed, removed, after = run(monkeypatch, scenario)
    assert quiet == [] and events == 0
    assert (scrubbed, removed) == (1, 1) and after == ["trail_maintenance"] * 2


def test_a_missing_seal_key_is_one_finding_and_any_other_gap_is_its_own(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.trail_integrity,))

        async def check(hours: int, *problems):
            now = NOW + timedelta(hours=hours)
            monkeypatch.setitem(audit_integrity.STATE, "last_verify", {
                "status": "incomplete", "ok": False, "at": now.isoformat(), "checked": 1, "problems": list(problems)})
            return len((await scans.scan(db, now))["new"])
        return [await check(0, audit_integrity.UNSIGNED), await check(2, audit_integrity.UNSIGNED),
                await check(26, audit_integrity.UNSIGNED),
                await check(28, "3 entries are overdue for a seal", audit_integrity.UNSIGNED),
                await check(30, "3 entries are overdue for a seal"),
                await db.audit_findings.distinct("status", {"evidence.standing": "unsigned"}),  # the key was set: closed
                await check(60, audit_integrity.UNSIGNED)]                                       # and unset again: told

    assert run(monkeypatch, scenario) == [1, 0, 0, 1, 1, ["acknowledged"], 1]


def test_notices_that_fail_the_same_way_are_one_finding_a_day(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.undelivered_notices,))

        async def fail(key: str, hours: int, channel: str = "email", error: str = "sender said no"):
            await db.notify_outbox.insert_one({"id": key, "channel": channel, "status": "dead", "dead_at": at(0), "last_error": error})
            return len((await scans.scan(db, NOW + timedelta(hours=hours)))["new"])
        new = [await fail("a", 0), await fail("b", 2), await fail("c", 3, error="mailbox full"), await fail("d", 4, channel="sms"),
               await fail("e", 24)]
        return new, await db.audit_findings.find({}, {"_id": 0}).to_list(None)

    new, findings = run(monkeypatch, scenario)
    assert new == [1, 0, 1, 1, 1]  # the same reason again the same day: added to the first; the next day: its own
    assert [f["count"] for f in findings] == [2, 1, 1, 1] and findings[0]["evidence"]["keys"] == ["a", "b"]


def test_a_days_undelivered_notices_are_all_counted_on_one_finding(monkeypatch):
    """#936 review: 4 failures and then 3 more showed as 3, and the first 4 were already marked seen."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.undelivered_notices,))

        async def fail(hours: int, *keys: str):
            for k in keys:
                await db.notify_outbox.insert_one({"id": k, "channel": "email", "status": "dead", "dead_at": at(0), "last_error": "no"})
            await scans.scan(db, NOW + timedelta(hours=hours))
            return [(f["evidence"]["count"], f["evidence"]["keys"], f["count"], f["detail"]) for f in
                    await db.audit_findings.find({}, {"_id": 0}).sort("first_seen", 1).to_list(None)]
        return (await fail(0, "a", "b", "c", "d"), await fail(1, "e", "f", "g"), await fail(2),
                await fail(3, *(f"n{i}" for i in range(30))), await fail(24, "z"))

    first, second, idle, many, tomorrow = run(monkeypatch, scenario)
    assert [f[:3] for f in first] == [(4, list("abcd"), 1)]
    assert [f[:3] for f in second] == [(7, list("abcdefg"), 2)] and "gave up on 7 notice(s) today" in second[0][3]
    assert idle == second                                                     # nothing new: nothing changes
    assert many[0][0] == 37 and many[0][1] == [f"n{i}" for i in range(10, 30)]  # the total is whole, the ids a sample
    assert tomorrow[0] == many[0] and [f[:3] for f in tomorrow[1:]] == [(1, ["z"], 1)]


def test_a_trail_never_verified_since_start_is_a_finding_once_the_server_has_been_up_a_while(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)  # last_verify is None
        monkeypatch.setattr(scans, "RULES", (scans.trail_integrity,))
        early = await scans.scan(db, NOW)
        monkeypatch.setattr(scans, "_STARTED", time.monotonic() - 3600)
        later = await scans.scan(db, NOW + timedelta(minutes=5))
        return early, later

    early, later = run(monkeypatch, scenario)
    assert early["new"] == [] and [f["title"] for f in later["new"]] == ["The audit trail has not been verified recently"]


def test_entries_overdue_for_a_seal_are_counted(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        await db.things.insert_one({"id": "b"})
        future = datetime.now(timezone.utc) + timedelta(hours=1)
        before = await audit_integrity.overdue(db, future)
        await audit_integrity.seal(db, future)
        return before, await audit_integrity.overdue(db, future)

    assert run(monkeypatch, scenario) == (2, 0)


def test_a_transaction_left_open_too_long_is_a_finding(monkeypatch):
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", ())
        monkeypatch.setattr(scans, "HELD_BACK_S", 0)
        pool = await db.client._pool.get()
        stuck = await pool.acquire()
        tx = stuck.transaction()
        await tx.start()
        try:
            await stuck.execute("SELECT txid_current()")  # it has written: it holds the scans back
            await asyncio.sleep(0.05)
            result = await scans.scan(db, datetime.now(timezone.utc))
        finally:
            await tx.rollback()
            await pool.release(stuck)
        return result

    result = run(monkeypatch, scenario)
    assert [f["title"] for f in result["new"]] == ["The log scans are held back by a long transaction"]
    assert result["coverage"]["held_back_seconds"] >= 0 and result["coverage"]["transactions_running_at_start"] >= 1


def test_the_scan_comes_back_for_unfinished_work_and_otherwise_leaves_an_idle_system_alone():
    from core import log_scans
    come = log_scans.come_back_in
    soon, later = float(log_scans.SCAN_EVERY_S), float(log_scans.DELIVERY_CHECK_S)
    base = {"coverage": {}, "rules_behind": [], "unsettled": 0, "emails_failed": 0}
    assert come(base) is None                                                    # nothing left: sleep until a write
    assert come({**base, "unsettled": 1}) == soon                                # a transaction was still open
    assert come({**base, "rules_behind": ["errors"]}) == soon
    assert come({**base, "emails_failed": 1}) == soon                            # an e-mail could not be queued
    assert come({**base, "coverage": {"notices_more_owed": True}}) == soon       # more owed than one pass handles
    assert come({**base, "coverage": {"failed": ["errors"]}}) == soon
    assert come({**base, "coverage": {"notices_pending_delivery": 2}}) == later  # queued, not yet delivered
    assert come({**base, "coverage": {"notices_nobody_to_send_to": True, "notices_owed": 3}}) is None  # a new admin is a write
    assert come({"skipped": "another scan pass is running"}) == soon


def test_in_economy_mode_unfinished_scan_work_comes_back_within_a_minute(monkeypatch):
    """Coming back after five minutes would find the development database asleep (Neon suspends after five idle
    minutes) and wake it; within a minute it is still awake from the work just done."""
    from core import economy, job_loop, log_scans
    monkeypatch.setattr(economy, "enabled", lambda: True)
    base = {"coverage": {}, "rules_behind": [], "unsettled": 1, "emails_failed": 0}
    assert log_scans.come_back_in(base) == job_loop.ACTIVITY_SETTLE_S < log_scans.SCAN_EVERY_S
    assert log_scans.come_back_in({**base, "unsettled": 0}) is None  # nothing unfinished: sleep until a write


def test_an_email_whose_savepoint_fails_part_way_leaves_no_finding_marked_as_sent(monkeypatch):
    """One digest covers several findings. The update of the second fails inside the savepoint: the outbox row and the
    first finding's update roll back with it, and nothing in memory says otherwise, so no finding is marked complete
    and the next pass queues the e-mail whole."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", ())
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        await db.audit_findings.insert_many([{
            "id": f"f{i}", "key": f"k{i}", "rule": "bulk_delete", "category": "data", "severity": "high", "status": "open",
            "title": f"finding {i}", "detail": "d", "evidence": {}, "first_seen": (NOW - timedelta(minutes=10 - i)).isoformat(),
            "last_seen": NOW.isoformat(), "count": 1, "notices": [], "notices_open": False, "notice_complete": False,
            "notice_state": "none", "emailed": False} for i in range(3)])
        coll = db["audit_findings"]
        real = coll.update_one
        calls = {"n": 0}

        async def flaky(flt, update, *a, **k):
            if "notices" in (update.get("$set") or {}):
                calls["n"] += 1
                if calls["n"] == 2:
                    raise ConnectionError("lost the connection half-way through the digest")
            return await real(flt, update, *a, **k)
        monkeypatch.setattr(coll, "update_one", flaky)
        failed = await scans.scan(db, NOW)
        mid = await db.audit_findings.find({}, {"_id": 0}).sort("id", 1).to_list(None)
        outbox_mid = await db.notify_outbox.count_documents({})
        monkeypatch.setattr(coll, "update_one", real)
        ok = await scans.scan(db, NOW + timedelta(minutes=5))
        after = await db.audit_findings.find({}, {"_id": 0}).sort("id", 1).to_list(None)
        mail = await db.notify_outbox.find({}, {"_id": 0}).to_list(None)
        return failed, mid, outbox_mid, ok, after, mail

    failed, mid, outbox_mid, ok, after, mail = run(monkeypatch, scenario)
    assert failed["emails_failed"] == 1 and failed["emails_queued"] == 0 and outbox_mid == 0
    assert [(f["notice_complete"], f["notices"]) for f in mid] == [(False, [])] * 3   # nothing half-recorded
    assert ok["emails_queued"] == 1 and len(mail) == 1 and mail[0]["payload"]["subject"] == "TradeApp: 3 serious finding(s) in the logs"
    assert all(f["notice_complete"] and [n["to"] for n in f["notices"]] == ["admin@example.com"] for f in after)


def test_findings_say_who_did_what_to_whom_and_keep_the_technical_detail(monkeypatch):
    """#1149: a finding names the admin, the person and the dealership in a sentence, with the ids, event and code
    location kept on a technical line. Sign-in renewals are not changes. Findings stored before are reworded once."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        await db.dealerships.insert_one({"id": "d-north", "name": "Northcliff Motors"})
        await db.users.insert_many([
            {"id": "adm", "role": "admin", "email": "sean@example.com", "active": True,
             "dealer_info": {"first_name": "Sean", "last_name": "Admin"}},
            {"id": "jaco", "role": "dealer", "email": "jaco@example.com", "dealership_id": "d-north",
             "dealer_info": {"first_name": "Jaco", "last_name": "Smith"}}])
        night = datetime(2026, 12, 2, 19, 0, tzinfo=timezone.utc)  # 21:00 in Johannesburg
        await scans.scan(db, night - timedelta(minutes=5))  # the first pass only learns
        await db.system_logs.insert_one({"id": "log1", "at": night.isoformat(), "level": "ERROR", "scope": "notifications.dispatch",
                                         "message": "notifications: postmark suspended (account_pending)", "where": "dispatch.py:60 in alert"})
        reset = await plant(db, event="admin.dealer_password_reset", collection="users", entity_id="jaco", dealership_id="d-north",
                            summary="An admin reset a dealer's password; their sessions ended", actor_id="adm", actor_role="admin",
                            actor_name="Sean Admin", actor_email="sean@example.com", details={"generated": True}, at=night.isoformat())
        for path in ("/api/auth/renew", "/api/auth/logout"):  # keeping a session going is not a change
            await plant(db, event="api.request", actor_role="admin", actor_id="adm", actor_name="Sean Admin", method="POST", path=path,
                        summary=f"POST {path} → 200", details={"status": 200}, at=night.isoformat())
        # a finding stored in the old words, before #1149
        await db.audit_findings.insert_one({"id": "old", "key": "privilege_change:old", "rule": "privilege_change", "category": "security",
                                            "severity": "medium", "status": "acknowledged", "note": "checked",
                                            "title": "An admin reset a dealer's password", "detail": "By TradeApp Admin.",
                                            "evidence": {"entry_id": reset["id"]}, "first_seen": night.isoformat(), "count": 1})
        await scans.scan(db, night + timedelta(minutes=2))
        return {f["rule"] if f["id"] != "old" else "old": f for f in await db.audit_findings.find({}, {"_id": 0}).to_list(None)}

    found = run(monkeypatch, scenario)
    reset, error, old = found["privilege_change"], found["new_error"], found["old"]
    assert reset["title"] == "Sean Admin reset Jaco Smith's password at Northcliff Motors"
    assert reset["detail"].startswith("Sean Admin (sean@example.com, admin) reset the password of Jaco Smith "
                                      "(jaco@example.com, dealer at Northcliff Motors) on 2 Dec 2026, 21:00 SAST.")
    assert "made up the new password" in reset["detail"]
    assert reset["technical"].startswith("admin.dealer_password_reset · users/jaco · dealership d-north · by user adm")
    assert reset["evidence"]["collection"] == "users"  # so the cockpit can open the record's history
    assert error["title"] == "New error in Notifications: postmark suspended (account_pending)"
    assert "first at 2 Dec 2026, 21:00 SAST" in error["detail"] and "dispatch.py:60 in alert" in error["technical"]
    assert "admin_outside_hours" not in found  # only sign-in renewals and a sign-out: nothing changed
    assert old["title"] == reset["title"] and old["status"] == "acknowledged" and old["note"] == "checked" and old["wording"] == 2


def test_a_request_is_named_in_words_without_its_ids():
    from core import log_scans
    assert log_scans._request_words("POST", "/api/admin/dealers/6f1c2a9e-0b7d-4c55-9a1e-2f3b4c5d6e7f/reset-password") == \
        "admin › dealers › reset password (POST)"


def test_a_known_error_repeated_is_not_called_new_and_gives_its_real_span(monkeypatch):
    """Review of #1149: a burst of an error already known is described over its window, not as a first sighting."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.errors,))
        await db.system_logs.insert_one({"id": "old", "at": at(60 * 24), "level": "ERROR", "scope": "worker", "message": "queue full, dropped job 1"})
        await scans.scan(db, NOW - timedelta(minutes=30))  # learns it
        for i in range(20):  # 20:41 to 21:00 style: one a minute, oldest first
            await db.system_logs.insert_one({"id": f"l{i}", "at": at(20 - i), "level": "ERROR", "scope": "worker",
                                             "message": f"queue full, dropped job {i}", "where": "worker.py:9 in run"})
        await scans.scan(db, NOW)
        return await db.audit_findings.find({}, {"_id": 0}).to_list(None)

    found = {f["rule"]: f for f in run(monkeypatch, scenario)}
    assert "new_error" not in found
    burst = found["repeated_error"]
    assert "not logged before" not in burst["detail"]
    assert burst["detail"].startswith("Background jobs logged the same error 20 times between 11:40 and 11:59 SAST on 2 Dec 2026.")


def test_names_in_finding_emails_go_only_to_admins(monkeypatch):
    """Review of #1149: an AUDIT_ALERT_EMAILS address that is not an active admin gets no names or e-mail addresses."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setenv("AUDIT_ALERT_EMAILS", "outside@example.com")
        monkeypatch.setattr(scans, "RULES", (scans.privilege_changes,))
        await db.users.insert_many([{"id": "adm", "role": "admin", "email": "admin@example.com", "active": True},
                                    {"id": "new", "role": "staff", "email": "newstaff@example.com",
                                     "dealer_info": {"first_name": "Nina", "last_name": "New"}}])
        await scans.scan(db, NOW - timedelta(minutes=5))
        await plant(db, event="security.admin_created", collection="users", entity_id="new", summary="Admin account created",
                    actor_id="adm", actor_name="Ann Admin", actor_email="admin@example.com", actor_role="admin")
        await scans.scan(db, NOW)
        return {m["to"]: m["payload"]["html"] for m in await db.notify_outbox.find({"channel": "email"}, {"_id": 0}).to_list(None)}

    mail = run(monkeypatch, scenario)
    assert "Nina New" in mail["admin@example.com"] and "newstaff@example.com" in mail["admin@example.com"]
    outside = mail["outside@example.com"]
    assert not any(s in outside for s in ("Nina", "Ann Admin", "newstaff@example.com", "admin@example.com"))
    assert "privilege change" in outside and "admin cockpit" in outside


def test_an_admins_out_of_hours_finding_describes_the_whole_day_across_passes(monkeypatch):
    """Review of #1149: a second pass on the same admin and day updates the headline with the day's total, keeps
    the first change in the detail, and leaves the acknowledgement and its note alone."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.admin_actions_outside_hours,))
        night = datetime(2026, 12, 2, 19, 0, tzinfo=timezone.utc)  # 21:00 in Johannesburg
        await scans.scan(db, night - timedelta(minutes=5))
        common = dict(event="api.request", actor_role="admin", actor_id="adm", actor_name="Ann Admin", actor_email="ann@example.com",
                      method="POST", details={"status": 200})
        await plant(db, path="/api/admin/dealers/6f1c2a9e-0b7d-4c55/active", summary="first", at=night.isoformat(), **common)
        await scans.scan(db, night + timedelta(minutes=1))
        f = await db.audit_findings.find_one({"rule": "admin_outside_hours"}, {"_id": 0})
        await scans.acknowledge(db, f["id"], "Ann was on call", {"id": "adm", "email": "ann@example.com"})
        await plant(db, path="/api/admin/dealerships/0b7d4c55-9a1e", summary="second", at=(night + timedelta(minutes=30)).isoformat(), **common)
        await scans.scan(db, night + timedelta(minutes=31))
        return f, await db.audit_findings.find_one({"rule": "admin_outside_hours"}, {"_id": 0})

    first, later = run(monkeypatch, scenario)
    assert first["title"] == "Ann Admin made 1 change outside working hours"
    assert later["title"] == "Ann Admin made 2 changes outside working hours" and later["evidence"]["changes"] == 2
    assert "21:00 admin › dealers › active (POST)" in later["detail"] and "21:30 admin › dealerships (POST)" in later["detail"]
    assert "between 21:00 and 21:30" in later["detail"]
    assert later["status"] == "acknowledged" and later["note"] == "Ann was on call" and later["count"] == 2


def test_an_out_of_hours_finding_keeps_a_renamed_admins_actions_and_its_true_last_time(monkeypatch):
    """Re-review of #1149: one finding per account and day whatever the display name, and the end time is the
    day's real last change even past the 50 actions kept as a sample."""
    async def scenario(db, governance):
        scans = setup(monkeypatch, db)
        monkeypatch.setattr(scans, "RULES", (scans.admin_actions_outside_hours,))
        night = datetime(2026, 12, 2, 19, 0, tzinfo=timezone.utc)  # 21:00 in Johannesburg
        await scans.scan(db, night - timedelta(minutes=5))
        common = dict(event="api.request", actor_role="admin", actor_id="adm", method="POST", details={"status": 200},
                      path="/api/admin/dealers/6f1c2a9e-0b7d/active", summary="POST")
        for i in range(51):  # 21:00 to 21:50, one a minute; the name changes part-way
            await plant(db, actor_name="Ann Admin" if i < 25 else "Ann Admin-Smith", at=(night + timedelta(minutes=i)).isoformat(), **common)
        await scans.scan(db, night + timedelta(minutes=55))
        one = await db.audit_findings.find({"rule": "admin_outside_hours"}, {"_id": 0}).to_list(None)
        await plant(db, actor_name="Ann Admin-Smith", at=(night + timedelta(minutes=70)).isoformat(), **common)  # 22:10
        await scans.scan(db, night + timedelta(minutes=75))
        return one, await db.audit_findings.find({"rule": "admin_outside_hours"}, {"_id": 0}).to_list(None)

    one, two = run(monkeypatch, scenario)
    assert len(one) == 1 and one[0]["evidence"]["changes"] == 51 and len(one[0]["evidence"]["actions"]) == 50
    assert one[0]["title"] == "Ann Admin-Smith made 51 changes outside working hours"
    assert "between 21:00 and 21:50 SAST on 2 Dec 2026" in one[0]["detail"]
    assert len(two) == 1 and two[0]["evidence"]["changes"] == 52 and two[0]["evidence"]["last_at"].startswith("2026-12-02T20:10")
    assert "between 21:00 and 22:10 SAST on 2 Dec 2026" in two[0]["detail"]


def test_a_span_across_midnight_names_both_dates():
    from core import log_scans
    assert log_scans._span("2026-12-15T21:50:00+00:00", "2026-12-15T22:09:00+00:00") == \
        "between 15 Dec 2026, 23:50 and 16 Dec 2026, 00:09 SAST"
    assert log_scans._span("2026-12-15T19:00:00+00:00", "2026-12-15T19:20:00+00:00") == "between 21:00 and 21:20 SAST on 15 Dec 2026"
