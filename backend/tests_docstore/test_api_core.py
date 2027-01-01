"""Core API guarantees, exercised in-process through the real app (no running server, no vendor calls):
sign-in, dealership isolation, admin-only access, the CarTrust signature check and PDF generation."""
from conftest import use_test_db
import asyncio
import docstore
import base64
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

URL = os.environ.get("DATABASE_URL")
# A day old: inside the car's 14 days in the live feed (core.deals.open_for_cover, #454) whatever the date.
RECENT = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


SETTLE_S = 5  # how long run() lets the app's background work finish before it is cancelled


async def settle():
    """Everything else this loop still runs ends before the schema is dropped: a write still going, such as an audit
    record, can deadlock DROP (#1660). Work that never ends by itself is cancelled."""
    loop, me = asyncio.get_running_loop(), asyncio.current_task()
    end = loop.time() + SETTLE_S
    while (left := asyncio.all_tasks() - {me}) and loop.time() < end:
        await asyncio.wait(left, timeout=end - loop.time())
    for task in left:
        task.cancel()
    if left:
        await asyncio.wait(left, timeout=SETTLE_S)


def run(monkeypatch, scenario):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        pw = await asyncio.to_thread(server.hash_password, "Correct-Horse-1")
        users = {
            "admin": {"id": "adm", "email": "admin@example.com", "role": "admin"},
            "a": {"id": "ua", "email": "a@example.com", "role": "dealer", "dealership_id": "DA"},
            "b": {"id": "ub", "email": "b@example.com", "role": "dealer", "dealership_id": "DB"},
        }
        await db.users.insert_many([{**u, "password_hash": pw, "active": True} for u in users.values()])
        await db.dealerships.insert_many([{"id": "DA", "name": "A Motors"}, {"id": "DB", "name": "B Motors"}])
        await db.submissions.insert_one({"id": "sub-b", "reference": "TA-9", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "vin": "WVWZZZ1KZAW000001", "year": 2020,
                                         "make_name": "VW", "model_name": "Polo", "created_at": RECENT})
        # Signed in fully (password and a code), just now: admins need a second factor (core.auth).
        tokens = {k: server.sign_token(u["id"], u["email"], u["role"], amr=("pwd", "otp")) for k, u in users.items()}
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t")
        try:
            return await scenario(api, tokens, db)
        finally:
            await api.aclose()
            # The in-process client has no lifespan worker. Let after-commit delivery and the work Forgot password
            # does after its answer (#1459) finish before taking the schema's exclusive locks (concurrent writes can
            # deadlock DROP).
            from core import notify_outbox
            from routes import auth as auth_routes
            loop = asyncio.get_running_loop()
            while pending := [t for t in (*auth_routes._RESET_MAILS, *notify_outbox._BACKGROUND)
                              if t.get_loop() is loop and not t.done()]:
                await asyncio.gather(*pending)
            await settle()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    return asyncio.run(go())


def auth(tok):
    return {"Authorization": f"Bearer {tok}"}


def test_background_work_ends_before_the_schema_is_dropped(monkeypatch):
    """#1660: a write the app started and didn't wait for is finished first; work that never ends is cancelled."""
    monkeypatch.setitem(run.__globals__, "SETTLE_S", 0.6)
    ended = []

    async def scenario(api, tokens, db):
        async def late_write():
            await asyncio.sleep(0.2)
            await db.audit_events.insert_one({"id": "late"})
            ended.append("written")

        async def for_ever():
            try:
                await asyncio.Event().wait()
            finally:
                ended.append("cancelled")
        return [asyncio.create_task(late_write()), asyncio.create_task(for_ever())]

    run(monkeypatch, scenario)
    assert ended == ["written", "cancelled"]


def test_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        ok = await api.post("/api/auth/login", json={"email": "A@example.com", "password": "Correct-Horse-1"})
        bad = await api.post("/api/auth/login", json={"email": "a@example.com", "password": "wrong"})
        unknown = await api.post("/api/auth/login", json={"email": "nobody@example.com", "password": "x"})
        me = await api.get("/api/auth/me", headers=auth(ok.json()["token"]))
        forged = await api.get("/api/auth/me", headers=auth(tokens["a"][:-4] + "abcd"))
        none = await api.get("/api/auth/me")
        return ok, bad, unknown, me, forged, none

    ok, bad, unknown, me, forged, none = run(monkeypatch, scenario)
    assert ok.status_code == 200 and ok.json()["user"]["id"] == "ua"
    assert bad.status_code == 401 and unknown.status_code == 401
    assert bad.json()["detail"] == unknown.json()["detail"]  # no hint whether the account exists
    assert me.status_code == 200 and me.json()["user"]["email"] == "a@example.com"
    assert forged.status_code == 401 and none.status_code == 401


def test_legacy_password_field_merged(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        legacy = await db.users.find_one({"id": "ua"})
        await db.users.update_one({"id": "ua"}, {"$set": {"password_hashed": legacy["password_hash"]}, "$unset": {"password_hash": ""}})
        await db.users.update_one({"id": "ub"}, {"$set": {"password_hashed": "stale-duplicate"}})
        before = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).status_code
        await server._merge_legacy_password_hash()
        after = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})).status_code
        b = (await api.post("/api/auth/login", json={"email": "b@example.com", "password": "Correct-Horse-1"})).status_code
        left = await db.users.count_documents({"password_hashed": {"$exists": True}})
        return before, after, b, left

    before, after, b, left = run(monkeypatch, scenario)
    assert before == 401 and after == 200      # the legacy-only account can sign in after the merge
    assert b == 200 and left == 0              # the real hash wins over a duplicate; no copies remain


def test_dealership_isolation_and_admin_only(monkeypatch):
    async def scenario(api, tokens, db):
        return {
            "owner reads": (await api.get("/api/submissions/sub-b", headers=auth(tokens["b"]))).status_code,
            "other dealer reads": (await api.get("/api/submissions/sub-b", headers=auth(tokens["a"]))).status_code,
            "other dealer orders report": (await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["a"]),
                                                          json={"type": "outvin_spec"})).status_code,
            "dealer audit log": (await api.get("/api/admin/audit", headers=auth(tokens["a"]))).status_code,
            "dealer trash": (await api.get("/api/admin/trash", headers=auth(tokens["a"]))).status_code,
            "admin audit log": (await api.get("/api/admin/audit", headers=auth(tokens["admin"]))).status_code,
        }

    codes = run(monkeypatch, scenario)
    assert codes["owner reads"] == 200
    assert codes["other dealer reads"] in (403, 404)
    assert codes["other dealer orders report"] in (403, 404)
    assert codes["dealer audit log"] == codes["dealer trash"] == 403
    assert codes["admin audit log"] == 200


def test_outvin_for_a_make_it_doesnt_cover_says_so_and_calls_nothing(monkeypatch):
    import services.outvin_client as outvin

    async def never(_vin):
        raise AssertionError("OutVIN must not be called (or its quota used) for a make it doesn't cover")
    monkeypatch.setattr(outvin, "fetch_outvin_spec", never)

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Suzuki", "vin": "JSAGJB74V00164500"}})
        r = await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["b"]), json={"type": "outvin_spec"})
        return r.status_code, r.json()["detail"], await db.report_orders.count_documents({"submission_id": "sub-b"})

    status, detail, orders = run(monkeypatch, scenario)
    assert status == 400 and orders == 0
    assert detail == "Factory Options isn't available for Suzuki vehicles. Nothing was ordered or charged."


def test_vin_reports_for_a_make_not_covered_say_so_and_order_nothing(monkeypatch):
    import routes.vin_reports as vr

    async def never(_vin):
        raise AssertionError("OutVIN must not be called for a make it doesn't cover")
    monkeypatch.setattr(vr, "fetch_outvin_spec", never)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        order = {"make": "Suzuki", "vin": "JSAGJB74V00164500", "report_type": "outvin"}
        refused = await api.post("/api/vin-reports/order", headers=a, json=order)
        monkeypatch.setitem(vr._catalog_entry("outvin"), "supports", lambda _make: 1 / 0)  # the check itself fails
        unchecked = await api.post("/api/vin-reports/order", headers=a, json={**order, "make": "Toyota"})
        return refused, unchecked, await db.vin_report_orders.count_documents({})

    refused, unchecked, orders = run(monkeypatch, scenario)
    assert refused.status_code == 400
    assert refused.json()["detail"] == "OEM Spec Decode isn't available for Suzuki vehicles. Nothing was ordered or charged."
    assert unchecked.status_code == 500 and "couldn't check" in unchecked.json()["detail"]  # never "not covered"
    assert orders == 0


