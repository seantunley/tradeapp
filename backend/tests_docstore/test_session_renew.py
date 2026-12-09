"""#714 (owner, 9 Dec 2026; reviews of PR #717): a busy person is never signed out, an idle one is. A session token lasts the idle
window (an hour for a dealer, 30 minutes for an admin or manager) and POST /auth/renew continues the sign-in's FAMILY
(core.session_family): the presented token must be the family's current one (or its recent predecessor, for a second tab,
which gets the same current token again), an older one is a replay and revokes the family, a sign-out revokes it, and a
revoked family authorizes NOTHING (every request is checked, not only renewals). The account-wide checks stay (generation,
password, second factor, suspension), the token keeps its methods and its original step-up time, and a pending passkey set-up
is bound to the family, so a quiet renewal doesn't break it. Time is a controlled clock (session_family._now), never sleeps."""
import asyncio
import time
from types import SimpleNamespace

import jwt as pyjwt
import pytest
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def claims(token):
    return pyjwt.decode(token, options={"verify_signature": False})


class Clock:
    """The families' clock, moved by hand: the throttle, the grace and the deadline are all read from it."""
    def __init__(self, monkeypatch):
        from core import session_family
        self.t = time.time()
        monkeypatch.setattr(session_family, "_now", lambda: self.t)

    def advance(self, seconds):
        self.t += seconds


async def sign_in(api, db, email="a@example.com"):
    """A real sign-in (its family begins in the same transaction). Returns the token."""
    r = await api.post("/api/auth/login", json={"email": email, "password": "Correct-Horse-1"})
    return r.json().get("token")


async def renew(api, token):
    return await api.post("/api/auth/renew", headers=auth(token))


def test_the_idle_window_is_shorter_for_admin_and_manager_roles():
    from core import mfa
    from core.config import ADMIN_SESSION_SECONDS, SESSION_IDLE_SECONDS, SESSION_WARN_SECONDS
    assert mfa.session_seconds({"role": "dealer"}) == SESSION_IDLE_SECONDS == 3600
    assert mfa.session_seconds({"role": "admin"}) == ADMIN_SESSION_SECONDS == 1800
    assert mfa.session_seconds({"role": "dealer", "is_manager": True}) == 1800
    assert mfa.session_seconds({"role": "dealer", "dealer_group_id": "G1"}) == 1800
    assert SESSION_WARN_SECONDS == 300 <= min(SESSION_IDLE_SECONDS, ADMIN_SESSION_SECONDS) // 2


def test_session_lengths_from_the_environment_are_positive_whole_seconds():
    from core import config
    for bad in ("0", "-5", "abc", "30", ""):
        assert config._seconds("SESSION_IDLE_SECONDS", bad, 3600) == 3600, bad
    assert config._seconds("SESSION_IDLE_SECONDS", "7200", 3600) == 7200
    assert config._seconds("SESSION_WARN_SECONDS", "45", 300, low=30) == 45
    assert config._seconds("SESSION_WARN_SECONDS", "10", 300, low=30) == 300   # under its own floor


def test_a_pending_set_up_is_bound_to_the_family_so_a_renewal_keeps_it():
    from core.auth import session_key
    assert session_key({"fid": "F1", "sid": "S1"}) == session_key({"fid": "F1", "sid": "S2"}) == "F1"   # renewed: same key
    assert session_key({"fid": "F1", "sid": "S1"}) != session_key({"fid": "F2", "sid": "S1"})           # another sign-in
    assert session_key({"sid": "S1"}) == "S1"                                                         # a token from before renewals
    assert session_key({}) == ""


def test_a_sign_out_that_cannot_be_written_is_an_error_not_a_quiet_success():
    from core import session_family

    async def boom(*_a, **_k):
        raise RuntimeError("database down")

    fake = SimpleNamespace(session_families=SimpleNamespace(update_one=boom))
    real = session_family.db
    session_family.db = fake
    try:
        with pytest.raises(RuntimeError):
            asyncio.run(session_family.revoke("F1", "logout", strict=True))        # a sign-out: said, so the app sends it again
        asyncio.run(session_family.revoke("F1", "replay"))                         # a clean-up: logged, never raised
    finally:
        session_family.db = real


