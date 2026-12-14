"""SEC-11 (#71). Exercise the actual ASGI middleware, issuer and family revocation.
Secure cookies are supplied by hand because the in-process test client is HTTP.
"""
from test_api_core import auth, pytestmark, run  # noqa: F401
from test_session_renew import Clock

LOGIN = {"email": "a@example.com", "password": "Correct-Horse-1"}
WEB = {"X-Session-Transport": "cookie"}


def _web(monkeypatch):
    import server
    monkeypatch.setenv("WEB_SESSION_COOKIE", "on")
    return {**WEB, "Origin": server.CORS_ORIGINS[0]}


def _cookie(response):
    return response.headers.get_list("set-cookie")[0].split(";")[0]


def _select(web, response, *others):
    return {**web, "X-Session-Reference": response.json()["session_ref"],
            "Cookie": "; ".join(_cookie(r) for r in (response, *others))}


def test_bearer_clients_work_with_either_setting_and_cookie_clients_never_downgrade(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.delenv("WEB_SESSION_COOKIE", raising=False)
        refused = await api.post("/api/auth/login", json=LOGIN, headers=WEB)
        legacy = await api.post("/api/auth/login", json=LOGIN)
        _web(monkeypatch)
        native = await api.post("/api/auth/login", json=LOGIN)
        return refused, legacy, native

    refused, legacy, native = run(monkeypatch, scenario)
    assert refused.status_code == 409 and "token" not in refused.json()
    for response in (legacy, native):
        assert response.status_code == 200 and isinstance(response.json()["token"], str)
        assert "set-cookie" not in response.headers


def test_cookie_requires_selection_and_changes_require_origin_even_before_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        web = _web(monkeypatch)
        denied = await api.post("/api/auth/login", json=LOGIN, headers=WEB)
        login = await api.post("/api/auth/login?startup=1", json=LOGIN, headers=web)
        selected = _select(web, login)
        me = await api.get("/api/auth/me?startup=1", headers=selected)
        anonymous = [
            await api.get("/api/auth/me", headers={**web, "Cookie": _cookie(login)}),
            await api.get("/api/auth/me", headers={**web, "X-Session-Reference": login.json()["session_ref"]}),
            await api.get("/api/auth/me", headers={"Cookie": _cookie(login)}),
        ]
        bad_origin = {**selected, "Origin": "https://untrusted.example"}
        blocked = [await api.post("/api/auth/" + path, headers=bad_origin) for path in ("renew", "logout", "login")]
        grant = await api.post("/api/auth/download-grant", json={"path": "/api/submissions/x/valuation.pdf"}, headers=selected)
        native = await api.get("/api/auth/me", headers={**auth(tokens["b"]), "Cookie": _cookie(login)})
        return login, me, anonymous, [denied, *blocked], grant, native

    login, me, anonymous, blocked, grant, native = run(monkeypatch, scenario)
    cookie = login.headers["set-cookie"]
    assert cookie.startswith("__Host-tradeapp_session_") and "Domain" not in cookie
    assert all(a in cookie for a in ("Secure", "HttpOnly", "SameSite=Strict", "Path=/", "Max-Age="))
    assert login.json()["token"] is None and login.json()["session"] == "cookie"
    assert me.json()["user"]["id"] == "ua" and native.json()["user"]["id"] == "ub"
    assert all(r.status_code == 401 for r in anonymous)
    assert all(r.status_code == 403 and "set-cookie" not in r.headers for r in blocked)
    assert grant.status_code == 200 and isinstance(grant.json()["token"], str) and "set-cookie" not in grant.headers


def test_rotation_and_logout_cannot_overwrite_a_later_login(monkeypatch):
    async def scenario(api, tokens, db):
        clock = Clock(monkeypatch)
        web = _web(monkeypatch)
        first = await api.post("/api/auth/login", json=LOGIN, headers=web)
        headers = _select(web, first)
        family = (await api.get("/api/auth/session", headers=headers)).json()["family"]
        wrong = await api.post("/api/auth/renew", headers={**headers, "X-Session-Family": "another"})
        rotated = await api.post("/api/auth/renew", headers={**headers, "X-Session-Family": family})
        second_tab = await api.post("/api/auth/renew", headers=headers)
        clock.advance(60)
        latest = await api.post("/api/auth/renew", headers=_select(web, rotated, first))
        another = await api.post("/api/auth/login", json={**LOGIN, "email": "b@example.com"}, headers=web)
        old = _select(web, latest, rotated, another)
        current = _select(web, another, latest, rotated)
        out = await api.post("/api/auth/logout", headers=old)
        stale = await api.post("/api/auth/renew", headers=old)
        confirmed = await api.get("/api/auth/me", headers=current)
        return first, wrong, rotated, second_tab, latest, another, out, stale, confirmed

    first, wrong, rotated, second_tab, latest, another, out, stale, confirmed = run(monkeypatch, scenario)
    assert wrong.status_code == 409 and "set-cookie" not in wrong.headers
    assert rotated.json()["session_ref"] == second_tab.json()["session_ref"]
    for r in (rotated, second_tab, latest):
        assert r.json()["token"] is None and r.json()["family"] == rotated.json()["family"]
    names = [_cookie(r).split("=")[0] for r in (first, rotated, latest, another)]
    assert len(set(names)) == 4
    assert latest.headers.get_list("set-cookie")[1].startswith(names[0] + "=; Max-Age=0")
    assert out.status_code == 200 and stale.status_code == 401
    assert {h.split("=")[0] for h in out.headers.get_list("set-cookie")} == {names[1], names[2]}
    assert confirmed.json()["user"]["id"] == "ub"


def test_unrelated_cookie_syntax_never_hides_the_selected_session(monkeypatch):
    async def scenario(api, tokens, db):
        web = _web(monkeypatch)
        login = await api.post("/api/auth/login", json=LOGIN, headers=web)
        selected = _select(web, login)
        pair = selected["Cookie"]
        results = []
        for raw in ('consent={"a":1}; ' + pair, 'theme=two words; ' + pair + '; list=a,b',
                    pair + '; ' + pair, 'other_' + pair, pair + ' bad'):
            results.append((await api.get("/api/auth/me", headers={**selected, "Cookie": raw})).status_code)
        return results

    assert run(monkeypatch, scenario) == [200, 200, 401, 401, 401]


def test_split_cookie_fields_and_invalid_json_are_handled_without_exposing_credentials():
    import asyncio
    from core.session_cookie import COOKIE, _moving_token, _select

    pair = (COOKIE + "a" * 64 + "=:example.token").encode()
    assert _select([(b"cookie", pair), (b"cookie", b"analytics=a b")], "a" * 64) == ("", "example.token")
    assert _select([(b"cookie", pair), (b"cookie", pair)], "a" * 64) == ("", "")
    messages = []

    async def send(message):
        messages.append(message)

    async def exercise():
        wrapped = _moving_token(send, "", "")
        await wrapped({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
        await wrapped({"type": "http.response.body", "body": b'{"token":"partial-value"'})

    asyncio.run(exercise())
    assert messages[0]["status"] == 502 and "partial-value" not in str(messages)


def test_failed_logout_leaves_the_cookie_available_for_retry(monkeypatch):
    async def scenario(api, tokens, db):
        from core import session_family
        from fastapi import HTTPException

        async def unavailable(*args, **kwargs):
            raise HTTPException(503, "Try again")

        web = _web(monkeypatch)
        login = await api.post("/api/auth/login", json=LOGIN, headers=web)
        selected = _select(web, login)
        with monkeypatch.context() as transient:
            transient.setattr(session_family, "revoke", unavailable)
            failed = await api.post("/api/auth/logout", headers=selected)
        retry = await api.post("/api/auth/logout", headers=selected)
        return failed, retry

    failed, retry = run(monkeypatch, scenario)
    assert failed.status_code == 503 and "set-cookie" not in failed.headers
    assert retry.status_code == 200 and "Max-Age=0" in retry.headers["set-cookie"]
