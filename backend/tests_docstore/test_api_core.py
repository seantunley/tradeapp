"""Core API guarantees, exercised in-process through the real app (no running server, no vendor calls):
sign-in, dealership isolation, admin-only access, the CarTrust signature check and PDF generation."""
from conftest import use_test_db
import asyncio
import base64
import hashlib
import hmac
import json
import os
import uuid

import httpx
import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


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
                                         "make_name": "VW", "model_name": "Polo", "created_at": "2026-11-01T00:00:00+00:00"})
        # Signed in fully (password and a code), just now: admins need a second factor (core.auth).
        tokens = {k: server.sign_token(u["id"], u["email"], u["role"], amr=("pwd", "otp")) for k, u in users.items()}
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t")
        try:
            return await scenario(api, tokens, db)
        finally:
            await api.aclose()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    return asyncio.run(go())


def auth(tok):
    return {"Authorization": f"Bearer {tok}"}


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
    no deal takes one of the reasons and reopens the covers."""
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
        done = await patch({"done": True, "sold": True, "sale_price_zar": 118000, "buyer": {"kind": "cover", "cover_id": "c1"}})
        out["done"] = done.status_code
        statuses = lambda: db.cover_offers.find({"submission_id": "sub-b"}, {"_id": 0}).to_list(None)  # noqa: E731
        covers = {c["id"]: c["status"] for c in await statuses()}
        out["bad reason"] = (await patch({"done": False, "no_deal_reason": "Bored"})).status_code
        no = (await patch({"done": False, "no_deal_reason": "Covers too low"})).json()["deal"]
        reopened = {c["id"]: c["status"] for c in await statuses()}
        return out, done.json()["deal"], covers, no, reopened

    out, done, covers, no, reopened = run(monkeypatch, scenario)
    assert out == {"buy-in alone": 200, "other car's cover": 400, "done": 200, "bad reason": 400}
    assert done["buyer"] == {"kind": "cover", "cover_id": "c1"} and done["sale_price_zar"] == 118000
    assert covers == {"c1": "accepted", "c2": "closed"}
    assert no["done"] is False and no["no_deal_reason"] == "Covers too low" and no["buyer"] is None
    assert no["purchase_price_zar"] == 100000 and no["sale_price_zar"] is None  # the buy-in stays; the sale goes
    assert reopened == {"c1": "active", "c2": "active"}


def test_saved_search_alerts(monkeypatch):
    """#211 step 4c: an agent saves a search; a new matching car from another dealership alerts by the chosen channels;
    a car that doesn't match, or comes from the agent's own dealership, does not."""
    async def scenario(api, tokens, db):
        from core import notifications, saved_searches, util
        sent = []

        async def fake_push(users, data):
            sent.append(("push", tuple(users)))

        async def fake_email(**kw):
            sent.append(("email", kw["to"]))
            return True
        monkeypatch.setattr(notifications, "send_push", fake_push)
        monkeypatch.setattr(util, "send_email", fake_email)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        made = await api.post("/api/cover/saved-searches", headers=h, json={
            "name": "SUVs", "filters": {"body": "SUV", "trans": "Automatic"}, "channels": ["Push", "Email"]})
        bad = await api.post("/api/cover/saved-searches", headers=h, json={"name": "x", "filters": {"body": "Tank"}})
        listed = (await api.get("/api/cover/saved-searches", headers=h)).json()["saved_searches"]
        suv = {"id": "n1", "dealership_id": "DB", "make_name": "Kia", "model_name": "Seltos", "body_type": "SUV",
               "transmission": "Automatic CVT", "year_registered": 2020, "mileage": 64000}
        out = {"match": await saved_searches.alert_new_car(suv),
               "no match": await saved_searches.alert_new_car({**suv, "body_type": "Sedan"}),
               "own dealership": await saved_searches.alert_new_car({**suv, "dealership_id": "DA"})}
        off = await api.patch(f"/api/cover/saved-searches/{made.json()['saved_search']['id']}", headers=h, json={"alerts": False})
        out["alerts off"] = await saved_searches.alert_new_car(suv)
        other = await api.delete(f"/api/cover/saved-searches/{made.json()['saved_search']['id']}", headers=auth(tokens["b"]))
        return made.status_code, bad.status_code, len(listed), out, off.status_code, other.status_code, sent

    made, bad, n, out, off, other, sent = run(monkeypatch, scenario)
    assert (made, bad, n, off) == (200, 422, 1, 200)
    assert out == {"match": 1, "no match": 0, "own dealership": 0, "alerts off": 0}
    assert sent == [("push", ("ua",)), ("email", "a@example.com")]
    assert other in (403, 404)  # another dealer can neither see nor delete it


def test_weekly_summary(monkeypatch):
    """#211 Profile: the weekly trading summary is off by default; switched on, it goes out on Monday from 07:00 SAST,
    once per person per week, counting last week (Mon-Sun SAST) for their dealership."""
    from datetime import datetime, timezone

    async def scenario(api, tokens, db):
        from core import notifications, util, weekly_summary
        sent = []

        async def fake_push(users, data):
            sent.append(("push", tuple(users), data["message"]))

        async def fake_email(**kw):
            sent.append(("email", kw["to"], kw["html"]))
            return True
        monkeypatch.setattr(notifications, "send_push", fake_push)
        monkeypatch.setattr(util, "send_email", fake_email)
        defaults = (await api.get("/api/notifications/preferences", headers=auth(tokens["b"]))).json()["preferences"]
        await api.put("/api/notifications/preferences", headers=auth(tokens["a"]), json={"preferences": {"weekly_summary": True}})
        wk = "2026-11-2{}T10:00:00+00:00".format
        await db.submissions.insert_many([
            {"id": "a1", "dealership_id": "DA", "created_at": wk(5)},                       # submitted in the week
            {"id": "a2", "dealership_id": "DA", "created_at": wk(5), "retracted": True},    # superseded: not counted
            {"id": "a0", "dealership_id": "DA", "created_at": "2026-11-10T10:00:00+00:00",
             "deal": {"done": True, "purchased_at": wk(6)}}])                               # deal done in the week
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "a1", "agent_dealership_id": "DB", "created_at": wk(6)},
            {"id": "c2", "submission_id": "sub-b", "agent_dealership_id": "DA", "created_at": wk(7)},
            {"id": "c3", "submission_id": "a1", "agent_dealership_id": "DB",
             "created_at": "2026-11-29T22:30:00+00:00"}])                                    # Monday 00:30 SAST: next week
        early = await weekly_summary.send_weekly(datetime(2026, 11, 30, 4, 0, tzinfo=timezone.utc))   # 06:00 SAST
        first = await weekly_summary.send_weekly(datetime(2026, 11, 30, 6, 0, tzinfo=timezone.utc))   # 08:00 SAST
        again = await weekly_summary.send_weekly(datetime(2026, 11, 30, 9, 0, tzinfo=timezone.utc))
        tuesday = await weekly_summary.send_weekly(datetime(2026, 12, 1, 6, 0, tzinfo=timezone.utc))
        return defaults, (early, first, again, tuesday), sent

    defaults, runs, sent = run(monkeypatch, scenario)
    assert defaults["weekly_summary"] is False and defaults["cover_offer_received"] is True
    assert runs == (0, 1, 0, 0)
    expected = "1 car submitted · 1 cover received · 1 deal done · 1 cover given"
    assert [s[:2] for s in sent] == [("email", "a@example.com"), ("push", ("ua",))]
    assert sent[1][2] == expected and "A Motors" in sent[0][2] and "23 Nov – 29 Nov 2026" in sent[0][2]


def test_scan_link(monkeypatch):
    """#211 step 7: Get cover's scan link: the dealer's phone posts the decoded disc; only that dealer sees it; without
    BulkSMS set up nothing is sent and the link is returned for the screen."""
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "A", "last_name": "B", "phone": "082 555 0142"}}})
        made = (await api.post("/api/scan-links", headers=auth(tokens["a"]))).json()
        before = (await api.get(f"/api/scan-links/{made['id']}", headers=auth(tokens["a"]))).json()
        other = (await api.get(f"/api/scan-links/{made['id']}", headers=auth(tokens["b"]))).status_code
        posted = (await api.post(f"/api/scan-links/{made['id']}/disc", headers=auth(tokens["a"]),
                                 json={"vin": "AHTKB3CD702614573", "license_number": "CA 482-913", "evil": "x"})).status_code
        after = (await api.get(f"/api/scan-links/{made['id']}", headers=auth(tokens["a"]))).json()
        return made, before, other, posted, after

    made, before, other, posted, after = run(monkeypatch, scenario)
    assert made["sent"] is False and made["to"] == "082 ••• 0142" and "/scan?link=" in made["url"]
    assert before == {"status": "waiting", "disc": None}
    assert other == 404 and posted == 200
    assert after == {"status": "scanned", "disc": {"vin": "AHTKB3CD702614573", "license_number": "CA 482-913"}}


def test_covers_expire_after_14_days(monkeypatch):
    """#211: a cover closes 14 days after it was last placed; the submitter and the cover's dealer are told once.
    A cover on a car whose outcome is recorded closes without a word."""
    from datetime import datetime, timedelta, timezone

    async def scenario(api, tokens, db):
        from core import cover_expiry, notifications
        sent = []

        async def fake_push(users, data):
            sent.append((tuple(users), data["title"]))
        monkeypatch.setattr(notifications, "send_push", fake_push)
        now = datetime.now(timezone.utc)
        old, fresh = (now - timedelta(days=15)).isoformat(), (now - timedelta(days=1)).isoformat()
        await db.submissions.insert_one({"id": "sub-done", "dealer_id": "ub", "deal": {"done": False}})
        await db.cover_offers.insert_many([
            {"id": "old", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000, "status": "active", "updated_at": old},
            {"id": "new", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000, "status": "active", "updated_at": fresh},
            {"id": "moot", "submission_id": "sub-done", "agent_user_id": "ua", "price_zar": 1000, "status": "active", "updated_at": old}])
        first = await cover_expiry.expire_covers()
        again = await cover_expiry.expire_covers()
        statuses = {c["id"]: c["status"] for c in await db.cover_offers.find({}, {"_id": 0}).to_list(None)}
        return first, again, statuses, sent

    first, again, statuses, sent = run(monkeypatch, scenario)
    assert (first, again) == (2, 0)
    assert statuses == {"old": "expired", "new": "active", "moot": "expired"}
    assert sorted(sent) == [(("ua",), "Your cover expired"), (("ub",), "A cover expired")]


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


def test_pdf_builders_return_pdfs(monkeypatch):
    async def scenario(api, tokens, db):
        # a legacy pointer to an externally hosted copy is never followed: the PDF is always built fresh
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"pdf_cache_etag": "x", "pdf_cache_url": "https://res.cloudinary.com/x.pdf"}})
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