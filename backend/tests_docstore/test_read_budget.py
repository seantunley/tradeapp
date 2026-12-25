"""Read budgets (#896, core/read_budget.py): a signed-in account past its hour's reads of one kind gets 429 with
Retry-After and one finding; real use stays far under; accounts are counted apart even behind one address; admins are
not counted; the window resets. Budgets are cut down in most tests so a walk past them takes a few requests."""
import time

import pytest
from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

APP_UA = {"User-Agent": "Mozilla/5.0 (iPhone) TradeApp"}
OFFICE = "203.0.113.10"
DIGEST = "0" * 32


@pytest.fixture(autouse=True)
def budgets_on(monkeypatch):
    import os
    for k, v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
        os.environ.setdefault(k, v)  # as test_api_core.run() does, before the app's config is imported
    from core import read_budget, threat
    monkeypatch.setattr(threat, "ENABLED", True)
    monkeypatch.setattr(read_budget, "MODE", "enforce")
    for d in (threat._seen, threat._blocked, read_budget._windows):
        d.clear()
    threat._state.update(swept=0.0, minute=0, written=0, urgent=0, dropped={})
    read_budget._swept[0] = 0.0
    yield
    for d in (threat._seen, threat._blocked, read_budget._windows):
        d.clear()


def small(monkeypatch, **budgets):
    from core import read_budget
    monkeypatch.setattr(read_budget, "BUDGETS", {**read_budget.BUDGETS, **budgets})


