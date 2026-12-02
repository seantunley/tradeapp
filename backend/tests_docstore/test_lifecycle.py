"""Scenarios ported from the retired backend/tests suite (ARCH-4), run in-process through the real app:
the submission lifecycle and admin pricing, cover-offer gating and billing, and the public valuation
state machine with its rate limits."""
import os

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
CAR = {"make": "VW", "fuel_type": "Petrol", "year_of_production": 2020, "transmission": "Manual", "model": "Polo",
       "derivative": "1.0 TSI", "year_registered": 2020, "manual_entry": True, "colour": "White", "photos": {},
       "mileage": 50000, "unseen": True}


def test_submission_lifecycle_and_admin_pricing(monkeypatch):
    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"pay_in_arrears": True}})  # credit terms: no deposit needed
        r = {"unaccepted": (await api.post("/api/submissions", headers=a, json=CAR)).status_code}
        first = await api.post("/api/submissions", headers={**a, "Idempotency-Key": "k1"}, json={**CAR, "billing_accepted": True})
        again = await api.post("/api/submissions", headers={**a, "Idempotency-Key": "k1"}, json={**CAR, "billing_accepted": True})
        sid = first.json()["id"]
        r.update(first=first.status_code, again=again.json(), sid=sid, count=await db.submissions.count_documents({"dealer_id": "ua"}),
                 charge=(await db.submissions.find_one({"id": sid}))["billing_charge_cents"])
        r["dealer prices"] = (await api.post(f"/api/admin/submissions/{sid}/price", headers=a, json={"price": 1})).status_code
        r["offer"] = (await api.post(f"/api/admin/submissions/{sid}/price", headers=admin, json={"price": 100000})).status_code
        r["reprice no reason"] = (await api.post(f"/api/admin/submissions/{sid}/price", headers=admin, json={"price": 95000})).status_code
        r["reprice"] = (await api.post(f"/api/admin/submissions/{sid}/price", headers=admin,
                                       json={"price": 95000, "change_comment": "Market moved"})).status_code
        r["decline priced"] = (await api.post(f"/api/admin/submissions/{sid}/decline", headers=admin)).status_code
        r["owner view"] = (await api.get(f"/api/submissions/{sid}", headers=a)).json()
        r["other dealer"] = (await api.get(f"/api/submissions/{sid}", headers=auth(tokens["b"]))).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["unaccepted"] == 400                                        # the R50 must be accepted per submission
    assert r["first"] == 200 and r["again"]["duplicate"] is True and r["again"]["id"] == r["sid"]
    assert r["count"] == 1 and r["charge"] == 5000                       # one submission, charged once
    assert r["dealer prices"] == 403 and r["offer"] == 200
    assert r["reprice no reason"] == 400 and r["reprice"] == 200         # a changed price needs a reason
    assert r["decline priced"] == 400
    sub = r["owner view"].get("submission", r["owner view"])
    assert sub["status"] == "priced" and sub["price"] == 95000
    assert [h["new_price"] for h in sub["price_history"]] == [100000, 95000]
    assert r["other dealer"] in (403, 404)


def test_cover_offer_gating_and_billing(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"purchase_price_zar": 1}, "admin_pricing": {"x": 1}}})
        r = {"not an agent": (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})).status_code}
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.update_many({"id": {"$in": ["DA", "DB"]}}, {"$set": {"pay_in_arrears": True}})  # credit terms
        r["own stock"] =(await api.post("/api/submissions/sub-b/covers", headers=auth(tokens["b"]), json={"price_zar": 1})).status_code
        r["zero"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 0})).status_code
        r["first"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})).json()
        r["update"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 92000})).json()
        r["fees"] = await db.report_orders.find({"type": "cover_offer"}, {"_id": 0}).to_list(10)
        r["agent view"] = (await api.get("/api/cover/submissions/sub-b", headers=a)).json()["submission"]
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"pay_in_arrears": False, "wallet_balance_cents": 0}})
        r["depleted"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 93000})).status_code
        await db.users.update_one({"id": "ua"}, {"$set": {"active": False}})
        r["suspended"] = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 93000})).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["not an agent"] == 403 and r["own stock"] == 403 and r["zero"] == 400
    assert r["first"]["billed_zar"] == 10 and r["update"]["billed_zar"] == 0
    assert r["update"]["cover"]["price_zar"] == 92000 and r["update"]["cover"]["history"][0]["price_zar"] == 90000
    assert len(r["fees"]) == 1 and r["fees"][0]["billing_charge_cents"] == 1000 and r["fees"][0]["vat_inclusive"] is True
    assert "deal" not in r["agent view"] and "admin_pricing" not in r["agent view"]   # agents price without anchoring
    assert r["depleted"] == 402 and r["suspended"] in (401, 403)


