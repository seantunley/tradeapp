"""Users & permissions (#152): the admin list says who can act; adding an admin needs a security operator with a fresh
passkey or authenticator sign-in and a reason, and is audited; the last security operator can't be removed."""
from test_api_core import pytestmark  # noqa: F401  (pytestmark: skip without a database)
from test_security_console import add_admin
from test_threat import as_dealer, strong, with_governance

STAFF = "/api/admin/staff"
NEW = {"email": "New.Admin@example.com", "first_name": "Nia", "last_name": "Cole", "password": "Correct-Horse-Battery-9",
       "reason": "Second operator for the two-person rule"}


def test_admins_are_listed_with_their_permissions_and_dealers_refused(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        await db.user_mfa.insert_one({"user_id": "adm", "totp_secret": "sealed"})
        await db.passkeys.insert_one({"id": "pk1", "user_id": "adm2"})
        listed = (await api.get(STAFF, headers=strong())).json()
        dealer = (await api.get(STAFF, headers=as_dealer(tokens))).status_code
        return listed, dealer

    listed, dealer = with_governance(monkeypatch, scenario)
    rows = {r["id"]: r for r in listed["admins"]}
    assert dealer == 403
    assert rows["adm"]["me"] and rows["adm"]["security_operator"] and rows["adm"]["two_factor"]["totp"]
    assert not rows["adm2"]["security_operator"] and rows["adm2"]["two_factor"] == {"totp": False, "passkeys": 1}
    assert listed["usable_operators"] == 1
    assert "password_hash" not in str(listed)


def test_adding_an_admin_needs_an_operator_a_fresh_second_factor_and_a_reason(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        weak = (await api.post(STAFF, headers=strong(age=3600), json=NEW)).status_code
        not_operator = (await api.post(STAFF, headers=strong("adm2"), json=NEW)).status_code
        no_reason = (await api.post(STAFF, headers=strong(), json={**NEW, "reason": " "})).status_code
        short = (await api.post(STAFF, headers=strong(), json={**NEW, "password": "short"})).status_code
        added = await api.post(STAFF, headers=strong(), json=NEW)
        again = (await api.post(STAFF, headers=strong(), json=NEW)).status_code
        user = await db.users.find_one({"email": "new.admin@example.com"}, {"_id": 0})
        event = await db.audit_events.find_one({"event": "security.admin_created"}, {"_id": 0})
        return weak, not_operator, no_reason, short, added, again, user, event

    weak, not_operator, no_reason, short, added, again, user, event = with_governance(monkeypatch, scenario)
    assert weak == 403 and not_operator == 403 and no_reason == 422 and short == 400
    assert added.status_code == 200 and again == 409
    assert user["role"] == "admin" and not user.get("security_operator") and user["created_by_admin_id"] == "adm"
    assert event and event["details"]["reason"] == NEW["reason"]


def test_the_last_security_operator_cannot_be_removed(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        body = {"enabled": False, "reason": "tidy up"}
        last = await api.put("/api/admin/users/adm/security-operator", headers=strong("adm2"), json=body)
        await db.users.update_one({"id": "adm2"}, {"$set": {"security_operator": True}})
        with_two = (await api.put("/api/admin/users/adm/security-operator", headers=strong("adm2"), json=body)).status_code
        return last, with_two

    last, with_two = with_governance(monkeypatch, scenario)
    assert last.status_code == 409 and "last security operator" in last.json()["detail"]
    assert with_two == 200
