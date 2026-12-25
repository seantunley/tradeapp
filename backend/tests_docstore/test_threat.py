"""Threat detection (core/threat.py): bots and AI agents working through the API are spotted and slowed down, people
using the app normally are not, state stays bounded under a flood, nothing is restricted without its record, and
observe mode (the default) restricts nobody. The console's own rules are in test_security_console.py."""
import asyncio
import time
import uuid

import pytest
from test_api_core import RECENT, URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

APP_UA = {"User-Agent": "Mozilla/5.0 (iPhone) TradeApp"}
BOT_UA = {"User-Agent": "Mozilla/5.0 (compatible; GPTBot/1.2)"}
CONFIRM = {"reason": "Investigating finding"}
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
    monkeypatch.setattr(threat, "MODE", "enforce")  # observe, the default, is tested on its own
    for d in (threat._seen, threat._blocked):
        d.clear()
    threat._state.update(swept=0.0, minute=0, written=0, urgent=0, dropped={})
    yield
    for d in (threat._seen, threat._blocked):
        d.clear()


def as_dealer(tokens, ip="203.0.113.10", ua=APP_UA):
    return {**auth(tokens["a"]), **ua, "X-Forwarded-For": ip}


def with_governance(monkeypatch, scenario):
    async def wrapped(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        return await scenario(api, tokens, db)
    return run(monkeypatch, wrapped)


def passkey(sub, age=0, amr=("hwk",), **claims):
    """A session token as passkey sign-in (#80) issues it: `auth_time` and `amr` claims, signed `age` seconds ago."""
    import jwt
    from core.config import JWT_SECRET
    now = time.time()
    claims.setdefault("sv", 0)  # the account's session generation (#83): 0 until its sessions are first ended
    return jwt.encode({"sub": sub, "role": "admin", "iat": now, "exp": now + 3600, "auth_time": now - age,
                       "amr": list(amr), **claims}, JWT_SECRET, algorithm="HS256")


def strong(sub="adm", **k):
    """Headers for a security operator signed in with a passkey just now."""
    return auth(passkey(sub, **k))


async def sign_in(api, email="a@example.com"):
    return (await api.post("/api/auth/login", json={"email": email, "password": "Correct-Horse-1"})).json()["token"]


async def me_after_sign_in(api, email="a@example.com"):
    """Signing in again, then asking who I am: a locked or held account is refused at sign-in itself (#80's
    account_refusal under the row lock), else at the next request. Either way, the status the account gets."""
    login = await api.post("/api/auth/login", json={"email": email, "password": "Correct-Horse-1"})
    if login.status_code != 200:
        return login.status_code
    return (await api.get("/api/auth/me", headers=auth(login.json()["token"]))).status_code


# ----------------------------------------------------------------------------- people are left alone

def test_normal_use_raises_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        for _ in range(30):
            assert (await api.get("/api/submissions/my", headers=as_dealer(tokens))).status_code == 200
        return await db.security_events.count_documents({})

    assert with_governance(monkeypatch, scenario) == 0


def test_backup_console_reaches_its_access_checks_without_triggering_a_lock(monkeypatch):
    monkeypatch.delenv("BACKUP_NOC", raising=False)

    async def scenario(api, tokens, db):
        admin = {**auth(tokens["admin"]), **APP_UA}
        for path in ("pulse", "overview"):
            response = await api.get("/api/backups/" + path, headers=admin)
            assert response.status_code == 200 and response.json() == {"enabled": False}
            assert "no-store" in response.headers["cache-control"]
        assert (await api.get("/api/backups/logs?source=web", headers=admin)).status_code == 503
        assert (await api.post("/api/backups/export", json={}, headers=admin)).status_code == 503
        body = {"action": "verify", "reason": "exercise"}
        assert (await api.post("/api/backups/controls", json=body, headers=as_dealer(tokens))).status_code == 403
        assert (await api.get("/api/backups/pulse", headers=as_dealer(tokens))).status_code == 403
        assert (await api.get("/api/auth/me", headers=admin)).status_code == 200
        assert await db.security_events.count_documents({"signal": "honeypot"}) == 0

    with_governance(monkeypatch, scenario)


@pytest.mark.parametrize("method,path", [
    ("GET", "/api/backup"), ("GET", "/api/backup.sql"), ("GET", "/api/backups/unknown"),
    ("GET", "/api/backups/pulse/extra"), ("POST", "/api/backups/pulse"),
])
def test_backup_decoys_remain_active(monkeypatch, method, path):
    async def scenario(api, tokens, db):
        response = await api.request(method, path, headers=as_dealer(tokens))
        assert response.status_code == 404
        assert await db.security_events.count_documents({"signal": "honeypot", "user_id": "ua"}) == 1

    with_governance(monkeypatch, scenario)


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
        locked_me = await me_after_sign_in(api)
        console = (await api.get("/api/operations/security", headers=auth(tokens["admin"]))).json()
        await api.post("/api/operations/security/users/ua/unlock", headers=strong(), json=CONFIRM)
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


def test_a_scripted_walk_of_the_feed_is_stopped_and_a_dealer_is_not(monkeypatch):
    """#897: in enforce mode a script opening every car, one after another, is refused once it passes what a person
    could read (breadth), with one finding; a dealer at the same office address carries on."""
    async def scenario(api, tokens, db):
        ids = [str(uuid.uuid4()) for _ in range(200)]
        await db.submissions.insert_many([{"id": i, "reference": f"TA-{n}", "dealership_id": "DA", "dealer_id": "ua",
                                           "status": "pending", "vin": f"WVWZZZ1KZAW{n:06d}", "year": 2020,
                                           "make_name": "VW", "model_name": "Polo",
                                           "created_at": "2026-11-01T00:00:00+00:00"} for n, i in enumerate(ids)])
        walk = [(await api.get(f"/api/submissions/{i}", headers=as_dealer(tokens))).status_code for i in ids]
        colleague = {**auth(tokens["b"]), **APP_UA, "X-Forwarded-For": "203.0.113.10"}
        dealer = (await api.get("/api/submissions/my", headers=colleague)).status_code
        events = await db.security_events.find({"signal": "breadth"}, {"_id": 0, "severity": 1, "action": 1}).to_list(10)
        return walk, dealer, events

    walk, dealer, events = with_governance(monkeypatch, scenario)
    first_refused = walk.index(429)
    assert set(walk[:first_refused]) == {200} and set(walk[first_refused:]) == {429}
    assert first_refused <= 150          # stopped by the breadth limit, long before the whole feed is read
    assert dealer == 200                 # per account: the office address isn't blocked
    assert len(events) == 1 and events[0]["severity"] == "medium" and events[0]["action"].startswith("throttled")


def test_probing_is_throttled_not_signed_out(monkeypatch):
    async def scenario(api, tokens, db):
        codes = [(await api.get(f"/api/submissions/00000000-0000-4000-8000-{i:012d}", headers=as_dealer(tokens))).status_code
                 for i in range(20)]
        throttled = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        new_session = (await api.get("/api/auth/me", headers=auth(await sign_in(api)))).status_code
        same_address = (await api.get("/api/app-config", headers={"X-Forwarded-For": "203.0.113.10"})).status_code
        ev = await db.security_events.find_one({"signal": "probing"}, {"_id": 0})
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        await api.post("/api/operations/security/users/ua/release", headers=strong(), json=CONFIRM)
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
        held = await me_after_sign_in(api)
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
                                    headers=strong(), json={"reason": " "})).status_code
        await api.post("/api/operations/security/addresses/198.51.100.66/release", headers=strong(), json=CONFIRM)
        released = (await api.get("/api/app-config", headers=scan)).status_code
        robots = (await api.get("/robots.txt")).text
        return blocked, other, colleague, login, no_reason, released, robots

    blocked, other, colleague, login, no_reason, released, robots = with_governance(monkeypatch, scenario)
    assert blocked == 429 and other == 200 and released == 200
    assert colleague == 200 and login == 200  # a shared address never blocks the people signed in behind it
    assert no_reason == 422
    assert "Disallow: /api/internal/" in robots


