"""PR #80 review: admin, manager and group-manager sessions need a second factor (older and promoted sessions are
refused); factor changes need a recent step-up; concurrent removals leave a factor; an admin's reset ends every
session, ticket and challenge; TOTP checks are compare-and-set and tickets bound to the session epoch; every
challenge and verify path is rate limited; secrets are never cached."""
import asyncio
import base64
import time
import uuid

import jwt as pyjwt
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_passkeys_mfa import GOOD, Authenticator, _setup, code, login


def _sign(user_id, email, role, amr=("pwd", "otp"), auth_time=None, sv=0):
    import server
    return server.sign_token(user_id, email, role, amr=amr, auth_time=auth_time, epoch=sv)  # sv: session generation


async def _enrol(db, user):
    """An authenticator app for `user`, set up directly; returns its secret."""
    from core import mfa
    user = await db.users.find_one({"id": user["id"]}, {"_id": 0})  # as it is now (its session epoch)
    await mfa.start_totp(user, "test")
    rec = await db.user_mfa.find_one({"user_id": user["id"]})
    secret = base64.b32encode(mfa._open(rec["pending_totp_secret"])).decode().rstrip("=")
    await mfa.confirm_totp(user, code(secret, -1), "test", {"sv": mfa.epoch(user)})
    await asyncio.sleep(0.05)  # past the tick in which confirming ended the user's sessions
    return secret


