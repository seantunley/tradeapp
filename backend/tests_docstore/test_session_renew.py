"""#714 (owner, 9 Dec 2026): a busy person is never signed out, an idle one is. A session token lasts the idle window (1 hour
for a dealer, 30 minutes for an admin or manager) and POST /auth/renew gives a fresh one for the same session while the
person works. A renewal keeps the session's methods, step-up time, password and generation, so it never revives a session
that was ended and never makes an old session look freshly confirmed. GET /auth/session says when it ends, by the server's
clock, for the app's warning."""
import time

import jwt as pyjwt
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def claims(token):
    return pyjwt.decode(token, options={"verify_signature": False})


def test_the_idle_window_is_shorter_for_admin_and_manager_roles():
    from core import mfa
    from core.config import ADMIN_SESSION_SECONDS, SESSION_IDLE_SECONDS
    assert mfa.session_seconds({"role": "dealer"}) == SESSION_IDLE_SECONDS == 3600
    assert mfa.session_seconds({"role": "admin"}) == ADMIN_SESSION_SECONDS == 1800
    assert mfa.session_seconds({"role": "dealer", "is_manager": True}) == 1800
    assert mfa.session_seconds({"role": "dealer", "dealer_group_id": "G1"}) == 1800


def test_a_renewal_is_the_same_session_with_a_fresh_idle_window(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        old_time = time.time() - 3000  # a step-up long ago
        old = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), auth_time=old_time, ttl=600)
        r = await api.post("/api/auth/renew", headers=auth(old))
        body = r.json()
        info = await api.get("/api/auth/session", headers=auth(body["token"]))
        return old, r.status_code, body, info.json()

    old, status, body, info = run(monkeypatch, scenario)
    assert status == 200
    before, after = claims(old), claims(body["token"])
    assert after["exp"] - after["iat"] >= 3599 and after["exp"] > before["exp"]       # a whole new idle window
    assert after["amr"] == before["amr"] and after["sv"] == before["sv"]                # the same methods and generation
    assert after["auth_time"] == before["auth_time"]                                    # step-up time NOT refreshed
    assert after["sid"] != before["sid"]                                                # a new token
    assert body["expires_at"] == after["exp"] and body["idle_seconds"] == 3600 and body["warn_seconds"] == 300
    assert abs(body["server_time"] - time.time()) < 10
    assert info["expires_at"] == after["exp"] and info["idle_seconds"] == 3600


def test_an_admin_renews_for_the_admin_window(monkeypatch):
    async def scenario(api, tokens, db):
        r = await api.post("/api/auth/renew", headers=auth(tokens["admin"]))
        return r.status_code, r.json()

    status, body = run(monkeypatch, scenario)
    after = claims(body["token"])
    assert status == 200 and abs(after["exp"] - after["iat"] - 1800) <= 1 and body["idle_seconds"] == 1800


def test_a_session_that_ran_out_or_was_ended_cannot_be_renewed(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        expired = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=1)
        live = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"))
        time.sleep(1.2)
        r = {"expired": (await api.post("/api/auth/renew", headers=auth(expired))).status_code,
             "none": (await api.post("/api/auth/renew")).status_code,
             "bad": (await api.post("/api/auth/renew", headers=auth("not-a-token"))).status_code}
        await api.post("/api/auth/logout", headers=auth(live))   # signed out everywhere
        r["after_logout"] = (await api.post("/api/auth/renew", headers=auth(live))).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r == {"expired": 401, "none": 401, "bad": 401, "after_logout": 401}


def test_a_renewed_token_is_ended_by_a_sign_out_like_any_other(monkeypatch):
    async def scenario(api, tokens, db):
        first = tokens["a"]
        renewed = (await api.post("/api/auth/renew", headers=auth(first))).json()["token"]
        before = (await api.get("/api/auth/me", headers=auth(renewed))).status_code
        await api.post("/api/auth/logout", headers=auth(renewed))
        return before, (await api.get("/api/auth/me", headers=auth(renewed))).status_code

    assert run(monkeypatch, scenario) == (200, 401)


def test_a_download_link_token_cannot_renew_a_session(monkeypatch):
    async def scenario(api, tokens, db):
        from core import jwt_keys
        grant = jwt_keys.encode({"sub": "ua", "typ": "download", "path": "/api/x", "exp": time.time() + 300, "sv": 0})
        return (await api.post("/api/auth/renew", headers=auth(grant))).status_code

    assert run(monkeypatch, scenario) == 401  # a link grant is for one document, never a session