def test_outvin_try_again_later_is_explained_for_both_causes(monkeypatch):
    import asyncio
    import services.outvin_client as outvin
    monkeypatch.setattr(outvin, "OUTVIN_USERNAME", "u")  # set up: the vendor's answers are what's under test
    monkeypatch.setattr(outvin, "OUTVIN_PASSWORD", "p")

    async def busy(_vin):
        return {"__outvin_status__": "not_found", "__outvin_transient__": True, "__upstream_status__": 503}
    monkeypatch.setattr(outvin, "_fetch_raw", busy)
    outvin._held.clear()
    spec = asyncio.run(outvin.fetch_outvin_spec("JSAGJB74V00164500"))
    assert spec["status"] == "not_found" and spec.get("transient") is True  # try again, not "no records" (#510)
    assert "Nothing was charged" in spec["error"] and "for this make" in spec["error"]
    assert "outvin" not in spec["error"].lower() and "503" not in spec["error"]  # no vendor name or vendor detail

    async def unreachable(_vin):
        return {"__outvin_status__": "not_found", "__outvin_transient__": True, "__upstream_status__": -1}
    monkeypatch.setattr(outvin, "_fetch_raw", unreachable)
    outvin._held.clear()
    spec = asyncio.run(outvin.fetch_outvin_spec("JSAGJB74V00164500"))
    assert spec["error"] == ("The factory options report couldn't be fetched just now. Nothing was charged. "
                             "Try again in a few minutes.")
    assert "outvin" not in spec["error"].lower()  # dealers never see the vendor's name
    assert spec.get("transient") is True

    async def not_on_file(_vin):  # a genuine "no data" answer: no transient marker, so it stays "no records"
        return {"__outvin_status__": "not_found"}
    monkeypatch.setattr(outvin, "_fetch_raw", not_on_file)
    outvin._held.clear()
    spec = asyncio.run(outvin.fetch_outvin_spec("JSAGJB74V00164500"))
    assert spec["status"] == "not_found" and "transient" not in spec


