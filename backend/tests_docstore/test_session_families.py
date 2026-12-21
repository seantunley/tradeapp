"""#714, third review of PR #717: what a session family guarantees beyond renewing (see test_session_renew.py for renewal).
Old tokens are not renewed and, from before families, not accepted; a revoked or run-out family authorizes nothing and a write
never trusts a cached "live"; the previous token gets the family's OWN record of how it signed in; a step-up needs the current
token; a sign-out revokes even from an expired token and names who signed out; a screen of another sign-in is refused (409)."""
import time

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_session_renew import Clock, claims, renew, sign_in


async def status_of(call):
    try:
        return (await call).status_code
    except Exception as e:  # noqa: BLE001
        return getattr(e, "status_code", type(e).__name__)


def test_a_token_with_no_family_is_not_renewed_and_one_from_before_families_is_not_accepted(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        from core import session_family
        Clock(monkeypatch)
        recent = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=600)       # no fid, issued now
        before = (await api.get("/api/auth/me", headers=auth(recent))).status_code      # local and test runs still accept it
        monkeypatch.setattr(session_family, "REQUIRE_FAMILY", True)                      # production, and the hosted development server
        return {"before": before, "recent_renew": (await renew(api, recent)).status_code,
                "recent_me": (await api.get("/api/auth/me", headers=auth(recent))).status_code,
                "recent_write": (await api.post("/api/auth/download-grant", headers=auth(recent), json={"path": "/api/x"})).status_code}

    assert run(monkeypatch, scenario) == {"before": 200, "recent_renew": 401, "recent_me": 401, "recent_write": 401}