def test_unreadable_factor_preserves_the_ticket_and_does_not_count_a_wrong_code(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        secret = await _enrol(db, {"id": "adm"})
        ticket = (await login(api, "admin@example.com")).json()["ticket"]
        original = (await mfa.get("adm"))["totp_secret"]
        await db.user_mfa.update_one({"user_id": "adm"}, {"$set": {"totp_secret": "2:unavailable:example"}})
        count = await db.login_failures.count_documents({})
        error = await api.post("/api/auth/mfa/verify", json={"ticket": ticket, "code": "123456"})
        assert error.status_code == 503 and "unavailable:example" not in error.text
        assert await db.login_failures.count_documents({}) == count
        assert await mfa.peek_challenge(ticket, "mfa_code")
        await db.user_mfa.update_one({"user_id": "adm"}, {"$set": {"totp_secret": original}})
        verified = await api.post("/api/auth/mfa/verify", json={"ticket": ticket, "code": code(secret)})
        assert verified.status_code == 200

    run(monkeypatch, scenario)


def test_admin_and_manager_sessions_need_a_second_factor(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core.config import JWT_SECRET

        async def me(tok):
            return await api.get("/api/auth/me", headers=auth(tok))
        legacy = pyjwt.encode({"sub": "adm", "email": "admin@example.com", "role": "admin",  # issued before #80
                               "exp": int(time.time()) + 600}, JWT_SECRET, algorithm="HS256")
        r = {"password_only": await me(_sign("adm", "admin@example.com", "admin", amr=("pwd",))),
             "legacy": await me(legacy), "with_code": await me(tokens["admin"])}
        dealer = _sign("ua", "a@example.com", "dealer", amr=("pwd",))
        r["dealer"] = await me(dealer)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        r["promoted"] = await me(dealer)  # the same session, after the dealer was made a manager
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_group_id": "G1"}})  # a group manager (PR #89)
        r["group_manager"] = await me(_sign("ub", "b@example.com", "dealer", amr=("pwd",)))
        device, h = Authenticator(), auth(tokens["admin"])
        o = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
        await api.post("/api/auth/passkeys/register/verify", headers=h, json={
            "challenge_id": o["challenge_id"], "credential": device.register(o["options"])})
        s = (await api.post("/api/auth/passkey/options")).json()
        signed_in = await api.post("/api/auth/passkey/verify", json={
            "challenge_id": s["challenge_id"], "credential": device.sign_in(s["options"], "adm")})
        r["passkey"] = await me(signed_in.json()["token"])
        r["passkey_claims"] = pyjwt.decode(signed_in.json()["token"], options={"verify_signature": False})
        return r

    r = run(monkeypatch, scenario)
    for k in ("password_only", "promoted", "group_manager"):
        assert r[k].status_code == 401, k
        assert r[k].json()["detail"] == "Sign in again with your passkey or authenticator code."
    assert r["legacy"].status_code == 401  # no session generation either: "signed out"
    assert r["with_code"].status_code == 200 and r["dealer"].status_code == 200
    assert r["passkey"].status_code == 200 and r["passkey_claims"]["amr"] == ["hwk"] and r["passkey_claims"]["pwv"]


def test_factor_changes_need_a_recent_step_up(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        stale = time.time() - 3600  # signed in an hour ago
        h = auth(_sign("ua", "a@example.com", "dealer", auth_time=stale))
        admin = auth(_sign("adm", "admin@example.com", "admin", auth_time=stale))
        r = {"refused": [(await api.post("/api/auth/mfa/totp/setup", headers=h)).status_code,
                         (await api.post("/api/auth/passkeys/register/options", headers=h)).status_code,
                         (await api.delete("/api/auth/mfa/totp", headers=h)).status_code,
                         (await api.delete("/api/auth/passkeys/x", headers=h)).status_code,
                         (await api.delete("/api/admin/users/ua/mfa", headers=admin)).status_code]}
        # No factor yet: the password confirms it's you.
        r["wrong_password"] = await api.post("/api/auth/step-up", headers=h, json={"password": "not-it-at-all"})
        stepped = await api.post("/api/auth/step-up", headers=h, json={"password": GOOD})
        h2 = auth(stepped.json()["token"])
        setup = await api.post("/api/auth/mfa/totp/setup", headers=h2)
        r["setup"] = setup.status_code
        await api.post("/api/auth/mfa/totp/confirm", headers=h2, json={"code": code(setup.json()["secret"])})
        await asyncio.sleep(0.05)
        # With an authenticator app, only a code does.
        h3 = auth(_sign("ua", "a@example.com", "dealer", auth_time=stale, sv=1))  # after the set-up ended sessions
        r["password_instead"] = await api.post("/api/auth/step-up", headers=h3, json={"password": GOOD})
        by_code = await api.post("/api/auth/step-up", headers=h3, json={"code": code(setup.json()["secret"], 1)})
        r["removed"] = await api.delete("/api/auth/mfa/totp", headers=auth(by_code.json()["token"]))
        # Passkey only: signing in with the passkey again is the step-up.
        device, ha = Authenticator(), auth(tokens["admin"])
        o = (await api.post("/api/auth/passkeys/register/options", headers=ha)).json()
        await api.post("/api/auth/passkeys/register/verify", headers=ha, json={
            "challenge_id": o["challenge_id"], "credential": device.register(o["options"])})
        r["passkey_only"] = await api.post("/api/auth/step-up", headers=admin, json={"password": GOOD})
        r["audit"] = {e["event"] for e in await db.audit_events.find({"entity_id": "ua"}).to_list(100)}
        return r

    r = run(monkeypatch, scenario)
    assert r["refused"] == [428] * 5
    assert r["wrong_password"].status_code == 400  # not 401: a wrong answer doesn't sign the app out
    assert r["setup"] == 200
    assert r["password_instead"].status_code == 400
    assert r["removed"].status_code == 200 and r["removed"].json()["token"]
    assert r["passkey_only"].status_code == 400 and "passkey" in r["passkey_only"].json()["detail"]
    assert {"auth.step_up_failed", "auth.totp_enrolled", "auth.totp_removed"} <= r["audit"]


def test_concurrent_removals_leave_one_factor(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        admin = await db.users.find_one({"id": "adm"}, {"_id": 0})
        rounds = []
        for _ in range(3):
            await db.passkeys.insert_many([{"id": p, "user_id": "adm", "credential_id": uuid.uuid4().hex}
                                           for p in ("p1", "p2")])
            await db.user_mfa.update_one({"user_id": "adm"}, {"$set": {"totp_secret": mfa._seal(b"k" * 20)}},
                                         upsert=True)
            s = {"sv": mfa.epoch(await db.users.find_one({"id": "adm"}))}  # one session, three removals at once
            outcome = await asyncio.gather(mfa.remove_factor(admin, s), mfa.remove_factor(admin, s, "p1"),
                                           mfa.remove_factor(admin, s, "p2"), return_exceptions=True)
            then = []  # then each from the session renewed after the last change, down to the last factor
            for factor in (None, "p1", "p2"):
                s = {"sv": mfa.epoch(await db.users.find_one({"id": "adm"}))}
                done = await asyncio.gather(mfa.remove_factor(admin, s, factor), return_exceptions=True)
                then.append(getattr(done[0], "status_code", 200))
            has_totp, passkeys = await mfa.factors("adm")
            rounds.append((sorted(getattr(o, "status_code", 200) for o in outcome), sorted(then), has_totp + passkeys))
            await db.passkeys.delete_many({"user_id": "adm"})
        return rounds

    for at_once, then, left in run(monkeypatch, scenario):
        assert at_once == [200, 401, 401]  # the first removal ended the session the other two came from
        assert then == [200, 404, 409] and left == 1  # one by one: the last factor stays


def test_admin_reset_ends_sessions_tickets_and_challenges(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from fastapi import HTTPException

        from core.auth import _user_from_token
        for uid in ("adm2", "adm3"):  # an admin's reset takes two security operators (#1611)
            await db.users.insert_one({"id": uid, "email": f"{uid}@example.com", "role": "admin", "security_operator": True})
        secret = await _enrol(db, {"id": "adm", "email": "admin@example.com"})
        session = auth(_sign("adm", "admin@example.com", "admin", sv=1))  # after _enrol ended sessions
        grant = (await api.post("/api/auth/download-grant", headers=session, json={"path": "/api/x"})).json()["token"]
        ticket = (await login(api, "admin@example.com")).json()["ticket"]
        await api.post("/api/auth/passkeys/register/options", headers=session)
        before = await db.auth_challenges.count_documents({"user_id": "adm"})
        await api.post("/api/operations/security/approvals", headers=auth(_sign("adm3", "adm3@example.com", "admin")),
                       json={"target_id": "adm", "action": "reset-factors", "actor_id": "adm2", "reason": "Lost phone"})
        reset = await api.post("/api/operations/security/users/adm/reset-factors", headers=auth(
            _sign("adm2", "adm2@example.com", "admin")), json={"reason": "Lost phone", "second_approver_id": "adm3"})
        r = {"before": before, "reset": reset, "me": await api.get("/api/auth/me", headers=session),
             "ticket": await api.post("/api/auth/mfa/verify", json={"ticket": ticket, "code": code(secret)}),
             "left": await db.auth_challenges.count_documents({"user_id": "adm"})}
        try:
            await _user_from_token(grant, url_path="/api/x")
        except HTTPException as e:
            r["grant"] = e.status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["before"] == 2 and r["reset"].status_code == 200
    assert r["me"].status_code == 401 and r["me"].json()["detail"] == "You were signed out. Please sign in again."
    assert r["ticket"].status_code == 401 and r["left"] == 0 and r["grant"] == 401


def test_totp_compare_and_set_and_ticket_binding(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        from core.auth import end_sessions
        user = {"id": "adm", "email": "admin@example.com"}
        secret = await _enrol(db, user)
        real_get = mfa.get

        async def replaced_meanwhile(uid):  # the app is replaced between reading the secret and using the code
            rec = await real_get(uid)
            await db.user_mfa.update_one({"user_id": uid}, {"$set": {"totp_secret": mfa._seal(b"n" * 20)}})
            return rec
        monkeypatch.setattr(mfa, "get", replaced_meanwhile)
        r = {"raced": await mfa.check_code(user, code(secret))}
        monkeypatch.setattr(mfa, "get", real_get)
        secret = await _enrol(db, user)
        ticket = (await login(api, "admin@example.com")).json()["ticket"]
        await db.users.update_one({"id": "adm"}, end_sessions())  # signed out everywhere meanwhile
        r["ended"] = await api.post("/api/auth/mfa/verify", json={"ticket": ticket, "code": code(secret, 1)})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        m_secret = await _enrol(db, {"id": "ub", "email": "b@example.com"})
        m_ticket = (await login(api, "b@example.com")).json()["ticket"]
        await db.users.update_one({"id": "ub"}, {"$set": {"active": False}})  # suspended after the password step
        r["suspended"] = await api.post("/api/auth/mfa/verify", json={"ticket": m_ticket, "code": code(m_secret, 1)})
        r["stored"] = (await db.user_mfa.find_one({"user_id": "adm"}))["totp_secret"]
        return r

    r = run(monkeypatch, scenario)
    assert r["raced"] is None  # the code was for the old secret
    assert r["ended"].status_code == 401
    assert r["suspended"].status_code == 403
    assert r["stored"].startswith("2:")  # the key version is stored with the secret


def test_compatibility_mode_keeps_established_and_pending_version_two_factors(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        user = await db.users.find_one({"id": "adm"})
        monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
        await mfa.start_totp(user, "first")
        monkeypatch.delenv("RECORD_ENCRYPTION_V2")
        pending = await mfa.start_totp(user, "second")
        assert (await mfa.get("adm"))["pending_totp_secret"].startswith("2:")
        await mfa.confirm_totp(user, code(pending["secret"], -1), "second", {"sv": mfa.epoch(user)})
        assert (await mfa.get("adm"))["totp_secret"].startswith("2:")
        await mfa.start_totp(await db.users.find_one({"id": "adm"}), "third")
        assert (await mfa.get("adm"))["pending_totp_secret"].startswith("2:")

    run(monkeypatch, scenario)


def test_challenge_and_verify_paths_are_rate_limited(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        here, there = {"X-Forwarded-For": "198.51.100.7"}, {"X-Forwarded-For": "198.51.100.8"}
        r = {"passkey": [(await api.post("/api/auth/passkey/options", headers=here)).status_code for _ in range(6)],
             "elsewhere": (await api.post("/api/auth/passkey/options", headers=there)).status_code}
        t = (await login(api, "admin@example.com")).json()["ticket"]
        start = await api.post("/api/auth/mfa/enrol/start", json={"ticket": t})
        r["start_cache"] = start.headers.get("cache-control", "")
        r["enrol"] = [(await api.post("/api/auth/mfa/enrol/confirm", json={"ticket": t, "code": "000000"})).status_code
                      for _ in range(5)]
        h = auth(tokens["a"])
        r["step_up"] = [(await api.post("/api/auth/step-up", headers=h, json={"password": "nope-nope-nope"})).status_code
                        for _ in range(6)]
        for _ in range(3):
            await api.post("/api/auth/passkeys/register/options", headers=auth(tokens["b"]))
        r["open_challenges"] = await db.auth_challenges.count_documents({"user_id": "ub", "kind": "passkey_register"})
        return r

    r = run(monkeypatch, scenario)
    assert r["passkey"] == [200] * 5 + [429] and r["elsewhere"] == 200
    assert "no-store" in r["start_cache"]  # the secret, sent without an Authorization header, is never cached
    assert r["enrol"] == [400] * 4 + [429]  # the start counted too
    assert r["step_up"] == [400] * 5 + [429]
    assert r["open_challenges"] == 1  # a new challenge replaces the last one
