"""DS-06 (5 December 2026 audit): every API response is non-cacheable, however the caller signed in. The cookie
session becomes an Authorization header only on an inner copy of the request, so deciding by that header left a
cookie-authenticated dealer's data without `no-store`; link-token downloads and public responses had none either."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

NO_STORE = "private, no-store, max-age=0"


def test_every_api_response_is_private_and_not_stored(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        monkeypatch.setenv("WEB_SESSION_COOKIE", "on")
        web = {"X-Session-Transport": "cookie", "Origin": server.CORS_ORIGINS[0]}
        login = await api.post("/api/auth/login", json={"email": "b@example.com", "password": "Correct-Horse-1"},
                               headers=web)
        session = login.headers["set-cookie"].split(";")[0]
        return {
            "cookie": await api.get("/api/submissions/sub-b", headers={**web, "Cookie": session,
                                                                      "X-Session-Reference": login.json()["session_ref"]}),
            "bearer": await api.get("/api/submissions/sub-b", headers=auth(tokens["b"])),
            "anonymous": await api.get("/api/app-config"),
            "link token": await api.get("/api/submissions/sub-b/valuation.pdf?token=not-a-grant"),
            "not found": await api.get("/api/no-such-route"),
        }

    out = run(monkeypatch, scenario)
    assert out["cookie"].status_code == 200 and out["cookie"].json()["submission"]["id"] == "sub-b"  # really the dealer's record
    for name, res in out.items():
        assert res.headers.get("cache-control") == NO_STORE, (name, res.status_code, res.headers.get("cache-control"))
