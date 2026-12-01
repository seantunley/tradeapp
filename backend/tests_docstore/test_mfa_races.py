"""PR #80 re-review: an authenticator-app set-up is confirmed only by the session that started it, in time and with
the session epoch unchanged; a sign-out or password reset racing the code step, a passkey sign-in, a step-up or a
renewal leaves no session alive; lock notices for the "mfa:<user id>" key go to the account's e-mail."""
import asyncio
import time

from fastapi import HTTPException
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_mfa_review import _enrol, _sign
from test_passkeys_mfa import GOOD, Authenticator, _setup, code, login


def _end(db, user_id):
    from core.auth import end_sessions
    return db.users.update_one({"id": user_id}, end_sessions())


def _after(monkeypatch, module, name, then):
    """Run `then()` straight after module.name (an async function) returns, as a racing request would."""
    real = getattr(module, name)

    async def wrapped(*a, **k):
        out = await real(*a, **k)
        await then()
        return out
    monkeypatch.setattr(module, name, wrapped)
    return real


async def _me(api, token):
    return (await api.get("/api/auth/me", headers=auth(token))).status_code


def test_totp_set_up_is_bound_to_its_session_time_and_epoch(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        confirm = "/api/auth/mfa/totp/confirm"
        a = auth(_sign("ua", "a@example.com", "dealer"))
        await asyncio.sleep(0.01)
        b = auth(_sign("ua", "a@example.com", "dealer"))  # another session of the same user
        secret = (await api.post("/api/auth/mfa/totp/setup", headers=a)).json()["secret"]
        r = {"other_session": await api.post(confirm, headers=b, json={"code": code(secret)})}
        await db.user_mfa.update_one({"user_id": "ua"}, {"$set": {"pending_totp.at": time.time() - 601}})
        r["expired"] = await api.post(confirm, headers=a, json={"code": code(secret)})
        stale = auth(_sign("ua", "a@example.com", "dealer", auth_time=time.time() - 3600))
        r["not_recent"] = await api.post(confirm, headers=stale, json={"code": code(secret)})
        # Sessions ended after the set-up started: refused under the lock even when the caller's view is stale.
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        started = await mfa.start_totp(user, "session:x")
        await _end(db, "ua")
        try:
            await mfa.confirm_totp(user, code(started["secret"]), "session:x", {"sv": mfa.epoch(user)})
        except HTTPException as e:
            r["epoch_changed"] = e.status_code
        await asyncio.sleep(0.05)
        fresh = auth(_sign("ua", "a@example.com", "dealer", sv=1))  # after the sign-out
        secret = (await api.post("/api/auth/mfa/totp/setup", headers=fresh)).json()["secret"]
        r["own"] = await api.post(confirm, headers=fresh, json={"code": code(secret)})
        return r

    r = run(monkeypatch, scenario)
    assert r["other_session"].status_code == 409 and r["expired"].status_code == 409
    assert r["not_recent"].status_code == 428 and r["epoch_changed"] == 401  # that session was signed out
    assert r["own"].status_code == 200 and r["own"].json()["token"]


def test_sign_out_or_reset_racing_the_code_step_leaves_no_session(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        secret = await _enrol(db, {"id": "adm"})

        async def code_step(step):
            await db.user_mfa.update_one({"user_id": "adm"}, {"$set": {"totp_last_step": 0}})
            ticket = (await login(api, "admin@example.com")).json()["ticket"]
            return await api.post("/api/auth/mfa/verify", json={"ticket": ticket, "code": code(secret, step)})

        r = {}
        real = _after(monkeypatch, mfa, "take_challenge", lambda: _end(db, "adm"))  # after the ticket is used
        r["signed_out_before_issue"] = (await code_step(0)).status_code
        monkeypatch.setattr(mfa, "take_challenge", real)
        await asyncio.sleep(0.05)
        real = _after(monkeypatch, mfa, "issue_token", lambda: _end(db, "adm"))  # after the token is signed
        signed = await code_step(0)
        r["signed_out_after_issue"] = (signed.status_code, await _me(api, signed.json()["token"]))
        monkeypatch.setattr(mfa, "issue_token", real)
        await asyncio.sleep(0.05)
        _after(monkeypatch, mfa, "take_challenge",
               lambda: db.users.update_one({"id": "adm"}, {"$set": {"password_hash": "RESET"}}))
        r["reset_before_issue"] = (await code_step(0)).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["signed_out_before_issue"] == 401 and r["reset_before_issue"] == 401
    assert r["signed_out_after_issue"] == (200, 401)  # signed, but bound to the epoch that ended


def test_sign_out_racing_a_passkey_sign_in_leaves_no_session(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa, passkeys
        device, h = Authenticator(), auth(tokens["admin"])
        o = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
        await api.post("/api/auth/passkeys/register/verify", headers=h, json={
            "challenge_id": o["challenge_id"], "credential": device.register(o["options"])})

        async def sign_in():
            s = (await api.post("/api/auth/passkey/options")).json()
            return await api.post("/api/auth/passkey/verify", json={
                "challenge_id": s["challenge_id"], "credential": device.sign_in(s["options"], "adm")})

        real = _after(monkeypatch, passkeys, "authenticate", lambda: _end(db, "adm"))  # after the passkey checks out
        r = {"before_issue": (await sign_in()).status_code}
        monkeypatch.setattr(passkeys, "authenticate", real)
        await asyncio.sleep(0.05)
        _after(monkeypatch, mfa, "issue_token", lambda: _end(db, "adm"))
        signed = await sign_in()
        r["after_issue"] = (signed.status_code, await _me(api, signed.json()["token"]))
        return r

    r = run(monkeypatch, scenario)
    assert r["before_issue"] == 401 and r["after_issue"] == (200, 401)


def test_sign_out_or_reset_racing_a_step_up_or_renewal_leaves_no_session(monkeypatch):
    import routes.mfa as mfa_routes

    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        import server
        loop, real_verify = asyncio.get_running_loop(), mfa_routes.verify_password

        def racing_verify(pw, h):  # a sign-out lands while the password is being checked
            asyncio.run_coroutine_threadsafe(_end(db, "ua"), loop).result()
            return real_verify(pw, h)
        monkeypatch.setattr(mfa_routes, "verify_password", racing_verify)
        h = auth(_sign("ua", "a@example.com", "dealer", amr=("pwd",)))
        r = {"step_up": (await api.post("/api/auth/step-up", headers=h, json={"password": GOOD})).status_code}
        monkeypatch.setattr(mfa_routes, "verify_password", real_verify)
        await asyncio.sleep(0.05)
        # Renewal after removing the app: the password changes between the removal and the new token.
        await _enrol(db, {"id": "ua"})
        pw = (await db.users.find_one({"id": "ua"}))["password_hash"]
        session = server.sign_token("ua", "a@example.com", "dealer", password_hash=pw, amr=("pwd", "otp"), epoch=2)
        _after(monkeypatch, mfa, "after", lambda: db.users.update_one({"id": "ua"}, {"$set": {"password_hash": "RESET"}}))
        r["renewal"] = (await api.delete("/api/auth/mfa/totp", headers=auth(session))).status_code
        r["app_removed"] = not (await db.user_mfa.find_one({"user_id": "ua"})).get("totp_secret")
        return r

    r = run(monkeypatch, scenario)
    assert r["step_up"] == 401
    assert r["renewal"] == 401 and r["app_removed"]  # the change stands; no token under the new password


def test_lock_notice_for_the_code_step_goes_to_the_account_email(monkeypatch):
    from core import login_guard
    sent = []

    async def tell(email):
        sent.append(email)
    monkeypatch.setattr(login_guard, "_tell_owner", tell)

    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        await _enrol(db, {"id": "adm"})
        ticket = (await login(api, "admin@example.com")).json()["ticket"]
        for _ in range(5):
            await api.post("/api/auth/mfa/verify", json={"ticket": ticket, "code": "000000"})
        await asyncio.sleep(0.05)
        return await db.audit_events.find_one({"event": "auth.locked"})

    locked = run(monkeypatch, scenario)
    assert sent == ["admin@example.com"] and locked["details"]["email"] == "admin@example.com"
