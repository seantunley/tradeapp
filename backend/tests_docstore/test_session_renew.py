"""#714 (owner, 9 Dec 2026; review of PR #717): a busy person is never signed out, an idle one is. A session token lasts the idle
window (an hour for a dealer, 30 minutes for an admin or manager) and POST /auth/renew continues the sign-in's FAMILY
(core.session_family): the presented token must be the family's current one (or its recent predecessor, for a second tab),
an older one is a replay and revokes the family, and a sign-out revokes it, so a copied token can't renew for ever. The
account-wide checks stay (generation, password, second factor, suspension), the token keeps its methods and its original
step-up time, and a pending passkey set-up is bound to the family, so a quiet renewal doesn't break it."""
import time

import jwt as pyjwt
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def claims(token):
    return pyjwt.decode(token, options={"verify_signature": False})


async def sign_in(api, db, email="a@example.com"):
    """A real sign-in (its family begins in the same transaction). Returns the token."""
    r = await api.post("/api/auth/login", json={"email": email, "password": "Correct-Horse-1"})
    return r.json().get("token")


def test_the_idle_window_is_shorter_for_admin_and_manager_roles():
    from core import mfa
    from core.config import ADMIN_SESSION_SECONDS, SESSION_IDLE_SECONDS, SESSION_WARN_SECONDS
    assert mfa.session_seconds({"role": "dealer"}) == SESSION_IDLE_SECONDS == 3600
    assert mfa.session_seconds({"role": "admin"}) == ADMIN_SESSION_SECONDS == 1800
    assert mfa.session_seconds({"role": "dealer", "is_manager": True}) == 1800
    assert mfa.session_seconds({"role": "dealer", "dealer_group_id": "G1"}) == 1800
    assert SESSION_WARN_SECONDS == 300 <= min(SESSION_IDLE_SECONDS, ADMIN_SESSION_SECONDS) // 2


def test_session_lengths_from_the_environment_are_positive_whole_seconds(monkeypatch):
    from core import config
    for bad in ("0", "-5", "abc", "30", ""):
        monkeypatch.setenv("SESSION_IDLE_SECONDS", bad)
        assert config._seconds("SESSION_IDLE_SECONDS", 3600) == 3600, bad
    monkeypatch.setenv("SESSION_IDLE_SECONDS", "7200")
    assert config._seconds("SESSION_IDLE_SECONDS", 3600) == 7200


def test_a_renewal_continues_the_family_with_a_fresh_idle_window(monkeypatch):
    async def scenario(api, tokens, db):
        first = await sign_in(api, db)
        r = await api.post("/api/auth/renew", headers=auth(first))
        body = r.json()
        info = await api.get("/api/auth/session", headers=auth(body["token"]))
        return first, r.status_code, body, info.json(), r.headers.get("cache-control"), info.headers.get("cache-control")

    first, status, body, info, cc_renew, cc_info = run(monkeypatch, scenario)
    assert status == 200
    before, after = claims(first), claims(body["token"])
    assert after["fid"] == before["fid"] and after["sid"] != before["sid"]       # the same family, a new token
    assert after["exp"] - after["iat"] >= 3599 and after["exp"] >= before["exp"]  # a whole new idle window
    assert after["amr"] == before["amr"] and after["sv"] == before["sv"] and after["auth_time"] == before["auth_time"]
    assert body["expires_at"] == after["exp"] and body["idle_seconds"] == 3600 and body["warn_seconds"] == 300
    assert info["expires_at"] == after["exp"] and abs(info["server_time"] - time.time()) < 10
    assert cc_renew == "no-store" and cc_info == "no-store"                        # never kept by a browser or proxy


def test_logout_revokes_the_family_so_a_copied_token_cannot_renew(monkeypatch):
    async def scenario(api, tokens, db):
        first = await sign_in(api, db)
        copy = first                                                    # a thief's copy of the same token
        await api.post("/api/auth/logout", headers=auth(first))
        return {"renew": (await api.post("/api/auth/renew", headers=auth(copy))).status_code,
                "revoked": (await db.session_families.find_one({"id": claims(first)["fid"]}, {"_id": 0}))["revoked_reason"]}

    assert run(monkeypatch, scenario) == {"renew": 401, "revoked": "logout"}


