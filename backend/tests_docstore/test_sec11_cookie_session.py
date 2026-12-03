"""SEC-11 (#71): the web app's session in an HttpOnly cookie. Off: nothing changes. On: sign-in moves the token into
`__Host-tradeapp_session` (Secure, HttpOnly, SameSite=Strict) and out of the body; the cookie alone authenticates;
a change made with it needs the custom header and an allowed Origin; the download grant stays a link token; a bearer
header wins; signing out expires the cookie. (The test client is plain http, so the cookie is sent by hand.)"""
from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

LOGIN = {"email": "a@example.com", "password": "Correct-Horse-1"}
WEB = {"X-Session-Transport": "cookie"}


def _cookie(res) -> str:
    raw = res.headers.get("set-cookie", "")
    return raw.split(";")[0].split("=", 1)[1] if raw.startswith("__Host-tradeapp_session=") else ""


def test_switched_off_nothing_changes(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.delenv("WEB_SESSION_COOKIE", raising=False)
        return await api.post("/api/auth/login", json=LOGIN, headers=WEB)

    res = run(monkeypatch, scenario)
    assert res.status_code == 200 and isinstance(res.json()["token"], str) and "set-cookie" not in res.headers


def test_the_cookie_carries_the_session_and_guards_changes(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        monkeypatch.setenv("WEB_SESSION_COOKIE", "on")
        origin = server.CORS_ORIGINS[0]
        login = await api.post("/api/auth/login", json=LOGIN, headers=WEB)
        jar = {"Cookie": f"__Host-tradeapp_session={_cookie(login)}"}
        me = await api.get("/api/auth/me", headers=jar)
        grant = {"path": "/api/submissions/x/valuation.pdf"}
        no_header = await api.post("/api/auth/download-grant", json=grant, headers={**jar, "Origin": origin})
        bad_origin = await api.post("/api/auth/download-grant", json=grant, headers={**jar, **WEB, "Origin": "https://evil.example"})
        ok = await api.post("/api/auth/download-grant", json=grant, headers={**jar, **WEB, "Origin": origin})
        bearer = await api.get("/api/auth/me", headers={"Authorization": f"Bearer {tokens['a']}",
                                                       "Cookie": "__Host-tradeapp_session=not-a-token"})
        out = await api.post("/api/auth/logout", headers=WEB)
        return login, me, no_header, bad_origin, ok, bearer, out

    login, me, no_header, bad_origin, ok, bearer, out = run(monkeypatch, scenario)
    cookie = login.headers["set-cookie"]
    assert all(a in cookie for a in ("Secure", "HttpOnly", "SameSite=Strict", "Path=/")) and "Domain" not in cookie
    assert login.json()["token"] is None and login.json()["session"] == "cookie"  # the page never sees the token
    assert me.status_code == 200 and me.json()["user"]["email"] == LOGIN["email"]
    assert no_header.status_code == 403 and bad_origin.status_code == 403  # CSRF: custom header and allowed Origin
    assert ok.status_code == 200 and isinstance(ok.json()["token"], str)  # a download grant stays a link token
    assert bearer.status_code == 200  # a bearer header wins over the cookie
    assert "Max-Age=0" in out.headers["set-cookie"]
