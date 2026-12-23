"""Support staff never inherit a dealer's or an admin's workspace (#1472)."""
import pytest
from fastapi import HTTPException

from test_admin_staff import NEW
from test_api_core import auth, pytestmark  # noqa: F401
from test_passkeys_mfa import _setup, code, login
from test_security_console import add_admin
from test_threat import strong, with_governance

STAFF = "/api/helpdesk/staff"
AGENT = {**NEW, "email": "Desk@example.com", "role": "helpdesk_agent", "reason": "New support team member"}
MANAGER = {"role": "helpdesk_manager", "active": True, "reason": "Support lead", "version": 0}


def test_staff_management_requires_operator_recent_factor_and_reason(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        for headers in (auth(tokens["a"]), strong("adm2")):
            assert (await api.get(STAFF, headers=headers)).status_code == 403
            assert (await api.post(STAFF, headers=headers, json=AGENT)).status_code == 403
        assert (await api.post(STAFF, headers=strong(age=3601), json=AGENT)).status_code == 403
        for bad in ({"role": "admin"}, {"security_operator": True}, {"reason": " "}):
            assert (await api.post(STAFF, headers=strong(), json={**AGENT, **bad})).status_code == 422
        assert (await api.post(STAFF, headers=strong(), json={**AGENT, "password": "short"})).status_code == 400
        created = await api.post(STAFF, headers=strong(), json=AGENT)
        assert created.status_code == 200, created.text
        uid = created.json()["id"]
        assert (await api.post(STAFF, headers=strong(), json=AGENT)).status_code == 409
        staff = (await api.get(STAFF, headers=strong())).json()["staff"]
        assert len(staff) == 1 and staff[0]["id"] == uid and staff[0]["email"] == "desk@example.com"
        assert "password" not in str(staff) and staff[0]["version"] == 0
        event = await db.audit_events.find_one({"entity_id": uid, "event": "security.helpdesk_created"})
        assert event["details"]["reason"] == AGENT["reason"] and AGENT["password"] not in str(event)
        assert (await api.put(f"{STAFF}/ua", headers=strong(), json=MANAGER)).status_code == 404
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(age=3601), json=MANAGER)).status_code == 403
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(), json=MANAGER)).status_code == 200
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(), json=MANAGER)).status_code == 409
        change = await db.audit_events.find_one({"entity_id": uid, "event": "security.helpdesk_changed"})
        assert change["details"]["previous_role"] == AGENT["role"] and change["details"]["role"] == MANAGER["role"]
    with_governance(monkeypatch, scenario)


def test_staff_enrolment_is_mandatory_and_role_changes_revoke_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        from core import auth as security
        from core import mfa
        _setup(monkeypatch, db)
        monkeypatch.setattr(security, "MFA_TEST_OFF", True)
        monkeypatch.setattr(security, "MFA_TEST_OFF_EMAILS", ())
        uid = (await api.post(STAFF, headers=strong(), json=AGENT)).json()["id"]
        first = (await login(api, AGENT["email"], AGENT["password"])).json()
        assert first["method"] == "enrol" and "token" not in first
        ticket = {"ticket": first["ticket"]}
        start = (await api.post("/api/auth/mfa/enrol/start", json=ticket)).json()
        done = await api.post("/api/auth/mfa/enrol/confirm?startup=1", json={**ticket, "code": code(start["secret"])})
        assert done.status_code == 200 and done.json()["user"]["role"] == AGENT["role"]
        headers = auth(done.json()["token"])
        assert (await api.get("/api/auth/session", headers=headers)).status_code == 200
        user, _ = await security._session_from_token(done.json()["token"], request_method="GET", request_path="/api/auth/me")
        assert (await security.reload_user(user))["id"] == uid
        assert mfa.session_seconds(user) == mfa.ADMIN_SESSION_SECONDS
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(), json=MANAGER)).status_code == 200
        assert (await api.get("/api/auth/me", headers=headers)).status_code == 401
        with pytest.raises(HTTPException):
            await security.reload_user(user)
        disabled = {**MANAGER, "active": False, "version": 1}
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(), json=disabled)).status_code == 200
        assert (await login(api, AGENT["email"], AGENT["password"])).status_code == 401
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(), json={**MANAGER, "version": 2})).status_code == 200
        assert (await api.get("/api/auth/me", headers=headers)).status_code == 401
        fresh = (await login(api, AGENT["email"], AGENT["password"])).json()
        answer = await api.post("/api/auth/mfa/verify", json={
            "ticket": fresh["ticket"], "code": done.json()["recovery_codes"][0],
        })
        assert answer.status_code == 200 and answer.json()["user"]["role"] == MANAGER["role"]
        staff = auth(answer.json()["token"])
        assert (await api.post("/api/auth/logout", headers=staff)).status_code == 200
        assert (await api.get("/api/auth/me", headers=staff)).status_code == 401
    with_governance(monkeypatch, scenario)