# ----------------------------------------------------------------------------- bounded under a flood

def test_photo_links_count_for_the_person_not_the_office_they_share(monkeypatch):
    """M42 of #1499: a photo or PDF link carries a signed grant, not a session, and was counted against the office's
    address: three busy dealers there would have cut everyone's pictures off."""
    async def scenario(api, tokens, db):
        from core import threat
        from core.auth import sign_photo_grant
        monkeypatch.setattr(threat, "LIMITS", {**threat.LIMITS, "rate": 6, "probing": 50})
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua", "status": "pending",
                                         "created_at": RECENT})
        office = {**APP_UA, "X-Forwarded-For": "203.0.113.10"}

        def link(car, person):
            path = f"/api/submissions/{car}/photos/" + "0" * 32
            return path, sign_photo_grant(path, {"sv": 0}, {"id": person})

        async def photo(path, token):
            return (await api.get(path, params={"access_token": token}, headers=office)).status_code

        async def signed_out():
            return (await api.get("/api/app-config", headers=office)).status_code
        mine, other = link("sub-a", "ua"), link("sub-b", "ub")
        assert [await photo(*mine) for _ in range(6)] == [404] * 6  # a good link to a photo that isn't there
        assert list(threat._blocked) == ["ua"]  # that person is asked to wait, on every kind of request
        assert await photo(*mine) == 429
        assert (await api.get("/api/submissions/my", headers=as_dealer(tokens))).status_code == 429
        assert await photo(*other) == 404 and await signed_out() == 200  # nobody else in the office is
        found = await db.security_events.find({}, {"_id": 0, "signal": 1, "user_id": 1}).to_list(None)
        assert found == [{"signal": "rate", "user_id": "ua"}]
        # Nobody can count against, or use, another person's name: only a link this server signed does either.
        threat._blocked.clear()
        threat._seen.clear()
        forged = other[0], ".".join((*other[1].split(".")[:2], "A" * 43))
        assert [await photo(*forged) for _ in range(6)] == [401] * 6
        assert list(threat._blocked) == ["ip:203.0.113.10"]
        assert await photo(*forged) == 429 and await signed_out() == 429  # a forged link doesn't pass a blocked address
        assert await photo(*other) == 404  # a person signed in there still does

    with_governance(monkeypatch, scenario)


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


