"""Reads of sensitive records are recorded (#283, owner's decision 5 December 2026: option 1): an admin opening a
user's or dealership's details, reading the audit trail or the system log, and anyone opening a paid vehicle report.
A refresh or a poll is one view; a different question is a new one; recording can never stop the read."""
import asyncio
import json
import uuid
from collections import OrderedDict

import pytest

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness


def as_user(governance, user: dict):
    governance._request.set({"request_id": uuid.uuid4().hex[:16], "method": "GET", "path": "/api/test", "ip": "192.0.2.10",
                             "user_agent": "test", "actor": None})
    governance.set_actor(user)


async def views(db, event=None):
    flt = {"event": event} if event else {"event": {"$regex": "^viewed\\."}}
    return await db.audit_events.find(flt, {"_id": 0}).sort("at", 1).to_list(None)


def wire(monkeypatch, db):
    from core import business_events
    from routes import admin_dealers, vehicle_reports, vin_reports
    for module in (business_events, admin_dealers, vehicle_reports, vin_reports):
        monkeypatch.setattr(module, "db", db)
    monkeypatch.setattr(business_events, "_SEEN", OrderedDict())  # this server's memory of views: fresh per test
    monkeypatch.setattr(business_events, "_PENDING", {})


ADMIN = {"id": "adm", "role": "admin", "email": "admin@example.com"}
OTHER_ADMIN = {"id": "adm2", "role": "admin", "email": "second@example.com"}


