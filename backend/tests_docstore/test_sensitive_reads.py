"""Reads of sensitive records are recorded (#283, owner's decision 5 December 2026: option 1): an admin opening a
user's or dealership's details, reading the audit trail or the system log, and anyone opening a paid vehicle report.
A refresh or a poll is one view; a different question is a new one; recording can never stop the read."""
import uuid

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
    from routes import admin_dealers, vin_reports
    for module in (business_events, admin_dealers, vin_reports):
        monkeypatch.setattr(module, "db", db)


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
    assert seen[0]["dealership_id"] == "DA" and seen[0]["details"]["reports"] == ["vin_history"]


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