def scenario_with_governance(monkeypatch, scenario):
    async def wrapped(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await db.submissions.insert_one({"id": "sub-a", "reference": "TA-1", "dealership_id": "DA", "dealer_id": "ua",
                                         "status": "pending", "vin": "WVWZZZ1KZAW000002", "year": 2020,
                                         "make_name": "VW", "model_name": "Polo", "created_at": RECENT})
        return await scenario(api, tokens, db)
    return run(monkeypatch, wrapped)


def headers(tokens, who="a", ip=OFFICE):
    return {**auth(tokens[who]), **APP_UA, "X-Forwarded-For": ip}


def test_work_is_charged_to_verified_identities_even_when_addresses_change(monkeypatch):
    import json
    from core import read_budget
    meter = read_budget.RequestBudgets("enforce", json.dumps({kind: [1, 2] for kind in read_budget.WORK}))
    charge = meter.charge
    monkeypatch.setattr(meter, "charge", lambda user, method, path, now: charge(user, method, path, 12.5))
    monkeypatch.setattr(read_budget, "work_budgets", meter)

    async def scenario(api, tokens, db):
        from core.auth import sign_photo_grant
        path = "/api/submissions/sub-a/photos/" + DIGEST
        forged = await api.get(path, params={"access_token": "invalid"})
        grant = sign_photo_grant(path, {"sv": 0}, {"id": "ua"})
        photo = await api.get(path, params={"access_token": grant}, headers=APP_UA)
        denied = await api.get("/api/submissions/my", headers={**headers(tokens, ip="2001:db8::9"),
                                                              "X-Dealership-Id": "DB", "X-User-Id": "ub"})
        other = await api.get("/api/submissions/my", headers=headers(tokens, "b"))
        summary = await api.get("/api/operations/security", headers=headers(tokens, "admin"))
        return forged, photo, denied, other, summary

    forged, photo, denied, other, summary = scenario_with_governance(monkeypatch, scenario)
    assert forged.status_code == 401
    assert photo.status_code == 404  # valid grant, missing image
    assert denied.status_code == 429 and denied.headers["retry-after"] == "48"
    assert other.status_code == 200 and summary.json()["request_budgets"]["over_limit"] == 1
    assert meter.counts[("all", 1, "DA")] == meter.counts[("all", 1, "DB")] == 1


async def findings(db):
    return await db.security_events.find({"signal": "budget"}, {"_id": 0}).to_list(50)


def test_every_kind_has_its_paths():
    from core.read_budget import classify
    lists = ["/api/cover/submissions", "/api/submissions/my", "/api/history", "/api/stock", "/api/stock/export.csv",
             "/api/trading-desk/receiving", "/api/trading-desk/giving", "/api/trading-desk/deadlines",
             "/api/cover/mine", "/api/cover/received-batch", "/api/cover/declined-submissions",
             "/api/vin-reports/mine", "/api/dealer/home-analytics"]
    details = ["/api/submissions/abc-1", "/api/submissions/abc-1/media", "/api/submissions/abc-1/covers",
               "/api/cover/submissions/abc-1"]
    photos = ["/api/submissions/abc-1/photos/" + DIGEST, "/api/submissions/abc-1/panel-photos",
              "/api/submissions/abc-1/people/u-1/photos/" + DIGEST, "/api/submissions/photos", "/api/cover/thumbnails",
              "/api/cover/given/photos"]
    reports = ["/api/submissions/abc-1/valuation.pdf", "/api/submissions/abc-1/valuation-dealer-file.pdf",
               "/api/submissions/abc-1/reports", "/api/submissions/abc-1/reports/vin.pdf",
               "/api/cover/submissions/abc-1/trust-report.pdf", "/api/kredo/cartrust/pdf/abc-1",
               "/api/vin-reports/ord-1", "/api/vin-reports/ord-1/pdf"]
    polls = ["/api/changes", "/api/cover/submissions/abc-1/history-arriving", "/api/submissions/abc-1/market-values",
             "/api/kredo/cartrust/status/abc-1", "/api/vin-reports/request/r-1", "/api/vin-reports/available",
             "/api/auth/me", "/api/partner/v1/vehicles", "/api/submissions/abc-1/deal-log"]
    for kind, paths in (("lists", lists), ("details", details), ("photos", photos), ("reports", reports),
                        (None, polls)):
        assert [classify(p) for p in paths] == [kind] * len(paths), (kind, paths)


def test_private_vehicle_pages_count_as_reads_and_only_exports_and_refusals_hit_the_trail(monkeypatch):
    from core import auth as sessions
    from core.read_budget import classify

    path = "/api/vehicle-page"
    assert classify(path, "POST") == "lists"
    assert classify(path + "/other", "POST") is None
    assert classify("/api/submissions/my", "POST") is None
    assert classify(path, "PUT") is None
    small(monkeypatch, lists=3)
    writes = []
    original = sessions._session_from_token

    async def track(*args, **kwargs):
        writes.append(kwargs["writing"])
        return await original(*args, **kwargs)

    monkeypatch.setattr(sessions, "_session_from_token", track)

    async def scenario(api, tokens, db):
        events = {"event": "api.request", "path": path}
        for body in ({"q": "private"}, {"history": True, "offset": 40}):
            assert (await api.post(path, headers=headers(tokens), json=body)).status_code == 200
        assert writes == [False, False]
        assert await db.audit_events.count_documents(events) == 0
        export = await api.post(path, headers=headers(tokens), json={"history": True, "export": True})
        assert export.status_code == 200
        assert await db.audit_events.count_documents(events) == 1
        assert (await api.post(path, headers=headers(tokens), json={})).status_code == 429
        assert (await api.post(path, headers=headers(tokens, "admin"), json={})).status_code == 403
        assert await db.audit_events.count_documents(events) == 2

    scenario_with_governance(monkeypatch, scenario)


def test_recon_reads_are_private_budgeted_and_only_writes_and_refusals_hit_trail(monkeypatch):
    from core import read_budget
    from datetime import datetime, timedelta, timezone
    from services import recon_research
    monkeypatch.setattr(recon_research, "_key", lambda: "")
    estimate, status, research = ("/api/recon/" + op for op in ("estimate", "status", "research"))
    assert read_budget.classify(estimate, "POST") == "details"
    assert read_budget.classify(status, "POST") is None
    assert not read_budget.body_read("PUT", estimate) and not read_budget.body_read("POST", research)
    assert not read_budget.body_read("POST", estimate + "/other")
    small(monkeypatch, details=1)

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        await db.recon_research.insert_many([
            dict(id=k * 64, dealership_id=dealer, status=state, expires_at=(now + timedelta(minutes=m)).isoformat())
            for k, dealer, state, m in (("a", "DA", "pending", 5), ("b", "DB", "pending", 5),
                                        ("c", "DA", "pending", -1), ("d", "DA", "review", 5))])
        body = {"vehicle": {"make": "Renault", "model": "Duster"}, "marks": []}
        h = headers(tokens)
        assert (await api.post(estimate, headers=h, json=body)).status_code == 200
        assert (await api.post(estimate, headers=h, json=body)).status_code == 429
        for keys, pending in [("abcd", True), ("bcd", False), ("e", False)]:
            reply = await api.post(status, headers=h, json={"ids": [k * 64 for k in keys]})
            assert reply.json() == {"pending": pending}
        for bad in [[], ["x"], ["a" * 64] * 82]:
            assert (await api.post(status, headers=h, json={"ids": bad})).status_code == 422
        for path in (estimate, status):
            assert not await db.audit_events.count_documents({"event": "api.request", "path": path})
        assert (await api.post(status, headers=headers(tokens, "admin"), json={"ids": ["a" * 64]})).status_code == 403
        assert (await api.post(research, headers=h, json=body)).status_code == 200
        for path in (research, status):
            assert await db.audit_events.count_documents({"event": "api.request", "path": path}) == 1

    scenario_with_governance(monkeypatch, scenario)


def test_a_walk_past_the_budget_is_refused_and_recorded_once(monkeypatch):
    small(monkeypatch, lists=5)

    async def scenario(api, tokens, db):
        codes, last = [], None
        for _ in range(9):
            last = await api.get("/api/submissions/my", headers=headers(tokens))
            codes.append(last.status_code)
        other_kind = await api.get("/api/submissions/sub-a", headers=headers(tokens))  # another kind: its own budget
        return codes, last, other_kind.status_code, await findings(db)

    codes, last, other, events = scenario_with_governance(monkeypatch, scenario)
    assert codes == [200] * 5 + [429] * 4 and other == 200
    assert 1 <= int(last.headers["retry-after"]) <= 3600
    assert last.json()["detail"].startswith("Too many requests. Try again in")
    assert len(events) == 1
    e = events[0]
    assert (e["kind"], e["budget"], e["user_id"], e["role"], e["severity"]) == ("lists", 5, "ua", "dealer", "medium")
    assert "429" in e["action"]


def test_observe_mode_records_but_refuses_nobody(monkeypatch):
    from core import read_budget
    monkeypatch.setattr(read_budget, "MODE", "observe")
    small(monkeypatch, lists=3)

    async def scenario(api, tokens, db):
        codes = [(await api.get("/api/submissions/my", headers=headers(tokens))).status_code for _ in range(6)]
        return codes, await findings(db)

    codes, events = scenario_with_governance(monkeypatch, scenario)
    assert set(codes) == {200} and len(events) == 1 and events[0]["action"].startswith("observed only")


def test_a_normal_dealer_stays_under_the_default_budgets(monkeypatch):
    """Flicking through 200 cars an hour (record, photo links and covers each, plus 12 photos): 600 detail reads and
    2,400 photo reads, with the list refreshed every 30 seconds, is about 40% of the budgets."""
    from core import read_budget
    assert read_budget.BUDGETS == {"lists": 1200, "details": 1500, "photos": 6000, "reports": 120}

    async def scenario(api, tokens, db):
        h = headers(tokens)
        codes = []
        for n in range(200):
            if n % 2 == 0:
                codes.append((await api.get("/api/submissions/my", headers=h)).status_code)
            for path in ("/api/submissions/sub-a", "/api/submissions/sub-a/media", "/api/submissions/sub-a/covers"):
                codes.append((await api.get(path, headers=h)).status_code)
            codes += [(await api.get(f"/api/submissions/sub-a/photos/{DIGEST}", headers=h)).status_code
                      for _ in range(3)]  # (three of the twelve, to keep the test quick; the counter is the same)
        return codes, await findings(db), dict(read_budget._windows)

    codes, events, windows = scenario_with_governance(monkeypatch, scenario)
    assert 429 not in codes and events == []
    assert windows[("ua", "details")][1] == 600 and windows[("ua", "lists")][1] == 100


def test_two_dealers_behind_one_address_are_counted_apart(monkeypatch):
    small(monkeypatch, lists=3)

    async def scenario(api, tokens, db):
        a = [(await api.get("/api/submissions/my", headers=headers(tokens, "a"))).status_code for _ in range(5)]
        b = [(await api.get("/api/submissions/my", headers=headers(tokens, "b"))).status_code for _ in range(3)]
        again = (await api.get("/api/submissions/my", headers=headers(tokens, "b"))).status_code
        return a, b, again, [e["user_id"] for e in await findings(db)]

    a, b, again, who = scenario_with_governance(monkeypatch, scenario)
    assert a == [200] * 3 + [429] * 2  # the first dealer used the budget up ...
    assert b == [200] * 3 and again == 429  # ... the second, from the same address, had a whole one of their own
    assert sorted(who) == ["ua", "ub"]


def test_admins_are_not_counted(monkeypatch):
    small(monkeypatch, lists=2)

    async def scenario(api, tokens, db):
        codes = [(await api.get("/api/submissions/my", headers=headers(tokens, "admin"))).status_code
                 for _ in range(8)]
        return codes, await findings(db)

    codes, events = scenario_with_governance(monkeypatch, scenario)
    assert set(codes) == {200} and events == []


def test_photo_links_are_counted_to_the_account_that_holds_them(monkeypatch):
    """A photo or PDF link carries a grant in the query string, no Authorization header: still the account's reads."""
    small(monkeypatch, photos=3)

    async def scenario(api, tokens, db):
        from core.auth import sign_photo_grant
        path = f"/api/submissions/sub-a/photos/{DIGEST}"
        grant = sign_photo_grant(path, {"sv": 0}, {"id": "ua"})
        codes = [(await api.get(path, params={"access_token": grant}, headers={**APP_UA, "X-Forwarded-For": OFFICE}
                                )).status_code for _ in range(5)]
        other = (await api.get("/api/submissions/sub-b/photos/" + DIGEST, headers=headers(tokens, "b"))).status_code
        return codes, other, await findings(db)

    codes, other, events = scenario_with_governance(monkeypatch, scenario)
    assert codes == [404] * 3 + [429] * 2  # 404: no such photo, but the read was still made
    assert other != 429 and len(events) == 1 and events[0]["user_id"] == "ua" and events[0]["kind"] == "photos"


def test_a_forged_link_burns_nobody_elses_budget(monkeypatch):
    """The link's name is read without checking its signature (cheaper); nothing is counted unless the route signs that
    same account in."""
    from core import read_budget
    small(monkeypatch, photos=3)

    async def scenario(api, tokens, db):
        from core.auth import sign_photo_grant
        path = f"/api/submissions/sub-a/photos/{DIGEST}"
        forged = sign_photo_grant(path, {"sv": 0}, {"id": "ua"}).rsplit(".", 1)[0] + ".AAAA"
        codes = [(await api.get(path, params={"access_token": forged}, headers=APP_UA)).status_code
                 for _ in range(5)]
        return codes, dict(read_budget._windows), await findings(db)

    codes, windows, events = scenario_with_governance(monkeypatch, scenario)
    assert set(codes) == {401} and ("ua", "photos") not in windows and events == []


def test_a_malformed_link_is_a_plain_refusal_not_a_server_error(monkeypatch):
    """The unchecked payload may be any JSON: a list, or a name that isn't a string. Each is refused like any bad link."""
    import base64
    import json as _json
    small(monkeypatch, photos=3)

    def unsigned(payload) -> str:
        part = base64.urlsafe_b64encode(_json.dumps(payload).encode()).decode().rstrip("=")
        return f"eyJhbGciOiJIUzI1NiJ9.{part}.AAAA"

    async def scenario(api, tokens, db):
        path = f"/api/submissions/sub-a/photos/{DIGEST}"
        bad = [[], {"typ": "download", "path": path, "sub": ["ua"]}, {"typ": "download", "path": path, "sub": 7},
               {"typ": "download", "path": path, "sub": "x" * 5000}, "text"]
        return [(await api.get(path, params={"access_token": unsigned(b)}, headers=APP_UA)).status_code for b in bad]

    codes = scenario_with_governance(monkeypatch, scenario)
    assert set(codes) == {401}


def test_the_budget_resets_after_the_window(monkeypatch):
    from core import read_budget
    small(monkeypatch, lists=3)

    async def scenario(api, tokens, db):
        h = headers(tokens)
        first = [(await api.get("/api/submissions/my", headers=h)).status_code for _ in range(4)]
        read_budget._windows[("ua", "lists")][0] -= read_budget.WINDOW_S + 1  # an hour and a second on
        second = [(await api.get("/api/submissions/my", headers=h)).status_code for _ in range(4)]
        return first, second, await findings(db)

    first, second, events = scenario_with_governance(monkeypatch, scenario)
    assert first == [200] * 3 + [429] and second == [200] * 3 + [429]
    assert len(events) == 2  # one finding for each window


def test_counter_rules(monkeypatch):
    from core import read_budget as rb
    small(monkeypatch, lists=2)
    rb._windows.clear()
    t = time.time()
    assert rb.refused("u", "lists", t) is None
    rb.count("u", "lists", t)
    rb.count("u", "lists", t + 1)
    wait, first = rb.refused("u", "lists", t + 60)
    assert (wait, first) == (rb.WINDOW_S - 60, True)
    assert rb.refused("u", "lists", t + 61)[1] is False  # the finding is made once a window
    assert rb.refused("u", "lists", t + rb.WINDOW_S) is None  # the window is over
    rb.count("u", "lists", t + rb.WINDOW_S)
    assert rb._windows[("u", "lists")][1] == 1  # and counting starts again
    monkeypatch.setattr(rb, "MAX_KEYS", 3)  # bounded: the oldest window goes first
    for n in range(6):
        rb.count(f"x{n}", "lists", t + rb.WINDOW_S + n)
    assert len(rb._windows) <= 3 and ("x5", "lists") in rb._windows
    rb.sweep(t + 10 * rb.WINDOW_S, force=True)
    assert not rb._windows
    assert "a few minutes" in rb.message(120) and "about 45 minutes" in rb.message(45 * 60)
