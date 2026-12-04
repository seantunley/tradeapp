"""Log scans (#293): each rule finds the pattern planted for it, a finding stays open until acknowledged, serious
ones are e-mailed once, the same thing is not raised twice, and a rule that fails is itself a finding."""
import logging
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
    assert by_rule["signin_spray"]["severity"] == "high" and by_rule["signin_spray"]["evidence"] == {"ip": "203.0.113.9", "accounts": 5}
    assert by_rule["staff_new_address"]["title"] == "Ann Admin signed in from an address not seen before"
    assert by_rule["privilege_change"]["severity"] == "high" and by_rule["admin_outside_hours"]["evidence"]["changes"] == 1
    assert all(f["status"] == "open" and f["category"] == "security" for f in findings) and result["rules_failed"] == []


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
    new_errors = sorted(f["detail"].split(" (")[0] for f in findings if f["rule"] == "new_error")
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
        await scans.scan(db, NOW - timedelta(minutes=5))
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
    assert mail[0]["payload"]["subject"] == "TradeAPP: 3 serious finding(s) in the logs"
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
