"""PR #89 review: an admin's money and dealership writes (payments, deposit refunds, held late reports, dealership
changes) check the admin again under lock, like every purchase: a demotion, security lock or sign-out landing
after the request was authorised but before it writes wins, and nothing is written. Resolving a held late report
charges once, however often it is sent."""
import asyncio
import contextvars

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def _race(monkeypatch, real, change):
    """`change()` commits on its own connection right after the route takes its first lock, before it re-checks."""
    import docstore
    fired = []

    async def lock(key):
        await real(key)
        if not fired:
            fired.append(1)
            await asyncio.create_task(change(), context=contextvars.Context())  # outside the route's transaction
    monkeypatch.setattr(docstore, "lock", lock)


def test_admin_writes_lose_to_a_demotion_lock_or_sign_out(monkeypatch):
    async def scenario(api, tokens, db):
        import docstore
        import server
        from core.auth import end_sessions
        from routes.late_reports import LATE_HELD
        real_lock, admin = docstore.lock, auth(tokens["admin"])
        changes = {
            "demoted": lambda: db.users.update_one({"id": "adm"}, {"$set": {"role": "dealer"}}),
            "locked": lambda: db.users.update_one({"id": "adm"}, {"$set": {"security_locked_at": "2026-12-01T00:00:00+00:00"}}),
            "signed_out": lambda: db.users.update_one({"id": "adm"}, end_sessions()),
        }
        writes = {
            "payment": lambda n: api.post("/api/admin/dealerships/DA/payments", headers={**admin, "Idempotency-Key": f"p{n}"},
                                          json={"amount_zar": 10, "payment_date": "2026-11-30", "bank_reference": "EFT",
                                                "is_deposit": True}),
            "refund": lambda n: api.post("/api/admin/dealerships/DA/deposit-refund", headers={**admin, "Idempotency-Key": f"r{n}"},
                                         json={"amount_zar": 10, "refund_date": "2026-11-30", "bank_reference": "EFT"}),
            "late report": lambda n: api.post("/api/admin/billing/late-reports/held/resolve", headers=admin,
                                              json={"action": "charge", "note": "accepted"}),
            "suspend": lambda n: api.patch("/api/admin/dealerships/DA", headers=admin, json={"active": False}),
        }
        await db.dealer_payments.insert_one({"id": "dep", "dealership_id": "DA", "amount_cents": 50000,
                                             "wallet_credit_cents": 50000, "is_deposit": True})
        await db.vin_report_orders.insert_one({"id": "held", "dealership_id": "DA", "status": LATE_HELD,
                                               "report_type": "kredo_cartrust", "vin": "WVWZZZ1KZAW000001"})
        out, n = {}, 0
        for change_name, change in changes.items():
            for write_name, write in writes.items():
                n += 1
                await db.users.update_one({"id": "adm"}, {"$set": {"role": "admin", "session_gen": 0, "sessions_valid_from": 0},
                                                       "$unset": {"security_locked_at": ""}})
                admin.update(auth(server.sign_token("adm", "admin@example.com", "admin")))  # a session valid at the start
                _race(monkeypatch, real_lock, change)
                out[(change_name, write_name)] = (await write(n)).status_code
        out["written"] = {
            "payments": await db.dealer_payments.count_documents({"id": {"$ne": "dep"}}),
            "refunds": await db.deposit_refunds.count_documents({}),
            "charged": await db.report_orders.count_documents({}),
            "held": (await db.vin_report_orders.find_one({"id": "held"}))["status"],
            "active": (await db.dealerships.find_one({"id": "DA"})).get("active", True),
        }
        return out

    out = run(monkeypatch, scenario)
    written = out.pop("written")
    for (change, write), status in out.items():
        assert status in (401, 403), (change, write, status)
    assert written == {"payments": 0, "refunds": 0, "charged": 0, "held": "late_held", "active": True}


def test_a_held_late_report_is_charged_once(monkeypatch):
    async def scenario(api, tokens, db):
        from routes.late_reports import LATE_HELD
        admin = auth(tokens["admin"])
        await db.vin_report_orders.insert_one({"id": "held", "dealership_id": "DA", "status": LATE_HELD,
                                               "report_type": "kredo_cartrust", "vin": "WVWZZZ1KZAW000001"})
        resolve = lambda: api.post("/api/admin/billing/late-reports/held/resolve", headers=admin,  # noqa: E731
                                   json={"action": "charge", "note": "accepted"})
        codes = sorted(r.status_code for r in await asyncio.gather(resolve(), resolve()))
        codes.append((await resolve()).status_code)
        rows = await db.report_orders.find({}, {"_id": 0}).to_list(None)
        order = await db.vin_report_orders.find_one({"id": "held"}, {"_id": 0})
        return codes, rows, order

    codes, rows, order = run(monkeypatch, scenario)
    assert codes == [200, 409, 409]
    # One charge, on the order (the ledger counts vin_report_orders); the report row lists it without charging again.
    assert len(rows) == 1 and rows[0]["cost_zar"] * 100 == order["billing_charge_cents"] > 0
    assert "billing_charge_cents" not in rows[0]