def test_public_valuation_state_machine_and_rate_limits(monkeypatch):
    import server
    from routes import public_valuation as pv
    monkeypatch.setattr(pv, "TURNSTILE_SECRET", "")
    sent = []

    async def fake_send_email(to, subject, html):
        sent.append(to)
        return True
    import core.util
    monkeypatch.setattr(core.util, "send_email", fake_send_email)

    def lead(phone, **seller):
        return {"seller": {"full_name": "Thandi M", "phone": phone, "email": "seller@example.com", "consent_accepted": True, **seller},
                "vehicle": {"year": 2019, "make": "Toyota", "model": "Corolla", "mileage": 80000},
                "condition": {"overall": "Good", "service_history": "Full"},
                "photos": {s: PNG for s in ("front", "rear", "left", "right", "interior", "dash")}}

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        r = {"no consent": (await api.post("/api/public/valuation", json=lead("0821111111", consent_accepted=False))).status_code,
             "no photos": (await api.post("/api/public/valuation", json={**lead("0821111111"), "photos": {}})).status_code}
        # One caller rotating a spoofed X-Forwarded-For: the proxy's own entry (right-most) is what counts.
        codes = [(await api.post("/api/public/valuation", json=lead(f"08200000{i:02d}"),
                                 headers={"X-Forwarded-For": f"10.0.0.{i}, 203.0.113.7"})).status_code for i in range(4)]
        r["spoofed ip"] = codes
        # The same phone from different addresses is limited too.
        r["phone"] = [(await api.post("/api/public/valuation", json=lead("0839999999"),
                                      headers={"X-Forwarded-For": f"198.51.100.{i}"})).status_code for i in range(4)]
        ref = (await db.public_submissions.find_one({"seller.phone": "+27839999999"}))["reference"]
        r["pdf before price"] = (await api.get(f"/api/public/valuation/{ref}/pdf?t=x")).status_code
        r["deliver before price"] = (await api.post(f"/api/admin/public-submissions/{ref}/deliver", headers=admin,
                                                    json={"whatsapp_message": "Your valuation: {{pdf_url}}"})).status_code
        r["dealer prices"] = (await api.post(f"/api/admin/public-submissions/{ref}/price", headers=auth(tokens["a"]), json={"price": 1})).status_code
        r["price"] = (await api.post(f"/api/admin/public-submissions/{ref}/price", headers=admin, json={"price": 150000})).status_code
        d = (await api.post(f"/api/admin/public-submissions/{ref}/deliver", headers=admin,
                            json={"whatsapp_message": "Your valuation: {{pdf_url}}"})).json()
        token = d["pdf_url"].split("t=")[1]
        r["deliver"] = d
        r["pdf bad token"] = (await api.get(f"/api/public/valuation/{ref}/pdf?t=wrong")).status_code
        pdf = await api.get(f"/api/public/valuation/{ref}/pdf?t={token}")
        r["pdf"] = (pdf.status_code, pdf.content[:5])
        r["delete delivered"] = (await api.delete(f"/api/admin/public-submissions/{ref}", headers=admin)).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["no consent"] == 400 and r["no photos"] == 400
    assert r["spoofed ip"] == [200, 200, 200, 429]
    assert r["phone"] == [200, 200, 200, 429]
    assert r["pdf before price"] == 400 and r["deliver before price"] == 400
    assert r["dealer prices"] == 403 and r["price"] == 200
    assert r["deliver"]["delivered"] is True and r["deliver"]["email_sent"] is True and sent == ["seller@example.com"]
    assert r["pdf bad token"] == 403 and r["pdf"] == (200, b"%PDF-")
    assert r["delete delivered"] == 409                                  # the delivery ledger is locked