def test_every_admin_route_refuses_dealers(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        from fastapi.routing import APIRoute
        let_through = []
        for r in server.app.routes:
            if isinstance(r, APIRoute) and r.path.startswith("/api/admin/"):
                path = r.path.replace("{", "").replace("}", "")  # any value: the check must come first
                for m in r.methods - {"HEAD", "OPTIONS"}:
                    code = (await api.request(m, path, headers=auth(tokens["a"]), json={})).status_code
                    if code != 403:
                        let_through.append((m, r.path, code))
        return let_through

    assert run(monkeypatch, scenario) == []


def test_deal_rules_permissions_and_ai_access(monkeypatch):
    async def scenario(api, tokens, db):
        h = auth(tokens["b"])
        no_manager = (await api.patch("/api/submissions/sub-b/deal", headers=h, json={"done": True})).status_code
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        sale_first = (await api.patch("/api/submissions/sub-b/deal", headers=h, json={"sale_price_zar": 100000})).status_code
        nan = (await api.patch("/api/submissions/sub-b/deal", headers={**h, "Content-Type": "application/json"},
                               content='{"done": true, "purchase_price_zar": NaN}')).status_code
        ok = (await api.patch("/api/submissions/sub-b/deal", headers=h, json={"done": True, "purchase_price_zar": 90000})).status_code
        # A cover agent from another dealership may read the car but not run AI tools on it.
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent_read = (await api.get("/api/submissions/sub-b", headers=auth(tokens["a"]))).status_code
        agent_ai = (await api.post("/api/submissions/sub-b/market-analysis", headers=auth(tokens["a"]))).status_code
        perms = (await api.patch("/api/admin/users/ua/permissions", headers=auth(tokens["admin"]), json={"is_manager": True})).json()
        return no_manager, sale_first, nan, ok, agent_read, agent_ai, perms

    no_manager, sale_first, nan, ok, agent_read, agent_ai, perms = run(monkeypatch, scenario)
    assert no_manager == 403                     # manager permission required
    assert sale_first == 400 and nan == 400      # no sale before purchase; NaN is a 400, not a 500
    assert ok == 200
    assert agent_read == 200 and agent_ai == 403
    assert perms["is_manager"] is True and perms["is_cover_agent"] is True and perms["is_pricing_agent"] is True


def test_recording_an_outcome(monkeypatch):
    """Redesign (#211): buy-in at any time and kept; deal done names a buyer and accepts that cover (the rest close);
    no deal takes one of the reasons and closes the covers (#454 review: a concluded deal leaves none open); clearing
    the outcome ("Change outcome") reopens them."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 120000, "status": "active"},
            {"id": "c2", "submission_id": "sub-b", "agent_user_id": "uz", "price_zar": 110000, "status": "active"},
            {"id": "cx", "submission_id": "other", "agent_user_id": "ua", "price_zar": 1, "status": "active"}])
        h = auth(tokens["b"])
        patch = lambda body: api.patch("/api/submissions/sub-b/deal", headers=h, json=body)  # noqa: E731
        out = {"buy-in alone": (await patch({"purchase_price_zar": 100000})).status_code}
        out["other car's cover"] = (await patch({"done": True, "buyer": {"kind": "cover", "cover_id": "cx"}})).status_code
        done = await patch({"done": True, "sold": True, "sale_price_zar": 118000,
                            "buyer": {"kind": "cover", "cover_id": "c1", "expected_price_zar": 120000}})
        out["done"] = done.status_code
        statuses = lambda: db.cover_offers.find({"submission_id": "sub-b"}, {"_id": 0}).to_list(None)  # noqa: E731
        covers = {c["id"]: c["status"] for c in await statuses()}
        out["bad reason"] = (await patch({"done": False, "no_deal_reason": "Bored"})).status_code
        no = (await patch({"done": False, "no_deal_reason": "Covers too low"})).json()["deal"]
        closed = {c["id"]: c["status"] for c in await statuses()}
        await patch({"done": None})
        reopened = {c["id"]: c["status"] for c in await statuses()}
        return out, done.json()["deal"], covers, no, (closed, reopened)

    out, done, covers, no, (closed, reopened) = run(monkeypatch, scenario)
    assert closed == {"c1": "closed", "c2": "closed"}
    assert out == {"buy-in alone": 200, "other car's cover": 400, "done": 200, "bad reason": 400}
    assert done["buyer"] == {"kind": "cover", "cover_id": "c1"} and done["sale_price_zar"] == 118000
    assert covers == {"c1": "accepted", "c2": "closed"}
    assert no["done"] is False and no["no_deal_reason"] == "Covers too low" and no["buyer"] is None
    assert no["purchase_price_zar"] == 100000 and no["sale_price_zar"] is None  # the buy-in stays; the sale goes
    assert reopened == {"c1": "active", "c2": "active"}


def test_board_top_cover_is_open_and_stable(monkeypatch):
    """#236: the cover a quick sale goes to is the highest still open (active; covers have no timer, #454), ties to the earliest placed;
    the list's own figures (highest, count) still cover every cover; a recorded sale names its buyer."""
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    t = lambda d: (now - timedelta(days=d)).isoformat()  # noqa: E731

    async def scenario(api, tokens, db):
        from core.deals import _enrich_submissions_with_covers
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A"}}})
        await db.cover_offers.insert_many([
            {"id": "x", "submission_id": "sub-b", "agent_user_id": "u1", "price_zar": 130000, "status": "active", "updated_at": t(20)},
            {"id": "y", "submission_id": "sub-b", "agent_user_id": "u2", "price_zar": 120000, "status": "active", "updated_at": t(1)},
            {"id": "b", "submission_id": "sub-b", "agent_user_id": "u3", "price_zar": 120000, "status": "active", "updated_at": t(3)},
            {"id": "d", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 125000, "status": "closed", "updated_at": t(1)}])
        subs = [{"id": "sub-b", "deal": {"done": True, "buyer": {"kind": "cover", "cover_id": "d"}}}, {"id": "none"}]
        await _enrich_submissions_with_covers(subs)
        return subs

    s, empty = run(monkeypatch, scenario)
    assert (s["highest_cover_zar"], s["highest_cover_id"], s["cover_count"]) == (130000, "x", 4)
    assert (s["top_cover_id"], s["top_cover_zar"], s["open_cover_count"]) == ("x", 130000, 3)  # 20 days old, open
    assert s["top_cover_version"] == t(20)
    assert s["deal_buyer_name"] == "Ann A"
    assert (empty["cover_count"], empty["top_cover_id"], empty["highest_cover_zar"]) == (0, None, None)


def test_saved_search_alerts(monkeypatch):
    """#211 step 4c: an agent saves a search; a new matching car from another dealership alerts by the chosen channels;
    a car that doesn't match, or comes from the agent's own dealership, does not."""
    async def scenario(api, tokens, db):
        import push_direct
        from core import notify_outbox, saved_searches, util
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # delivery is driven by drain() below
        sent = []

        async def fake_push(_db, users, data, **kw):
            sent.append(("push", tuple(users)))

        async def fake_email(**kw):
            sent.append(("email", kw["to"], kw["html"]))
            return True
        monkeypatch.setattr(push_direct, "send", fake_push)
        monkeypatch.setattr(util, "send_email", fake_email)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        made = await api.post("/api/cover/saved-searches", headers=h, json={
            "name": "SUVs <b>", "filters": {"body": "SUV", "trans": "Automatic"}, "channels": ["Push", "Email"]})
        bad = await api.post("/api/cover/saved-searches", headers=h, json={"name": "x", "filters": {"body": "Tank"}})
        twin = await api.post("/api/cover/saved-searches", headers=h, json={"name": "Kias", "filters": {"q": "kia"}, "channels": ["Push"]})
        listed = (await api.get("/api/cover/saved-searches", headers=h)).json()["saved_searches"]
        quiet = (await api.post("/api/cover/saved-searches", headers=h, json={"name": "Quiet", "filters": {"q": "kia"}, "channels": []})).json()
        suv = {"id": "n1", "dealership_id": "DB", "make_name": "Kia", "model_name": "Seltos", "body_type": "SUV",
               "transmission": "Automatic CVT", "year_registered": 2020, "mileage": 64000, "created_at": RECENT}
        await db.submissions.insert_many([suv, {**suv, "id": "n2", "body_type": "Sedan", "make_name": "Audi"},
                                          {**suv, "id": "n3", "dealership_id": "DA"}])
        out = {"match": await saved_searches.queue_alerts("n1"), "again": await saved_searches.queue_alerts("n1"),
               "no match": await saved_searches.queue_alerts("n2"), "own dealership": await saved_searches.queue_alerts("n3")}
        await notify_outbox.drain()
        off = await api.patch(f"/api/cover/saved-searches/{made.json()['saved_search']['id']}", headers=h, json={"alerts": False})
        await db.saved_searches.delete_many({"name": "Kias"})
        await db.submissions.insert_one({**{k: v for k, v in suv.items() if k != "_id"}, "id": "n4"})
        out["alerts off"] = await saved_searches.queue_alerts("n4")
        other = await api.delete(f"/api/cover/saved-searches/{made.json()['saved_search']['id']}", headers=auth(tokens["b"]))
        return made.status_code, bad.status_code, twin.status_code, len(listed), out, off.status_code, other.status_code, sent, quiet

    made, bad, twin, n, out, off, other, sent, quiet = run(monkeypatch, scenario)
    assert quiet["saved_search"]["channels"] == []  # chosen at creation: kept, and the matching Kia below alerts no one through it
    assert (made, bad, twin, n, off) == (200, 422, 200, 2, 200)
    # two searches match n1, but the dealer gets one push and one email; a second scan queues nothing new
    assert out == {"match": 2, "again": 0, "no match": 0, "own dealership": 0, "alerts off": 0}
    assert sorted(s[:2] for s in sent) == [("email", "a@example.com"), ("push", ("ua",))]
    assert "SUVs &lt;b&gt;" in [s for s in sent if s[0] == "email"][0][2]  # the dealer's own words are escaped
    assert other in (403, 404)  # another dealer can neither see nor delete it


def test_weekly_summary(monkeypatch):
    """#211 Profile, review of #228 (#245): the weekly trading summary is off by default. Switched on, it is queued on
    the durable outbox from Monday 07:00 SAST (catching up until Wednesday), one row per person per week and channel,
    so a second sweep (as after a restart) queues nothing. Each row is re-checked when sent: an opt-out after queueing
    sends nothing, a manager's move to another dealership counts the new one, a dealer who moved mid-week keeps their
    own week, a manager demoted to staff gets their own figures. A manager gets the dealership's totals, anyone else
    their own figures (group managers: test_dealer_groups). A failing channel retries on its own; two workers at once
    send each row once."""
    from datetime import datetime, timezone
    utc = lambda *a: datetime(*a, tzinfo=timezone.utc)  # noqa: E731

    async def scenario(api, tokens, db):
        import asyncio
        import push_direct
        from core import notify_outbox, util, weekly_summary
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # delivery is driven by drain() below
        sent, fail_once = [], {"a@example.com"}

        async def fake_push(_db, users, data, **kw):
            sent.append(("push", tuple(users), data["message"]))

        async def fake_email(**kw):
            if kw["to"] in fail_once:
                fail_once.discard(kw["to"])
                return False  # the provider said no: retried later
            sent.append(("email", kw["to"], kw["html"]))
            return True
        monkeypatch.setattr(push_direct, "send", fake_push)
        monkeypatch.setattr(util, "send_email", fake_email)
        r = {"defaults": (await api.get("/api/notifications/preferences", headers=auth(tokens["b"]))).json()["preferences"]}
        await api.put("/api/notifications/preferences", headers=auth(tokens["a"]), json={"preferences": {"weekly_summary": True}})
        on = {"notification_preferences": {"weekly_summary": True}}
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {"first_name": "<Ann>"}}})
        await db.users.insert_many([
            {"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DA", "active": True, **on},
            {"id": "ud", "email": "d@example.com", "role": "dealer", "dealership_id": "DA", "active": True, **on},
            {"id": "ue", "email": "e@example.com", "role": "dealer", "dealership_id": "DA", "active": True, "is_manager": True, **on}])
        wk = "2026-11-2{}T10:00:00+00:00".format
        # sub-b loaded before the week, so the cover on it in the week counts as received (its fixture date is recent).
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": "2026-11-01T00:00:00+00:00"}})
        await db.submissions.insert_many([
            {"id": "a1", "dealership_id": "DA", "dealer_id": "uc", "created_at": wk(5)},     # submitted in the week
            {"id": "a2", "dealership_id": "DA", "dealer_id": "uc", "created_at": wk(5), "retracted": True},  # superseded
            {"id": "a0", "dealership_id": "DA", "dealer_id": "ua", "created_at": "2026-11-10T10:00:00+00:00",
             "deal": {"done": True, "purchased_at": wk(6)}}])                                # deal done in the week
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "a1", "agent_user_id": "ub", "agent_dealership_id": "DB", "created_at": wk(6)},
            {"id": "c2", "submission_id": "sub-b", "agent_user_id": "ua", "agent_dealership_id": "DA", "created_at": wk(7)},
            {"id": "c3", "submission_id": "a1", "agent_user_id": "ub", "agent_dealership_id": "DB",
             "created_at": "2026-11-29T22:30:00+00:00"}])                                     # Monday 00:30 SAST: next week
        r["queued"] = (await weekly_summary.queue_weekly(utc(2026, 11, 30, 4)),   # Monday 06:00 SAST: too early
                       await weekly_summary.queue_weekly(utc(2026, 11, 30, 6)),   # 08:00: ua, uc, ud, ue x email, push
                       await weekly_summary.queue_weekly(utc(2026, 11, 30, 9)))   # again, as after a restart
        r["DA totals"] = weekly_summary.lines(await weekly_summary.figures(await db.users.find_one({"id": "ua"}),
                                                                          *weekly_summary.week_of("2026-11-23")))
        # Between queueing and sending: ud switches it off, manager ua moves to dealership DB, dealer uc (who submitted
        # a1 at DA last week) moves to DB too, manager ue is made staff.
        await db.users.update_one({"id": "ud"}, {"$set": {"notification_preferences.weekly_summary": False}})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DB"}})
        await db.users.update_one({"id": "uc"}, {"$set": {"dealership_id": "DB"}})
        await db.users.update_one({"id": "ue"}, {"$set": {"is_manager": False}})
        await asyncio.gather(notify_outbox.drain(), notify_outbox.drain())  # two workers at once
        rows = {d["id"]: d for d in await db.notify_outbox.find({}, {"_id": 0}).to_list(None) if d["id"].startswith("weekly:")}
        r["first pass"] = (sorted(s[:2] for s in sent), {k.split(":", 2)[2]: (v["status"], v["attempts"]) for k, v in rows.items()})
        await db.notify_outbox.update_many({"status": "pending"}, {"$set": {"next_at": "2000-01-01T00:00:00+00:00"}})
        r["retry"] = await notify_outbox.drain()  # the failed email, on its own
        await db.users.update_one({"id": "ub"}, {"$set": on})  # missed by Monday's sweep
        r["catch-up"] = (await weekly_summary.queue_weekly(utc(2026, 12, 3, 20)),  # Thursday: too late
                         await weekly_summary.queue_weekly(utc(2026, 12, 1, 6)))   # Tuesday: ub's two rows only
        return r, sent

    r, sent = run(monkeypatch, scenario)
    assert r["defaults"]["weekly_summary"] is False and r["defaults"]["cover_offer_received"] is True
    assert r["queued"] == (0, 8, 0)
    assert r["DA totals"] == ["1 car submitted", "1 cover received", "1 deal done", "1 cover given"]
    pushes = {s[1]: s[2] for s in sent if s[0] == "push"}
    assert pushes == {("uc",): "1 car submitted · 1 cover received · 0 deals done · 0 covers given",   # own, made at DA
                      ("ua",): "0 cars submitted · 1 cover received · 0 deals done · 1 cover given",   # DB's totals now
                      ("ue",): "0 cars submitted · 0 covers received · 0 deals done · 0 covers given"}  # staff: own, not DA's
    first, status = r["first pass"]
    assert first == [("email", "c@example.com"), ("email", "e@example.com"),
                     ("push", ("ua",)), ("push", ("uc",)), ("push", ("ue",))]  # each sent once
    assert "your own cars and covers" in [s for s in sent if s[1] == "e@example.com"][0][2]
    assert status["ua:email"] == ("pending", 1) and status["ud:email"][0] == status["ud:push"][0] == "sent"
    assert r["retry"] == 1 and len(sent) == 6
    ua_mail = sent[-1][2]
    assert sent[-1][1] == "a@example.com" and "B Motors" in ua_mail and "&lt;Ann&gt;" in ua_mail and "23 Nov – 29 Nov 2026" in ua_mail
    assert r["catch-up"] == (0, 2)


