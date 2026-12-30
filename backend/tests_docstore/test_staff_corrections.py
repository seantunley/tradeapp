"""Correcting the accounts of help desk users and regional managers (#1611): the email they sign in with."""
import asyncio

import pytest

from test_api_core import auth, pytestmark  # noqa: F401  (pytestmark: skip without a database)
from test_change_password import _no_breach, _reset_link
from test_security_console import add_admin
from test_threat import strong, with_governance

ROLES = ["helpdesk_agent", "regional_manager"]
WRONG, RIGHT, NEW = "wrnog@example.com", "Right@Example.com", "Brand-New-Password-9"
RESET = "/api/auth/reset-password"


async def add_staff(db, role, uid="s1", email=WRONG, **more):
    await db.users.insert_one({"id": uid, "email": email, "role": role, "active": True,
                               "dealer_info": {"first_name": "Lee", "last_name": "Jones"}, **more})


def change(api, role, email, *, headers=None, version=0, uid="s1"):
    if role == "regional_manager":
        path, body = f"/api/admin/regional-managers/{uid}/email", {"email": email, "scope_version": version}
    else:
        path = f"/api/helpdesk/staff/{uid}"
        body = {"email": email, "role": role, "active": True, "version": version, "reason": "Typing mistake"}
    return api.put(path, headers=headers or strong(), json=body)


@pytest.mark.parametrize("role", ROLES)
def test_a_corrected_email_ends_sessions_and_old_links_and_is_recorded_without_the_address(monkeypatch, role):
    async def scenario(api, tokens, db):
        from core import auth as core_auth
        monkeypatch.setattr(core_auth, "_breached", _no_breach)
        await add_staff(db, role)
        await add_staff(db, role, "s2", "gone@example.com", archived_at="2026-12-01T00:00:00+00:00")
        await add_admin(db, "adm2", operator=False)
        theirs = strong("s1", role=role)
        assert (await api.get("/api/auth/me", headers=theirs)).status_code == 200
        link = await _reset_link(db, "s1", WRONG)

        assert (await change(api, role, RIGHT, headers=auth(tokens["a"]))).status_code == 403
        assert (await change(api, role, RIGHT, headers=strong(age=3600))).status_code == 403
        if role != "regional_manager":  # help desk accounts are a security operator's to change
            assert (await change(api, role, RIGHT, headers=strong("adm2"))).status_code == 403
        for taken in ("A@example.com", "gone@example.com"):  # a dealer's, and an archived account's
            assert (await change(api, role, taken)).status_code == 409
        assert (await db.users.find_one({"id": "s1"}))["email"] == WRONG
        assert (await api.get("/api/auth/me", headers=theirs)).status_code == 200  # a refusal changes nothing

        assert (await change(api, role, RIGHT)).status_code == 200
        assert (await change(api, role, "other@example.com")).status_code == 409  # an older version of the account
        assert (await db.users.find_one({"id": "s1"}))["email"] == RIGHT.lower()
        assert (await api.get("/api/auth/me", headers=theirs)).status_code == 401
        assert (await api.post(RESET, json={"token": link, "new_password": NEW})).status_code == 400
        named = "regional_manager.email_changed" if role == "regional_manager" else "security.helpdesk_changed"
        event = await db.audit_events.find_one({"event": named, "entity_id": "s1"}, {"_id": 0})
        assert event["details"]["fields"] == ["email"] and "example.com" not in str(event["details"]) + event["summary"]
    with_governance(monkeypatch, scenario)


@pytest.mark.parametrize("role", ROLES)
def test_two_accounts_given_one_email_at_once_leave_one_with_it(monkeypatch, role):
    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        await ensure_unique_indexes(db)
        await add_staff(db, role)
        await add_staff(db, role, "s2", "two@example.com")
        # The look for the address finds nothing, as when both requests look before either has saved.
        real, looked = db.users.find_one, []

        async def blind(query=None, *a, **k):
            if query == {"email": RIGHT.lower()}:
                return looked.append(1)
            return await real(query, *a, **k)
        monkeypatch.setattr(db.users, "find_one", blind)
        both = await asyncio.gather(change(api, role, RIGHT), change(api, role, RIGHT, uid="s2"))
        assert looked and sorted(r.status_code for r in both) == [200, 409], [r.text for r in both]
        assert await db.users.count_documents({"email": RIGHT.lower()}) == 1
    with_governance(monkeypatch, scenario)


def test_an_admins_email_cannot_be_changed_this_way(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2")
        assert [(await change(api, r, RIGHT, uid="adm2")).status_code for r in ROLES] == [404, 404]
        await api.patch("/api/admin/staff/adm2", headers=strong(), json={"first_name": "Sam", "email": RIGHT})
        assert (await db.users.find_one({"id": "adm2"}))["email"] == "adm2@example.com"
    with_governance(monkeypatch, scenario)


def test_a_link_made_while_the_address_was_changing_does_not_work(monkeypatch):
    """A forgotten-password request reads the account, then the address changes, then the link is stored: not cancelled
    with the others, but still for an address the account no longer uses."""
    async def scenario(api, tokens, db):
        from core import auth as core_auth
        monkeypatch.setattr(core_auth, "_breached", _no_breach)
        late = await _reset_link(db, "ua", "former@example.com")
        good = await _reset_link(db, "ua", "a@example.com", jti="reset-2")
        return [(await api.post(RESET, json={"token": t, "new_password": NEW})).status_code for t in (late, good)]

    assert with_governance(monkeypatch, scenario) == [400, 200]
