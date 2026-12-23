"""How large a request each endpoint takes, decided before any of it is read (#1508)."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_sec11_cookie_session import LOGIN, _select, _web

JSON = {"content-type": "application/json"}


def test_every_large_endpoint_exists():
    """A renamed upload would quietly fall to the small limit, and its photos would be refused."""
    import server
    from core.body_limit import OPEN, PUBLIC_VALUATION, UPLOADS
    app = {f"{method.upper()} {path}" for path, ops in server.app.openapi()["paths"].items() for method in ops}
    missing = {r for r in (*UPLOADS, *OPEN, *PUBLIC_VALUATION) if r not in app}
    assert missing <= {"POST /api/billing/lago/webhook"}, missing  # added only while billing is on


def test_size_is_decided_before_the_body_is_read(monkeypatch):
    async def scenario(api, tokens, db):
        import starlette.requests
        read = []
        real = starlette.requests.Request.body

        async def body(self):
            read.append(self.url.path)
            return await real(self)
        monkeypatch.setattr(starlette.requests.Request, "body", body)

        async def send(method, path, kb, who=None, headers=()):
            read.clear()
            r = await api.request(method, path, content=b"[" + b"[]," * (kb * 341) + b"[]]",
                                  headers={**JSON, **(auth(tokens[who]) if who else {}), **dict(headers)})
            return r.status_code, bool(read)

        forged = {"Authorization": "Bearer " + tokens["a"][:-6] + "AAAAAA"}
        # Signed by us, but for something else: never the larger sizes, and nothing of the request is read.
        from core import jwt_keys, session_access
        claims = {**jwt_keys.decode(tokens["a"]), "fid": "f1"}
        other = {"download": {**claims, "typ": "download", "path": "/api/submissions"},
                 "refresh": {**claims, "typ": "refresh"},
                 "password reset": {**claims, "type": "pwreset"},
                 "account set-up": {**claims, "type": "pwsetup"}}
        for name, body_ in other.items():
            tokens[name] = jwt_keys.encode(body_)
            assert await send("POST", "/api/submissions", 100, name) == (401, False), name
            assert await send("PATCH", "/api/my-dealership", 100, name) == (413, False), name
        # The access half of a split sign-in is a session: past the size check, the endpoint decides.
        tokens["access"] = session_access.access_from_refresh(other["refresh"])["access_token"]
        assert (await send("PATCH", "/api/my-dealership", 100, "access"))[0] != 413
        return {
            "signed out, form": await send("POST", "/api/auth/login", 100),
            "signed out, form that fits": (await send("POST", "/api/auth/login", 10))[0],
            "signed out, upload": await send("POST", "/api/submissions", 100),
            "forged, upload": await send("POST", "/api/submissions", 100, headers=forged),
            "signed out, public form that is off": await send("POST", "/api/public/valuation", 100),
            "signed out, supplier callback": (await send("POST", "/api/kredo/cartrust/callback", 100))[0] != 413,
            "signed in, form": await send("PATCH", "/api/my-dealership", 2000, "a"),
            "signed in, form that fits": (await send("PATCH", "/api/my-dealership", 100, "a"))[0],
            "signed in, upload": (await send("POST", "/api/submissions", 2000, "a"))[0],
            "signed in, resubmit": (await send("POST", "/api/submissions/x/resubmit", 2000, "a"))[0],
        }

    r = run(monkeypatch, scenario)
    assert r == {
        "signed out, form": (413, False), "signed out, form that fits": 422,
        "signed out, upload": (401, False), "forged, upload": (401, False),
        "signed out, public form that is off": (413, False), "signed out, supplier callback": True,
        "signed in, form": (413, False), "signed in, form that fits": 422,
        "signed in, upload": 422, "signed in, resubmit": 422,  # past the limit: the endpoint's own answer to a wrong body
    }


def test_the_web_cookie_counts_as_a_session(monkeypatch):
    """The browser sends no Authorization header: its cookie becomes one just outside this limit."""
    async def scenario(api, tokens, db):
        web = _web(monkeypatch)
        login = await api.post("/api/auth/login", json=LOGIN, headers=web)
        big = b"[" + b"[]," * 700_000 + b"[]]"
        with_it = await api.post("/api/submissions", content=big, headers={**JSON, **_select(web, login)})
        without = await api.post("/api/submissions", content=big, headers={**JSON, **web})
        return with_it.status_code, without.status_code

    assert run(monkeypatch, scenario) == (422, 401)
