"""A new server's seeded admin becomes its first security operator, once: only another admin can grant the
permission, and the app seeds a single admin. Once any admin has had it set, removal stays removed."""
from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_first_security_operator_is_granted_once(monkeypatch):
    async def scenario(api, tokens, db):
        from core import startup
        await db.users.update_many({}, {"$unset": {"security_operator": ""}})
        admin = await db.users.find_one({"role": "admin"}, {"_id": 0, "id": 1, "email": 1})
        monkeypatch.setattr(startup, "ADMIN_EMAIL", admin["email"])
        await startup._first_security_operator()
        granted = await db.users.find_one({"id": admin["id"]}, {"_id": 0})
        await db.users.update_one({"id": admin["id"]}, {"$set": {"security_operator": False}})  # removed on purpose
        await startup._first_security_operator()
        after = await db.users.find_one({"id": admin["id"]}, {"_id": 0})
        events = await db.audit_events.find({"event": "security.operator_granted"}, {"_id": 0}).to_list(None)
        return granted, after, events

    granted, after, events = run(monkeypatch, scenario)
    assert granted["security_operator"] is True and granted["security_operator_by"] == "bootstrap"
    assert after["security_operator"] is False  # never granted again once the permission has been set
    assert len(events) == 1