def test_a_critical_flood_is_bounded_and_what_is_dropped_is_recorded(monkeypatch):
    """Writes are capped a minute, critical and high far higher than low and medium, so a flood of distinct tripwire
    keys can't write unbounded rows. Nothing dropped goes unrecorded: the first drop is logged as an error at once, and
    the next request after the minute rolls over writes one durable "dropped" finding with the count per signal."""
    from core import threat
    monkeypatch.setattr(threat, "MAX_EVENTS_PER_MINUTE", 3)
    monkeypatch.setattr(threat, "MAX_URGENT_PER_MINUTE", 4)
    errors = []
    monkeypatch.setattr(threat.logger, "error", lambda *a, **k: errors.append(a))
    clock = [time.time() // 60 * 60 + 1]  # fixed, early in a minute, so the minute can't roll over by itself
    import types
    monkeypatch.setattr(threat, "time", types.SimpleNamespace(time=lambda: clock[0]))

    async def scenario(api, tokens, db):
        for n in range(5):  # low: 3 written, 2 dropped
            await threat.act(db, {"path": "/api/x", "ip": "10.0.0.1", "actor": {"id": f"u{n}", "role": "dealer"}},
                             f"u{n}", "automation")
        for n in range(50):  # critical, each from a new address: 4 written (and blocked), 46 dropped
            await api.get("/api/internal/x", headers={"X-Forwarded-For": f"198.51.100.{n}"})
        blocked = [(await api.get("/api/app-config", headers={"X-Forwarded-For": f"198.51.100.{n}"})).status_code
                   for n in range(50)].count(429)
        logged_at_once = len(errors)
        clock[0] += 60  # the minute rolls over; any request (no new finding needed) writes the counts
        await api.get("/api/app-config", headers={"X-Forwarded-For": "192.0.2.1"})
        counts = {s: await db.security_events.count_documents({"signal": s}) for s in ("automation", "honeypot", "dropped")}
        return counts, blocked, logged_at_once, await db.security_events.find_one({"signal": "dropped"}, {"_id": 0})

    counts, blocked, logged_at_once, dropped = with_governance(monkeypatch, scenario)
    assert counts == {"automation": 3, "honeypot": 4, "dropped": 1} and blocked == 4  # unrecorded is not acted on
    assert dropped["dropped"] == {"automation": 2, "honeypot": 46} and dropped["dropped_total"] == 48
    assert dropped["status"] == "open" and dropped["severity"] == "high"
    assert logged_at_once == 2 and len(errors) == 3  # one per signal at once, one when recorded


def test_a_repeated_tripwire_is_one_finding_a_window(monkeypatch):
    async def scenario(api, tokens, db):
        for _ in range(10):
            await api.get("/api/internal/x", headers={"X-Forwarded-For": "198.51.100.9"})
        return await db.security_events.count_documents({})

    assert with_governance(monkeypatch, scenario) == 1


def test_no_restriction_without_its_record(monkeypatch):
    """The finding is written first and the lock commits with it: if the finding can't be stored, nobody is locked."""
    async def scenario(api, tokens, db):
        import docstore
        real = docstore.Collection.insert_one

        async def failing(self, doc, *a, **k):
            if self.name == "security_events":
                raise RuntimeError("events table unavailable")
            return await real(self, doc, *a, **k)

        monkeypatch.setattr(docstore.Collection, "insert_one", failing)
        trap = (await api.get("/api/internal/x", headers=as_dealer(tokens))).status_code
        monkeypatch.setattr(docstore.Collection, "insert_one", real)
        me = (await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code
        return trap, me, await db.users.find_one({"id": "ua"}, {"_id": 0})

    trap, me, user = with_governance(monkeypatch, scenario)
    assert trap == 404 and me == 200 and not user.get("security_locked_at") and not user.get("sessions_valid_from")


def test_observe_mode_records_but_restricts_nobody(monkeypatch):
    from core import threat
    monkeypatch.setattr(threat, "MODE", "observe")

    async def scenario(api, tokens, db):
        await api.get("/api/internal/users/export", headers=as_dealer(tokens))
        for i in range(20):
            await api.get(f"/api/submissions/00000000-0000-4000-8000-{i:012d}", headers=as_dealer(tokens, ua=BOT_UA))
        await api.get("/api/debug/config", headers={"X-Forwarded-For": "198.51.100.66"})
        codes = [(await api.get("/api/auth/me", headers=as_dealer(tokens))).status_code,
                 (await api.get("/api/app-config", headers={"X-Forwarded-For": "198.51.100.66"})).status_code]
        events = await db.security_events.find({}, {"_id": 0, "signal": 1, "action": 1}).to_list(None)
        return codes, events, await db.users.find_one({"id": "ua"}, {"_id": 0})

    codes, events, user = with_governance(monkeypatch, scenario)
    assert codes == [200, 200] and not user.get("security_locked_at") and not user.get("security_hold_until")
    assert {e["signal"] for e in events} >= {"honeypot", "probing"}
    assert all(e["action"].startswith("observed only") for e in events if e["signal"] in ("honeypot", "probing"))