def test_notification_preferences_change_only_what_is_sent(monkeypatch):
    """Review of #228: a save sets only the keys it sends, so saves at once don't undo each other, keys this client
    doesn't know (a newer app's) are kept, and junk is ignored."""
    async def scenario(api, tokens, db):
        import asyncio
        h = auth(tokens["a"])
        put = lambda prefs: api.put("/api/notifications/preferences", headers=h, json={"preferences": prefs})  # noqa: E731
        await db.users.update_one({"id": "ua"}, {"$set": {"notification_preferences": {"from_a_newer_app": False}}})
        await asyncio.gather(put({"weekly_summary": True}), put({"cover_wanted": False}), put({"feed_ending": False}))
        last = (await put({"nonsense": True, "weekly_summary": "yes"})).json()["preferences"]
        stored = (await db.users.find_one({"id": "ua"}))["notification_preferences"]
        return last, stored

    last, stored = run(monkeypatch, scenario)
    assert last == {"cover_offer_received": True, "cover_accepted": True, "cover_lost": True, "cover_wanted": False,
                    "cover_completed": True, "feed_ending": False,
                    "weekly_summary": True, "outside_reply": True, "ownership_ready": True}
    assert stored == {"from_a_newer_app": False, "weekly_summary": True, "cover_wanted": False, "feed_ending": False}


def test_saved_search_alerts_respect_rights(monkeypatch):
    """#235: a new car's alerts are queued with the car; a dealer whose cover rights are revoked before sending gets
    nothing; a car from the dealer's own group is never alerted; a failing channel doesn't hold up another; saves at
    the same moment can't pass the cap."""
    CAR = {"make": "VW", "fuel_type": "Petrol", "year_of_production": 2020, "transmission": "Manual", "model": "Polo",
           "derivative": "1.0 TSI", "year_registered": 2020, "manual_entry": True, "colour": "White", "photos": {},
           "mileage": 50000, "unseen": True}

    async def scenario(api, tokens, db):
        import asyncio
        import push_direct
        from core import notify_outbox, saved_searches, util
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # delivery is driven by drain() below
        sent = []

        async def fake_push(_db, users, data, **kw):
            sent.append("push")

        async def failing_email(**kw):
            return False
        monkeypatch.setattr(push_direct, "send", fake_push)
        monkeypatch.setattr(util, "send_email", failing_email)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "B", "last_name": "B", "phone": "0820000001"},
                                                         "company_info": {"company_name": "B Motors"}}})
        await db.saved_searches.insert_one({"id": "s1", "user_id": "ua", "name": "Polos", "filters": {"q": "polo"},
                                            "channels": ["Push", "Email"], "alerts": True})
        r = {}
        new = (await api.post("/api/submissions", headers=auth(tokens["b"]), json=CAR)).json()["id"]
        r["scan queued"] = (await db.notify_outbox.find_one({"id": f"saved-search-scan:{new}"}))["status"]
        await notify_outbox.drain()  # the scan queues push + email
        await notify_outbox.drain()  # they go out: push sent, email failing stays due
        rows = {d["channel"]: d["status"] for d in await db.notify_outbox.find({"id": {"$regex": f"^saved-search:{new}"}}).to_list(None)}
        r["channels"] = (rows, list(sent))

        await db.submissions.insert_one({"id": "p2", "dealership_id": "DB", "model_name": "Polo", "created_at": RECENT})
        await saved_searches.queue_alerts("p2")
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": False}})
        before = len(sent)
        await notify_outbox.drain()
        r["revoked"] = len(sent) - before

        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "dealer_group_id": "g1"}})
        await db.dealer_groups.insert_one({"id": "g1", "name": "AB group", "dealership_ids": ["DA", "DB"]})
        await db.submissions.insert_one({"id": "p3", "dealership_id": "DB", "model_name": "Polo", "created_at": RECENT})
        r["own group"] = await saved_searches.queue_alerts("p3")

        await db.dealer_groups.delete_many({})
        await db.users.update_one({"id": "ua"}, {"$unset": {"dealer_group_id": ""}})

        # Queued, then the dealer drops Email, deletes the search, or the car is withdrawn: checked again at sending.
        async def queued_then(car_id, change):
            await db.submissions.insert_one({"id": car_id, "dealership_id": "DB", "model_name": "Polo", "created_at": RECENT})
            await saved_searches.queue_alerts(car_id)
            await change()
            emails.clear()
            before = len(sent)
            await notify_outbox.drain()
            return len(sent) - before, len(emails)
        emails = []

        async def counting_email(**kw):
            emails.append(kw["to"])
            return True
        monkeypatch.setattr(util, "send_email", counting_email)
        r["email dropped"] = await queued_then("p4", lambda: db.saved_searches.update_one({"id": "s1"}, {"$set": {"channels": ["Push"]}}))
        r["search deleted"] = await queued_then("p5", lambda: db.saved_searches.delete_many({"id": "s1"}))
        await db.saved_searches.insert_one({"id": "s2", "user_id": "ua", "name": "Polos", "filters": {"q": "polo"},
                                            "channels": ["Push", "Email"], "alerts": True})
        r["car withdrawn"] = await queued_then("p6", lambda: db.submissions.update_one({"id": "p6"}, {"$set": {"retracted": True}}))
        r["no channels"] = await queued_then("p8", lambda: api.patch("/api/cover/saved-searches/s2", headers=auth(tokens["a"]),
                                                                     json={"channels": []}))
        await db.submissions.insert_one({"id": "p9", "dealership_id": "DB", "model_name": "Polo"})
        r["no channels, new car"] = await saved_searches.queue_alerts("p9")
        await db.saved_searches.update_one({"id": "s2"}, {"$set": {"channels": ["Push", "Email"]}})
        r["alerts off"] = await queued_then("p7", lambda: db.saved_searches.update_one({"id": "s2"}, {"$set": {"alerts": False}}))
        await db.saved_searches.delete_many({"id": "s2"})
        await db.saved_searches.insert_many([{"id": f"f{i}", "user_id": "ua", "name": f"f{i}", "filters": {}, "alerts": False}
                                             for i in range(saved_searches.MAX_PER_USER - 1)])
        posts = await asyncio.gather(*(api.post("/api/cover/saved-searches", headers=auth(tokens["a"]),
                                                json={"name": f"x{i}", "filters": {"y0": 2010 + i}}) for i in range(3)))
        r["cap"] = (sorted(p.status_code for p in posts), await db.saved_searches.count_documents({"user_id": "ua"}))
        return r

    r = run(monkeypatch, scenario)
    assert r["scan queued"] == "pending"
    assert r["channels"] == ({"search_push": "sent", "search_email": "pending"}, ["push"])
    assert r["revoked"] == 0 and r["own group"] == 0
    assert r["email dropped"] == (1, 0)  # the push still goes; the email no longer does
    assert r["search deleted"] == (0, 0) and r["car withdrawn"] == (0, 0) and r["alerts off"] == (0, 0)
    assert r["no channels"] == (0, 0) and r["no channels, new car"] == 0  # an empty choice means no alerts, not Push
    assert r["cap"] == ([200, 400, 400], saved_searches_max())


def saved_searches_max():
    from core.saved_searches import MAX_PER_USER
    return MAX_PER_USER


