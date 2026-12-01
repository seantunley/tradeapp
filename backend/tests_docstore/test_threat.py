"""Threat detection (core/threat.py): bots and AI agents working through the API are spotted and slowed down, people
using the app normally are not, state stays bounded under a flood, and the Operations console's actions are
confirmed, audited with the change, and can't lock out the last admin."""
import asyncio
import time
import uuid

import pytest
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

APP_UA = {"User-Agent": "Mozilla/5.0 (iPhone) TradeAPP"}
BOT_UA = {"User-Agent": "Mozilla/5.0 (compatible; GPTBot/1.2)"}
CONFIRM = {"reason": "Investigating finding", "password": "Correct-Horse-1"}
REAL_APPS = [
    "okhttp/4.12.0",  # React Native fetch on Android
    "Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/AP2A.240805.005)",
    "TradeAPP/42 CFNetwork/1568.100.1 Darwin/24.0.0",  # the iOS app
    "Expo/2.32.13 CFNetwork/1568.100.1 Darwin/24.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
]


@pytest.fixture(autouse=True)
def detection_on(monkeypatch):
    import os
    for k, v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
        os.environ.setdefault(k, v)  # as test_api_core.run() does, before the app's config is imported
    from core import threat
    monkeypatch.setattr(threat, "ENABLED", True)
    for d in (threat._seen, threat._blocked):
        d.clear()
    threat._state.update(swept=0.0, minute=0, written=0, dropped=0)
    yield
    for d in (threat._seen, threat._blocked):
        d.clear()


def as_dealer(tokens, ip="203.0.113.10", ua=APP_UA):
    return {**auth(tokens["a"]), **ua, "X-Forwarded-For": ip}