def test_opening_a_dealers_details_is_one_view_per_admin_per_ten_minutes(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from routes import admin_dealers
        await db.users.insert_one({"id": "d1", "role": "dealer", "email": "d1@example.com", "dealership_id": "DA"})
        await db.dealerships.insert_one({"id": "DA", "name": "Dealer A"})
        as_user(governance, ADMIN)
        await admin_dealers.admin_get_dealer("d1", current=ADMIN)
        await admin_dealers.admin_get_dealer("d1", current=ADMIN)       # a refresh: the same view
        await admin_dealers.admin_get_dealership("DA", current=ADMIN)   # a different record
        as_user(governance, OTHER_ADMIN)
        await admin_dealers.admin_get_dealer("d1", current=OTHER_ADMIN)  # a different person
        return await views(db, "viewed.user_details")

    seen = run(monkeypatch, scenario)
    assert [(v["actor_id"], v["collection"], v["entity_id"]) for v in seen] == [
        ("adm", "users", "d1"), ("adm", "dealerships", "DA"), ("adm2", "users", "d1")]
    assert seen[0]["dealership_id"] == "DA" and "d1@example.com" not in seen[0]["summary"]  # who, not their details


def test_reading_the_trail_and_the_log_is_recorded_once_per_question(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from routes import governance as gov_routes
        await db.audit_events.insert_one({"id": "e1", "at": "2026-12-05T08:00:00+00:00", "op": "event", "event": "cover.placed",
                                          "collection": "cover_offers", "entity_id": "c1"})
        await db.system_logs.insert_one({"id": "l1", "at": "2026-12-05T08:00:00+00:00", "level": "ERROR", "scope": "kredo",
                                         "message": "x"})
        as_user(governance, ADMIN)
        await gov_routes.admin_audit(limit=100, current=ADMIN)
        await gov_routes.admin_audit(before=10 ** 9, limit=100, current=ADMIN)         # the next page: the same view
        await gov_routes.admin_audit(entity_id="c1", limit=100, current=ADMIN)         # a different question
        await gov_routes.admin_record_history("cover_offers", "c1", limit=200, current=ADMIN)
        await gov_routes.admin_system_logs(limit=100, current=ADMIN)
        await gov_routes.admin_system_logs(level="error", limit=100, current=ADMIN)
        await gov_routes.admin_system_logs(level="error", limit=100, current=ADMIN)    # repeated
        return await views(db)

    seen = run(monkeypatch, scenario)
    assert [v["event"] for v in seen] == ["viewed.audit_trail"] * 3 + ["viewed.system_log"] * 2
    assert seen[1]["details"]["filters"] == {"entity_id": "c1"}
    assert seen[2]["summary"].startswith("Read a record's audit history")
    assert seen[4]["details"]["filters"] == {"level": "ERROR"}


def test_opening_a_paid_report_is_recorded_for_whoever_opens_it_and_a_pending_one_is_not(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from routes import vin_reports
        dealer = {"id": "u1", "role": "dealer", "dealership_id": "DA", "email": "u1@example.com"}
        await db.vin_report_orders.insert_many([
            {"id": "o1", "user_id": "u1", "dealership_id": "DA", "status": "completed", "report_type": "vin_history",
             "result_data": {"x": 1}},
            {"id": "o2", "user_id": "u1", "dealership_id": "DA", "status": "pending", "report_type": "vin_history"}])
        as_user(governance, dealer)
        await vin_reports.get_order("o1", current=dealer)
        await vin_reports.get_order("o1", current=dealer)  # the app polling: one view
        await vin_reports.get_order("o2", current=dealer)  # nothing in it yet
        as_user(governance, ADMIN)
        await vin_reports.get_order("o1", current=ADMIN)
        return await views(db, "viewed.paid_report")

    seen = run(monkeypatch, scenario)
    assert [(v["actor_id"], v["entity_id"]) for v in seen] == [("u1", "o1"), ("adm", "o1")]
    assert seen[0]["dealership_id"] == "DA" and seen[0]["details"]["reports"] == ["vin_history:o1"]


def test_a_view_that_cannot_be_recorded_never_stops_the_read(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from core import business_events
        from routes import admin_dealers

        async def broken(*a, **k):
            raise RuntimeError("audit table unreachable")
        monkeypatch.setattr(business_events, "emit", broken)
        await db.users.insert_one({"id": "d1", "role": "dealer", "email": "d1@example.com"})
        as_user(governance, ADMIN)
        return await admin_dealers.admin_get_dealer("d1", current=ADMIN)

    assert run(monkeypatch, scenario)["dealer"]["id"] == "d1"


def test_every_view_event_is_listed_for_the_admin_filter():
    from core import business_events
    assert {"viewed.user_details", "viewed.audit_trail", "viewed.system_log", "viewed.paid_report"} <= set(business_events.EVENTS)


# ----------------------------------------------------------------------------- review of #372

def test_a_views_key_is_a_digest_of_its_parts_so_filter_text_cannot_collide_or_leak():
    from core.business_events import view_key
    base = ("adm", "viewed.audit_trail", "audit_events", None)
    one = view_key(*base, {"q": "a&level=ERROR"}, None)
    two = view_key(*base, {"q": "a", "level": "ERROR"}, None)
    assert one != two and len(one) == 32 and "ERROR" not in one
    assert view_key(*base, {"level": "ERROR", "q": "a"}, None) == two  # the order filters arrive in doesn't matter
    # The same submission, the same (no) filters, different reports: different views.
    sub = ("u1", "viewed.paid_report", "submissions", "s1", None)
    assert view_key(*sub, ["kredo_cartrust:2026-12-01"]) != view_key(*sub, ["lightstone:r1"])
    assert view_key(*sub, ["b:2", "a:1"]) == view_key(*sub, ["a:1", "b:2"])


def test_only_known_filters_of_the_expected_shape_are_kept():
    from core.business_events import kept_filters
    kept = kept_filters({"q": "jane@example.com 8001015009087", "entity_id": "jane@example.com",
                         "actor_id": "8001015009087", "dealership_id": "6d1f0c2e-0b1a-4c55-9b0e-3c1f2a9d7e10",
                         "collection": "ab " * 200, "event": "cover.placed", "since": "2026-12-01T00:00:00+00:00",
                         "errors_only": True, "anything_else": "x"})
    assert kept == {"q": "[search text, 30 characters]", "entity_id": "[not kept: 16 characters]",
                    "actor_id": "[not kept: 13 characters]",  # an ID number typed into a record id: digits only
                    "dealership_id": "6d1f0c2e-0b1a-4c55-9b0e-3c1f2a9d7e10", "collection": "[not kept: 600 characters]",
                    "event": "cover.placed", "since": "2026-12-01T00:00:00+00:00", "errors_only": "True",
                    "anything_else": "[not kept: 1 characters]"}


def test_this_servers_memory_of_views_is_bounded(monkeypatch):
    from core import business_events
    monkeypatch.setattr(business_events, "_SEEN", OrderedDict())
    monkeypatch.setattr(business_events, "VIEW_SEEN_MAX", 3)
    for k in "abcd":
        business_events._remember(k)
    assert list(business_events._SEEN) == ["b", "c", "d"]  # the oldest dropped
    assert business_events._recorded("d") and not business_events._recorded("a")


def _refuse_view_writes(monkeypatch, db, times):
    """The audit table refuses the next `times` view entries (a transient failure), then writes again."""
    audit = db["audit_events"]
    real, left = audit.insert_one, [times]

    async def flaky(doc, *a, **k):
        if str(doc.get("event", "")).startswith("viewed.") and left[0] > 0:
            left[0] -= 1
            raise ConnectionError("audit table unreachable")
        return await real(doc, *a, **k)
    monkeypatch.setattr(audit, "insert_one", flaky)


def test_a_view_whose_entry_failed_is_recorded_by_the_next_request(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from core import business_events
        from routes import vin_reports
        dealer = {"id": "u1", "role": "dealer", "dealership_id": "DA", "email": "u1@example.com"}
        await db.vin_report_orders.insert_one({"id": "o1", "user_id": "u1", "dealership_id": "DA", "status": "completed",
                                               "report_type": "vin_history", "result_data": {"x": 1}})
        as_user(governance, dealer)
        _refuse_view_writes(monkeypatch, db, 2)  # the write and its queued copy both fail
        await vin_reports.get_order("o1", current=dealer)
        governance._pending.clear()  # the retry queue: not what this test is about
        after_failure = (len(await views(db, "viewed.paid_report")), len(business_events._SEEN))
        await vin_reports.get_order("o1", current=dealer)  # not suppressed: the view is written now
        await vin_reports.get_order("o1", current=dealer)  # written, so a repeat is one view
        return after_failure, len(await views(db, "viewed.paid_report")), len(business_events._SEEN)

    after_failure, recorded, remembered = run(monkeypatch, scenario)
    assert after_failure == (0, 0)  # nothing written, nothing remembered
    assert recorded == 1 and remembered == 1


def test_requests_waiting_on_a_failed_write_record_the_view_themselves(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from core import business_events
        from routes import vin_reports
        dealer = {"id": "u1", "role": "dealer", "dealership_id": "DA", "email": "u1@example.com"}
        await db.vin_report_orders.insert_one({"id": "o1", "user_id": "u1", "dealership_id": "DA", "status": "completed",
                                               "report_type": "vin_history", "result_data": {"x": 1}})
        as_user(governance, dealer)
        _refuse_view_writes(monkeypatch, db, 1)  # the first request's write fails once
        await asyncio.gather(*(vin_reports.get_order("o1", current=dealer) for _ in range(3)))
        governance._pending.clear()
        return len(await views(db, "viewed.paid_report")), len(business_events._SEEN), len(business_events._PENDING)

    recorded, remembered, pending = run(monkeypatch, scenario)
    assert 1 <= recorded <= 2  # the view is on the trail (its queued copy may land too: a duplicate, never a gap)
    assert remembered == 1 and pending == 0


def test_filter_text_with_separators_is_its_own_question_and_never_reaches_the_trail(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from routes import governance as gov_routes
        as_user(governance, ADMIN)
        await gov_routes.admin_audit(q="a&level=ERROR", limit=100, current=ADMIN)
        await gov_routes.admin_audit(q="a", event="ERROR", limit=100, current=ADMIN)
        await gov_routes.admin_audit(q="a", event="ERROR", limit=100, current=ADMIN)  # repeated: the same view
        await gov_routes.admin_audit(q="jane@example.com 8001015009087", entity_id="jane@example.com", limit=100,
                                     current=ADMIN)
        return await views(db, "viewed.audit_trail")

    seen = run(monkeypatch, scenario)
    assert len(seen) == 3
    assert seen[0]["details"]["filters"] == {"q": "[search text, 13 characters]"}
    assert seen[1]["details"]["filters"] == {"event": "ERROR", "q": "[search text, 1 characters]"}
    text = json.dumps(seen)
    assert "jane@example.com" not in text and "8001015009087" not in text and "a&level" not in text


def test_different_reports_on_one_car_are_different_views(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from routes import vehicle_reports
        owner = {"id": "u1", "role": "dealer", "dealership_id": "DA", "email": "u1@example.com"}
        await db.submissions.insert_one({"id": "s1", "dealer_id": "u1", "dealership_id": "DA"})
        await db.report_orders.insert_one({"id": "r1", "submission_id": "s1", "type": "lightstone", "status": "delivered",
                                           "ordered_at": "2026-12-01T08:00:00+00:00"})
        as_user(governance, owner)
        await vehicle_reports.list_submission_reports("s1", current=owner)
        await vehicle_reports.list_submission_reports("s1", current=owner)  # the same reports: the same view
        await db.report_orders.insert_one({"id": "r2", "submission_id": "s1", "type": "car_vertical", "status": "delivered",
                                           "ordered_at": "2026-12-02T08:00:00+00:00"})
        await vehicle_reports.list_submission_reports("s1", current=owner)  # another report in the answer
        return await views(db, "viewed.paid_report")

    seen = run(monkeypatch, scenario)
    assert [v["details"]["reports"] for v in seen] == [["lightstone:r1"], ["car_vertical:r2", "lightstone:r1"]]


def test_a_pdf_view_is_recorded_only_once_the_pdf_is_built(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from fastapi import HTTPException

        from core import stored_documents
        from routes import vin_reports
        dealer = {"id": "u1", "role": "dealer", "dealership_id": "DA", "email": "u1@example.com"}
        await db.vin_report_orders.insert_one({"id": "o1", "user_id": "u1", "dealership_id": "DA", "status": "completed",
                                               "report_type": "vin_history", "result_data": {"x": 1}})

        async def no_recheck(*_a, **_k):
            return None
        monkeypatch.setattr(vin_reports, "recheck_after_render", no_recheck)
        as_user(governance, dealer)

        async def failed(_fn):
            raise RuntimeError("renderer down")
        monkeypatch.setattr(stored_documents, "_build", failed)
        with pytest.raises(HTTPException):
            await vin_reports.get_order_pdf("o1", current=dealer)
        after_failure = await views(db, "viewed.paid_report")

        async def built(_fn):
            return b"%PDF-1.4"
        monkeypatch.setattr(stored_documents, "_build", built)
        await vin_reports.get_order_pdf("o1", current=dealer)
        await vin_reports.get_order("o1", current=dealer)  # the order's contents: another view of the same report
        return after_failure, await views(db, "viewed.paid_report")

    after_failure, seen = run(monkeypatch, scenario)
    assert after_failure == []
    assert [v["summary"] for v in seen] == ["Opened a paid VIN report as a PDF (pdf): vin_history",
                                            "Opened a paid VIN report: vin_history"]


def test_two_requests_at_once_on_one_server_record_one_view(monkeypatch):
    async def scenario(db, governance):
        wire(monkeypatch, db)
        from routes import vin_reports
        dealer = {"id": "u1", "role": "dealer", "dealership_id": "DA", "email": "u1@example.com"}
        await db.vin_report_orders.insert_one({"id": "o1", "user_id": "u1", "dealership_id": "DA", "status": "completed",
                                               "report_type": "vin_history", "result_data": {"x": 1}})
        as_user(governance, dealer)
        await asyncio.gather(*(vin_reports.get_order("o1", current=dealer) for _ in range(5)))
        return await views(db, "viewed.paid_report")

    assert len(run(monkeypatch, scenario)) == 1
