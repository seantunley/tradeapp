"""Exercise both split transports through the real application and disposable PostgreSQL."""
import asyncio

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_sec11_cookie_session import LOGIN, _web
from test_session_renew import Clock


def test_access_is_short_and_cannot_rotate_and_refresh_is_not_authority(monkeypatch):
    from core import jwt_keys

    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        result = await api.post("/api/auth/login?split=1&startup=1", json=LOGIN)
        assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
        signed = result.json()
        access, refresh = signed["access_token"], signed["token"]
        a, r = map(jwt_keys.decode, (access, refresh))
        assert a["access_only"] and r["typ"] == "refresh"
        assert a["exp"] < r["exp"] == signed["session_info"]["expires_at"]
        assert 0 < signed["access_seconds"] <= 300
        assert all(a[k] == r[k] for k in ("sub", "sv", "pwv", "sid", "fid", "auth_time", "amr", "iat"))
        for path in ("me", "devices", "session"):
            assert (await api.get("/api/auth/" + path, headers=auth(refresh))).status_code == 401
        assert (await api.get("/api/changes", headers=auth(refresh))).status_code == 401
        for path in ("renew", "access"):
            assert (await api.post("/api/auth/" + path, headers=auth(access))).status_code == 401
        assert (await api.post("/api/auth/access", headers=auth(tokens["a"]))).status_code == 401
        assert (await api.get("/api/auth/session", headers=auth(access))).json()["expires_at"] == r["exp"]
        row = await db.session_families.find_one({"id": r["fid"]})
        results = await asyncio.gather(*(api.post("/api/auth/access?startup=1", headers=auth(refresh)) for _ in range(3)))
        for restored in results:
            assert restored.status_code == 200
            assert restored.json()["user"] == signed["user"] and "token" not in restored.json()
            assert restored.json()["session_info"]["expires_at"] == r["exp"]
        assert row == await db.session_families.find_one({"id": r["fid"]})
        rolled = (await api.post("/api/auth/renew", headers=auth(refresh))).json()
        rotated = jwt_keys.decode(rolled["token"])
        assert rotated["typ"] == "refresh" and rotated["sid"] != r["sid"]
        assert rotated["auth_time"] == r["auth_time"] and rotated["amr"] == r["amr"]
        assert (await api.post("/api/auth/access", headers=auth(refresh))).status_code == 200
        clock.advance(121)
        assert (await api.post("/api/auth/access", headers=auth(refresh))).status_code == 401
        assert (await api.get("/api/auth/me", headers=auth(rolled["access_token"]))).status_code == 401
        assert (await db.session_families.find_one({"id": r["fid"]}))["revoked_reason"] == "replay"

    run(monkeypatch, scenario)


def test_cookie_exchange_is_selected_http_only_and_never_slides(monkeypatch):
    async def scenario(api, tokens, db):
        web = _web(monkeypatch)
        login = await api.post("/api/auth/login?startup=1&split=1", headers=web, json=LOGIN)
        signed = login.json()
        assert signed["session_ref"].startswith("web2:") and signed["token"] is None
        assert "access_token" not in signed
        cookies = login.headers.get_list("set-cookie")
        assert len(cookies) == 2 and all("HttpOnly" in c and "Secure" in c and "SameSite=Strict" in c for c in cookies)
        access, refresh = (c.split(";")[0] for c in cookies)
        selected = {**web, "X-Session-Reference": signed["session_ref"]}
        short = {**selected, "Cookie": access}
        long = {**selected, "Cookie": refresh}
        assert (await api.get("/api/auth/me", headers=short)).status_code == 200
        assert (await api.get("/api/auth/me", headers=long)).status_code == 401
        assert (await api.post("/api/auth/renew", headers=short)).status_code == 401
        assert (await api.post("/api/auth/access", headers={**long, "Origin": "https://invalid.example"})).status_code == 403
        renewed = await api.post("/api/auth/access?startup=1", headers=long)
        assert renewed.status_code == 200 and renewed.json()["user"] == signed["user"]
        assert not {"access_token", "token", "session_ref"}.intersection(renewed.json())
        assert len(renewed.headers.get_list("set-cookie")) == 1
        assert renewed.headers["set-cookie"].startswith("__Host-tradeapp_access_")
        assert (await api.post("/api/auth/access", headers={**long, "Cookie": refresh + "; " + refresh})).status_code == 401
        rotate = await api.post("/api/auth/renew", headers=long)
        assert rotate.json()["session_ref"] != signed["session_ref"] and rotate.json()["token"] is None
        assert "access_token" not in rotate.json()
        logout = await api.post("/api/auth/logout", headers=long)
        assert logout.status_code == 200 and len(logout.headers.get_list("set-cookie")) == 2
        assert (await api.get("/api/auth/me", headers=short)).status_code == 401
        assert (await api.post("/api/auth/access", headers=long)).status_code == 401

    run(monkeypatch, scenario)


