"""Billing rules (decided 2026-11-30): every submission is charged R50 incl. VAT on creation; VIN reports are
VAT-exclusive; each charge is invoiced once, in the SAST month it was charged; invoice payments never turn VAT
into wallet credit and can't exceed the balance due."""
import asyncio
import os
import uuid

import pytest
from fastapi import HTTPException

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def run_with_db(monkeypatch, scenario):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server  # noqa: F401  (wires the billing module)
    from routes import billing
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        monkeypatch.setattr(billing, "_db", db)
        monkeypatch.setattr(billing, "_send_email", None)
        try:
            await billing.ensure_billing_indexes()
            return await scenario(billing, db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    return asyncio.run(go())


async def seed(db):
    await db.dealerships.insert_one({"id": "D1", "name": "Test Motors"})
    await db.submissions.insert_many([
        # 23:30 UTC on 31 Oct is 01:30 SAST on 1 Nov: a November charge.
        {"id": "s1", "dealership_id": "D1", "reference": "TA-1", "billing_charge_cents": 5000, "created_at": "2026-10-31T23:30:00+00:00",
         "status": "pending"},  # charged on creation even though never priced
        {"id": "s2", "dealership_id": "D1", "reference": "TA-2", "billing_charge_cents": 5000, "created_at": "2026-11-10T08:00:00+00:00",
         "status": "priced", "priced_at": "2026-12-02T08:00:00+00:00"},  # re-priced later: still November
        {"id": "s3", "dealership_id": "D1", "reference": "TA-3", "billing_charge_cents": 5000, "created_at": "2026-11-11T08:00:00+00:00",
         "retracted": True},
        {"id": "s4", "dealership_id": "D1", "reference": "TA-4", "billing_charge_cents": 5000, "created_at": "2026-10-31T21:30:00+00:00"},
    ])
    await db.vin_report_orders.insert_one({"id": "v1", "dealership_id": "D1", "reference": "VR-1", "report_type": "kredo_service_history",
                                           "billing_charge_cents": 17500, "ordered_at": "2026-11-12T08:00:00+00:00",
                                           "completed_at": "2026-11-12T08:01:00+00:00"})


def test_invoice_lines_totals_and_one_invoice_per_period(monkeypatch):
    async def scenario(billing, db):
        await seed(db)
        inv = await billing._create_invoice("D1", 2026, 11, "admin")
        again = await billing._create_invoice("D1", 2026, 11, "admin")
        oct_inv = await billing._create_invoice("D1", 2026, 10, "admin")
        return inv, again, oct_inv

    inv, again, oct_inv = run_with_db(monkeypatch, scenario)
    assert [li["reference"] for li in inv["line_items"]] == ["TA-1", "TA-2", "VR-1"]
    assert inv["line_items"][0]["date"] == "2026-11-01"  # SAST date
    # 2 x R50 incl. VAT + R175 excl. VAT: VAT = 2 x 652 + 2625
    assert inv["total_cents"] == 10000 + 17500 + 2625
    assert inv["vat_cents"] == 1304 + 2625
    assert inv["subtotal_cents"] == inv["total_cents"] - inv["vat_cents"]
    assert inv["wallet_debit_cents"] == 27500
    assert again is None  # never invoiced twice
    assert [li["reference"] for li in oct_inv["line_items"]] == ["TA-4"]


def test_unique_index_blocks_a_concurrent_duplicate(monkeypatch):
    async def scenario(billing, db):
        await seed(db)
        return await asyncio.gather(*(billing._create_invoice("D1", 2026, 11, "admin") for _ in range(3)))

    results = run_with_db(monkeypatch, scenario)
    assert sum(r is not None for r in results) == 1


def test_payments_credit_wallet_without_vat_and_cannot_overpay(monkeypatch):
    async def scenario(billing, db):
        await seed(db)
        inv = await billing._create_invoice("D1", 2026, 11, "admin")
        keys = iter(range(100))
        pay = lambda zar, **kw: billing.admin_record_payment(  # noqa: E731
            "D1", billing.DealerPaymentCreate(amount_zar=zar, payment_date="2026-12-05", bank_reference="EFT", **kw), current={"id": "admin"},
            idempotency_key=f"k{next(keys)}")  # every payment carries its own key (#37 RR-3)
        with pytest.raises(HTTPException) as over:
            await pay(inv["total_cents"] / 100 + 1, invoice_id=inv["id"])
        await pay(100, invoice_id=inv["id"])
        await pay(inv["total_cents"] / 100 - 100, invoice_id=inv["id"])
        await pay(500, is_deposit=True)
        after = await db.dealer_invoices.find_one({"id": inv["id"]}, {"_id": 0})
        wallet = await billing._recompute_wallet("D1")
        return inv, over.value, after, wallet

    inv, over, after, wallet = run_with_db(monkeypatch, scenario)
    assert over.status_code == 400
    assert after["status"] == "paid" and after["total_paid_cents"] == inv["total_cents"]
    # Credits: the wallet-debited part of the invoice (R275) + the R500 deposit. The R26.25 VAT is not credited.
    assert wallet["total_credits_cents"] == 27500 + 50000
    # Usage: s1, s2 and s4 (retracted s3 excluded) + the VIN report
    assert wallet["usage_cents"] == 15000 + 17500
