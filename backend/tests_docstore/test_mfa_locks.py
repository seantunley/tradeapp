"""PR #80 HOLD: a sign-out, password reset or promotion landing after a factor change was authorised (step-up and
checks passed) but before it commits wins: the change is refused under the user's row lock and no renewed token is
issued. Covers removal, app confirmation, passkey registration and an admin's reset (the admin's own row too)."""
import uuid

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_mfa_races import _after
from test_passkeys_mfa import Authenticator, _setup, code


def _racing(monkeypatch, change):
    """`change()` commits once, on its own connection, just before the next factor change opens its transaction."""
    import docstore
    real, fired = docstore.prepare, []

    async def prepare(*a, **k):
        if not fired:
            fired.append(1)
            await change()
        return await real(*a, **k)
    monkeypatch.setattr(docstore, "prepare", prepare)


def _session(user_id, email, role, pw=None, amr=("pwd", "otp")):
    import server
    return auth(server.sign_token(user_id, email, role, password_hash=pw, amr=amr))


def _changes(db, user_id):
    from core.auth import end_sessions
    return {"signed_out": lambda: db.users.update_one({"id": user_id}, end_sessions()),
            "password_reset": lambda: db.users.update_one({"id": user_id}, {"$set": {"password_hash": "RESET"}}),
            "promoted": lambda: db.users.update_one({"id": user_id}, {"$set": {"is_manager": True}})}


def test_revocation_racing_a_removal_wins(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        r = {}
        for name, change in _changes(db, "ua").items():
            await db.users.update_one({"id": "ua"}, {"$set": {"session_gen": 0, "is_manager": False}})
            pw = (await db.users.find_one({"id": "ua"}))["password_hash"]
            await db.user_mfa.update_one({"user_id": "ua"}, {"$set": {"totp_secret": mfa._seal(b"k" * 20)}},
                                         upsert=True)
            _racing(monkeypatch, change)
            got = await api.delete("/api/auth/mfa/totp", headers=_session("ua", "a@example.com", "dealer", pw))
            r[name] = (got.status_code, "token" in got.json(), bool((await mfa.get("ua")).get("totp_secret")))
        return r

    r = run(monkeypatch, scenario)
    assert r["signed_out"] == (401, False, True) and r["password_reset"] == (401, False, True)
    assert r["promoted"] == (409, False, True)  # a manager now: the app is their last factor and stays


def test_sign_out_after_a_removal_commits_gets_no_renewed_token(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        await db.passkeys.insert_many([{"id": p, "user_id": "adm", "credential_id": uuid.uuid4().hex}
                                       for p in ("p1", "p2")])
        _after(monkeypatch, mfa, "remove_factor", _changes(db, "adm")["signed_out"])
        got = await api.delete("/api/auth/passkeys/p1", headers=_session("adm", "admin@example.com", "admin"))
        return got.status_code, "token" in got.json(), await db.passkeys.count_documents({"user_id": "adm"})

    assert run(monkeypatch, scenario) == (401, False, 1)  # the removal stands; the session it renewed does not


def test_revocation_racing_an_app_confirmation_wins(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        r = {}
        for name, change in _changes(db, "ua").items():
            await db.users.update_one({"id": "ua"}, {"$set": {"session_gen": 0, "is_manager": False}})
            pw = (await db.users.find_one({"id": "ua"}))["password_hash"]
            h = _session("ua", "a@example.com", "dealer", pw, amr=("pwd",))
            secret = (await api.post("/api/auth/mfa/totp/setup", headers=h)).json()["secret"]
            _racing(monkeypatch, change)
            got = await api.post("/api/auth/mfa/totp/confirm", headers=h, json={"code": code(secret)})
            r[name] = (got.status_code, "token" in got.json(), bool((await mfa.get("ua")).get("totp_secret")))
        return r

    r = run(monkeypatch, scenario)
    assert r == {k: (401, False, False) for k in ("signed_out", "password_reset", "promoted")}


def test_revocation_racing_a_passkey_registration_wins(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        r = {}
        for name, change in _changes(db, "ua").items():
            await db.users.update_one({"id": "ua"}, {"$set": {"session_gen": 0, "is_manager": False}})
            pw = (await db.users.find_one({"id": "ua"}))["password_hash"]
            h, device = _session("ua", "a@example.com", "dealer", pw, amr=("pwd",)), Authenticator()
            o = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
            _racing(monkeypatch, change)
            got = await api.post("/api/auth/passkeys/register/verify", headers=h, json={
                "challenge_id": o["challenge_id"], "credential": device.register(o["options"])})
            r[name] = (got.status_code, await db.passkeys.count_documents({"user_id": "ua"}),
                       await db.audit_events.count_documents({"event": "auth.passkey_added"}))
        await db.users.update_one({"id": "ua"}, {"$set": {"session_gen": 0, "is_manager": False}})
        pw = (await db.users.find_one({"id": "ua"}))["password_hash"]
        h = _session("ua", "a@example.com", "dealer", pw, amr=("pwd",))
        other = _session("ua", "a@example.com", "dealer", pw, amr=("pwd",))  # another session of the same user
        o = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
        r["other_session"] = (await api.post("/api/auth/passkeys/register/verify", headers=other, json={
            "challenge_id": o["challenge_id"], "credential": Authenticator().register(o["options"])})).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r.pop("other_session") == 400  # a registration is finished only by the session (sid) that began it
    assert r == {k: (401, 0, 0) for k in ("signed_out", "password_reset", "promoted")}


def test_admin_reset_rechecks_the_admin_under_the_lock(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        await db.users.insert_one({"id": "adm2", "email": "admin2@example.com", "role": "admin", "active": True})
        await db.user_mfa.update_one({"user_id": "ua"}, {"$set": {"totp_secret": mfa._seal(b"k" * 20)}}, upsert=True)
        from core.auth import end_sessions
        r = {}
        for name, change in {"admin_signed_out": lambda: db.users.update_one({"id": "adm2"}, end_sessions()),
                             "admin_demoted": lambda: db.users.update_one({"id": "adm2"}, {"$set": {"role": "dealer"}})
                             }.items():
            await db.users.update_one({"id": "adm2"}, {"$set": {"session_gen": 0}})
            h = _session("adm2", "admin2@example.com", "admin")
            _racing(monkeypatch, change)
            got = await api.delete("/api/admin/users/ua/mfa", headers=h)
            r[name] = (got.status_code, bool((await mfa.get("ua")).get("totp_secret")))
        r["audited"] = await db.audit_events.count_documents({"event": "auth.mfa_reset"})
        return r

    r = run(monkeypatch, scenario)
    assert r == {"admin_signed_out": (401, True), "admin_demoted": (403, True), "audited": 0}