def test_a_renewal_continues_the_family_with_a_fresh_idle_window(monkeypatch):
    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        first = await sign_in(api, db)
        r = await renew(api, first)                                  # straight after signing in: allowed (nothing renewed yet)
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
    assert body["family"] == after["fid"] and body["user_id"] == "ua"
    assert info["expires_at"] == after["exp"] and info["family"] == after["fid"] and abs(info["server_time"] - time.time()) < 10
    assert "no-store" in cc_renew and "no-store" in cc_info                        # never kept by a browser or proxy


def test_a_sign_out_revokes_the_family_for_renewing_AND_for_every_other_call(monkeypatch):
    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        first = await sign_in(api, db)
        copy = first                                                    # a thief's copy of the same token
        before = (await api.get("/api/auth/me", headers=auth(copy))).status_code
        out = await api.post("/api/auth/logout", headers=auth(first))
        return {"before": before, "logout": out.status_code,
                "renew": (await renew(api, copy)).status_code,
                "me": (await api.get("/api/auth/me", headers=auth(copy))).status_code,    # the token has not expired, the family has ended
                "session": (await api.get("/api/auth/session", headers=auth(copy))).status_code,
                "revoked": (await db.session_families.find_one({"id": claims(first)["fid"]}, {"_id": 0}))["revoked_reason"]}

    assert run(monkeypatch, scenario) == {"before": 200, "logout": 200, "renew": 401, "me": 401, "session": 401, "revoked": "logout"}


