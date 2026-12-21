"""Ownership arrival alerts commit with the history and stay in the correct dealership."""
import docstore
import pytest

from test_cartrust_callback import order, pytestmark, run  # noqa: F401


def test_history_arrives_once_and_only_for_current_dealers(monkeypatch):
    async def scenario(db, callback):
        import push_direct
        from core import notify_outbox
        from services import ownership_notifications as notices

        sent = []

        async def send(db, users, data, tokens=None):
            sent.extend(users)
            assert "ownership_cover_submission" not in data
            return {"delivered": len(users)}

        monkeypatch.setattr(push_direct, "send", send)
        await db.dealerships.insert_many([{"id": "home"}, {"id": "other"}])
        await db.users.insert_many([
            {"id": "buyer", "dealership_id": "home", "role": "dealer",
             "notification_preferences": {"ownership_ready": False}},
            *[{"id": uid, "role": "dealer", "is_cover_agent": uid != "lost-access",
               "dealership_id": "home" if uid in ("moved", "own") else "other"}
              for uid in ("agent", "withdraws", "closed", "moved", "own", "lost-access")]])
        await db.cover_offers.insert_many([
            {"id": str(i), "submission_id": "car", "agent_user_id": uid,
             "agent_dealership_id": "home" if uid == "own" else "other",
             "status": "cancelled" if uid == "closed" else "active"}
            for i, uid in enumerate(("agent", "agent", "closed", "withdraws", "moved", "own", "lost-access"))])
        report = {"ordered_at": "2026-10-10T11:00:00Z", "ordered_by_id": "buyer",
                  "status": "completed", "ownership_status": "populated", "ownership_summary": {"name": "private"}}
        await db.submissions.insert_one({"id": "car", "dealership_id": "home", "reports": {"kredo_cartrust": report}})
        await docstore.prepare(db, notices.TABLES)
        with pytest.raises(RuntimeError, match="roll back"):
            async with docstore.transaction(db):
                await notices.received(db, sub_id="car")
                raise RuntimeError("roll back")
        assert await db.alerts.count_documents({}) == await db.notify_outbox.count_documents({}) == 0

        for _ in range(2):
            async with docstore.transaction(db):
                await notices.received(db, sub_id="car")
        alerts = await db.alerts.find({}, {"_id": 0}).to_list(None)
        assert len(alerts) == await db.notify_outbox.count_documents({}) == 3
        assert {a["user_id"]: (a["dealership_id"], a["action_url"]) for a in alerts} == {
            "buyer": ("home", "/vehicle/car"), "agent": ("other", "/cover/car"), "withdraws": ("other", "/cover/car")}
        assert "private" not in str(alerts)
        await db.cover_offers.update_one({"agent_user_id": "withdraws"}, {"$set": {"status": "cancelled"}})
        await notify_outbox.drain()
        assert sent == ["agent"]

    run(monkeypatch, scenario)


def test_standalone_report_only_when_populated_and_orderer_still_in_scope(monkeypatch):
    async def scenario(db, callback):
        from services import ownership_notifications as notices

        await db.dealerships.insert_one({"id": "home"})
        await db.users.insert_one({"id": "buyer", "dealership_id": "home", "role": "dealer"})
        await docstore.prepare(db, notices.TABLES)
        for oid, dealer, status in (("missing", "home", "unknown"), ("wrong", "other", "populated"),
                                    ("ready", "home", "populated")):
            await db.vin_report_orders.insert_one({**order(oid, dealer, oid, "completed"), "user_id": "buyer",
                                                   "result_data": {"ownership_status": status}})
            async with docstore.transaction(db):
                await notices.received(db, vin_order_id=oid)
                await notices.received(db, vin_order_id=oid)
        alerts = await db.alerts.find({}, {"_id": 0}).to_list(None)
        assert len(alerts) == 1 and alerts[0]["action_url"] == "/vin-reports"
        assert alerts[0]["user_id"] == "buyer" and alerts[0]["dealership_id"] == "home"
        assert await db.notify_outbox.count_documents({"id": {"$regex": "^report-ready:vin:ready:"}}) == 1

    run(monkeypatch, scenario)