def test_a_search_saved_twice_is_one_search(monkeypatch):
    """#1499: a double tap, or a second try after a lost answer, gets the search already saved with the latest name and
    alerts, so its alerts come once. The order makes were picked in doesn't matter; other filters are another search, and
    another dealer's are theirs."""
    async def scenario(api, tokens, db):
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})

        async def save(user, filters, name="Polos", channels=("Push",)):
            res = await api.post("/api/cover/saved-searches", headers=auth(tokens[user]),
                                 json={"name": name, "filters": filters, "channels": list(channels)})
            return res.json()["saved_search"]
        r = {"twice": await asyncio.gather(*(save("a", {"q": "polo", "make": ["VW", "Audi"]}) for _ in range(2)))}
        r["again"] = await save("a", {"q": "polo ", "make": ["Audi", "VW"]}, name="My Polos", channels=("Email",))
        r["other"] = await save("a", {"q": "polo"})
        r["theirs"] = await save("b", {"q": "polo"})
        r["listed"] = (await api.get("/api/cover/saved-searches", headers=auth(tokens["a"]))).json()["saved_searches"]
        return r

    r = run(monkeypatch, scenario)
    first, second = r["twice"]
    assert first == second and "user_id" not in first and "_id" not in first
    assert r["again"] == {**first, "name": "My Polos", "channels": ["Email"]}
    assert r["listed"] == [r["again"], r["other"]]
    assert len({first["id"], r["other"]["id"], r["theirs"]["id"]}) == 3


def test_the_car_is_in_the_feed_14_days_and_its_covers_never_expire(monkeypatch):
    """#454 (owner, 7 December 2026): a loaded car is in the live feed for 14 days, taking covers and re-prices; then it
    leaves the feed and takes neither, and only a dealer who covered it can still open it. Covers have no timer: one
    given on day 1 can still be declined or sold to on day 20. Any recorded outcome closes the open covers and
    "Change outcome" reopens them; the 30-day automatic no deal closes them too. A car with no date is never in the
    feed. Covers the old sweep expired stay expired (no start-up change). No sweep is left."""
    import importlib.util

    async def scenario(api, tokens, db):
        from core import notify_outbox
        from core.deals import auto_expire_pending_deal_outcomes, open_for_cover
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        import server
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.insert_one({"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DC",
                                   "active": True, "is_cover_agent": True})  # a cover agent with no cover on sub-b
        c = auth(server.sign_token("uc", "c@example.com", "dealer", amr=("pwd", "otp")))
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        now = datetime.now(timezone.utc)
        days_ago = lambda n: (now - timedelta(days=n)).isoformat()  # noqa: E731
        feed = lambda: api.get("/api/cover/submissions", headers=a)  # noqa: E731
        give = lambda p: api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": p})  # noqa: E731
        car = lambda created: db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": created}})  # noqa: E731
        statuses = lambda: db.cover_offers.find({"submission_id": "sub-b"}, {"_id": 0}).to_list(None)  # noqa: E731
        listed = (await feed()).json()["submissions"]
        r = {"in the feed": [(s["id"], s["can_place_cover"]) for s in listed if s["id"] == "sub-b"],
             "given": (await give(100000)).status_code}

        await car(days_ago(15))
        mine_listed = (await api.get("/api/cover/mine", headers=a)).json()["submissions"]
        detail = (await api.get("/api/cover/submissions/sub-b", headers=a)).json()
        r["day 15"] = ("sub-b" in [s["id"] for s in (await feed()).json()["submissions"]], (await give(105000)).status_code,
                       [s["can_place_cover"] for s in mine_listed if s["id"] == "sub-b"],
                       (detail["can_place_cover"], bool(detail["my_cover"])))
        r["no cover, off the feed"] = (await api.get("/api/cover/submissions/sub-b", headers=c)).status_code

        await car(days_ago(20))
        day_1 = days_ago(19)
        await db.cover_offers.update_one({"agent_user_id": "ua"}, {"$set": {"updated_at": day_1}})
        await db.cover_offers.insert_many([
            {"id": "other", "submission_id": "sub-b", "agent_user_id": "uz", "price_zar": 90000, "status": "active", "updated_at": day_1},
            {"id": "third", "submission_id": "sub-b", "agent_user_id": "uy", "price_zar": 80000, "status": "active", "updated_at": day_1},
            {"id": "lapsed", "submission_id": "sub-b", "agent_user_id": "ux", "price_zar": 70000, "status": "expired", "updated_at": day_1}])
        mine = await db.cover_offers.find_one({"agent_user_id": "ua"}, {"_id": 0})
        r["counts"] = (await api.get("/api/submissions/sub-b/covers", headers=b)).json()["counts"]
        r["declined"] = (await api.post("/api/submissions/sub-b/covers/other/decline", headers=b,
                                        json={"expected_version": day_1})).status_code
        deal = lambda body: api.patch("/api/submissions/sub-b/deal", headers=b, json=body)  # noqa: E731
        r["sold"] = (await deal({"done": True, "sold": True, "sale_price_zar": 100000,
                                 "buyer": {"kind": "cover", "cover_id": mine["id"], "expected_price_zar": 100000,
                                           "expected_version": mine["updated_at"]}})).status_code
        name = lambda c: "mine" if c["id"] == mine["id"] else c["id"]  # noqa: E731
        r["after sale"] = {name(c): c["status"] for c in await statuses()}
        r["changed"] = [(await deal({"done": None})).status_code, {name(c): c["status"] for c in await statuses()}]
        r["no deal"] = [(await deal({"done": False, "no_deal_reason": "Covers too low"})).status_code,
                        {name(c): c["status"] for c in await statuses()}]

        await db.submissions.insert_one({"id": "sub-old", "reference": "TA-11", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "priced", "created_at": days_ago(40)})
        await db.cover_offers.insert_one({"id": "aged", "submission_id": "sub-old", "agent_user_id": "ua",
                                          "price_zar": 1000, "status": "active", "updated_at": days_ago(39)})
        await auto_expire_pending_deal_outcomes()
        r["30 days"] = (await db.cover_offers.find_one({"id": "aged"}))["status"]
        r["no date"] = open_for_cover({"id": "x", "status": "pending"})
        return r

    r = run(monkeypatch, scenario)
    assert r["in the feed"] == [("sub-b", True)] and r["given"] == 200
    assert r["day 15"] == (False, 409, [False], (False, True))  # out of the feed: no new cover, no re-price
    assert r["no cover, off the feed"] == 404                    # only a dealer who covered it still opens it
    assert r["counts"] == {"open": 3, "all": 4}                  # given on day 1, still open on day 20
    assert r["declined"] == 200 and r["sold"] == 200             # the owner still acts on them
    assert r["after sale"] == {"mine": "accepted", "other": "declined", "third": "closed", "lapsed": "expired"}
    assert r["changed"] == [200, {"mine": "active", "other": "declined", "third": "active", "lapsed": "expired"}]
    assert r["no deal"] == [200, {"mine": "closed", "other": "declined", "third": "closed", "lapsed": "expired"}]
    assert r["30 days"] == "closed" and r["no date"] is False
    assert importlib.util.find_spec("core.cover_expiry") is None