def test_failed_report_order_goes_to_trash_and_can_be_retried(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"pay_in_arrears": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Porsche", "vin": "XXXZZZ00000000000"}})
        b = auth(tokens["b"])
        order = {"type": "porsche_vin", "accepted_charge": True}
        first = await api.post("/api/submissions/sub-b/reports", headers=b, json=order)
        again = await api.post("/api/submissions/sub-b/reports", headers=b, json=order)
        trash = await db.trash.find({}, {"_id": 0}).to_list(10)
        left = await db.report_orders.count_documents({"submission_id": "sub-b"})
        return first, again, trash, left

    first, again, trash, left = run(monkeypatch, scenario)
    assert first.status_code == 400 and again.status_code == 400   # undecodable VIN; the retry is not blocked (no 409)
    assert left == 0                                                 # no charge row left behind
    assert len(trash) == 2 and all("not charged" in t["reason"] for t in trash)   # each attempt kept, with why


def test_client_ip_ignores_caller_supplied_addresses(monkeypatch):
    import governance
    h = {"x-forwarded-for": "6.6.6.6, 203.0.113.7"}
    assert governance.client_ip(h, "10.1.1.1") == "203.0.113.7"          # the entry our proxy added
    assert governance.client_ip({}, "10.1.1.1") == "10.1.1.1"
    monkeypatch.setattr(governance, "TRUSTED_PROXY_HOPS", 0)
    assert governance.client_ip(h, "10.1.1.1") == "10.1.1.1"             # no proxy: the header is ignored
    monkeypatch.setattr(governance, "TRUSTED_PROXY_HOPS", 2)
    assert governance.client_ip(h, "10.1.1.1") == "6.6.6.6"


def test_production_refuses_test_bypasses():
    import subprocess
    import sys
    env = {**os.environ, "APP_ENV": "production", "TURNSTILE_TEST_BYPASS_TOKEN": "x", "DATABASE_URL": "postgresql://u",
           "DB_NAME": "x", "JWT_SECRET": "x", "ADMIN_PASSWORD": "x"}
    r = subprocess.run([sys.executable, "-c", "import core.config"], env=env, capture_output=True, text=True,
                       cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert r.returncode != 0 and "Refusing to start in production" in r.stderr
    r2 = subprocess.run([sys.executable, "-c", "import core.config"], env={**env, "APP_ENV": "development"},
                        capture_output=True, text=True, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert r2.returncode == 0, r2.stderr
    # A typo is refused rather than treated as "not production" (#37 RR-8).
    for typo in ("prod", "staging", "Production-1"):
        r3 = subprocess.run([sys.executable, "-c", "import core.config"], env={**env, "APP_ENV": typo},
                            capture_output=True, text=True, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        assert r3.returncode != 0 and "APP_ENV must be one of" in r3.stderr, typo


def test_production_requires_a_real_pdf_link_secret():
    """#37 RR-11: production refuses the well-known fallback (or a short secret) for signing public PDF links."""
    import subprocess
    import sys
    base = {**os.environ, "APP_ENV": "production", "DATABASE_URL": "postgresql://u?sslmode=verify-full", "DB_NAME": "x",
            "JWT_SECRET": "x",
            "ADMIN_PASSWORD": "x" * 12, "PUBLIC_PDF_SECRET": "", "SECRET_KEY": "", "TURNSTILE_TEST_BYPASS_TOKEN": "",
            "WEBAUTHN_RP_ID": "tradeapp.co.za", "WEBAUTHN_ORIGINS": "https://www.tradeapp.co.za",
            "MFA_ENCRYPTION_KEY": "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=",
            "FIELD_ENCRYPTION_KEY": "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA="}
    cwd = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

    def start(**env):
        return subprocess.run([sys.executable, "-c", "import routes.public_valuation"], env={**base, **env},
                              capture_output=True, text=True, cwd=cwd)
    for weak in ("", "short", "dev-only-secret-change-me"):
        r = start(PUBLIC_PDF_SECRET=weak)
        assert r.returncode != 0 and "PUBLIC_PDF_SECRET" in r.stderr, weak
    assert start(PUBLIC_PDF_SECRET="k" * 40).returncode == 0
    assert start(SECRET_KEY="s" * 40).returncode == 0
    assert start(APP_ENV="development").returncode == 0          # local runs keep the fallback


def test_production_public_form_fails_closed_without_turnstile(monkeypatch):
    from routes import public_valuation as pv
    monkeypatch.setattr(pv, "TURNSTILE_SECRET", "")
    monkeypatch.setattr(pv, "IS_PRODUCTION", True)

    async def scenario(api, tokens, db):
        lead = {"seller": {"full_name": "Thandi M", "phone": "0821234567", "email": "s@example.com", "consent_accepted": True},
                "vehicle": {"year": 2019, "make": "Toyota", "model": "Corolla", "mileage": 80000},
                "condition": {"overall": "Good", "service_history": "Full"},
                "photos": {s: PNG for s in ("front", "rear", "left", "right", "interior", "dash")}}
        return (await api.post("/api/public/valuation", json=lead)).status_code

    assert run(monkeypatch, scenario) == 503

def test_vin_reports_ordered_by_an_admin_are_free(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"pay_in_arrears": True}})
        await db.users.update_one({"id": "adm"}, {"$set": {"dealership_id": "DA"}})   # an admin linked to a dealership
        body = {"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"}
        admin_order = (await api.post("/api/vin-reports/order", headers=auth(tokens["admin"]), json=body)).json()["order"]
        dealer_order = (await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json=body)).json()["order"]
        mirrors = {m["vin_report_order_id"]: m for m in await db.report_orders.find({}, {"_id": 0}).to_list(None)}
        return admin_order, dealer_order, mirrors

    admin_order, dealer_order, mirrors = run(monkeypatch, scenario)
    assert admin_order["status"] == "completed" and admin_order["billing_charge_cents"] == 0 and admin_order["free_for_admin"]
    assert dealer_order["billing_charge_cents"] == 2000 and dealer_order["billed"] is True
    assert mirrors[admin_order["id"]]["billed"] is False and mirrors[dealer_order["id"]]["billed"] is True

def test_invoice_payments_are_idempotent_and_credit_exactly_the_debit(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealer_invoices.insert_one({"id": "inv1", "dealership_id": "DA", "reference": "INV-000001",
                                             "total_cents": 1000, "subtotal_cents": 870, "wallet_debit_cents": 870,
                                             "total_paid_cents": 0, "status": "issued"})
        admin = auth(tokens["admin"])
        pay = lambda zar, key: api.post("/api/admin/dealerships/DA/payments", headers={**admin, "Idempotency-Key": key},
                                         json={"amount_zar": zar, "payment_date": "2026-11-30", "bank_reference": "EFT",
                                               "invoice_id": "inv1"})
        codes = [(await pay(3.33, "k1")).status_code, (await pay(3.33, "k1")).status_code,   # the repeat is a no-op
                 (await pay(3.33, "k2")).status_code, (await pay(3.34, "k3")).status_code]
        payments = await db.dealer_payments.find({}, {"_id": 0}).to_list(None)
        inv = await db.dealer_invoices.find_one({"id": "inv1"}, {"_id": 0})
        return codes, payments, inv

    codes, payments, inv = run(monkeypatch, scenario)
    assert codes == [200, 200, 200, 200] and len(payments) == 3
    assert inv["total_paid_cents"] == 1000 and inv["status"] == "paid"
    assert sum(p["wallet_credit_cents"] for p in payments) == 870      # exactly the debit, no rounding drift

def test_payment_keys_are_required_bound_to_the_payment_and_safe_under_races(monkeypatch):
    """#37 RR-3."""
    import asyncio
    from routes import billing

    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        assert await ensure_unique_indexes(db) == []       # as in production, which won't start without them
        await db.dealer_invoices.insert_one({"id": "inv1", "dealership_id": "DA", "reference": "INV-000001",
                                             "total_cents": 10000, "subtotal_cents": 8700, "wallet_debit_cents": 8700,
                                             "total_paid_cents": 0, "status": "issued"})
        admin = auth(tokens["admin"])

        def pay(dealership, zar, key=None, invoice="inv1"):
            body = {"amount_zar": zar, "payment_date": "2026-11-30", "bank_reference": "EFT-1"}
            body.update({"invoice_id": invoice} if invoice else {"is_deposit": True})
            headers = {**admin, **({"Idempotency-Key": key} if key else {})}
            return api.post(f"/api/admin/dealerships/{dealership}/payments", headers=headers, json=body)

        out = {"no_key": (await pay("DA", 10)).status_code}
        same = await asyncio.gather(pay("DA", 10, "k1"), pay("DA", 10, "k1"))             # simultaneous retries
        out["simultaneous"] = sorted(r.status_code for r in same)
        out["same_payment"] = len({r.json()["payment"]["id"] for r in same}) == 1
        out["lost_response_retry"] = (await pay("DA", 10, "k1")).json().get("duplicate")
        out["other_amount"] = (await pay("DA", 20, "k1")).status_code                      # key reused, new details
        out["other_dealership"] = (await pay("DB", 10, "k1", invoice=None)).status_code

        # RR-12: two identical requests settling the whole remaining balance, forced to overlap (each pauses inside
        # the recording step). The second must get the recorded payment, not "more than the balance due" or a 409.
        real = billing._record_payment

        async def slow_record(*a, **k):
            await asyncio.sleep(0.3)
            return await real(*a, **k)
        monkeypatch.setattr(billing, "_record_payment", slow_record)
        final = await asyncio.gather(pay("DA", 90, "k3"), pay("DA", 90, "k3"))
        monkeypatch.setattr(billing, "_record_payment", real)
        out["final"] = sorted(r.status_code for r in final)
        out["final_same"] = len({r.json()["payment"]["id"] for r in final}) == 1
        out["email"] = final[0].json().get("invoice_email") or final[1].json().get("invoice_email")

        # A payment stored before fingerprints existed only matches its own details.
        await db.dealer_payments.insert_one({"id": "old", "dealership_id": "DA", "amount_cents": 500, "invoice_id": None,
                                             "is_deposit": True, "payment_date": "2026-11-30", "bank_reference": "EFT-1",
                                             "idempotency_key": "legacy"})
        out["legacy_same"] = (await pay("DA", 5, "legacy", invoice=None)).json().get("duplicate")
        out["legacy_other"] = (await pay("DA", 6, "legacy", invoice=None)).status_code
        inv = await db.dealer_invoices.find_one({"id": "inv1"}, {"_id": 0})
        out["invoice"] = (inv["total_paid_cents"], inv["status"])
        out["payments"] = await db.dealer_payments.count_documents({})
        return out

    out = run(monkeypatch, scenario)
    assert out["no_key"] == 400
    assert out["simultaneous"] == [200, 200] and out["same_payment"] and out["lost_response_retry"] is True
    assert out["other_amount"] == 409 and out["other_dealership"] == 409
    assert out["final"] == [200, 200] and out["final_same"] and out["invoice"] == (10000, "paid")
    assert out["email"] == "no_accounts_contact"         # the response says what happened to the e-mail (RR-15)
    assert out["legacy_same"] is True and out["legacy_other"] == 409
    assert out["payments"] == 3                          # k1, k3 and the legacy one


def test_wallet_check_is_fresh_counts_in_flight_and_serialises_purchases(monkeypatch):
    """#37 RR-4: the purchase check reads the ledgers (never the cached balance), counts orders still in flight,
    and holds a per-dealership lock until the charge is written."""
    import asyncio
    from routes import billing

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        submit = lambda key: api.post("/api/submissions", headers={**a, "Idempotency-Key": key},  # noqa: E731
                                      json={**CAR, "billing_accepted": True})
        await db.dealer_payments.insert_one({"id": "dep", "dealership_id": "DA", "amount_cents": 5000,
                                             "wallet_credit_cents": 5000, "is_deposit": True})
        out = {}
        # A cached balance that says "plenty" while the ledgers say otherwise (e.g. a charge committed and its cache
        # refresh failed): the ledgers decide.
        await db.submissions.insert_one({"id": "charged", "dealership_id": "DA", "billing_charge_cents": 5000,
                                         "created_at": "2026-11-30T08:00:00+00:00"})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"wallet_balance_cents": 999999}})
        out["stale_cache"] = (await submit("k-stale")).status_code
        await db.submissions.delete_one({"id": "charged"})

        # A VIN order still in flight counts against the balance.
        from datetime import datetime, timezone
        await db.vin_report_orders.insert_one({"id": "vo", "dealership_id": "DA", "status": "pending", "list_price_zar": 50,
                                               "ordered_at": datetime.now(timezone.utc).isoformat()})
        out["in_flight"] = (await submit("k-flight")).status_code
        await db.vin_report_orders.update_one({"id": "vo"}, {"$set": {"status": "failed"}})

        # Two purchases at once with exactly one charge's worth of credit, forced to overlap inside the check.
        real = billing.assert_dealership_active

        async def slow_check(*args, **kw):
            await real(*args, **kw)
            await asyncio.sleep(0.3)
        monkeypatch.setattr(billing, "assert_dealership_active", slow_check)
        both = await asyncio.gather(submit("k1"), submit("k2"))
        out["concurrent"] = sorted(r.status_code for r in both)
        out["charges"] = await db.submissions.count_documents({"dealership_id": "DA", "billing_charge_cents": {"$gt": 0}})
        return out

    out = run(monkeypatch, scenario)
    assert out["stale_cache"] == 402 and out["in_flight"] == 402
    assert out["concurrent"] == [200, 402] and out["charges"] == 1


