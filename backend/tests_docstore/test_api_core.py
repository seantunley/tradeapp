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
            "a": {"id": "ua", "email": "a@example.com", "role": "dealer", "dealership_id": "DA",
                  "agreement_accepted_at": "2026-12-01T00:00:00+00:00"},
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
                                                          json={"type": "outvin_spec", "accepted_charge": True})).status_code,
            "dealer audit log": (await api.get("/api/admin/audit", headers=auth(tokens["a"]))).status_code,
            "dealer trash": (await api.get("/api/admin/trash", headers=auth(tokens["a"]))).status_code,
            "dealer admin billing": (await api.get("/api/admin/billing", headers=auth(tokens["a"]))).status_code,
            "admin audit log": (await api.get("/api/admin/audit", headers=auth(tokens["admin"]))).status_code,
        }

    codes = run(monkeypatch, scenario)
    assert codes["owner reads"] == 200
    assert codes["other dealer reads"] in (403, 404)
    assert codes["other dealer orders report"] in (403, 404)
    assert codes["dealer audit log"] == codes["dealer trash"] == codes["dealer admin billing"] == 403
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


def test_cover_fee_invoiced_and_statement_itemised(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import billing
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"name": "Société Motors"}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"billing_charge_cents": 5000}})
        await db.report_orders.insert_one({"id": "cv1", "type": "cover_offer", "dealership_id": "DB", "name": "Cover Offer · TA-9",
                                           "billing_charge_cents": 1000, "vat_inclusive": True,
                                           "delivered_at": "2026-11-05T08:00:00+00:00"})
        lines = await billing._invoice_line_items("DB", *billing._period_bounds(2026, 11))
        stmt = await api.get("/api/admin/dealerships/DB/statement.pdf", headers=auth(tokens["admin"]))
        return lines, stmt, billing.zar_to_cents("0.285"), billing.zar_to_cents("1 000.10".replace(" ", ""))

    lines, stmt, c1, c2 = run(monkeypatch, scenario)
    cover = [li for li in lines if li["type"] == "cover_fee"]
    assert cover and cover[0]["vat_inclusive"] is True and cover[0]["amount_cents"] == 1000
    assert stmt.status_code == 200 and stmt.content[:5] == b"%PDF-"   # accented name no longer a 500
    assert (c1, c2) == (29, 100010)                                     # exact decimal rounding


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
        from routes import billing
        inv = {"reference": "INV-000001", "period_label": "November 2026", "generated_at": "2026-12-01T07:00:00+00:00",
               "line_items": [{"date": "2026-11-02", "description": "TA-1 · 2020 VW Polo <b>&", "amount_cents": 5000, "vat_inclusive": True}],
               "subtotal_cents": 4348, "vat_cents": 652, "total_cents": 5000, "vat_rate_percent": 15.0}
        invoice_pdf = await asyncio.to_thread(billing._build_invoice_pdf, inv, {"name": "A Motors"}, await billing._get_company_settings())
        await db.dealer_invoices.insert_one({**inv, "id": "inv1", "dealership_id": "DB"})
        streamed = await api.get("/api/billing/my-invoice/inv1.pdf", headers=auth(tokens["b"]))
        # a legacy pointer to an externally hosted copy is never followed: the PDF is always built fresh
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"pdf_cache_etag": "x", "pdf_cache_url": "https://res.cloudinary.com/x.pdf"}})
        valuation = await api.get("/api/submissions/sub-b/valuation.pdf", headers=auth(tokens["b"]))
        return invoice_pdf, streamed, valuation

    invoice_pdf, streamed, valuation = run(monkeypatch, scenario)
    assert invoice_pdf[:5] == b"%PDF-"
    assert streamed.status_code == 200 and streamed.content[:5] == b"%PDF-"  # through the endpoint, not just the builder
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