def test_a_replayed_old_token_revokes_the_whole_family(monkeypatch):
    async def scenario(api, tokens, db):
        t0 = await sign_in(api, db)
        time.sleep(2.1)                                                 # past the renewal rate limit
        t1 = (await api.post("/api/auth/renew", headers=auth(t0))).json()["token"]
        time.sleep(2.1)
        t2 = (await api.post("/api/auth/renew", headers=auth(t1))).json()["token"]
        # t0 is now two renewals back: whoever holds it is replaying a token that was already renewed past
        r = {"replay": (await api.post("/api/auth/renew", headers=auth(t0))).status_code}
        r["t2_after"] = (await api.post("/api/auth/renew", headers=auth(t2))).status_code   # the family is revoked
        row = await db.session_families.find_one({"id": claims(t0)["fid"]}, {"_id": 0})
        r["why"] = row["revoked_reason"]
        return r

    assert run(monkeypatch, scenario) == {"replay": 401, "t2_after": 401, "why": "replay"}


def test_a_second_tab_holding_the_previous_token_still_renews_within_the_grace(monkeypatch):
    async def scenario(api, tokens, db):
        t0 = await sign_in(api, db)
        time.sleep(2.1)
        t1 = (await api.post("/api/auth/renew", headers=auth(t0))).json()["token"]
        time.sleep(2.1)
        other_tab = await api.post("/api/auth/renew", headers=auth(t0))  # the tab that hadn't seen t1 yet
        t_other = other_tab.json()["token"]
        mine = await api.post("/api/auth/renew", headers=auth(t1))       # and the first tab, a moment later
        return other_tab.status_code, mine.status_code, claims(t_other)["fid"] == claims(t1)["fid"]

    assert run(monkeypatch, scenario) == (200, 200, True)


def test_renewing_too_often_is_refused_not_looped(monkeypatch):
    async def scenario(api, tokens, db):
        t0 = await sign_in(api, db)
        time.sleep(2.1)
        first = await api.post("/api/auth/renew", headers=auth(t0))
        again = await api.post("/api/auth/renew", headers=auth(first.json()["token"]))  # straight away
        return first.status_code, again.status_code

    assert run(monkeypatch, scenario) == (200, 429)


def test_a_session_that_ran_out_or_was_ended_everywhere_cannot_be_renewed(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        expired = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=1)
        time.sleep(1.2)
        live = await sign_in(api, db)
        r = {"expired": (await api.post("/api/auth/renew", headers=auth(expired))).status_code,
             "none": (await api.post("/api/auth/renew")).status_code,
             "bad": (await api.post("/api/auth/renew", headers=auth("not-a-token"))).status_code}
        from core.auth import end_sessions
        await db.users.update_one({"id": "ua"}, end_sessions())          # signed out everywhere (a password change does the same)
        r["after_end_everywhere"] = (await api.post("/api/auth/renew", headers=auth(live))).status_code
        return r

    assert run(monkeypatch, scenario) == {"expired": 401, "none": 401, "bad": 401, "after_end_everywhere": 401}


def test_a_token_from_before_renewals_starts_a_family_on_its_first_renewal(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        legacy = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=7 * 86400)  # no fid
        info = (await api.get("/api/auth/session", headers=auth(legacy))).json()
        renewed = (await api.post("/api/auth/renew", headers=auth(legacy))).json()
        return claims(legacy), info, claims(renewed["token"]), await db.session_families.count_documents({"user_id": "ua"})

    legacy, info, renewed, families = run(monkeypatch, scenario)
    assert "fid" not in legacy and renewed["fid"] and families == 1
    assert info["expires_at"] - info["server_time"] <= 3600 + 1       # its real deadline is the idle window, not its 7 days
    assert renewed["exp"] - renewed["iat"] >= 3599


def test_a_download_link_token_cannot_renew_a_session(monkeypatch):
    async def scenario(api, tokens, db):
        from core import jwt_keys
        grant = jwt_keys.encode({"sub": "ua", "typ": "download", "path": "/api/x", "exp": time.time() + 300, "sv": 0})
        return (await api.post("/api/auth/renew", headers=auth(grant))).status_code

    assert run(monkeypatch, scenario) == 401  # a link grant is for one document, never a session


def test_a_pending_set_up_is_bound_to_the_family_so_a_renewal_keeps_it(monkeypatch):
    from core.auth import session_key
    assert session_key({"fid": "F1", "sid": "S1"}) == session_key({"fid": "F1", "sid": "S2"}) == "F1"   # renewed: same key
    assert session_key({"fid": "F1", "sid": "S1"}) != session_key({"fid": "F2", "sid": "S1"})           # another sign-in
    assert session_key({"sid": "S1"}) == "S1"                                                         # a token from before renewals
    assert session_key({}) == ""