def test_resubmit_is_charged_under_the_wallet_check(monkeypatch):
    """Edit & Re-submit charges R50 through the same locked wallet check as a new submission (#37 RR-4)."""
    from datetime import datetime, timezone

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        await db.dealer_payments.insert_one({"id": "dep", "dealership_id": "DA", "amount_cents": 5000,
                                             "wallet_credit_cents": 5000, "is_deposit": True})
        now = datetime.now(timezone.utc).isoformat()
        for sid in ("p1", "p2"):
            await db.submissions.insert_one({"id": sid, "reference": f"TA-{sid}", "dealership_id": "DA", "dealer_id": "ua",
                                             "status": "priced", "priced_at": now, "created_at": now})
        first = await api.post("/api/submissions/p1/resubmit", headers=a, json={**CAR, "billing_accepted": True})
        second = await api.post("/api/submissions/p2/resubmit", headers=a, json={**CAR, "billing_accepted": True})
        charged = await db.submissions.count_documents({"dealership_id": "DA", "billing_charge_cents": {"$gt": 0}})
        return first.status_code, second.status_code, charged

    first, second, charged = run(monkeypatch, scenario)
    assert first == 200 and second == 402 and charged == 1    # the R50 credit covers one re-submit, then it stops


def test_unverified_catalogue_gates_only_catalogue_picked_submissions(monkeypatch):
    """#37 RR-20: while the shared marker says unverified, a vehicle picked from the catalogue is refused (manual
    entry still works); a reload by any server lifts it at once."""
    async def scenario(api, tokens, db):
        from routes import vehicles
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"pay_in_arrears": True}})
        await db.catalogue_versions.insert_one({"_id": "vehicle_specs", "rows": 2, "digest": "x", "verified": False})
        picked = {**CAR, "manual_entry": False, "billing_accepted": True}
        out = {"status_before": (await api.get("/api/admin/vehicle-specs/status", headers=admin)).json()["verified"],
               "picked": (await api.post("/api/submissions", headers={**a, "Idempotency-Key": "c1"}, json=picked)).status_code,
               "manual": (await api.post("/api/submissions", headers={**a, "Idempotency-Key": "c2"},
                                         json={**CAR, "billing_accepted": True})).status_code}
        monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
        await vehicles._replace_kredo_specs([{"make": "VW", "model": "Polo"}])      # another server reloads it
        out["status_after"] = (await api.get("/api/admin/vehicle-specs/status", headers=admin)).json()["verified"]
        out["picked_after"] = (await api.post("/api/submissions", headers={**a, "Idempotency-Key": "c3"}, json=picked)).status_code
        return out

    out = run(monkeypatch, scenario)
    assert out["status_before"] is False and out["picked"] == 503 and out["manual"] == 200
    assert out["status_after"] is True and out["picked_after"] == 200