def test_the_30_day_sweep_is_one_change_per_car(monkeypatch):
    """#455 re-review: the 30-day automatic no deal handles each car under its cover lock in one transaction. A
    failure between writing the outcome and closing the covers leaves the car as it was, and the next sweep does it
    whole. A sale recorded at the same moment always stands: before the sweep, which then skips the car, or after it
    (#1616), and never leaves a mix. A legacy cover with no status closes too. Clearing the outcome of an archived car doesn't reopen its
    covers: nobody can act on them."""
    async def scenario(api, tokens, db):
        import asyncio
        from core.deals import auto_expire_pending_deal_outcomes as sweep
        old = (datetime.now(timezone.utc) - timedelta(days=40)).isoformat()
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "created_at": old}
        await db.submissions.insert_many([{**car, "id": "s-fail", "reference": "TA-21"},
                                          {**car, "id": "s-race", "reference": "TA-22"}])
        await db.cover_offers.insert_many([
            {"id": "f1", "submission_id": "s-fail", "agent_user_id": "ua", "price_zar": 1000, "status": "active"},
            {"id": "legacy", "submission_id": "s-fail", "agent_user_id": "uz", "price_zar": 900},  # no status
            {"id": "r1", "submission_id": "s-race", "agent_user_id": "ua", "price_zar": 1000, "status": "active",
             "updated_at": old}])
        statuses = lambda sid: db.cover_offers.find({"submission_id": sid}, {"_id": 0}).to_list(None)  # noqa: E731
        done = lambda sid: db.submissions.find_one({"id": sid})  # noqa: E731
        r = {}

        real = type(db.cover_offers).update_many

        async def lost(self, flt, *a, **k):
            if self.name == "cover_offers" and flt.get("submission_id") == "s-fail":
                raise RuntimeError("connection lost between the two writes")
            return await real(self, flt, *a, **k)
        monkeypatch.setattr(type(db.cover_offers), "update_many", lost)
        await sweep({"id": "s-fail"})
        monkeypatch.setattr(type(db.cover_offers), "update_many", real)
        r["after failure"] = ((await done("s-fail")).get("deal"), {c["id"]: c.get("status") for c in await statuses("s-fail")})
        r["retried"] = (await sweep({"id": "s-fail"}), (await done("s-fail"))["deal"]["done"],
                        {c["id"]: c.get("status") for c in await statuses("s-fail")})
        r["reopened archived"] = ((await api.patch("/api/submissions/s-fail/deal", headers=auth(tokens["b"]),
                                                   json={"done": None})).status_code,
                                  {c["id"]: c.get("status") for c in await statuses("s-fail")})

        sale = api.patch("/api/submissions/s-race/deal", headers=auth(tokens["b"]), json={
            "done": True, "sold": True, "sale_price_zar": 1000,
            "buyer": {"kind": "cover", "cover_id": "r1", "expected_price_zar": 1000, "expected_version": old}})
        swept, sold = await asyncio.gather(sweep({"id": "s-race"}), sale)
        r["race"] = (swept, sold.status_code, (await done("s-race"))["deal"]["done"],
                     (await db.cover_offers.find_one({"id": "r1"}))["status"])
        return r

    r = run(monkeypatch, scenario)
    assert r["after failure"][0] is None or r["after failure"][0].get("done") is None  # rolled back: no outcome
    assert r["after failure"][1] == {"f1": "active", "legacy": None}
    assert r["retried"] == (1, False, {"f1": "closed", "legacy": "closed"})
    assert r["reopened archived"] == (200, {"f1": "closed", "legacy": "closed"})
    assert r["race"] in [(0, 200, True, "accepted"), (1, 200, True, "accepted")]


def test_outcome_and_covers_change_together(monkeypatch):
    """#231: a cover is chosen only while open (a declined one is not) and at the price the dealer saw; two outcomes at once leave
    one winner; a failure mid-change rolls the deal and the covers back; the winner's push is queued with the change
    and sent once."""
    from datetime import datetime, timedelta, timezone
    old = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat()
    now = datetime.now(timezone.utc).isoformat()

    async def scenario(api, tokens, db):
        import asyncio
        from fastapi import HTTPException
        import push_direct
        from core import notify_outbox
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # delivery is driven by drain() below
        sent = []

        async def fake_send(_db, users, data, **kw):
            sent.append((tuple(users), data["title"]))
        monkeypatch.setattr(push_direct, "send", fake_send)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 120000, "status": "active", "updated_at": now},
            {"id": "c2", "submission_id": "sub-b", "agent_user_id": "uz", "price_zar": 110000, "status": "active", "updated_at": now},
            {"id": "c3", "submission_id": "sub-b", "agent_user_id": "uy", "price_zar": 130000, "status": "declined", "updated_at": old},
            {"id": "c4", "submission_id": "sub-b", "agent_user_id": "uw", "price_zar": 90000, "status": "closed", "updated_at": now}])
        h = auth(tokens["b"])
        versions = {"c1": now, "c2": now, "c3": old, "c4": now}

        def sell(cover, expected, version=None):
            return api.patch("/api/submissions/sub-b/deal", headers=h, json={
                "done": True, "sold": True, "sale_price_zar": expected,
                "buyer": {"kind": "cover", "cover_id": cover, "expected_price_zar": expected,
                          "expected_version": version or versions[cover]}})
        r = {"changed": (await sell("c1", 119000)).status_code, "declined": (await sell("c3", 130000)).status_code,
             "same price, other version": (await sell("c1", 120000, old)).status_code,
             "closed": (await sell("c4", 90000)).status_code, "no price": (await api.patch(
                 "/api/submissions/sub-b/deal", headers=h, json={"done": True, "buyer": {"kind": "cover", "cover_id": "c1"}})).status_code}

        real = notify_outbox.enqueue

        async def boom(*a, **k):
            raise HTTPException(503, "injected")
        monkeypatch.setattr(notify_outbox, "enqueue", boom)
        r["failed"] = (await sell("c1", 120000)).status_code
        r["after failure"] = ((await db.submissions.find_one({"id": "sub-b"})).get("deal") or {}).get("done"), \
            {c["id"]: c["status"] for c in await db.cover_offers.find({"submission_id": "sub-b"}).to_list(None)}
        monkeypatch.setattr(notify_outbox, "enqueue", real)

        both = await asyncio.gather(sell("c1", 120000), sell("c2", 110000))
        r["race"] = sorted(x.status_code for x in both)
        r["covers"] = {c["id"]: c["status"] for c in await db.cover_offers.find({"submission_id": "sub-b"}).to_list(None)}
        r["queued"] = await db.notify_outbox.count_documents({"channel": "push"})
        r["drain"] = (await notify_outbox.drain(), await notify_outbox.drain())
        r["sent"] = sent
        return r

    r = run(monkeypatch, scenario)
    assert r["changed"] == 409 and r["declined"] == 409 and r["closed"] == 409 and r["no price"] == 409
    assert r["same price, other version"] == 409
    assert r["failed"] == 503 and r["after failure"] == (None, {"c1": "active", "c2": "active", "c3": "declined", "c4": "closed"})
    assert r["race"] == [200, 409]
    winner = [k for k, v in r["covers"].items() if v == "accepted"]
    assert len(winner) == 1 and sorted(v for k, v in r["covers"].items() if k != winner[0]) == ["closed", "closed", "declined"]
    assert r["queued"] == 1 and r["drain"] == (1, 0) and len(r["sent"]) == 1 and r["sent"][0][1] == "Your cover was accepted"


def test_no_cover_once_the_outcome_is_recorded(monkeypatch):
    """#231 re-review: a first-time cover placed while a sale is being recorded either lands first and is closed by the
    sale, or waits for it and is refused; after the outcome, and on a car withdrawn for an edit, no cover is taken."""
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat()

    async def scenario(api, tokens, db):
        import asyncio
        from core import notify_outbox
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.cover_offers.insert_one({"id": "cz", "submission_id": "sub-b", "agent_user_id": "uz", "price_zar": 100000,
                                          "status": "active", "updated_at": now})
        sell = api.patch("/api/submissions/sub-b/deal", headers=auth(tokens["b"]), json={
            "done": True, "sold": True, "sale_price_zar": 100000,
            "buyer": {"kind": "cover", "cover_id": "cz", "expected_price_zar": 100000, "expected_version": now}})
        give = lambda sub, p: api.post(f"/api/submissions/{sub}/covers", headers=auth(tokens["a"]), json={"price_zar": p})  # noqa: E731
        sold, placed = await asyncio.gather(sell, give("sub-b", 105000))
        covers = {c["agent_user_id"]: c["status"] for c in await db.cover_offers.find({"submission_id": "sub-b"}).to_list(None)}
        later = (await give("sub-b", 106000)).status_code
        await db.submissions.insert_one({"id": "sub-r", "dealership_id": "DB", "dealer_id": "ub", "status": "pending",
                                         "retracted": True, "created_at": now})
        retracted = (await give("sub-r", 105000)).status_code
        # A re-submit under way: its covers can be neither placed nor accepted.
        await db.submissions.insert_one({"id": "sub-q", "dealership_id": "DB", "dealer_id": "ub", "status": "pending",
                                         "resubmit_in_progress": "new-id", "created_at": now})
        await db.cover_offers.insert_one({"id": "cq", "submission_id": "sub-q", "agent_user_id": "uz", "price_zar": 90000,
                                          "status": "active", "updated_at": now})
        accept = (await api.patch("/api/submissions/sub-q/deal", headers=auth(tokens["b"]), json={
            "done": True, "sold": True, "sale_price_zar": 90000,
            "buyer": {"kind": "cover", "cover_id": "cq", "expected_price_zar": 90000, "expected_version": now}})).status_code
        return sold.status_code, placed.status_code, covers, later, retracted, (await give("sub-q", 95000)).status_code, accept

    sold, placed, covers, later, retracted, resubmitting, accept = run(monkeypatch, scenario)
    assert sold == 200 and placed in (200, 409)
    assert covers["uz"] == "accepted" and covers.get("ua") in (None, "closed")  # never an open cover after the sale
    assert (placed == 200) == ("ua" in covers)
    assert later == 409 and retracted == 409 and resubmitting == 409 and accept == 409


def test_open_for_cover():
    """#231 re-review: a car that isn't there (deleted before the locked re-read) is not open for cover."""
    from core.deals import open_for_cover
    car = {"id": "s", "status": "pending", "created_at": "2099-01-01T00:00:00+00:00"}
    assert open_for_cover(car) is True
    assert open_for_cover(None) is False and open_for_cover({}) is False
    assert open_for_cover({**car, "resubmit_in_progress": "n"}) is False
    assert open_for_cover({**car, "deal": {"done": False}}) is False and open_for_cover({**car, "status": "declined"}) is False