def with_governance(monkeypatch, scenario):
    async def wrapped(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        return await scenario(api, tokens, db)
    return run(monkeypatch, wrapped)


def passkey(sub, age=0):
    """A session token as passkey sign-in (#80) issues it: `auth_time` and `amr` claims, signed `age` seconds ago."""
    import jwt
    from core.config import JWT_SECRET
    now = time.time()
    return jwt.encode({"sub": sub, "role": "admin", "iat": now, "exp": now + 3600, "auth_time": now - age,
                       "amr": ["hwk"]}, JWT_SECRET, algorithm="HS256")


async def sign_in(api, email="a@example.com"):
    return (await api.post("/api/auth/login", json={"email": email, "password": "Correct-Horse-1"})).json()["token"]


# ----------------------------------------------------------------------------- people are left alone

def test_normal_use_raises_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        for _ in range(30):
            assert (await api.get("/api/submissions/my", headers=as_dealer(tokens))).status_code == 200
        return await db.security_events.count_documents({})

    assert with_governance(monkeypatch, scenario) == 0


def test_real_app_user_agents_raise_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        codes = [(await api.get("/api/submissions/my", headers=as_dealer(tokens, ua={"User-Agent": ua}))).status_code
                 for ua in REAL_APPS for _ in range(3)]
        held = (await db.users.find_one({"id": "ua"}, {"_id": 0, "security_hold_until": 1})) or {}
        return codes, await db.security_events.count_documents({}), held

    codes, events, held = with_governance(monkeypatch, scenario)
    assert set(codes) == {200} and events == 0 and not held.get("security_hold_until")


def test_legitimate_bulk_flows_raise_nothing(monkeypatch):
    """A manager working through the stock list and opening every one of 120 vehicles, and an admin reading across
    dealerships, are busy people, not agents."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        ids = [str(uuid.uuid4()) for _ in range(120)]
        await db.submissions.insert_many([{"id": i, "reference": f"TA-{n}", "dealership_id": "DA", "dealer_id": "ua",
                                           "status": "pending", "vin": f"WVWZZZ1KZAW{n:06d}", "year": 2020,
                                           "make_name": "VW", "model_name": "Polo",
                                           "created_at": "2026-11-01T00:00:00+00:00"} for n, i in enumerate(ids)])
        codes = []
        for n, i in enumerate(ids):
            if n % 3 == 0:
                codes.append((await api.get("/api/stock", headers=as_dealer(tokens))).status_code)
            codes.append((await api.get(f"/api/submissions/{i}", headers=as_dealer(tokens))).status_code)
        admin = {**auth(tokens["admin"]), **APP_UA}
        codes += [(await api.get(f"/api/submissions/{i}", headers=admin)).status_code for i in ids]
        return set(codes), await db.security_events.count_documents({})

    assert with_governance(monkeypatch, scenario) == ({200}, 0)


# ----------------------------------------------------------------------------- what is acted on, and how

def test_honeypot_locks_the_account_until_an_admin_unlocks_it(monkeypatch):
    async def scenario(api, tokens, db):
        trap = (await api.get("/api/internal/users/export", headers=as_dealer(tokens))).status_code
        after = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        locked_me = (await api.get("/api/auth/me", headers=auth(await sign_in(api)))).status_code
        console = (await api.get("/api/operations/security", headers=auth(tokens["admin"]))).json()
        await api.post("/api/operations/security/users/ua/unlock", headers=auth(tokens["admin"]), json=CONFIRM)
        unlocked = (await api.get("/api/auth/me", headers=auth(await sign_in(api)))).status_code
        audit = await db.audit_events.find_one({"event": "security.unlock"}, {"_id": 0})
        stored = await db.security_events.find_one({}, {"_id": 0})
        return trap, after, locked_me, console, unlocked, audit, stored

    trap, after, locked_me, console, unlocked, audit, stored = with_governance(monkeypatch, scenario)
    assert trap == 404                        # the trap looks like nothing
    assert after == 401 and locked_me == 401  # signed out everywhere and locked, even after signing in again
    ev = console["events"][0]
    assert ev["signal"] == "honeypot" and ev["severity"] == "critical" and ev["user_id"] == "ua"
    assert ev["email"] == "a@example.com" and "email" not in stored  # looked up for the console, never kept
    assert console["summary"]["locked_users"] == 1
    assert unlocked == 200 and audit["details"]["reason"] == CONFIRM["reason"]


def test_probing_is_throttled_not_signed_out(monkeypatch):
    async def scenario(api, tokens, db):
        codes = [(await api.get(f"/api/submissions/00000000-0000-4000-8000-{i:012d}", headers=as_dealer(tokens))).status_code
                 for i in range(20)]
        throttled = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        new_session = (await api.get("/api/auth/me", headers=auth(await sign_in(api)))).status_code
        same_address = (await api.get("/api/app-config", headers={"X-Forwarded-For": "203.0.113.10"})).status_code
        ev = await db.security_events.find_one({"signal": "probing"}, {"_id": 0})
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        await api.post("/api/operations/security/users/ua/release", headers=auth(tokens["admin"]), json=CONFIRM)
        released = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        return codes, throttled, new_session, same_address, ev, user, released

    codes, throttled, new_session, same_address, ev, user, released = with_governance(monkeypatch, scenario)
    assert set(codes) == {404} and throttled == 429 and new_session == 429  # refused before any handler runs
    assert same_address == 200                                               # nobody else at the address is
    assert ev["severity"] == "high" and ev["action"].startswith("throttled")
    assert not user.get("sessions_valid_from") and not user.get("security_hold_until")  # not signed out, not held
    assert released == 200


def test_ai_agent_user_agent_alone_is_only_recorded(monkeypatch):
    async def scenario(api, tokens, db):
        codes = [(await api.get("/api/submissions/my", headers=as_dealer(tokens, ua=BOT_UA))).status_code for _ in range(5)]
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        return codes, await db.security_events.find({}, {"_id": 0}).to_list(None), user

    codes, events, user = with_governance(monkeypatch, scenario)
    assert set(codes) == {200} and not user.get("security_hold_until")
    assert len(events) == 1 and events[0]["severity"] == "low" and events[0]["action"].startswith("recorded")


def test_ai_agent_that_also_probes_is_held_on_every_server(monkeypatch):
    async def scenario(api, tokens, db):
        for i in range(20):
            await api.get(f"/api/submissions/00000000-0000-4000-8000-{i:012d}", headers=as_dealer(tokens, ua=BOT_UA))
        from core import threat
        threat._blocked.clear()  # another server, which never saw the throttle
        held = (await api.get("/api/auth/me", headers=auth(await sign_in(api)))).status_code
        return held, await db.security_events.find_one({"signal": "probing"}, {"_id": 0})

    held, ev = with_governance(monkeypatch, scenario)
    assert held == 429 and ev["severity"] == "high" and "held 15 minutes" in ev["action"]


def test_anonymous_scanner_is_blocked_by_address_but_people_there_are_not(monkeypatch):
    async def scenario(api, tokens, db):
        scan = {"X-Forwarded-For": "198.51.100.66", "User-Agent": "curl/8.0"}
        await api.get("/api/debug/config", headers=scan)
        blocked = (await api.get("/api/app-config", headers=scan)).status_code
        other = (await api.get("/api/app-config", headers={"X-Forwarded-For": "198.51.100.67"})).status_code
        colleague = (await api.get("/api/auth/me", headers=as_dealer(tokens, ip="198.51.100.66"))).status_code
        login = (await api.post("/api/auth/login", headers={"X-Forwarded-For": "198.51.100.66"},
                                json={"email": "a@example.com", "password": "Correct-Horse-1"})).status_code
        no_reason = (await api.post("/api/operations/security/addresses/198.51.100.66/release",
                                    headers=auth(tokens["admin"]), json={"reason": " "})).status_code
        await api.post("/api/operations/security/addresses/198.51.100.66/release", headers=auth(tokens["admin"]), json=CONFIRM)
        released = (await api.get("/api/app-config", headers=scan)).status_code
        robots = (await api.get("/robots.txt")).text
        return blocked, other, colleague, login, no_reason, released, robots

    blocked, other, colleague, login, no_reason, released, robots = with_governance(monkeypatch, scenario)
    assert blocked == 429 and other == 200 and released == 200
    assert colleague == 200 and login == 200  # a shared address never blocks the people signed in behind it
    assert no_reason == 422
    assert "Disallow: /api/internal/" in robots


# ----------------------------------------------------------------------------- bounded under a flood

def test_state_stays_bounded_under_high_cardinality(monkeypatch):
    from core import threat
    monkeypatch.setattr(threat, "MAX_KEYS", 50)
    now = time.time()
    for n in range(500):  # many addresses (a distributed scan)
        threat.signals({"path": "/api/x", "ip": f"10.0.{n // 250}.{n % 250}"}, f"ip:10.0.{n}", 404, now)
        threat.block(f"ip:10.1.0.{n}", 60, now)
    assert len(threat._seen) <= 50 and len(threat._blocked) <= 50
    ctx = {"path": "", "ip": "10.9.9.9", "actor": {"id": "u1", "role": "dealer"}}
    for n in range(2000):  # one key walking many records, as fast as it can
        ctx["path"] = f"/api/submissions/00000000-0000-4000-8000-{n:012d}"
        threat.signals(ctx, "u1", 404, now)
    w = threat._seen["u1"]
    assert len(w["ids"]) <= threat.LIMITS["breadth"] and len(w["req"]) <= threat.LIMITS["rate"]
    assert len(w["deny"]) <= threat.LIMITS["probing"]
    threat.sweep(now + threat.WINDOW_S + 61)  # idle windows and expired blocks go on the schedule
    assert not threat._seen and not threat._blocked
    assert threat.mask_ip("203.0.113.10") == "203.0.113.x" and threat.mask_ip("2001:db8:1:2::5") == "2001:db8:1:x"


def test_a_flood_of_findings_is_capped(monkeypatch):
    from core import threat
    monkeypatch.setattr(threat, "MAX_EVENTS_PER_MINUTE", 5)

    async def scenario(api, tokens, db):
        for n in range(20):
            await api.get("/api/internal/x", headers={"X-Forwarded-For": f"198.51.100.{n}"})
        blocked = [(await api.get("/api/app-config", headers={"X-Forwarded-For": f"198.51.100.{n}"})).status_code
                   for n in range(20)]
        return await db.security_events.count_documents({}), set(blocked)

    written, blocked = with_governance(monkeypatch, scenario)
    assert written == 5 and blocked == {429}  # every address still blocked; only the writes are capped


# ----------------------------------------------------------------------------- the console

def test_security_console_is_admin_only(monkeypatch):
    async def scenario(api, tokens, db):
        return [(await api.request(m, u, headers=as_dealer(tokens), json=CONFIRM)).status_code for m, u in (
            ("GET", "/api/operations/security"), ("POST", "/api/operations/security/users/ub/unlock"),
            ("POST", "/api/operations/security/addresses/1.2.3.4/release"))]

    assert with_governance(monkeypatch, scenario) == [403, 403, 403]


def test_overview_counts_are_exact_and_paged(monkeypatch):
    async def scenario(api, tokens, db):
        from datetime import datetime, timedelta, timezone
        t0 = datetime.now(timezone.utc)
        await db.security_events.insert_many([
            {"id": f"e{n}", "at": t0 - timedelta(seconds=n), "signal": "rate", "severity": "medium",
             "status": "open" if n % 2 else "closed", "path": "/api/x", "ip": "203.0.113.1"} for n in range(260)])
        h = auth(tokens["admin"])
        first = await api.get("/api/operations/security?limit=200", headers=h)
        nxt = first.json()["next_before"]
        second = (await api.get("/api/operations/security", params={"limit": 200, "before": nxt}, headers=h)).json()
        too_big = (await api.get("/api/operations/security?limit=500", headers=h)).status_code
        return first, second, too_big

    first, second, too_big = with_governance(monkeypatch, scenario)
    body = first.json()
    assert body["summary"]["events"] == 260 and body["summary"]["open"] == 130  # not capped at the page size
    assert len(body["events"]) == 200 and len(second["events"]) == 60 and second["next_before"] is None
    assert {e["id"] for e in body["events"]}.isdisjoint(e["id"] for e in second["events"])
    assert "no-store" in first.headers["cache-control"] and too_big == 422


def test_admin_actions_need_a_reason_and_a_recent_strong_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        h, url = auth(tokens["admin"]), "/api/operations/security/users/ua/sign-out"
        no_body = (await api.post(url, headers=h)).status_code
        blank = (await api.post(url, headers=h, json={"reason": "  ", "password": "Correct-Horse-1"})).status_code
        too_long = (await api.post(url, headers=h, json={**CONFIRM, "reason": "x" * 501})).status_code
        ask = await api.post(url, headers=h, json={"reason": "r"})
        wrong = await api.post(url, headers=h, json={"reason": "r", "password": "wrong-password"})
        ok = (await api.post(url, headers=h, json=CONFIRM)).status_code
        strong = (await api.post(url, headers=auth(passkey("adm")), json={"reason": "r"})).status_code
        old = (await api.post(url, headers=auth(passkey("adm", age=3600)), json={"reason": "r"})).status_code
        audited = await db.audit_events.count_documents({"event": "security.sign-out"})
        return no_body, blank, too_long, ask, wrong, ok, strong, old, audited

    no_body, blank, too_long, ask, wrong, ok, strong, old, audited = with_governance(monkeypatch, scenario)
    assert no_body == 422 and blank == 422 and too_long == 422
    assert ask.status_code == 403 and ask.json()["step_up"] == "password"
    assert wrong.status_code == 403 and wrong.json()["step_up"] == "password"
    assert ok == 200 and strong == 200 and old == 403 and audited == 2


def test_admins_are_protected(monkeypatch):
    async def scenario(api, tokens, db):
        h = auth(tokens["admin"])
        self_lock = (await api.post("/api/operations/security/users/adm/lock", headers=h, json=CONFIRM)).status_code
        await db.users.insert_one({"id": "adm2", "email": "admin2@example.com", "role": "admin", "active": True,
                                   "password_hash": (await db.users.find_one({"id": "adm"}))["password_hash"]})
        unforced = (await api.post("/api/operations/security/users/adm2/lock", headers=h, json=CONFIRM)).status_code
        signout = (await api.post("/api/operations/security/users/adm2/sign-out", headers=h, json=CONFIRM)).status_code
        # Both admins lock each other at the same moment: both are past sign-in and step-up before either starts its
        # transaction. One wins, and the last admin who can sign in stays.
        import docstore
        real_prepare, both_here, arrived = docstore.prepare, asyncio.Event(), []

        async def together(*a):
            arrived.append(1)
            if len(arrived) == 2:
                both_here.set()
            await asyncio.wait_for(both_here.wait(), 5)
            await real_prepare(*a)

        monkeypatch.setattr(docstore, "prepare", together)
        force = {"reason": "r", "force": True}
        race = await asyncio.gather(
            api.post("/api/operations/security/users/adm2/lock", headers=auth(passkey("adm")), json=force),
            api.post("/api/operations/security/users/adm/lock", headers=auth(passkey("adm2")), json=force))
        locked = await db.users.count_documents({"role": "admin", "security_locked_at": {"$nin": [None, ""]}})
        audited = await db.audit_events.count_documents({"event": "security.lock"})
        return self_lock, unforced, signout, sorted(r.status_code for r in race), locked, audited

    self_lock, unforced, signout, race, locked, audited = with_governance(monkeypatch, scenario)
    assert self_lock == 400 and unforced == 409 and signout == 409
    assert race == [200, 409] and locked == 1 and audited == 1  # never both


def test_concurrent_actions_and_stale_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        h = auth(tokens["admin"])
        both = await asyncio.gather(
            api.post("/api/operations/security/users/ua/lock", headers=h, json=CONFIRM),
            api.post("/api/operations/security/users/ua/sign-out", headers=h, json=CONFIRM))
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        audited = await db.audit_events.count_documents({"event": {"$in": ["security.lock", "security.sign-out"]}})
        await db.users.update_one({"id": "adm"}, {"$set": {"sessions_valid_from": time.time() + 1}})
        stale = (await api.post("/api/operations/security/users/ua/unlock", headers=h, json=CONFIRM)).status_code
        return [r.status_code for r in both], user, audited, stale

    both, user, audited, stale = with_governance(monkeypatch, scenario)
    assert both == [200, 200] and user["security_locked_at"] and user["sessions_valid_from"] and audited == 2
    assert stale == 401  # an admin session ended elsewhere can't act


def test_the_audit_record_commits_with_the_change(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        real = governance.record

        async def failing(event, *a, **k):
            if event.startswith("security."):
                raise RuntimeError("audit store unavailable")
            return await real(event, *a, **k)

        monkeypatch.setattr(governance, "record", failing)
        code = (await api.post("/api/operations/security/users/ua/lock", headers=auth(tokens["admin"]), json=CONFIRM)).status_code
        return code, await db.users.find_one({"id": "ua"}, {"_id": 0})

    code, user = with_governance(monkeypatch, scenario)
    assert code == 500 and not user.get("security_locked_at")  # no audit record, no lock
