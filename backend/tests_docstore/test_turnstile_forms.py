"""#895 (part of #436): the anti-bot check on sign-in, request access and forgot password. A browser request needs a
valid token for the form's own action; the phone app, which can't make one, still signs in. The check is the shared
one in core/turnstile.py, which the public valuation also uses."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from test_api_core import URL, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

WEB = {"Origin": "https://app.example.test"}  # what a browser sends on every request it makes
FORM = {"first_name": "Dave", "surname": "Naidoo", "dealership": "Northcliff Motors", "email": "dave@north.co.za",
        "mobile": "082 555 0142", "province": "Gauteng", "role": "Used car manager"}
LOGIN = {"email": "a@example.com", "password": "Correct-Horse-1"}
FORGOT = {"email": "a@example.com"}
PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
LEAD = {"seller": {"full_name": "Thandi M", "phone": "0821234567", "email": "s@example.com", "consent_accepted": True},
        "vehicle": {"year": 2019, "make": "Toyota", "model": "Corolla", "mileage": 80000},
        "condition": {"overall": "Good", "service_history": "Full"},
        "photos": {s: PNG for s in ("front", "rear", "left", "right", "interior", "dash")}}


class FakeSiteverify:
    """Stands in for Cloudflare: a token "good-<action>" passes for that action; anything else is refused."""
    calls: list = []

    class _Reply:
        def __init__(self, data):
            self.status_code, self._data = 200, data

        def json(self):
            return self._data

    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, data=None, headers=None):
        FakeSiteverify.calls.append(data)
        token = data["response"]
        if token.startswith("good-"):
            return self._Reply({"success": True, "action": token[5:], "hostname": "app.example.test"})
        return self._Reply({"success": False, "error-codes": ["invalid-input-response"]})


def configured(monkeypatch, *, production=False):
    """A configured server: a secret, the hostname allowlist, and Cloudflare replaced by the fake."""
    from core import turnstile
    FakeSiteverify.calls = []
    monkeypatch.setattr(turnstile, "TURNSTILE_SECRET", "test-secret")
    monkeypatch.setattr(turnstile, "TURNSTILE_EXPECTED_HOSTNAMES", {"app.example.test"})
    monkeypatch.setattr(turnstile, "IS_PRODUCTION", production)
    monkeypatch.setattr(turnstile, "httpx", SimpleNamespace(AsyncClient=FakeSiteverify))
    from core import notify_outbox
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)


def test_the_web_needs_a_valid_token_for_each_form(monkeypatch):
    configured(monkeypatch)

    async def scenario(api, tokens, db):
        import docstore
        await docstore.prepare(db, ["access_requests", "notify_outbox"])
        r = {}
        r["no token"] = [(await api.post(p, headers=WEB, json=b)).status_code
                         for p, b in (("/api/auth/login", LOGIN), ("/api/auth/forgot-password", FORGOT), ("/api/access-requests", FORM))]
        r["wrong token"] = [(await api.post(p, headers={**WEB, "X-Turnstile-Token": "nope"}, json=b)).status_code
                            for p, b in (("/api/auth/login", LOGIN), ("/api/auth/forgot-password", FORGOT), ("/api/access-requests", FORM))]
        # a token made for another form is refused here
        r["other form"] = (await api.post("/api/auth/login", headers={**WEB, "X-Turnstile-Token": "good-forgot_password"}, json=LOGIN))
        r["good"] = [(await api.post(p, headers={**WEB, "X-Turnstile-Token": f"good-{a}"}, json=b)).status_code
                     for p, a, b in (("/api/auth/login", "login", LOGIN), ("/api/auth/forgot-password", "forgot_password", FORGOT),
                                     ("/api/access-requests", "access_request", FORM))]
        r["stored"] = await db.access_requests.count_documents({})
        return r

    r = run(monkeypatch, scenario)
    assert r["no token"] == [400, 400, 400] and r["wrong token"] == [403, 403, 403]
    assert r["other form"].status_code == 403 and r["other form"].json()["detail"] == "The security check didn't pass. Please try again."
    assert r["good"] == [200, 200, 201] and r["stored"] == 1
    # one siteverify per submit that carried a token (3 wrong, 1 other form, 3 good), none for the missing ones, no repeats
    assert len(FakeSiteverify.calls) == 3 + 1 + 3


def test_the_phone_app_still_signs_in_without_a_token(monkeypatch):
    """A request with no browser header is the phone app's: no token asked, and Cloudflare isn't called."""
    configured(monkeypatch)

    async def scenario(api, tokens, db):
        import docstore
        await docstore.prepare(db, ["access_requests", "notify_outbox"])
        return [(await api.post(p, json=b)).status_code
                for p, b in (("/api/auth/login", LOGIN), ("/api/auth/forgot-password", FORGOT), ("/api/access-requests", FORM))]

    assert run(monkeypatch, scenario) == [200, 200, 201]
    assert FakeSiteverify.calls == []


def test_any_browser_marker_makes_it_a_web_request(monkeypatch):
    configured(monkeypatch)

    async def scenario(api, tokens, db):
        import server
        monkeypatch.setenv("WEB_SESSION_COOKIE", "on")
        # The transport marker alone triggers the browser challenge. A real cookie sign-in also needs
        # an allowed Origin to get past the cookie middleware and reach that same challenge.
        return [(await api.post("/api/auth/login", headers=h, json=LOGIN)).status_code
                for h in ({"Origin": "https://x.test"}, {"Sec-Fetch-Site": "same-site"}, {"X-Session-Transport": "web"},
                          {"X-Session-Transport": "cookie", "Origin": server.CORS_ORIGINS[0]})]

    assert run(monkeypatch, scenario) == [400, 400, 400, 400]


def test_the_bypass_token_works_only_outside_production(monkeypatch):
    configured(monkeypatch)
    monkeypatch.setenv("TURNSTILE_TEST_BYPASS_TOKEN", "bypass-for-tests")

    async def scenario(api, tokens, db):
        from core import turnstile
        h = {**WEB, "X-Turnstile-Token": "bypass-for-tests"}
        r = {"test": (await api.post("/api/auth/login", headers=h, json=LOGIN)).status_code, "calls": len(FakeSiteverify.calls)}
        monkeypatch.setattr(turnstile, "IS_PRODUCTION", True)  # production never takes the bypass: Cloudflare is asked, and says no
        r["production"] = (await api.post("/api/auth/login", headers=h, json=LOGIN)).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r == {"test": 200, "calls": 0, "production": 403}


def test_without_a_secret_sign_in_stays_open_and_the_valuation_form_stays_closed(monkeypatch):
    # Hosted development runs APP_ENV=production with no secret yet: switching the check on must not lock dealers out
    # of the web app. Sign-in forms ask for the check only once the secret is set; the public form keeps failing closed.
    from core import turnstile
    monkeypatch.setattr(turnstile, "TURNSTILE_SECRET", "")
    monkeypatch.setattr(turnstile, "IS_PRODUCTION", True)

    async def scenario(api, tokens, db):
        web = await api.post("/api/auth/login", headers=WEB, json=LOGIN)
        phone = await api.post("/api/auth/login", json=LOGIN)
        with pytest.raises(HTTPException) as refused:
            await turnstile.verify(None, "1.2.3.4", turnstile.ACTION_PUBLIC_VALUATION)
        return web.status_code, phone.status_code, refused.value.status_code

    assert run(monkeypatch, scenario) == (200, 200, 503)


@pytest.mark.parametrize("codes, expected", [
    (["missing-input-secret"], "unavailable"),
    (["invalid-input-secret", "invalid-input-response"], "unavailable"),
    (["internal-error"], "unavailable"),
    (["invalid-input-response"], "rejected"),
    (["timeout-or-duplicate"], "rejected"),
])
def test_siteverify_failures_are_classified_and_logs_are_allowlisted(monkeypatch, caplog, codes, expected):
    import asyncio
    from core import turnstile

    configured(monkeypatch)
    monkeypatch.setattr(turnstile, "_buckets", {})
    caplog.set_level("INFO", logger="turnstile")

    async def refuse(self, url, data, headers):
        return self._Reply({"success": False, "error-codes": [*codes, data["response"], {"extra": data["secret"]}]})

    monkeypatch.setattr(FakeSiteverify, "post", refuse)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(turnstile.verify("private-token", "192.0.2.1", "login"))
    assert exc.value.status_code == 403
    row = turnstile.reading(int(turnstile.time.time()))["forms"]["login"]
    assert row.pop("last") > 0
    assert row == {expected: 1}
    assert all(code in caplog.text for code in codes)
    assert "private-token" not in caplog.text and "test-secret" not in caplog.text


def test_a_broken_check_is_a_plain_message_not_a_stack(monkeypatch):
    configured(monkeypatch)
    from core import turnstile

    class Down(FakeSiteverify):
        async def post(self, *a, **k):
            raise OSError("no route to host")
    monkeypatch.setattr(turnstile, "httpx", SimpleNamespace(AsyncClient=Down))

    async def scenario(api, tokens, db):
        r = await api.post("/api/auth/login", headers={**WEB, "X-Turnstile-Token": "good-login"}, json=LOGIN)
        return r.status_code, r.json()["detail"]

    assert run(monkeypatch, scenario) == (502, "The security check is unavailable right now. Please try again in a moment.")


def test_the_public_valuation_uses_the_same_check_unchanged(monkeypatch):
    monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")  # the module is off by default (#1459)
    configured(monkeypatch)
    monkeypatch.setenv("TURNSTILE_TEST_BYPASS_TOKEN", "bypass-for-tests")

    async def scenario(api, tokens, db):
        none = await api.post("/api/public/valuation", json=LEAD)
        wrong = await api.post("/api/public/valuation", json={**LEAD, "turnstile_token": "nope"})
        other_form = await api.post("/api/public/valuation", json={**LEAD, "turnstile_token": "good-login"})
        return none.status_code, none.json()["detail"], wrong.status_code, other_form.status_code

    assert run(monkeypatch, scenario) == (400, "Turnstile challenge missing or invalid", 403, 403)


def test_connection_reuse_never_shares_cookies_or_a_token_decision(monkeypatch):
    import asyncio
    import httpx
    from core import turnstile

    monkeypatch.setattr(turnstile, "TURNSTILE_SECRET", "test-secret")
    monkeypatch.setattr(turnstile, "TURNSTILE_EXPECTED_HOSTNAMES", {"app.example.test"})
    monkeypatch.delenv("TURNSTILE_TEST_BYPASS_TOKEN", raising=False)
    requests, clients = [], []
    real_client = httpx.AsyncClient

    def respond(request):
        requests.append(request)
        return httpx.Response(200, headers={"Set-Cookie": "visitor=one; Path=/"},
                              json={"success": len(requests) == 1, "action": "login", "hostname": "app.example.test"})

    def make(**options):
        clients.append(real_client(transport=httpx.MockTransport(respond), **options))
        return clients[-1]

    monkeypatch.setattr(httpx, "AsyncClient", make)

    async def scenario():
        from routes.auth import router
        async with router.lifespan_context(None):
            turnstile.start()
            assert not requests
            await turnstile.verify("first", "192.0.2.1", "login")
            with pytest.raises(HTTPException) as denied:
                await turnstile.verify("second", "192.0.2.2", "login")
            assert denied.value.status_code == 403
            assert len(clients) == 1 and len(requests) == 2
            assert "cookie" not in requests[1].headers and b"first" not in requests[1].content
            assert b"second" in requests[1].content and b"192.0.2.2" in requests[1].content
        assert clients[0].is_closed

    asyncio.run(scenario())


def test_verification_reports_keep_browser_signals_separate_from_server_checks(monkeypatch):
    from core import turnstile
    from routes import client_errors
    from test_api_core import auth
    configured(monkeypatch)
    monkeypatch.setattr(turnstile, "_buckets", {})
    monkeypatch.setattr(client_errors, "_verification_addresses", client_errors.OrderedDict())
    monkeypatch.setattr(client_errors, "_verification_server", [0, 0])

    async def scenario(api, tokens, db):
        signal = {"kind": "verification", "surface": "onboarding", "event": "load"}
        endpoint = "/api/client-errors"
        for key, value in (("event", "verified"), ("surface", "secret"), ("token", "private")):
            assert (await api.post(endpoint, json={**signal, key: value})).status_code == 422
        for event in ("load", "retry", "recovered"):
            assert (await api.post(endpoint, json={**signal, "event": event})).status_code == 202
        bad = await api.post("/api/access-requests/draft", json={"action": "start"},
                             headers={**WEB, "X-Turnstile-Token": "bad"})
        assert bad.status_code == 403, bad.text
        await turnstile.verify("good-public_valuation", "192.0.2.1")
        assert (await api.post(endpoint, json={**signal, "surface": "support_request"})).status_code == 202
        refused = await api.post("/api/helpdesk/public", headers={**WEB, "X-Turnstile-Token": "bad"},
                                 json={"category": "account", "message": "Locked out", "email": "a@example.com"})
        assert refused.status_code == 403
        wall = "/api/operations/security/wall?part=local"
        assert (await api.get(wall, headers=auth(tokens["a"]))).status_code == 403
        res = await api.get(wall, headers=auth(tokens["admin"]))
        assert res.status_code == 200, res.text
        data = res.json()
        forms = data["current"]["verification"]["forms"]
        assert forms["public_valuation"] == {"verified": 1}
        assert forms["support_request"]["load"] == forms["support_request"]["rejected"] == 1
        row = forms["onboarding"]
        assert row.pop("last") <= data["end"]
        assert row == {"load": 1, "retry": 1, "recovered": 1, "rejected": 1}
        assert not any(turnstile.reading(data["end"] + 900)["forms"].values())
        monkeypatch.setattr(client_errors, "PER_ADDRESS_A_MINUTE", 0)
        assert (await api.post(endpoint, json=signal)).status_code == 429

    run(monkeypatch, scenario)