def test_catalogue_gate_fails_closed_in_production(monkeypatch):
    """#37 RR-26: in production a catalogue-picked write needs a marker recording a complete load; a missing or
    unknown marker refuses it too. Outside production only an explicit verified=false does (the mock catalogue).
    #37 RR-32: catalogue_status() reports exactly what the gate does, in every state."""
    async def scenario(api, tokens, db):
        from fastapi import HTTPException
        from core import startup

        mismatches = []

        async def allowed():
            status = await startup.catalogue_status()
            try:
                await startup.require_verified_catalogue("Picking a vehicle")
                ok = True
            except HTTPException as e:
                assert e.status_code == 503
                ok = False
            if status["picking_blocked"] == ok:
                mismatches.append(status)
            return ok

        out = {"dev, no marker": await allowed()}
        monkeypatch.setattr(startup, "IS_PRODUCTION", True)
        out["prod, no marker"] = await allowed()
        await db.catalogue_versions.insert_one({"_id": "vehicle_specs"})                       # unknown: records no load
        out["prod, unknown"] = await allowed()
        for marker, label in (({"verified": False, "digest": "x"}, "prod, unverified"),
                              ({"digest": "x", "rows": 2}, "prod, before the flag"),
                              ({"verified": True, "digest": "x", "rows": 2}, "prod, verified")):
            await db.catalogue_versions.replace_one({"_id": "vehicle_specs"}, {"_id": "vehicle_specs", **marker})
            out[label] = await allowed()
        out["status disagrees with the gate"] = mismatches
        return out

    out = run(monkeypatch, scenario)
    assert out == {"dev, no marker": True, "prod, no marker": False, "prod, unknown": False, "prod, unverified": False,
                   "prod, before the flag": True, "prod, verified": True, "status disagrees with the gate": []}

