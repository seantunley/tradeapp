"""Audit and log reports (#292): each report groups what was planted, the period is checked, exports are CSV a
spreadsheet won't run, running and exporting are themselves recorded, and the weekly summary goes out once."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness

NOW = datetime.now(timezone.utc)


def ago(minutes: float) -> str:
    return (NOW - timedelta(minutes=minutes)).isoformat()


async def plant(db, **fields):
    await db.audit_events.insert_one({"id": uuid.uuid4().hex, "at": ago(5), "op": "event", "actor_type": "user", **fields})


def section(report, title):
    return next(s for s in report["sections"] if s["title"] == title)["rows"]


def test_the_period_is_checked():
    from core import audit_reports
    s, u = audit_reports.period(None, None, NOW)
    assert datetime.fromisoformat(u) - datetime.fromisoformat(s) == timedelta(days=7)
    assert audit_reports.period("2026-11-01", "2026-11-08")[0].startswith("2026-11-01T00:00:00")
    # stored times are UTC text, so a bound given in another zone is the same instant in UTC, not the same digits
    assert audit_reports.period("2026-12-01T00:00:00+02:00", "2026-12-02T00:00:00+02:00") == (
        "2026-11-30T22:00:00+00:00", "2026-12-01T22:00:00+00:00")
    assert audit_reports.period("2026-12-01T00:00:00Z", "2026-12-02T00:00:00.000Z") == (
        "2026-12-01T00:00:00+00:00", "2026-12-02T00:00:00+00:00")
    for bad in (("2026-11-08", "2026-11-01"), ("2020-01-01", "2026-11-01"), ("yesterday", None)):
        with pytest.raises(ValueError):
            audit_reports.period(*bad)


def test_each_report_groups_what_happened(monkeypatch):
    async def scenario(db, governance):
        from core import audit_reports, business_events, notify_outbox
        monkeypatch.setattr(business_events, "db", db)
        monkeypatch.setattr(notify_outbox, "db", db)
        for i in range(3):
            await plant(db, event="auth.login_failed", ip="203.0.113.9", entity_id="u1", details={"email": "d@example.com"})
        await plant(db, event="auth.login_failed", ip="198.51.100.1", entity_id="u2", details={"email": "e@example.com"})
        await plant(db, event="cover.reduced", actor_name="Ann Agent", actor_role="dealer", summary="Cover reduced")
        await plant(db, event="cover.reduced", actor_name="Ann Agent", actor_role="dealer", summary="Cover reduced")
        await plant(db, event="api.request", method="POST", path="/api/admin/dealers/ub/active", actor_name="Sam Admin",
                    actor_role="admin", details={"status": 200})
        for status in (500, 403):  # asked for, and not carried out
            await plant(db, event="api.request", method="POST", path="/api/admin/dealers/ub/active", actor_name="Sam Admin",
                        actor_role="admin", actor_type="user", details={"status": status})
        await db.log_scan_known_errors.insert_many([
            {"id": "k1", "signature": "kredo: lookup # timed out", "first_seen": ago(60), "last_seen": ago(1), "count": 9},
            {"id": "k2", "signature": "worker: queue full", "first_seen": ago(10), "last_seen": ago(1), "count": 2}])
        await plant(db, event="api.request", method="GET", path="/api/vin-reports/o1/pdf", actor_name="Ann Agent",
                    actor_role="dealer", details={"status": 200, "document": True})
        await plant(db, event="api.request", method="GET", path="/api/admin/audit", actor_name="Nosy", actor_role="dealer",
                    details={"status": 403})
        await plant(db, event="submissions.bulk_delete", op="bulk_delete", collection="submissions", count=60, actor_name="Sam Admin")
        await plant(db, event="users.delete", op="delete", collection="users", actor_name="Sam Admin", dealership_id="DA")
        await db.system_logs.insert_many([{"id": uuid.uuid4().hex, "at": ago(3), "level": "ERROR", "scope": "kredo", "message": "x"}
                                          for _ in range(4)])
        await db.system_logs.insert_one({"id": "w1", "at": ago(3), "level": "WARNING", "scope": "client.android", "message": "=cmd()"})
        reports = {name: await audit_reports.run(db, name) for name in audit_reports.REPORTS}
        csv_text = audit_reports.to_csv(reports["access"])
        old = await audit_reports.run(db, "activity", "2020-01-01", "2020-01-08")
        return reports, csv_text, old

    reports, csv_text, old = run(monkeypatch, scenario)
    assert section(reports["access"], "Failed sign-ins, by account") == [["d@example.com", 3], ["e@example.com", 1]]
    assert section(reports["access"], "Failed sign-ins, by address")[0] == ["203.0.113.9", 3]
    assert sorted(section(reports["access"], "Refused requests (401 and 403)")) == [
        ["Nosy", "/api/admin/audit", "403", 1], ["Sam Admin", "/api/admin/dealers/ub/active", "403", 1]]
    assert ["cover.reduced", 2] in section(reports["activity"], "Named actions")
    # a request that was refused or failed is not counted as a change
    assert section(reports["activity"], "Requests to change something, by person") == [["Sam Admin", "admin", 1, 2]]
    # a bulk delete is one audit entry for 60 records: the records are what is counted
    assert section(reports["data_handling"], "Deletions, by person and record type") == [
        ["Sam Admin", "submissions", "bulk_delete", 60, 1], ["Sam Admin", "users", "delete", 1, 1]]
    assert section(reports["system_health"], "New kinds of error in this period") == [
        ["worker: queue full", section(reports["system_health"], "New kinds of error in this period")[0][1], 2],
        ["kredo: lookup # timed out", section(reports["system_health"], "New kinds of error in this period")[1][1], 9]]  # newest first
    assert section(reports["data_handling"], "Bulk changes and dropped collections")[0][2:] == ["bulk_delete", "submissions", 60]
    assert section(reports["data_handling"], "Downloads and exports, by person") == [["Ann Agent", 1]]
    assert section(reports["admin_actions"], "Requests to change something, by admin and staff accounts") == [
        ["Sam Admin", "POST", "/api/admin/dealers/ub/active", 1, 2]]
    assert ["ERROR", "kredo", 4] in section(reports["system_health"], "Errors and warnings, by area")
    assert section(reports["system_health"], "Errors reported by the app") == [["client.android", 1]]
    assert "Failed sign-ins, by account" in csv_text and "d@example.com,3" in csv_text
    assert all(s["rows"] == [] for s in old["sections"])  # nothing in a period long ago


def test_exports_are_safe_csv_and_are_recorded(monkeypatch):
    async def scenario(db, governance):
        from core import business_events
        from routes import governance as gov_routes
        monkeypatch.setattr(business_events, "db", db)
        await plant(db, event="cover.placed", summary="=HYPERLINK(\"http://evil\")", actor_name="Ann Agent", collection="cover_offers",
                    entity_id="c1", details={"price_now": 90000})
        await plant(db, event="cover.placed", summary="Cover placed", actor_name="Bob", collection="cover_offers", entity_id="c2")
        admin = {"id": "adm", "role": "admin"}
        everything = await gov_routes.admin_audit_export(current=admin)
        filtered = await gov_routes.admin_audit_export(entity_id="c1", current=admin)
        report = await gov_routes.admin_report("access", current=admin)
        report_csv = await gov_routes.admin_report_export("access", current=admin)
        with pytest.raises(gov_routes.HTTPException) as missing:
            await gov_routes.admin_report("nope", current=admin)
        with pytest.raises(gov_routes.HTTPException) as bad_date:
            await gov_routes.admin_report("access", since="yesterday", current=admin)
        events = [e["event"] for e in await db.audit_events.find({"event": {"$in": ["audit.exported", "audit.report_run"]}}, {"_id": 0}).sort("at", 1).to_list(None)]
        return everything, filtered, report, report_csv, missing.value.status_code, bad_date.value.status_code, events

    everything, filtered, report, report_csv, missing, bad_date, events = run(monkeypatch, scenario)
    text = everything.body.decode()
    assert everything.media_type == "text/csv" and everything.headers["content-disposition"].startswith("attachment")
    assert text.splitlines()[0].startswith("at,event,summary,actor_name")
    assert "'=HYPERLINK" in text  # a formula is neutralised, not run by a spreadsheet
    assert len(filtered.body.decode().strip().splitlines()) == 2  # the header and the one matching row
    assert report["title"] == "Sign-in and access" and report_csv.body.decode().startswith("Sign-in and access")
    assert (missing, bad_date) == (404, 400)
    assert events == ["audit.exported", "audit.exported", "audit.report_run", "audit.report_run"]


def test_the_weekly_summary_goes_out_once_on_monday_morning(monkeypatch):
    async def scenario(db, governance):
        from core import audit_reports, notify_outbox
        monkeypatch.setattr(notify_outbox, "db", db)
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        monday = datetime(2026, 12, 7, 6, 0, tzinfo=timezone.utc)  # 08:00 Monday in Johannesburg
        await db.audit_events.insert_one({"id": "f1", "at": (monday - timedelta(days=1)).isoformat(), "event": "auth.login_failed"})
        sunday = await audit_reports.weekly_summary(db, monday - timedelta(days=1))
        early = await audit_reports.weekly_summary(db, monday - timedelta(hours=3))  # 05:00 local
        first = await audit_reports.weekly_summary(db, monday)
        again = await audit_reports.weekly_summary(db, monday + timedelta(hours=1))
        return sunday, early, first, again, await db.notify_outbox.find({}, {"_id": 0}).to_list(None)

    sunday, early, first, again, mail = run(monkeypatch, scenario)
    assert (sunday, early, first, again) == (0, 0, 1, 0)
    assert mail[0]["to"] == "admin@example.com" and mail[0]["payload"]["subject"] == "TradeAPP audit and logs: week 2026-W50"
    assert "Failed sign-ins</td><td align='right'><b>1</b>" in mail[0]["payload"]["html"]


def test_the_weekly_summary_catches_up_after_downtime_and_stays_due_with_nobody_to_send_to(monkeypatch, caplog):
    import logging

    async def scenario(db, governance):
        from core import audit_integrity, audit_reports, notify_outbox
        monkeypatch.setattr(notify_outbox, "db", db)
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        monkeypatch.setattr(audit_integrity, "STATE", {**audit_integrity.STATE, "last_verify": {
            "status": "ok", "ok": True, "at": (datetime(2026, 12, 9, 5, 0, tzinfo=timezone.utc)).isoformat(),  # that Wednesday morning
            "head": {"anchor": "42:" + "a" * 64}}})
        monday = datetime(2026, 12, 7, 6, 0, tzinfo=timezone.utc)  # 08:00 Monday in Johannesburg
        friday_before = monday - timedelta(days=3)
        await db.audit_events.insert_one({"id": "b1", "at": (monday + timedelta(days=1)).isoformat(), "op": "bulk_delete", "count": 60})
        await db.audit_events.insert_one({"id": "d1", "at": (monday + timedelta(days=1)).isoformat(), "op": "delete"})
        first_ever = await audit_reports.weekly_summary(db, friday_before)  # a new deployment mid-week: nothing is owed yet
        # the server is down all Monday and Tuesday, and there is no admin with an address when it comes back
        wednesday = monday + timedelta(days=2)
        nobody = await audit_reports.weekly_summary(db, wednesday)
        await db.users.insert_one({"id": "adm", "role": "admin", "email": "admin@example.com", "active": True})
        caught_up = await audit_reports.weekly_summary(db, wednesday + timedelta(hours=1))
        again = await audit_reports.weekly_summary(db, wednesday + timedelta(hours=2))
        next_week = await audit_reports.weekly_summary(db, monday + timedelta(days=7))
        return first_ever, nobody, caught_up, again, next_week, await db.notify_outbox.find({}, {"_id": 0}).sort("created_at", 1).to_list(None)

    caplog.set_level(logging.ERROR, logger="audit.reports")
    first_ever, nobody, caught_up, again, next_week, mail = run(monkeypatch, scenario)
    assert (first_ever, nobody, caught_up, again, next_week) == (0, 0, 1, 0, 1)
    assert any("has nobody to go to" in r.getMessage() for r in caplog.records)  # said, and the week stayed due
    assert [m["payload"]["subject"] for m in mail] == ["TradeAPP audit and logs: week 2026-W50", "TradeAPP audit and logs: week 2026-W51"]
    body = mail[0]["payload"]["html"]
    assert "Records deleted</td><td align='right'><b>61</b>" in body  # the 60 in the bulk delete, and the one
    assert "Audit trail verification</td><td align='right'><b>passed (" in body  # with when it was checked
    assert "Audit trail anchor, as of " in body and "42:" + "a" * 64 in body  # the anchor, kept outside the database
    assert "OUT OF DATE" in mail[1]["payload"]["html"] and "No audit trail anchor this week" in mail[1]["payload"]["html"]  # a week-old check is not passed off as current


def test_a_bulk_change_is_counted_once_however_it_is_stored(monkeypatch):
    """Real bulk changes through the data layer: a summary entry plus one entry per record (#285). 60 deleted is 60."""
    async def scenario(db, governance):
        from core import audit_reports, notify_outbox
        monkeypatch.setattr(notify_outbox, "db", db)
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        with governance.system_actor("cover-expiry"):
            await db.covers.insert_many([{"id": f"c{i}", "n": 0} for i in range(60)])
            await db.covers.update_many({}, {"$set": {"n": 1}})          # 60 updated: a summary and 60 entries
            await db.covers.delete_many({})                              # 60 deleted: a summary and 60 entries
            await db.notes.insert_many([{"id": f"n{i}"} for i in range(3)])
            await db.notes.delete_one({"id": "n0"})                      # an ordinary single delete
            await db.notes.delete_many({})                               # two more, under the bulk threshold
            monkeypatch.setattr(governance, "BULK_VALUES_MAX", 70)
            await db.big.insert_many([{"id": f"b{i}"} for i in range(80)])
            await db.big.delete_many({})                                 # 80 deleted: summary only, values not kept
            await db.scratch.insert_many([{"id": f"s{i}"} for i in range(5)])
            await db.scratch.drop()                                      # 5 dropped
            await db.stock.insert_many([{"id": f"k{i}", "dealership_id": "DA"} for i in range(60)])     # one dealership, summary only
            await db.stock.insert_many([{"id": f"m{i}", "dealership_id": "DA" if i % 2 else "DB"} for i in range(60)])  # two
            await db.stock.update_many({"dealership_id": "DA"}, {"$set": {"n": 1}})                    # 90 records, one entry each
        stored = await db.audit_events.count_documents({"collection": "covers", "op": "delete"})
        by_dealer = section(activity_now := await audit_reports.run(db, "activity"), "Records changed, by dealership")
        report = await audit_reports.run(db, "data_handling")
        activity = await audit_reports.run(db, "activity")
        s, u = audit_reports.period(None, None)
        weekly = await audit_reports._records(db, f"doc->>'op' IN ('delete','bulk_delete','drop') AND {audit_reports.NOT_BULK_DETAIL}", s, u)
        return stored, section(report, "Deletions, by person and record type"), section(activity, "Work done by background jobs and scripts"), \
            weekly, by_dealer

    stored, deletions, work, weekly, by_dealer = run(monkeypatch, scenario)
    stock = {r[0]: r[2] for r in by_dealer if r[1] == "stock"}
    # DA: 60 inserted in a summary-only entry it is named on, and 90 updated (the per-record entries, not the summary);
    # the 60 inserted across DA and DB are one summary for both
    assert stock == {"DA": 60 + 90, "Several dealerships, or none": 60}
    assert stored == 60  # the per-record entries are on the trail
    by = {(r[1], r[2]): r[3] for r in deletions}
    assert by == {("covers", "bulk_delete"): 60, ("notes", "delete"): 3, ("big", "bulk_delete"): 80, ("scratch", "drop"): 5}
    assert weekly == 60 + 3 + 80 + 5  # not 208: the 60 per-record entries are not counted again
    done = {r[1]: r[2] for r in work}
    assert done["covers"] == 60 + 60 + 60  # inserted, updated, deleted: each record once per change
