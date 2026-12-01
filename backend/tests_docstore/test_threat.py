"""Threat detection (core/threat.py): bots and AI agents working through the API are spotted and stopped, people
using the app normally are not, and the Operations console shows it all and can undo it."""
import pytest
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

APP_UA = {"User-Agent": "Mozilla/5.0 (iPhone) TradeAPP"}


@pytest.fixture(autouse=True)
def detection_on(monkeypatch):
    import os
    for k, v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
        os.environ.setdefault(k, v)  # as test_api_core.run() does, before the app's config is imported
    from core import threat
    monkeypatch.setattr(threat, "ENABLED", True)
    threat._seen.clear()
    threat._blocked_ips.clear()
    yield
    threat._seen.clear()
    threat._blocked_ips.clear()


def as_dealer(tokens, ip="203.0.113.10", ua=APP_UA):
    return {**auth(tokens["a"]), **ua, "X-Forwarded-For": ip}


def with_governance(monkeypatch, scenario):
    async def wrapped(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        return await scenario(api, tokens, db)
    return run(monkeypatch, wrapped)


def test_normal_use_raises_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        for _ in range(30):
            assert (await api.get("/api/submissions/my", headers=as_dealer(tokens))).status_code == 200
        return await db.security_events.count_documents({})

    assert with_governance(monkeypatch, scenario) == 0


def test_honeypot_locks_the_account_until_an_admin_unlocks_it(monkeypatch):
    async def scenario(api, tokens, db):
        trap = (await api.get("/api/internal/users/export", headers=as_dealer(tokens))).status_code
        after = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        signin = await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})
        locked_me = (await api.get("/api/auth/me", headers=auth(signin.json()["token"]))).status_code
        console = (await api.get("/api/operations/security", headers=auth(tokens["admin"]))).json()
        await api.post("/api/operations/security/users/ua/unlock", headers=auth(tokens["admin"]))
        fresh = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).json()
        unlocked = (await api.get("/api/auth/me", headers=auth(fresh["token"]))).status_code
        audited = await db.audit_events.count_documents({"event": "security.unlock"})
        return trap, after, locked_me, console, unlocked, audited

    trap, after, locked_me, console, unlocked, audited = with_governance(monkeypatch, scenario)
    assert trap == 404                        # the trap looks like nothing
    assert after == 401 and locked_me == 401  # signed out everywhere and locked, even after signing in again
    ev = console["events"][0]
    assert ev["signal"] == "honeypot" and ev["severity"] == "critical" and ev["user_id"] == "ua"
    assert console["summary"]["locked_users"] == 1
    assert unlocked == 200 and audited == 1


def test_probing_other_records_signs_out_and_holds(monkeypatch):
    async def scenario(api, tokens, db):
        codes = [(await api.get(f"/api/submissions/00000000-0000-4000-8000-{i:012d}", headers=as_dealer(tokens))).status_code
                 for i in range(20)]
        held = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        ev = await db.security_events.find_one({"signal": "probing"}, {"_id": 0})
        await api.post("/api/operations/security/users/ua/release", headers=auth(tokens["admin"]))
        fresh = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).json()
        released = (await api.get("/api/auth/me", headers=auth(fresh["token"]))).status_code
        return codes, held, ev, released

    codes, held, ev, released = with_governance(monkeypatch, scenario)
    assert set(codes) == {404} and held == 401   # signed out everywhere (high severity)
    assert ev and ev["severity"] == "high" and "signed out" in ev["action"]
    assert released == 200


def test_script_or_ai_agent_user_agent_is_held(monkeypatch):
    async def scenario(api, tokens, db):
        bot = {"User-Agent": "Mozilla/5.0 (compatible; GPTBot/1.2)"}
        first = (await api.get("/api/submissions/my", headers=as_dealer(tokens, ua=bot))).status_code
        second = (await api.get("/api/submissions/my", headers=as_dealer(tokens))).status_code
        return first, second, await db.security_events.find_one({"signal": "automation"}, {"_id": 0})

    first, second, ev = with_governance(monkeypatch, scenario)
    assert first == 200 and second == 429 and ev["severity"] == "medium"


def test_anonymous_scanner_is_blocked_by_address(monkeypatch):
    async def scenario(api, tokens, db):
        scan = {"X-Forwarded-For": "198.51.100.66", "User-Agent": "curl/8.0"}
        await api.get("/api/debug/config", headers=scan)
        blocked = (await api.get("/api/app-config", headers=scan)).status_code
        other = (await api.get("/api/app-config", headers={"X-Forwarded-For": "198.51.100.67"})).status_code
        await api.post("/api/operations/security/addresses/198.51.100.66/release", headers=auth(tokens["admin"]))
        released = (await api.get("/api/app-config", headers=scan)).status_code
        robots = (await api.get("/robots.txt")).text
        return blocked, other, released, robots

    blocked, other, released, robots = with_governance(monkeypatch, scenario)
    assert blocked == 429 and other == 200 and released == 200
    assert "Disallow: /api/internal/" in robots


def test_security_console_is_admin_only(monkeypatch):
    async def scenario(api, tokens, db):
        return [(await api.request(m, u, headers=as_dealer(tokens))).status_code for m, u in (
            ("GET", "/api/operations/security"), ("POST", "/api/operations/security/users/ub/unlock"),
            ("POST", "/api/operations/security/addresses/1.2.3.4/release"))]

    assert with_governance(monkeypatch, scenario) == [403, 403, 403]