def test_refunds_are_recorded_once_per_key(monkeypatch):
    """#37 RR-10: deposit refunds carry a required key bound to the refund, like payments."""
    import asyncio

    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        assert await ensure_unique_indexes(db) == []
        admin = auth(tokens["admin"])

        def refund(zar, key=None):
            return api.post("/api/admin/dealerships/DA/deposit-refund", headers={**admin, **({"Idempotency-Key": key} if key else {})},
                            json={"amount_zar": zar, "refund_date": "2026-11-30", "bank_reference": "EFT-R"})
        out = {"no_key": (await refund(50)).status_code}
        same = await asyncio.gather(refund(50, "r1"), refund(50, "r1"), refund(50, "r1"))
        out["same"] = sorted(r.status_code for r in same)
        out["one_refund"] = len({r.json()["refund"]["id"] for r in same}) == 1
        out["other_amount"] = (await refund(60, "r1")).status_code
        out["refunds"] = await db.deposit_refunds.count_documents({})
        return out

    out = run(monkeypatch, scenario)
    assert out["no_key"] == 400 and out["same"] == [200, 200, 200] and out["one_refund"]
    assert out["other_amount"] == 409 and out["refunds"] == 1


def test_cover_and_its_fee_commit_together(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"pay_in_arrears": True}})
        a = auth(tokens["a"])
        real_insert = type(db.report_orders).insert_one

        async def failing_insert(self, doc, *args, **kw):
            if doc.get("type") == "cover_offer":
                raise RuntimeError("database went away between the two writes")
            return await real_insert(self, doc, *args, **kw)
        monkeypatch.setattr(type(db.report_orders), "insert_one", failing_insert)
        try:
            await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})
        except RuntimeError:
            pass
        monkeypatch.setattr(type(db.report_orders), "insert_one", real_insert)
        covers_after_crash = await db.cover_offers.count_documents({})
        retry = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})).json()
        fees = await db.report_orders.count_documents({"type": "cover_offer"})
        return covers_after_crash, retry, fees

    covers_after_crash, retry, fees = run(monkeypatch, scenario)
    assert covers_after_crash == 0                 # the crash left no cover behind
    assert retry["billed_zar"] == 10 and fees == 1  # so the retry is a first placement and is charged once

def test_invoices_late_charges_email_delivery_and_issuer_snapshot(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import billing
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"billing_charge_cents": 5000, "created_at": "2026-11-05T09:00:00+00:00"}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"accounts_contact": {"email": "acc@b.co"}}})
        outcomes = iter([False, True])

        async def fake_send(to, subject, html, from_name=None):
            return next(outcomes)
        monkeypatch.setattr(billing, "_send_email", fake_send)
        first = await billing._create_invoice("DB", 2026, 11, "admin")            # e-mail fails
        failed = await db.dealer_invoices.find_one({"id": first["id"]}, {"_id": 0})
        retried = await billing.retry_failed_invoice_emails()                     # e-mail succeeds
        sent = await db.dealer_invoices.find_one({"id": first["id"]}, {"_id": 0})
        # a charge stamped in November arrives after November was invoiced
        await db.submissions.insert_one({"id": "sub-late", "reference": "TA-10", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "year": 2020, "make_name": "VW", "model_name": "Golf",
                                         "billing_charge_cents": 5000, "created_at": "2026-11-29T23:59:00+00:00"})
        monkeypatch.setattr(billing, "_send_email", None)
        supp = await billing._create_invoice("DB", 2026, 11, "admin")
        again = await billing._create_invoice("DB", 2026, 11, "admin")            # nothing new: no invoice
        from routes.billing import COMPANY_SETTINGS_ID
        await db.company_settings.update_one({"_id": COMPANY_SETTINGS_ID}, {"$set": {"legal_name": "Renamed (Pty) Ltd"}}, upsert=True)
        pdf = await api.get(f"/api/admin/dealerships/DB/invoices/{first['id']}.pdf", headers=auth(tokens["admin"]))
        import io, pdfplumber
        with pdfplumber.open(io.BytesIO(pdf.content)) as d:
            text = "".join(p.extract_text() or "" for p in d.pages)
        return first, failed, retried, sent, supp, again, pdf, text

    first, failed, retried, sent, supp, again, pdf, text = run(monkeypatch, scenario)
    assert failed["email_status"] == "failed" and not failed.get("emailed_at")   # not marked sent when it wasn't
    assert retried == 1 and sent["email_status"] == "sent" and sent["emailed_to"] == "acc@b.co"
    assert supp["supplement"] == 1 and [li["source_id"] for li in supp["line_items"]] == ["sub-late"]
    assert again is None
    assert first["issuer"] and first["customer"]["id"] == "DB" and pdf.status_code == 200
    assert "Renamed" not in text   # an issued invoice keeps the issuer details it was issued with