def test_exchange_honours_account_changes_and_idle_deadline(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        signed = (await api.post("/api/auth/login?split=1", json=LOGIN)).json()
        headers = auth(signed["token"])
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": False}})
        assert (await api.post("/api/auth/access", headers=headers)).status_code == 401
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": True}})
        clock.advance(3601)
        assert (await api.post("/api/auth/access", headers=headers)).status_code == 401
        assert (await api.post("/api/auth/renew", headers=headers)).status_code == 401

    run(monkeypatch, scenario)


def test_audit_failure_rolls_back_family_and_refuses_both_credentials(monkeypatch):
    import governance
    from fastapi import HTTPException

    async def scenario(api, tokens, db):
        actual = governance.record

        async def fail(event, *args, **kwargs):
            if event == "auth.login":
                assert kwargs["must_commit_with_change"]
                assert await db.session_families.count_documents({"user_id": "ua"}) == 1
                raise HTTPException(503, "Audit unavailable")
            return await actual(event, *args, **kwargs)

        monkeypatch.setattr(governance, "record", fail)
        result = await api.post("/api/auth/login?startup=1&split=1", headers=_web(monkeypatch), json=LOGIN)
        assert result.status_code == 503 and "set-cookie" not in result.headers
        assert "token" not in result.json() and "access_token" not in result.json()
        assert await db.session_families.count_documents({"user_id": "ua"}) == 0
        assert await db.login_failures.count_documents({"state": "pending"}) == 0

    run(monkeypatch, scenario)


def test_failed_passkey_challenge_commit_leaves_no_half_issued_prompt(monkeypatch):
    from fastapi import HTTPException
    from core import passkeys

    async def scenario(api, tokens, db):
        issue = passkeys.authentication_options

        async def fail(**kwargs):
            await issue(**kwargs)
            assert await db.login_failures.count_documents({"state": "failed"}) == 1
            assert await db.auth_challenges.count_documents({"kind": "passkey_signin"}) == 1
            raise HTTPException(503, "Challenge unavailable")

        monkeypatch.setattr(passkeys, "authentication_options", fail)
        result = await api.post("/api/auth/passkey/options")
        assert result.status_code == 503
        assert await db.auth_challenges.count_documents({"kind": "passkey_signin"}) == 0
        assert await db.login_failures.count_documents({"state": "failed"}) == 0

    run(monkeypatch, scenario)


def test_only_admitted_split_work_outlives_access_expiry(monkeypatch):
    from datetime import datetime, timezone
    from types import SimpleNamespace

    import jwt
    import pytest
    from fastapi import HTTPException
    from core import auth as authentication, jwt_keys, live_changes
    from routes import changes

    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        signed = (await api.post("/api/auth/login?split=1", json=LOGIN)).json()
        access = signed["access_token"]
        claims = jwt_keys.decode(access)
        old = jwt_keys.encode({k: v for k, v in claims.items() if k not in ("access_only", "idle_exp")})
        users = [await authentication._user_from_token(token) for token in (access, old)]
        streams = []
        for token in (access, old):
            header = "Bearer " + token
            initial = changes._claims(header)
            scopes, current = await changes._audience(initial, stream=True)
            events = changes._events(header, initial, scopes, current, scopes)
            assert '"version": "' in await anext(events)
            streams.append(events)

        class Future(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime.fromtimestamp(clock.t, timezone.utc)

        monkeypatch.setattr(jwt.api_jwt, "datetime", Future)
        monkeypatch.setattr(authentication, "time", SimpleNamespace(time=lambda: clock.t))
        clock.advance(claims["exp"] - clock.t + 1)
        # Expiry still denies a new stream and a new report request.
        for token in (access, old):
            with pytest.raises(HTTPException):
                changes._claims("Bearer " + token)
            assert (await api.get("/api/auth/me", headers=auth(token))).status_code == 401
        assert (await authentication.reload_user(users[0]))["id"] == "ua"
        with pytest.raises(HTTPException):
            await authentication.reload_user(users[1])
        with pytest.raises(HTTPException):
            authentication.check_continuation({**claims, "typ": "download"})
        live_changes.bump(scopes)
        assert '"version": "' in await asyncio.wait_for(anext(streams[0]), 2)
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(anext(streams[1]), 2)
        # Revocation still wins before idle expiry, including on a stream.
        await db.session_families.update_one({"id": claims["fid"]}, {"$set": {"revoked_at": clock.t}})
        with pytest.raises(HTTPException):
            await authentication.reload_user(users[0])
        live_changes.bump(scopes)
        assert '"version":null' in await asyncio.wait_for(anext(streams[0]), 2)
        await streams[0].aclose()
        clock.advance(claims["idle_exp"] - clock.t)
        with pytest.raises(HTTPException):
            authentication.check_continuation(claims)

    run(monkeypatch, scenario)