@pytest.mark.parametrize("role", ["helpdesk_agent", "helpdesk_manager"])
def test_only_helpdesk_and_own_sign_in_routes_are_allowed(monkeypatch, role):
    async def scenario(api, tokens, db):
        from core import auth as security
        await db.users.insert_one({"id": "staff", "role": role, "email": "desk@example.com", "active": True})
        headers = strong("staff", role=role)
        assert (await api.get("/api/auth/me", headers=headers)).status_code == 200
        assert (await api.get("/api/auth/me", headers=strong("staff", role=role, amr=["pwd"]))).status_code == 401
        assert (await api.get("/api/auth/me", headers=strong("staff", role="admin"))).status_code == 401
        assert (await api.get("/api/changes", headers=headers)).json() == {"version": None}
        for method, path in (("GET", "/api/submissions/my"), ("GET", "/api/my-dealership"), ("GET", STAFF),
                             ("GET", "/api/admin/audit"), ("GET", "/api/cover/submissions"),
                             ("DELETE", "/api/auth/me"), ("POST", "/api/auth/download-grant"),
                             ("DELETE", "/api/admin/users/ua/mfa")):
            response = await api.request(method, path, headers={**headers, "X-Dealership-Id": "DA"})
            assert response.status_code == 403, path
        with pytest.raises(HTTPException) as exc:
            await security._user_from_token(headers["Authorization"][7:])
        assert exc.value.status_code == 403
    with_governance(monkeypatch, scenario)


def test_staff_change_rolls_back_if_audit_fails(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        uid = (await api.post(STAFF, headers=strong(), json=AGENT)).json()["id"]
        record = governance.record

        async def fail(event, *args, **kwargs):
            if event == "security.helpdesk_changed":
                assert kwargs["must_commit_with_change"]
                raise HTTPException(503, "Audit unavailable")
            await record(event, *args, **kwargs)

        monkeypatch.setattr(governance, "record", fail)
        assert (await api.put(f"{STAFF}/{uid}", headers=strong(), json=MANAGER)).status_code == 503
        user = await db.users.find_one({"id": uid})
        assert user["role"] == AGENT["role"] and user["helpdesk_version"] == user.get("session_gen", 0) == 0
    with_governance(monkeypatch, scenario)


def test_operator_signout_during_password_validation_prevents_provisioning(monkeypatch):
    async def scenario(api, tokens, db):
        from core import mfa
        from routes import helpdesk_staff
        token, _ = await mfa.issue_token("adm", epoch_was=0, pwv=None, amr=("pwd", "otp"))
        headers = auth(token)

        async def sign_out(_):
            assert (await api.post("/api/auth/logout", headers=headers)).status_code == 200

        monkeypatch.setattr(helpdesk_staff, "validate_new_password", sign_out)
        assert (await api.post(STAFF, headers=headers, json=AGENT)).status_code == 401
        assert not await db.users.find_one({"role": AGENT["role"]})
        assert not await db.audit_events.find_one({"event": "security.helpdesk_created"})
    with_governance(monkeypatch, scenario)