def test_push_carries_nothing_and_devices_release_without_a_session(monkeypatch):
    """R3-2 and #37 RR-7: a notification carries only a generic title and body and an opaque event id; the details
    reach only the signed-in recipient; a device releases itself with its own secret, no session needed."""
    import push_direct
    sent = []

    async def fake_fcm(client, token, title, body, extra):
        sent.append((token, title, body, dict(extra)))
        return True
    monkeypatch.setattr(push_direct, "_send_fcm", fake_fcm)

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        reg = (await api.post("/api/register-push", headers=a, json={"platform": "android", "device_token": "phone-a"})).json()
        await db.push_tokens.insert_one({"device_token": "stale", "user_id": "ua", "platform": "android",
                                         "updated_at": "2020-01-01T00:00:00+00:00"})
        await push_direct.send(db, ["ua"], {"title": "Price Offer Received", "action_url": "/submission/s1",
                                            "message": "Your 2019 Toyota Corolla has been priced at R185,000"})
        event_id = sent[0][3]["event_id"]
        mine = (await api.get(f"/api/push/events/{event_id}", headers=a)).json()
        other = (await api.get(f"/api/push/events/{event_id}", headers=b)).status_code    # phone now signed in as B
        wrong = (await api.post("/api/push/release", json={"device_token": "phone-a", "device_secret": "x" * 20})).json()
        right = (await api.post("/api/push/release", json={"device_token": "phone-a",            # no session at all
                                                            "device_secret": reg["device_secret"]})).json()
        sent.clear()
        await push_direct.send(db, ["ua"], {"title": "Another", "message": "R1"})
        return reg, mine, other, wrong, right, list(sent)

    reg, mine, other, wrong, right, after = run(monkeypatch, scenario)
    assert len(reg["device_secret"]) >= 32
    assert mine == {"title": "Price Offer Received", "action_url": "/submission/s1",
                    "message": "Your 2019 Toyota Corolla has been priced at R185,000"}
    assert other == 404                                    # another account (or a late delivery after a switch): nothing
    assert wrong["status"] == "not_registered" and right["status"] == "released"
    assert after == []                                     # released: nothing more reaches that phone; stale skipped


def test_push_device_has_one_binding(monkeypatch):
    """#37 RR-21: concurrent first registrations of one device, and an account switch, leave one binding."""
    import asyncio

    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        await db.push_tokens.insert_many([  # duplicates from before the rule: the newest is kept
            {"device_token": "dup", "user_id": "ua", "updated_at": "2026-01-01T00:00:00+00:00"},
            {"device_token": "dup", "user_id": "ub", "updated_at": "2026-06-01T00:00:00+00:00"}])
        assert await ensure_unique_indexes(db) == []
        kept = await db.push_tokens.find({"device_token": "dup"}, {"_id": 0}).to_list(None)
        reg = lambda who: api.post("/api/register-push", headers=auth(tokens[who]),  # noqa: E731
                                   json={"platform": "android", "device_token": "new-phone"})
        await asyncio.gather(*(reg("a") for _ in range(4)))                       # concurrent first registrations
        first = await db.push_tokens.find({"device_token": "new-phone"}, {"_id": 0}).to_list(None)
        await reg("b")                                                              # the phone switches account
        after = await db.push_tokens.find({"device_token": "new-phone"}, {"_id": 0}).to_list(None)
        return kept, first, after

    kept, first, after = run(monkeypatch, scenario)
    assert [k["user_id"] for k in kept] == ["ub"]
    assert len(first) == 1 and first[0]["user_id"] == "ua"
    assert len(after) == 1 and after[0]["user_id"] == "ub"


def test_push_payload_holds_no_account_data(monkeypatch):
    import push_direct
    sent = []

    async def fake_fcm(client, token, title, body, extra):
        sent.append((title, body, dict(extra)))
        return True
    monkeypatch.setattr(push_direct, "_send_fcm", fake_fcm)

    async def scenario(api, tokens, db):
        await db.push_tokens.insert_one({"device_token": "t", "user_id": "ua", "platform": "android",
                                         "updated_at": "2099-01-01T00:00:00+00:00"})
        await push_direct.send(db, ["ua"], {"title": "Cover placed on TA-000123", "action_url": "/submission/s1",
                                            "message": "R92,000 cover on your BMW"})

    run(monkeypatch, scenario)
    title, body, extra = sent[0]
    assert title == push_direct.NOTIFICATION_TITLE and body == push_direct.LOCK_SCREEN_BODY
    assert list(extra) == ["event_id"]                     # no title, message, amount, reference or link on the wire


