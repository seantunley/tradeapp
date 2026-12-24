"""#1459: the most powerful admin actions need a passkey or authenticator code used in the last 10 minutes, so a stolen
or forgotten admin session can't open an account for itself, hand out a partner key or delete a record for good."""
import uuid

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ANY = str(uuid.uuid4())
# Every route held to it. The ids don't exist: a stale sign-in is refused before anything is looked up.
HELD = [
    ("POST", "/api/admin/dealers/ua/password", {"new_password": None}),
    ("PATCH", "/api/admin/dealers/ua", {"email": "someone.else@example.com"}),
    ("POST", "/api/admin/dealerships/none/users", {
        "email": "new@example.com", "password": "Long-enough-pw-1", "sa_id_number": None,
        "dealer_info": {"first_name": "New", "last_name": "User", "phone": "0820000000"}}),
    ("PATCH", "/api/admin/users/ua/permissions", {"is_manager": True}),
    ("PATCH", "/api/admin/users/ua/pricing-agent", {"enabled": True}),
    ("PUT", "/api/admin/users/ua/dealer-group", {"group_id": "none"}),
    ("POST", f"/api/admin/onboarding/{ANY}/accept", {"manager": True, "cover_agent": False}),
    ("POST", "/api/admin/partner-clients", {"name": "Valuer Co", "cost_zar_per_lookup": 10}),
    ("POST", "/api/admin/partner-clients/none/rotate-key", None),
    ("POST", "/api/admin/partner-clients/none/rotate-key", {"restore": True}),
    ("POST", "/api/admin/trash/none/purge", {"reason": "No longer needed"}),
]


def _signed(server, amr, age):
    import time
    return auth(server.sign_token("adm", "admin@example.com", "admin", amr=amr, auth_time=int(time.time()) - age))


def test_a_stale_sign_in_is_asked_to_confirm_and_nothing_changes(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        before = await db.users.find_one({"id": "ua"}, {"_id": 0})
        stale = _signed(server, ("pwd", "otp"), 3600)
        for method, path, body in HELD:
            r = await api.request(method, path, headers=stale, json=body)
            assert (r.status_code, r.json().get("step_up")) == (403, "mfa"), (path, r.status_code, r.text)
        assert await db.users.find_one({"id": "ua"}, {"_id": 0}) == before
        assert await db.partner_api_clients.count_documents({}) == 0

        # A dealer is refused as a dealer: the question is never asked of somebody who may not do it at all.
        r = await api.patch("/api/admin/users/ua/permissions", headers=auth(tokens["a"]), json={"is_manager": True})
        assert r.status_code == 403 and "step_up" not in r.json()

        # The app reads this before it opens a form that a new session would close.
        assert (await api.get("/api/auth/mfa", headers=stale)).json()["recent"] is False
        assert (await api.get("/api/auth/mfa", headers=_signed(server, ("hwk",), 60))).json()["recent"] is True
    run(monkeypatch, scenario)


def test_a_fresh_sign_in_goes_straight_through_and_ordinary_edits_never_ask(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        fresh, stale = _signed(server, ("hwk",), 60), _signed(server, ("pwd", "otp"), 3600)
        for method, path, body in HELD:
            r = await api.request(method, path, headers=fresh, json=body)
            assert "step_up" not in r.json(), (path, r.text)

        # Everything but the sign-in address saves without the question, also when the form sends the address unchanged.
        email = (await db.users.find_one({"id": "ua"}, {"_id": 0, "email": 1}))["email"]
        r = await api.patch("/api/admin/dealers/ua", headers=stale, json={"first_name": "Thandi", "email": email.upper()})
        assert r.status_code == 200, r.text
        assert r.json()["dealer"]["dealer_info"]["first_name"] == "Thandi" and r.json()["dealer"]["email"] == email
    run(monkeypatch, scenario)