def test_outbox_retries_only_failed_devices(monkeypatch):
    """#231 re-review: a provider's 429/5xx is a failure to retry, not a success; the retry goes only to the devices
    that failed; no device at all is done, not failed."""
    async def scenario(api, tokens, db):
        import push_direct
        from datetime import datetime, timezone
        from core import notify_outbox
        calls = []

        async def flaky(_db, users, data, tokens=None):
            calls.append(tokens)
            return {"devices": 2, "delivered": 1 if tokens is None else 1, "retry": ["t2"] if tokens is None else [], "skipped": []}
        monkeypatch.setattr(push_direct, "send", flaky)
        queued = [await notify_outbox.enqueue("n1", "push", ["ua"], {"title": "T", "message": "M"}) for _ in range(2)]
        first = await notify_outbox.drain()
        row = await db.notify_outbox.find_one({"id": "n1"})
        await db.notify_outbox.update_one({"id": "n1"}, {"$set": {"next_at": datetime.now(timezone.utc).isoformat()}})
        second = await notify_outbox.drain()

        async def nobody(_db, users, data, tokens=None):
            return {"devices": 0, "delivered": 0, "retry": [], "skipped": []}
        monkeypatch.setattr(push_direct, "send", nobody)
        await notify_outbox.enqueue("n2", "push", ["ub"], {"title": "T", "message": "M"})
        none = await notify_outbox.drain()

        async def refusing(_db, users, data, tokens=None):
            return {"devices": 1, "delivered": 0, "refused": 1, "retry": [], "skipped": []}
        monkeypatch.setattr(push_direct, "send", refusing)
        await notify_outbox.enqueue("n3", "push", ["ub"], {"title": "T", "message": "M"})
        refused = (await notify_outbox.drain(), (await db.notify_outbox.find_one({"id": "n3"}))["status"])
        return queued, first, row["status"], row["payload"].get("tokens"), second, calls, none, refused

    queued, first, status, tokens_kept, second, calls, none, refused = run(monkeypatch, scenario)
    assert queued == [True, False]  # the same key queues once
    assert (first, status, tokens_kept) == (0, "pending", ["t2"])
    assert second == 1 and calls == [None, ["t2"]]
    assert none == 1
    assert refused == (0, "failed")  # refused for good: recorded, not retried, not counted as sent


def test_cartrust_callback_rejects_bad_signatures(monkeypatch):
    monkeypatch.setenv("KREDO_API_KEY", "test-shared-secret")
    monkeypatch.delenv("KREDO_CARTRUST_SKIP_HMAC", raising=False)

    async def scenario(api, tokens, db):
        from routes import cartrust as kredo
        body = json.dumps({"vin": "WVWZZZ1KZAW000001", "client_guid": "nope", "status": "completed"}).encode()
        import time
        ts = str(int(time.time()))  # a callback is accepted only while fresh (#162)
        good = base64.b64encode(hmac.new(b"test-shared-secret", f"{ts}.".encode() + body, hashlib.sha256).digest()).decode()
        h = {kredo.CARTRUST_TIMESTAMP_HEADER: ts}
        unsigned = await api.post("/api/kredo/cartrust/callback", content=body)
        wrong = await api.post("/api/kredo/cartrust/callback", content=body, headers={**h, kredo.CARTRUST_HMAC_HEADER: "AAAA"})
        right = await api.post("/api/kredo/cartrust/callback", content=body, headers={**h, kredo.CARTRUST_HMAC_HEADER: good})
        return unsigned.status_code, wrong.status_code, right.status_code

    unsigned, wrong, right = run(monkeypatch, scenario)
    assert unsigned == 401 and wrong == 401
    assert right == 200  # valid signature accepted (no matching order, so nothing changes)


def test_cartrust_callback_signed_over_canonical_json(monkeypatch):
    """#458, Kredo's reply: the signature is over the body without its `hmac` object, as compact JSON with sorted
    keys (`cartrust_json` kept a string), not over the raw body. Tampering, a wrong key or an old timestamp fail."""
    monkeypatch.setenv("KREDO_API_KEY", "test-shared-secret")
    monkeypatch.delenv("KREDO_CALLBACK_SECRET", raising=False)
    monkeypatch.delenv("KREDO_CARTRUST_SKIP_HMAC", raising=False)
    monkeypatch.delenv("KREDO_CARTRUST_LEGACY_SIGNATURES", raising=False)
    import time
    from routes.cartrust import _verify_cartrust_signature as ok
    fields = {"status": "completed", "client_guid": "g-1", "vin": "WVWZZZ1KZAW000001",
              "cartrust_json": '{"owner": "Zoë", "km": 1}'}
    signed = json.dumps(fields, separators=(",", ":"), sort_keys=True, ensure_ascii=False)
    # As sent: keys out of order, with spaces, and the hmac object Kredo leaves out of the signature.
    raw = json.dumps({"vin": fields["vin"], "hmac": {"algorithm": "sha256"}, "status": "completed",
                      "cartrust_json": fields["cartrust_json"], "client_guid": "g-1"}, indent=2).encode()

    def sig(ts, text, key=b"test-shared-secret"):
        return base64.b64encode(hmac.new(key, f"{ts}.{text}".encode(), hashlib.sha256).digest()).decode()
    now, old = str(int(time.time())), str(int(time.time()) - 3600)
    assert ok(raw, sig(now, signed), timestamp=now)
    assert ok(raw, sig(now, signed.replace("Zoë", "Zo\\u00eb")), timestamp=now)  # non-ASCII escaped also verifies
    assert not ok(raw.replace(b"g-1", b"g-2"), sig(now, signed), timestamp=now)  # tampered
    assert not ok(raw, sig(now, signed, key=b"another-key"), timestamp=now)       # wrong key
    assert not ok(raw, sig(old, signed), timestamp=old)                            # an hour old
    assert not ok(b"not json", sig(now, "not json") + "x", timestamp=now)


def test_cartrust_callback_endpoint_with_kredo_signatures(monkeypatch):
    """#459 review, through the callback route itself: a supplier-shaped callback signed Kredo's way is applied once
    (quarantined here: no order matches), without its unsigned `hmac` object. The same signed content again, however it
    is formatted or whatever its `hmac` object holds, is a duplicate. A raw-signed callback still works. A wrong key, a
    missing, old or future timestamp, a malformed signature header and malformed JSON keep nothing."""
    monkeypatch.setenv("KREDO_API_KEY", "test-shared-secret")
    for k in ("KREDO_CALLBACK_SECRET", "KREDO_CARTRUST_SKIP_HMAC", "KREDO_CARTRUST_LEGACY_SIGNATURES", "KREDO_CALLBACK_IPS"):
        monkeypatch.delenv(k, raising=False)
    import time

    async def scenario(api, tokens, db):
        from routes import cartrust as kredo
        fetched = []

        async def no_download(url):
            fetched.append(url)
            raise AssertionError("no report is downloaded for these callbacks")
        monkeypatch.setattr(kredo, "_download_pdf", no_download)
        cb, now = "/api/kredo/cartrust/callback", int(time.time())
        fields = {"client_guid": "nope", "status": "completed", "vin": "WVWZZZ1KZAW000001",
                  "cartrust_json": '{"owner":"Zoë","km":1}'}
        signed = json.dumps(fields, separators=(",", ":"), sort_keys=True, ensure_ascii=False)
        pretty = json.dumps({"vin": fields["vin"], "hmac": {"alg": "sha256"}, "status": "completed",
                             "cartrust_json": fields["cartrust_json"], "client_guid": "nope"}, indent=2).encode()

        def sig(ts, text, key=b"test-shared-secret"):
            return base64.b64encode(hmac.new(key, f"{ts}.".encode() + text, hashlib.sha256).digest()).decode()

        def post(body, ts, signature):
            h = {kredo.CARTRUST_HMAC_HEADER: signature}
            if ts is not None:
                h[kredo.CARTRUST_TIMESTAMP_HEADER] = str(ts)
            return api.post(cb, content=body, headers=h)
        stored = lambda: db.cartrust_unmatched_callbacks.find({}, {"_id": 0}).to_list(None)  # noqa: E731
        deliveries = lambda: db.cartrust_callback_deliveries.count_documents({})  # noqa: E731
        good = sig(now, signed.encode())
        r = {"refused": [
            (await post(pretty, now, sig(now, signed.encode(), key=b"wrong"))).status_code,  # wrong key
            (await post(pretty, None, good)).status_code,                                     # no timestamp
            (await post(pretty, now - 3600, sig(now - 3600, signed.encode()))).status_code,   # an hour old
            (await post(pretty, now + 3600, sig(now + 3600, signed.encode()))).status_code,   # an hour ahead
            (await post(pretty, now, ("ü" + good[1:]).encode("latin-1"))).status_code,       # not base64
        ]}
        r["kept after refusals"] = (len(await stored()), await deliveries())
        first = await post(pretty, now, good)
        r["first"] = (first.status_code, first.json().get("quarantined"))
        compact = json.dumps({**fields, "hmac": {"alg": "changed", "extra": [1, 2]}}).encode()  # other format and hmac
        again = await post(compact, now, good)
        r["again"] = again.json()
        rows = await stored()
        r["stored"] = (len(rows), "hmac" in rows[0]["payload"])
        raw = json.dumps({"client_guid": "raw-1", "status": "completed"}).encode()
        r["raw-signed"] = (await post(raw, now, sig(now, raw))).status_code
        for bad in (b'{"vin":"a","vin":"b"}', b'{"km": NaN}', b'{"km": 1e400}', b'{"a": {"b": [1e999]}}', b"[1, 2]",
                    b"\xff\xfe"):
            r.setdefault("malformed", []).append((await post(bad, now, sig(now, bad))).status_code)
        r["kept at the end"] = (len(await stored()), await deliveries(), fetched)
        return r

    r = run(monkeypatch, scenario)
    assert r["refused"] == [401] * 5 and r["kept after refusals"] == (0, 0)
    assert r["first"] == (200, True)
    assert r["again"] == {"ok": True, "duplicate": True}      # same signed content: one delivery
    assert r["stored"] == (1, False)                          # the unsigned hmac object is never kept
    assert r["raw-signed"] == 200                             # Kredo's documented scheme still verifies
    assert r["malformed"] == [400] * 6                        # signed, but not one strict JSON object (1e400 too)
    assert r["kept at the end"] == (2, 2, [])