def test_a_replayed_old_token_revokes_the_whole_family(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        clock.advance(3)                                                # past the renewal rate limit
        t1 = (await renew(api, t0)).json()["token"]
        clock.advance(3)
        t2 = (await renew(api, t1)).json()["token"]
        clock.advance(200)                                              # t0 is two renewals back and past the grace: a replay
        r = {"replay": (await renew(api, t0)).status_code}
        r["t2_after"] = (await renew(api, t2)).status_code              # the family is revoked
        r["t2_me"] = (await api.get("/api/auth/me", headers=auth(t2))).status_code
        r["why"] = (await db.session_families.find_one({"id": claims(t0)["fid"]}, {"_id": 0}))["revoked_reason"]
        return r

    assert run(monkeypatch, scenario) == {"replay": 401, "t2_after": 401, "t2_me": 401, "why": "replay"}


def test_a_second_tab_with_the_previous_token_gets_the_same_current_token_not_a_new_one(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        clock.advance(3)
        t1 = (await renew(api, t0)).json()["token"]
        other = await renew(api, t0)                                    # the tab that hadn't seen t1 yet, straight away
        clock.advance(3)
        row = await db.session_families.find_one({"id": claims(t0)["fid"]}, {"_id": 0})
        mine = await renew(api, t1)                                     # and the first tab, a moment later: still current
        return other.status_code, claims(other.json()["token"])["sid"] == claims(t1)["sid"], row["current_sid"] == claims(t1)["sid"], mine.status_code

    assert run(monkeypatch, scenario) == (200, True, True, 200)       # idempotent: nothing rotated, nothing throttled


def test_renewing_too_often_is_refused_not_looped(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        clock.advance(3)
        first = await renew(api, t0)
        again = await renew(api, first.json()["token"])                 # straight away
        clock.advance(3)
        later = await renew(api, first.json()["token"])
        return first.status_code, again.status_code, later.status_code

    assert run(monkeypatch, scenario) == (200, 429, 200)


def test_a_family_past_its_own_idle_deadline_cannot_renew(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        clock.advance(3601)                                             # an hour of nothing: the family's deadline passed
        return (await renew(api, t0)).status_code

    assert run(monkeypatch, scenario) == 401


def test_a_session_that_ran_out_or_was_ended_everywhere_cannot_be_renewed(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        Clock(monkeypatch)
        expired = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=1)
        time.sleep(1.2)
        live = await sign_in(api, db)
        r = {"expired": (await renew(api, expired)).status_code,
             "none": (await api.post("/api/auth/renew")).status_code,
             "bad": (await renew(api, "not-a-token")).status_code}
        from core.auth import end_sessions
        await db.users.update_one({"id": "ua"}, end_sessions())          # signed out everywhere (a password change does the same)
        r["after_end_everywhere"] = (await renew(api, live)).status_code
        return r

    assert run(monkeypatch, scenario) == {"expired": 401, "none": 401, "bad": 401, "after_end_everywhere": 401}


def test_a_token_from_before_families_is_exchanged_once_and_never_again(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        clock = Clock(monkeypatch)
        legacy = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=7 * 86400)  # no fid
        info = (await api.get("/api/auth/session", headers=auth(legacy))).json()
        first = await renew(api, legacy)
        clock.advance(3)
        again = await renew(api, legacy)                                   # the same old token, a second time
        fid = claims(first.json()["token"])["fid"]
        await api.post("/api/auth/logout", headers=auth(first.json()["token"]))   # the first family signed out...
        clock.advance(3)
        after_logout = await renew(api, legacy)                            # ...does not free the old token to start another
        return claims(legacy), info, first.status_code, again.status_code, after_logout.status_code, fid, \
            [f["id"] for f in await db.session_families.find({"user_id": "ua"}, {"_id": 0, "id": 1}).to_list(None)]

    legacy, info, first, again, after_logout, fid, family_ids = run(monkeypatch, scenario)
    assert "fid" not in legacy and first == 200 and [i for i in family_ids if i.startswith("lg-")] == [fid]
    assert again == 401 and after_logout == 401                          # one exchange, ever
    assert info["family"] is None and info["expires_at"] - info["server_time"] <= 3600 + 1   # its real deadline is the idle window


def test_a_token_with_no_sid_cannot_be_exchanged(monkeypatch):
    async def scenario(api, tokens, db):
        from core import jwt_keys
        bare = jwt_keys.encode({"sub": "ua", "email": "a@example.com", "role": "dealer", "iat": time.time(),
                                "exp": time.time() + 600, "sv": 0, "amr": ["pwd", "otp"]})
        return (await renew(api, bare)).status_code

    assert run(monkeypatch, scenario) == 401


def test_a_download_link_token_cannot_renew_a_session(monkeypatch):
    async def scenario(api, tokens, db):
        from core import jwt_keys
        grant = jwt_keys.encode({"sub": "ua", "typ": "download", "path": "/api/x", "exp": time.time() + 300, "sv": 0})
        return (await renew(api, grant)).status_code

    assert run(monkeypatch, scenario) == 401  # a link grant is for one document, never a session


def test_a_download_grant_ends_with_its_family_and_its_idle_deadline(monkeypatch):
    async def scenario(api, tokens, db):
        from core import session_family
        clock = Clock(monkeypatch)
        token = await sign_in(api, db)
        fid = claims(token)["fid"]
        await session_family.check_live(fid, "ua", "x", grant=True)       # live now
        clock.advance(3601)                                               # past the idle deadline: the link (valid for hours) is not
        r = {}
        for name, grant in (("grant", True), ("session", False)):
            try:
                await session_family.check_live(fid, "ua", "x", grant=grant)
                r[name] = "ok"
            except Exception as e:  # noqa: BLE001
                r[name] = getattr(e, "status_code", type(e).__name__)
        await session_family.revoke(fid, "logout", strict=True)
        try:
            await session_family.check_live(fid, "ua", "x")
            r["after_revoke"] = "ok"
        except Exception as e:  # noqa: BLE001
            r["after_revoke"] = getattr(e, "status_code", type(e).__name__)
        return r

    # past the deadline a grant is refused, a session token still has its own (real) expiry to go by; a revoked family: nothing
    assert run(monkeypatch, scenario) == {"grant": 401, "session": "ok", "after_revoke": 401}