def test_stale_report_completions_never_charge(monkeypatch):
    """#37 RR-23: a synchronous report whose order was released (uncharged) while the vendor was answering is
    refused when it completes: no charge and no billing row, for VIN reports and reports on a submission."""
    async def scenario(api, tokens, db):
        await db.dealerships.update_many({"id": {"$in": ["DA", "DB"]}}, {"$set": {"pay_in_arrears": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Porsche", "vin": "WP0ZZZ99ZTS392124"}})

        def released_on_insert(coll, release):
            real = coll.insert_one

            async def insert(doc, *a, **kw):
                res = await real(doc, *a, **kw)
                await release(doc["id"])       # release_stale_in_flight() lands while the vendor answers
                return res
            monkeypatch.setattr(coll, "insert_one", insert)
        released_on_insert(db.vin_report_orders, lambda oid: db.vin_report_orders.update_one(
            {"id": oid}, {"$set": {"status": "failed", "error": "Interrupted before the vendor answered; not charged."}}))
        released_on_insert(db.report_orders, lambda oid: db.report_orders.delete_one({"id": oid}))
        vin = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]),
                             json={"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"})
        sub = await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["b"]),
                             json={"type": "porsche_vin", "accepted_charge": True})
        orders = await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)
        charged = await db.report_orders.count_documents({})
        return vin.status_code, sub.status_code, orders, charged

    vin, sub, orders, charged = run(monkeypatch, scenario)
    assert vin == 409 and sub == 409
    assert [o["status"] for o in orders] == ["failed"] and not orders[0].get("billing_charge_cents")
    assert charged == 0                                                  # no billing row for either


def test_money_endpoints_work_with_a_pool_of_one(monkeypatch):
    """#37 RR-28: the wallet recompute after a payment, a refund, a submission and a VIN report runs on one
    connection, so each completes with a pool of one; the stored balance is exact."""
    import asyncio
    monkeypatch.setenv("DB_POOL_SIZE", "1")

    async def scenario(api, tokens, db):
        admin, a = auth(tokens["admin"]), auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})

        async def step(call):
            try:
                return (await asyncio.wait_for(call, 20)).status_code
            except asyncio.TimeoutError:
                return "timed out"
        out = {
            "payment": await step(api.post("/api/admin/dealerships/DA/payments", headers={**admin, "Idempotency-Key": "p1"},
                                           json={"amount_zar": 500, "payment_date": "2026-11-30", "bank_reference": "EFT",
                                                 "is_deposit": True})),
            "refund": await step(api.post("/api/admin/dealerships/DA/deposit-refund", headers={**admin, "Idempotency-Key": "r1"},
                                          json={"amount_zar": 50, "refund_date": "2026-11-30", "bank_reference": "EFT-R"})),
            "submission": await step(api.post("/api/submissions", headers={**a, "Idempotency-Key": "s1"},
                                              json={**CAR, "billing_accepted": True})),
            "report": await step(api.post("/api/vin-reports/order", headers=a,
                                          json={"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"})),
        }
        out["balance"] = (await db.dealerships.find_one({"id": "DA"})).get("wallet_balance_cents")
        return out

    out = run(monkeypatch, scenario)
    assert out == {"payment": 200, "refund": 200, "submission": 200, "report": 200,
                   "balance": 50000 - 5000 - 5000 - 2000}       # R500 in; R50 refund, R50 submission, R20 report out


def test_only_a_configured_owner_designates_finance_approvers(monkeypatch):
    """#37 RR-38, RR-40: not any admin: only an owner whose user id is in BILLING_OWNER_USER_IDS (an e-mail could be
    edited), never for themselves, with every designation and revocation kept in an append-only record."""
    from core import config

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        put = lambda uid, on: api.put(f"/api/admin/billing/finance-approvers/{uid}", headers=admin, json={"approver": on})  # noqa: E731
        monkeypatch.setattr(config, "BILLING_OWNER_USER_IDS", set())
        out = {"none configured": (await put("ua", True)).status_code}
        monkeypatch.setattr(config, "BILLING_OWNER_USER_IDS", {"owner-id"})
        await db.users.update_one({"id": "adm"}, {"$set": {"email": "owner-id"}})   # taking the owner's identifier
        out["admin, not owner"] = (await put("ua", True)).status_code               # as an e-mail grants nothing
        monkeypatch.setattr(config, "BILLING_OWNER_USER_IDS", {"adm"})
        out["self"] = (await put("adm", True)).status_code
        out["designate"] = (await put("ua", True)).status_code
        out["revoke"] = (await put("ua", False)).status_code
        out["flag"] = (await db.users.find_one({"id": "ua"}))["finance_approver"]
        out["record"] = [(c["user_id"], c["approver"], c["by"]) for c in
                         await db.finance_approver_changes.find({}, {"_id": 0}).sort("at", 1).to_list(None)]
        return out

    out = run(monkeypatch, scenario)
    assert out["none configured"] == 403 and out["admin, not owner"] == 403 and out["self"] == 403
    assert out["designate"] == 200 and out["revoke"] == 200 and out["flag"] is False
    assert out["record"] == [("ua", True, "adm"), ("ua", False, "adm")]