def test_a_family_past_its_deadline_authorizes_nothing_even_with_an_unexpired_token(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        token = await sign_in(api, db)
        before = (await api.get("/api/auth/me", headers=auth(token))).status_code
        clock.advance(3601)
        return before, (await api.get("/api/auth/me", headers=auth(token))).status_code

    assert run(monkeypatch, scenario) == (200, 401)


def test_another_server_revoking_a_family_ends_reads_changes_and_writes_immediately(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        token = await sign_in(api, db)
        fid = claims(token)["fid"]
        await api.get("/api/auth/me", headers=auth(token))
        assert (await api.get("/api/changes", headers=auth(token))).json()["version"] is not None
        # revoked by ANOTHER server (the database only; this process's cache is not told)
        await db.session_families.update_one({"id": fid}, {"$set": {"revoked_at": clock.t, "revoked_reason": "logout"}})
        assert (await api.get("/api/changes", headers=auth(token))).json()["version"] is None
        read = (await api.get("/api/auth/me", headers=auth(token))).status_code
        write = (await api.post("/api/auth/download-grant", headers=auth(token), json={"path": "/api/x"})).status_code
        clock.advance(6)
        read_later = (await api.get("/api/auth/me", headers=auth(token))).status_code
        return read, write, read_later

    assert run(monkeypatch, scenario) == (401, 401, 401)


def test_pre_step_up_token_cannot_inherit_newer_assurance(monkeypatch):
    async def scenario(api, tokens, db):
        from core import mfa
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        c0 = claims(t0)
        clock.advance(3)
        t1, _ = await mfa.issue_token("ua", epoch_was=c0["sv"], pwv=c0.get("pwv"),
                                      amr=c0["amr"], auth_time=c0["auth_time"] + 1,
                                      fid=c0["fid"], from_sid=c0["sid"])
        old = await renew(api, t0)
        live = await api.get("/api/auth/me", headers=auth(t1))
        return old.status_code, live.status_code, claims(t1)["auth_time"] > c0["auth_time"]

    assert run(monkeypatch, scenario) == (409, 200, True)


def test_quiet_predecessor_cannot_inherit_changed_assurance(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        clock.advance(3)
        await renew(api, t0)
        await db.session_families.update_one({"id": claims(t0)["fid"]},
                                             {"$set": {"auth_time": claims(t0)["auth_time"] + 1}})
        return (await renew(api, t0)).status_code

    assert run(monkeypatch, scenario) == 409


def test_get_current_user_checks_family_header_and_accepts_omitted_header(monkeypatch):
    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        token = await sign_in(api, db)
        fid = claims(token)["fid"]
        results = []
        for expected in (None, fid, "another-family"):
            headers = auth(token)
            if expected:
                headers = {**headers, "X-Session-Family": expected}
            results.append((await api.get("/api/auth/me", headers=headers)).status_code)
        return results

    assert run(monkeypatch, scenario) == [200, 200, 409]


def test_a_step_up_with_the_previous_token_is_refused_not_answered_with_an_older_step_up(monkeypatch):
    async def scenario(api, tokens, db):
        from core import mfa
        clock = Clock(monkeypatch)
        t0 = await sign_in(api, db)
        c0 = claims(t0)
        clock.advance(3)
        await renew(api, t0)                                                      # t0 is now the predecessor
        try:
            await mfa.issue_token("ua", epoch_was=c0["sv"], pwv=c0.get("pwv"), amr=c0["amr"], auth_time=c0["auth_time"],
                                  refused=mfa.SIGNED_OUT, fid=c0["fid"], from_sid=c0["sid"])      # a step-up (not a renewal)
        except Exception as e:  # noqa: BLE001
            return getattr(e, "status_code", type(e).__name__)
        return "issued"

    assert run(monkeypatch, scenario) == 409


def test_a_grant_ends_with_its_family(monkeypatch):
    async def scenario(api, tokens, db):
        from core.auth import _session_from_token
        clock = Clock(monkeypatch)
        token = await sign_in(api, db)
        grant = (await api.post("/api/auth/download-grant", headers=auth(token), json={"path": "/api/auth/me"})).json()["token"]
        carries = claims(grant).get("fid") == claims(token)["fid"]
        live = await _session_from_token(grant, url_path="/api/auth/me")           # a link made now opens
        await api.post("/api/auth/logout", headers=auth(token))
        clock.advance(1)
        try:
            await _session_from_token(grant, url_path="/api/auth/me")
            after = "opens"
        except Exception as e:  # noqa: BLE001
            after = getattr(e, "status_code", type(e).__name__)
        return carries, bool(live), after

    assert run(monkeypatch, scenario) == (True, True, 401)


def test_a_sign_out_from_an_expired_token_still_revokes_its_family_and_only_that_persons(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        Clock(monkeypatch)
        token = await sign_in(api, db)
        fid = claims(token)["fid"]
        expired = server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp"), ttl=1, fid=fid)   # an old predecessor's proof
        time.sleep(1.2)
        mine_before = (await api.get("/api/auth/me", headers=auth(token))).status_code
        stranger = server.sign_token("ub", "b@example.com", "dealer", amr=("pwd", "otp"), ttl=1, fid=fid)  # someone else's name on it
        time.sleep(1.2)
        await api.post("/api/auth/logout", headers=auth(stranger))               # not theirs: touches nothing
        still = (await api.get("/api/auth/me", headers=auth(token))).status_code
        out = await api.post("/api/auth/logout", headers=auth(expired))
        return mine_before, still, out.status_code, (await api.get("/api/auth/me", headers=auth(token))).status_code

    assert run(monkeypatch, scenario) == (200, 200, 200, 401)


def test_a_screen_of_another_sign_in_is_refused_with_409_on_a_change(monkeypatch):
    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        token = await sign_in(api, db)
        fid = claims(token)["fid"]
        own = await api.post("/api/auth/download-grant", headers={**auth(token), "X-Session-Family": fid}, json={"path": "/api/x"})
        other = await api.post("/api/auth/download-grant", headers={**auth(token), "X-Session-Family": "another-sign-in"}, json={"path": "/api/x"})
        none = await api.post("/api/auth/download-grant", headers=auth(token), json={"path": "/api/x"})
        return own.status_code, other.status_code, none.status_code

    assert run(monkeypatch, scenario) == (200, 409, 200)


def test_a_renewal_cannot_mix_bearer_and_cookie_transports(monkeypatch):
    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        token = await sign_in(api, db)
        monkeypatch.setenv("WEB_SESSION_COOKIE", "on")
        r = await api.post("/api/auth/renew", headers={**auth(token), "X-Session-Transport": "cookie"})
        return r.status_code

    assert run(monkeypatch, scenario) == 409


def test_another_live_sign_in_of_the_same_person_cannot_keep_answering_the_fast_changes_poll_for_a_revoked_one(monkeypatch):
    async def scenario(api, tokens, db):
        Clock(monkeypatch)
        one, two = await sign_in(api, db), await sign_in(api, db)                  # two sign-ins (two families) of one person
        for t in (one, two):
            await api.get("/api/auth/me", headers=auth(t))                         # an ordinary request: the poll's copy is made

        async def version(t):
            return (await api.get("/api/changes", headers=auth(t))).json().get("version")

        before = (await version(one)) is not None, (await version(two)) is not None
        await api.post("/api/auth/logout", headers=auth(one))                      # the first sign-in ends
        await api.get("/api/auth/me", headers=auth(two))                           # the second keeps working and re-makes the copy
        return before, await version(one), (await version(two)) is not None

    assert run(monkeypatch, scenario) == ((True, True), None, True)


def test_a_password_or_factor_change_does_not_complete_for_a_revoked_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        from fastapi import HTTPException
        from core import mfa
        Clock(monkeypatch)
        token = await sign_in(api, db)
        c = claims(token)
        # revoked in the database only (so the request-level check has not seen it): the change itself must refuse it
        await db.session_families.update_one({"id": c["fid"]}, {"$set": {"revoked_at": time.time(), "revoked_reason": "logout"}})
        import docstore
        await docstore.prepare(db, mfa.COLLECTIONS)
        try:
            async with docstore.transaction(db):
                await mfa.hold("ua", {"sv": c["sv"], "pwv": c.get("pwv"), "amr": c["amr"], "fid": c["fid"]})
            return "completed"
        except HTTPException as e:
            return e.status_code

    assert run(monkeypatch, scenario) == 401


