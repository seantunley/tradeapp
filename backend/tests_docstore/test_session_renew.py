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


IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36"
COMPUTER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
TWELVE_HOURS = 43_200
OKHTTP, CFNETWORK = "okhttp/4.12.0", "TradeAPP/1 CFNetwork/3826.500.131 Darwin/24.5.0"  # the same on a phone and a tablet


@pytest.mark.parametrize("agent, phone", [
    (IPHONE, True), (ANDROID, True), (OKHTTP, False), (CFNETWORK, False),  # the phone apps, when they don't say which device
    (COMPUTER, False),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15", False),  # an iPad too
    ("Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1", False),
    ("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", False),  # an Android tablet
    ("", False), (None, False),
])
def test_only_dealers_and_their_managers_have_longer_and_only_on_a_phone(agent, phone):
    """#1553 (owner, 25 Dec 2026): 12 hours on a phone; TradeAPP's own staff keep 30 minutes there."""
    import governance
    from core import mfa
    asked = governance._request.set({"user_agent": agent})
    try:
        assert mfa.session_seconds({"role": "dealer"}) == (TWELVE_HOURS if phone else 3600)
        for manager in ({"is_manager": True}, {"dealer_group_id": "G1"}, {"reporting_group_id": "G1", "reporting_mode": "group"}):
            assert mfa.session_seconds({"role": "dealer", **manager}) == (TWELVE_HOURS if phone else 1800), manager
        for staff in ("admin", "regional_manager", "helpdesk_agent", "helpdesk_manager"):
            assert mfa.session_seconds({"role": staff}) == 1800, staff
    finally:
        governance._request.reset(asked)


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

    async def none(*_a, **_k):
        return None

    fake = SimpleNamespace(session_families=SimpleNamespace(update_one=boom, find_one=none))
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


def test_signing_in_and_opening_the_app_both_say_how_long_the_person_may_sit_idle(monkeypatch):
    """So an open screen has a deadline from its first moment, whether or not GET /auth/session answers (review of #717)."""
    async def scenario(api, tokens, db):
        signed_in = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).json()
        dealer = (await api.get("/api/auth/me?startup=1", headers=auth(signed_in["token"]))).json()
        admin = (await api.get("/api/auth/me?startup=1", headers=auth(tokens["admin"]))).json()
        return signed_in["user"]["session_window"], dealer["user"]["session_window"], admin["user"]["session_window"]

    signed_in, dealer, admin = run(monkeypatch, scenario)
    assert signed_in == dealer == {"idle_seconds": 3600, "warn_seconds": 300}
    assert admin == {"idle_seconds": 1800, "warn_seconds": 300}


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


def test_a_phone_left_alone_for_a_working_day_is_still_signed_in_and_no_longer_than_that(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        api.headers["User-Agent"] = IPHONE
        signed_in = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).json()
        t0 = signed_in["token"]
        admin = (await api.get("/api/auth/me", headers=auth(tokens["admin"]))).json()["user"]["session_window"]
        clock.advance(TWELVE_HOURS - 60)
        used = (await api.get("/api/auth/me", headers=auth(t0))).status_code
        renewed = (await renew(api, t0)).json()                          # working again: another 12 hours from here
        clock.advance(TWELVE_HOURS + 1)
        ended = (await renew(api, renewed["token"])).status_code
        return signed_in["user"]["session_window"], claims(t0), admin, used, renewed, ended

    window, first, admin, used, renewed, ended = run(monkeypatch, scenario)
    assert window == {"idle_seconds": TWELVE_HOURS, "warn_seconds": 300}  # what the open screen counts by
    assert abs(first["exp"] - first["iat"] - TWELVE_HOURS) <= 1           # and the server's own limit
    assert admin == {"idle_seconds": 1800, "warn_seconds": 300}
    assert (used, renewed["idle_seconds"], ended) == (200, TWELVE_HOURS, 401)


@pytest.mark.parametrize("library", [OKHTTP, CFNETWORK])
@pytest.mark.parametrize("device, seconds", [("phone", TWELVE_HOURS), ("tablet", 3600), (None, 3600), ("watch", 3600)])
def test_the_phone_app_has_longer_only_where_it_says_it_is_on_a_phone(monkeypatch, library, device, seconds):
    """The review of #1549: the iPad and Android tablet apps send the same agent as the phone's."""
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        api.headers.update({"User-Agent": library, **({"X-TradeApp-Device": device} if device else {})})
        t0 = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).json()["token"]
        window = (await api.get("/api/auth/me", headers=auth(t0))).json()["user"]["session_window"]["idle_seconds"]
        clock.advance(3)
        renewed = (await renew(api, t0)).json()
        return claims(t0), window, renewed["idle_seconds"], claims(renewed["token"])

    first, window, renewed, second = run(monkeypatch, scenario)
    assert (window, renewed) == (seconds, seconds)
    assert all(abs(c["exp"] - c["iat"] - seconds) <= 1 for c in (first, second))


def test_a_sign_in_from_a_phone_renewed_on_a_computer_is_back_to_an_hour(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        api.headers["User-Agent"] = ANDROID
        t0 = await sign_in(api, db)
        clock.advance(3)
        api.headers["User-Agent"] = COMPUTER
        t1 = (await renew(api, t0)).json()["token"]
        clock.advance(3601)
        return claims(t1), (await api.get("/api/auth/me", headers=auth(t1))).status_code

    on_computer, after_an_hour = run(monkeypatch, scenario)
    assert abs(on_computer["exp"] - on_computer["iat"] - 3600) <= 1 and after_an_hour == 401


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




def test_photo_revalidation_survives_quiet_renewal_but_not_logout(monkeypatch):
    from core import auth as auth_module, photo_store
    from test_open_car_fast import FRONT

    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        # Keep the grant in one expiry period even at a wall-clock boundary.
        now = time.time()
        monkeypatch.setattr(auth_module, "time", SimpleNamespace(time=lambda: now, monotonic=time.monotonic))
        await photo_store.save("sub-b", photos={"front": FRONT})

        async def link(token):
            response = await api.get("/api/submissions/sub-b/media", headers=auth(token))
            assert response.status_code == 200
            return response.json()["media"]["photos"]["front"]

        first = await sign_in(api, db, "b@example.com")
        original = await link(first)
        image = await api.get(original)
        conditional = {"If-None-Match": image.headers["etag"]}
        second = (await renew(api, first)).json()["token"]
        assert claims(first)["iat"] != claims(second)["iat"]
        renewed = await link(second)
        if original != renewed:
            pytest.fail("Quiet renewal changed the signed photo URL")
        checked = await api.get(renewed, headers=conditional)
        assert checked.status_code == 304 and not checked.content
        assert (await api.post("/api/auth/logout", headers=auth(second))).status_code == 200
        assert (await api.get(renewed, headers=conditional)).status_code == 401

    run(monkeypatch, scenario)
