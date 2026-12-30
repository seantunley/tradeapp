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


def test_an_admin_changes_their_own_name_and_mobile_and_a_dealer_cannot(monkeypatch):
    async def scenario(api, tokens, db):
        me, body = "/api/auth/me", {"first_name": " Nia ", "last_name": "Cole", "phone": "082 555 0142"}
        dealer = (await api.patch(me, headers=as_dealer(tokens), json=body)).status_code
        saved = (await api.patch(me, headers=strong(), json=body)).status_code
        seen = (await api.get(me, headers=strong())).json()["user"]["dealer_info"]
        bad = [(await api.patch(me, headers=strong(), json=b)).status_code for b in ({"phone": "12345"}, {"first_name": " "}, {})]
        other = await db.users.find_one({"id": "ua"}, {"_id": 0, "dealer_info": 1})
        event = await db.audit_events.find_one({"event": "user.changed"}, {"_id": 0})
        cleared = (await api.patch(me, headers=strong(), json={"phone": ""})).status_code
        after = (await api.get(me, headers=strong())).json()["user"]["dealer_info"]
        return dealer, saved, seen, bad, other, event, cleared, after

    dealer, saved, seen, bad, other, event, cleared, after = with_governance(monkeypatch, scenario)
    assert dealer == 403 and saved == 200 and bad == [422, 422, 400]
    assert (seen["first_name"], seen["last_name"], seen["phone"]) == ("Nia", "Cole", "082 555 0142")
    assert "0142" not in str(other)  # only their own account
    assert event["entity_id"] == "adm" and "0142" not in str(event)  # which fields, never the number
    assert cleared == 200 and after["phone"] == "" and after["first_name"] == "Nia"


def test_an_admin_edits_another_admins_name_and_mobile_after_a_fresh_second_factor(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        body = {"first_name": "Sam", "last_name": "Naidoo", "phone": "+27 82 555 0143"}
        weak = (await api.patch(f"{STAFF}/adm2", headers=strong(age=3600), json=body)).status_code
        dealer = (await api.patch(f"{STAFF}/adm2", headers=as_dealer(tokens), json=body)).status_code
        saved = (await api.patch(f"{STAFF}/adm2", headers=strong(), json=body)).status_code
        not_admin = (await api.patch(f"{STAFF}/ua", headers=strong(), json=body)).status_code
        ignored = (await api.patch(f"{STAFF}/adm2", headers=strong(), json={"first_name": "Sam", "email": "x@example.com",
                                                                          "role": "dealer"})).status_code
        row = {r["id"]: r for r in (await api.get(STAFF, headers=strong())).json()["admins"]}["adm2"]
        user = await db.users.find_one({"id": "adm2"}, {"_id": 0})
        dealer_row = await db.users.find_one({"id": "ua"}, {"_id": 0, "dealer_info": 1})
        return weak, dealer, saved, not_admin, ignored, row, user, dealer_row

    weak, dealer, saved, not_admin, ignored, row, user, dealer_row = with_governance(monkeypatch, scenario)
    assert weak == dealer == 403 and saved == ignored == 200 and not_admin == 404
    assert (row["first_name"], row["last_name"], row["phone"]) == ("Sam", "Naidoo", "+27 82 555 0143")
    assert user["role"] == "admin" and user["email"] != "x@example.com"
    assert "0143" not in str(dealer_row)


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
