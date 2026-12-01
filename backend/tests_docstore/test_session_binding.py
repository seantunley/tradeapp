"""PR #83 re-review: a session is bound to the password that was verified and to the account's session epoch as read
before the check; a reset, sign-out or suspension landing between the check and the signature refuses the sign-in,
and one committing even later still ends it. Download grants inherit the issuing session's binding."""
import asyncio
import os

from fastapi import HTTPException
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

GOOD, NEW = "Correct-Horse-1", "A-new-strong-pass-7"
for _k in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):  # as run() sets them, so core modules import here
    os.environ.setdefault(_k, "unused" if _k == "DB_NAME" else "test-only")


def _login(api, password=GOOD):
    return api.post("/api/auth/login", json={"email": "a@example.com", "password": password})


def _during_check(monkeypatch, loop, change):
    """`change()` (a coroutine) lands while the password is being checked, after the account was read."""
    import routes.auth as auth_routes
    real = auth_routes.verify_password

    def racing(pw, h):
        asyncio.run_coroutine_threadsafe(change(), loop).result()
        return real(pw, h)
    monkeypatch.setattr(auth_routes, "verify_password", racing)
    return real


def test_a_reset_or_suspension_during_sign_in_refuses_it(monkeypatch):
    import routes.auth as auth_routes
    from core.auth import end_sessions, hash_password

    async def scenario(api, tokens, db):
        loop, new_hash = asyncio.get_running_loop(), await asyncio.to_thread(hash_password, NEW)
        real = _during_check(monkeypatch, loop, lambda: db.users.update_one(
            {"id": "ua"}, {"$set": {"password_hash": new_hash, **end_sessions()}}))
        reset = await _login(api)
        monkeypatch.setattr(auth_routes, "verify_password", real)
        await asyncio.sleep(0.05)
        _during_check(monkeypatch, loop, lambda: db.users.update_one(
            {"id": "ua"}, {"$set": {"active": False, **end_sessions()}}))
        suspended = await _login(api, NEW)
        return reset.status_code, suspended.status_code

    assert run(monkeypatch, scenario) == (401, 401)


def test_a_sign_out_committing_after_the_signature_still_ends_the_session(monkeypatch):
    import governance
    from core.auth import end_sessions

    async def scenario(api, tokens, db):
        monkeypatch.setattr(governance, "_db", db)
        marks, real_record = [], governance.record
        # The sign-out's time is taken while the password is checked; it is written only after the token is signed,
        # so the token's issue time is later than the sign-out's: only the epoch binding (sv) can end it.
        async def sign_out_starts():
            marks.append(end_sessions())
        _during_check(monkeypatch, asyncio.get_running_loop(), sign_out_starts)

        async def record(event, *a, **k):
            if event == "auth.login" and marks:
                await db.users.update_one({"id": "ua"}, {"$set": marks.pop()})
            return await real_record(event, *a, **k)
        monkeypatch.setattr(governance, "record", record)
        signed = await _login(api)
        me = await api.get("/api/auth/me", headers=auth(signed.json()["token"]))
        return signed.status_code, me.status_code

    assert run(monkeypatch, scenario) == (200, 401)


def test_grants_end_with_the_session_that_issued_them(monkeypatch):
    from core.auth import _user_from_token, end_sessions, hash_password
    path = "/api/submissions/sub-a/pdf"

    async def opens(grant):
        try:
            return (await _user_from_token(grant, url_path=path))["id"]
        except HTTPException as e:
            return e.status_code

    async def grant(api, session):
        r = await api.post("/api/auth/download-grant", json={"path": path}, headers=auth(session))
        return r.json()["token"]

    async def scenario(api, tokens, db):
        r = {}
        g = await grant(api, (await _login(api)).json()["token"])
        r["fresh"] = await opens(g)
        new_hash = await asyncio.to_thread(hash_password, NEW)
        await db.users.update_one({"id": "ua"}, {"$set": {"password_hash": new_hash}})  # changed, nothing else
        r["password_changed"] = await opens(g)
        session = (await _login(api, NEW)).json()["token"]
        mark = end_sessions()  # a sign-out that started before the grant was issued and commits after it
        g = await grant(api, session)
        await db.users.update_one({"id": "ua"}, {"$set": mark})
        r["signed_out"] = await opens(g)
        return r

    r = run(monkeypatch, scenario)
    assert r == {"fresh": "ua", "password_changed": 401, "signed_out": 401}