def test_pdf_builders_return_pdfs(monkeypatch):
    async def scenario(api, tokens, db):
        # a legacy pointer to an externally hosted copy is never followed: the PDF is always built fresh
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"pdf_cache_etag": "x", "pdf_cache_url": "https://images.example.com/x.pdf"}})
        valuation = await api.get("/api/submissions/sub-b/valuation.pdf", headers=auth(tokens["b"]))
        return valuation

    valuation = run(monkeypatch, scenario)
    assert valuation.status_code == 200 and valuation.content[:5] == b"%PDF-"


def test_document_links_use_short_lived_grants_and_refuse_deleted_accounts(monkeypatch):
    async def scenario(api, tokens, db):
        path = "/api/submissions/sub-b/valuation.pdf"
        b = auth(tokens["b"])
        grant = (await api.post("/api/auth/download-grant", headers=b, json={"path": path})).json()["token"]
        other = (await api.post("/api/auth/download-grant", headers=b, json={"path": "/api/submissions/x/valuation.pdf"})).json()["token"]
        r = {
            "session token in URL": (await api.get(f"{path}?access_token={tokens['b']}")).status_code,
            "grant for this path": (await api.get(f"{path}?access_token={grant}")).status_code,
            "grant for another path": (await api.get(f"{path}?access_token={other}")).status_code,
            "grant as a header": (await api.get(path, headers=auth(grant))).status_code,
            "bad grant path": (await api.post("/api/auth/download-grant", headers=b, json={"path": "/etc/passwd"})).status_code,
        }
        await db.users.update_one({"id": "ub"}, {"$set": {"deleted_at": "2026-11-30T12:00:00+00:00"}})
        r["deleted: header"] = (await api.get(path, headers=b)).status_code
        r["deleted: grant"] = (await api.get(f"{path}?access_token={grant}")).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["session token in URL"] == 401 and r["grant for another path"] == 401 and r["grant as a header"] == 401
    assert r["grant for this path"] in (200, 302)
    assert r["bad grant path"] == 400
    assert r["deleted: header"] == 401 and r["deleted: grant"] == 401


def test_supplier_failures_on_dealer_routes_are_plain_and_logged_bounded(monkeypatch):
    """#511: when the vehicle data supplier fails, every dealer route answers in plain words: no supplier name, no
    upstream text, status or body. The log keeps only the operation, an HTTP status and our own id."""
    import routes.cartrust
    import routes.kredo
    import routes.kredo_vin_history
    import routes.market_values
    import services.kredo_support as support
    import services.tu_supplier
    from services.kredo_client import KredoAPIError

    SECRET = "UPSTREAM-SECRET-503"

    def fail(*_a, **_k):
        raise KredoAPIError(f"Kredo said: {SECRET}", upstream_status=503, upstream_body={"error": SECRET})

    class Failing:
        async def makes(self, *a, **k): fail()
        async def models(self, *a, **k): fail()
        async def years(self, *a, **k): fail()
        async def derivatives(self, *a, **k): fail()
        async def value(self, *a, **k): fail()
        async def tu_values(self, *a, **k): fail()
        async def vin_history(self, *a, **k): fail()
        async def order_cartrust_pdf(self, *a, **k): fail()

    class Refusing(Failing):  # answers, but with a non-zero code and its own message
        async def tu_values(self, *a, **k):
            return {"code": 7, "message": f"Kredo refused: {SECRET}"}

    client = {"now": Failing()}
    for mod in (routes.cartrust, routes.kredo, routes.kredo_vin_history, services.tu_supplier):
        monkeypatch.setattr(mod, "get_kredo_client", lambda: client["now"])
    logged = []

    class Recorder:
        def warning(self, msg, *args):
            logged.append(msg % args)

        def __getattr__(self, _name):
            return lambda *a, **k: None

    monkeypatch.setattr(support, "logger", Recorder())

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"license_plate": "CA123456", "mileage": 50000}})
        b = auth(tokens["b"])
        calls = {
            "tu values": ("post", "/api/kredo/tu-values", {"submission_id": "sub-b"}),
            "accident history": ("post", "/api/kredo/vin-history",
                                 {"vin": "WVWZZZ1KZAW000001", "submission_id": "sub-b", "refresh": True}),
            "ownership order": ("post", "/api/kredo/cartrust/order", {"submission_id": "sub-b"}),
        }
        out = {}
        for name, (method, url, body) in calls.items():
            r = await (api.get(url, headers=b) if method == "get" else api.post(url, headers=b, json=body))
            out[name] = (r.status_code, r.text)
        client["now"] = Refusing()
        r = await api.post("/api/kredo/tu-values", headers=b, json={"submission_id": "sub-b"})
        out["tu values refused"] = (r.status_code, r.text)
        return out

    out = run(monkeypatch, scenario)
    for name, (status, text) in out.items():
        assert status == 502, (name, status, text)
        assert "kredo" not in text.lower() and SECRET not in text and "upstream" not in text, (name, text)
    assert logged and all(SECRET not in line and "Kredo" not in line for line in logged), logged
    assert any("op=ownership_order status=503 ref=sub-b" in line for line in logged), logged
    assert any("op=tu_values_refused status=7 ref=sub-b" in line for line in logged), logged


@pytest.mark.parametrize("undone", [{"done": None}, {"done": False, "no_deal_reason": "Covers too low"}, "before the fix"])
def test_a_sale_recorded_again_after_it_was_undone_has_the_new_date(monkeypatch, undone):
    """Review M20 (#1499). Reopening an outcome kept its sale date, so the sale recorded weeks later stood under the old
    one: on the car, on Home and in the weekly summary. Correcting a standing sale still keeps its date."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})

        async def patch(**body):
            saved = await api.patch("/api/submissions/sub-b/deal", headers=auth(tokens["b"]), json=body)
            assert saved.status_code == 200, saved.text
            return saved.json()["deal"]
        sale = {"done": True, "sold": True, "sale_price_zar": 100000, "buyer": {"kind": "stock"}}
        await patch(**sale)
        old = {"sold_at": "2026-11-01T08:00:00+00:00", "purchased_at": "2026-11-01T08:00:00+00:00"}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {f"deal.{k}": v for k, v in old.items()}})
        dates = lambda deal: {k: deal.get(k) for k in old}  # noqa: E731
        corrected = dates(await patch(**{**sale, "sale_price_zar": 110000}))
        open_ = dates(await patch(**(undone if isinstance(undone, dict) else {"done": None})))
        if not isinstance(undone, dict):  # reopened by the older server, which left the dates
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {f"deal.{k}": v for k, v in old.items()}})
        return old, corrected, open_, dates(await patch(**sale))

    old, corrected, open_, again = run(monkeypatch, scenario)
    assert corrected == old
    assert open_ == {"sold_at": None, "purchased_at": None}
    assert min(again.values()) > "2026-12" and again["sold_at"] == again["purchased_at"]
