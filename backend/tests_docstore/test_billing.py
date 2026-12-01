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
        from conftest import use_test_db
        use_test_db(monkeypatch, db)  # every module's handle, not only billing's (the purchase re-check reads core.db)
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


def test_concurrent_generation_issues_one_invoice_and_no_number_gaps(monkeypatch):
    """#37 RR-2: runs for one dealership and period are serialised; each charge is allocated to one invoice."""
    async def scenario(billing, db):
        await seed(db)
        results = await asyncio.gather(*(billing._create_invoice("D1", 2026, 11, "admin") for _ in range(3)))
        counter = await db.counters.find_one({"_id": "inv_seq"})
        allocations = await db.invoice_allocations.find({}, {"_id": 0}).to_list(None)
        return results, counter, allocations

    results, counter, allocations = run_with_db(monkeypatch, scenario)
    issued = [r for r in results if r]
    assert len(issued) == 1 and counter["seq"] == 1                 # losers used no invoice number
    assert sorted(a["charge_key"] for a in allocations) == ["submission:s1", "submission:s2", "vin_report:v1"]
    assert {a["invoice_id"] for a in allocations} == {issued[0]["id"]}


def test_a_charge_is_never_billed_twice_and_late_charges_are_reconciled(monkeypatch):
    """#37 RR-1 and RR-2: reconciliation bills every charge no invoice has billed, whatever the monthly markers
    say and however late it arrived; a charge already allocated is never billed again, even from another month."""
    from datetime import datetime, timezone

    async def scenario(billing, db):
        await seed(db)
        now = datetime(2027, 1, 10, tzinfo=timezone.utc)
        # Invoicing began in September 2025 (an invoice for another dealership marks it).
        await db.dealer_invoices.insert_one({"id": "first-ever", "dealership_id": "D0", "period_start": "2025-09-01",
                                             "supplement": 0, "line_items": []})
        await billing.run_monthly_invoice_batch(2026, 11)                  # November invoiced, marker completed
        await db.billing_scheduler.insert_one({"_id": "monthly_invoice:2026-11", "completed": True})
        # Late arrivals: a November charge, a September one two months late, one 14 months old, and one from before
        # invoicing began; plus 600 uninvoiced charges in one month (more than one look-up batch).
        await db.submissions.insert_many([
            {"id": "late-nov", "dealership_id": "D1", "reference": "TA-8", "billing_charge_cents": 5000,
             "created_at": "2026-11-28T10:00:00+00:00"},
            {"id": "late-sep", "dealership_id": "D1", "reference": "TA-9", "billing_charge_cents": 5000,
             "created_at": "2026-09-15T10:00:00+00:00"},
            {"id": "old-14", "dealership_id": "D1", "reference": "TA-7", "billing_charge_cents": 5000,
             "created_at": "2025-10-15T10:00:00+00:00"},
            {"id": "pre-invoicing", "dealership_id": "D1", "reference": "TA-6", "billing_charge_cents": 5000,
             "created_at": "2025-06-10T10:00:00+00:00"}])
        await db.submissions.insert_many([{"id": f"bulk{i}", "dealership_id": "D1", "billing_charge_cents": 5000,
                                           "created_at": "2026-03-10T10:00:00+00:00"} for i in range(600)])
        first = await billing.reconcile_uninvoiced_charges(now=now)
        second = await billing.reconcile_uninvoiced_charges(now=now)       # nothing left: no new invoice
        invoices = await db.dealer_invoices.find({"dealership_id": "D1"}, {"_id": 0}).sort("generated_at", 1).to_list(None)
        # A charge already billed (allocated to some invoice) is never billed again, even if its date moves.
        await db.submissions.update_one({"id": "late-sep"}, {"$set": {"created_at": "2026-12-01T10:00:00+00:00"}})
        dec = await billing._create_invoice("D1", 2026, 12, "admin")
        return first, second, invoices, dec

    first, second, invoices, dec = run_with_db(monkeypatch, scenario)
    by_period = {(i["period_start"], i["supplement"]): [li["source_id"] for li in i["line_items"]] for i in invoices}
    assert by_period[("2026-11-01", 1)] == ["late-nov"]
    assert by_period[("2026-09-01", 0)] == ["late-sep"]
    assert by_period[("2026-10-01", 0)] == ["s4"]                  # a month the batch never ran for is caught too
    assert by_period[("2025-10-01", 0)] == ["old-14"]              # 14 months old: no age limit
    assert len(by_period[("2026-03-01", 0)]) == 600                # beyond one look-up batch
    assert ("2025-06-01", 0) not in by_period                      # before invoicing began: not invoiced...
    assert first["exceptions"] == 1 and first["from"] == "2025-09-01"   # ...but reported
    assert first["generated"] == 5 and second["generated"] == 0
    assert dec is None


def test_ledger_backfill_is_restart_safe_and_pauses_invoicing_until_reconciled(monkeypatch):
    """#37 RR-18."""
    from core import invoice_ledger

    async def scenario(billing, db):
        await seed(db)
        await db.dealer_invoices.insert_many([
            {"id": "A", "reference": "INV-A", "dealership_id": "D1", "period_start": "2026-09-01", "generated_at": "2026-10-01",
             "line_items": [{"type": "submission", "source_id": "x1"}, {"type": "manual", "description": "Old fee"}]},
            {"id": "B", "reference": "INV-B", "dealership_id": "D1", "period_start": "2026-10-01", "generated_at": "2026-11-01",
             "line_items": [{"type": "submission", "source_id": "x1"}, {"type": "submission", "source_id": "x2"}]}])
        # An earlier run was interrupted after allocating INV-B's second line: that is not a duplicate.
        await db.invoice_allocations.insert_one({"id": "submission:x2", "charge_key": "submission:x2", "invoice_id": "B",
                                                 "invoice_reference": "INV-B"})
        await invoice_ledger.backfill(db, "2026-12-01T00:00:00+00:00")
        status = await invoice_ledger.ledger_status(db)
        out = {"status": status, "paused": await invoice_ledger.billing_paused(db)}
        try:
            await billing._create_invoice("D1", 2026, 11, "admin")
            out["create"] = "ran"
        except billing.BillingPaused:
            out["create"] = "paused"
        out["batch"] = await billing.run_monthly_invoice_batch(2026, 11)
        out["note only"] = await invoice_ledger.mark_reconciled(db, by="adm", note="Checked with accounts", now="t")
        await db.deposit_refunds.insert_one({"id": "ref1", "dealership_id": "D1", "amount_cents": 1, "recorded_at": "2026-12-02"})
        for f in (await invoice_ledger.ledger_status(db))["findings"]:
            if f["kind"] == "doubled":
                how = {"resolution": "credited", "refund_id": "ref1", "reference": "Refunded INV-B line"}
            else:
                await db.users.update_one({"id": "fin"}, {"$set": {"finance_approver": True}}, upsert=True)
                await invoice_ledger.approve(db, f["id"], kind="not_a_charge", document_reference="E-mail 2026-09-01",
                                             note="Agreed set-up fee, not a tracked charge", by="fin", now="t",
                                             amount_cents=f["amount_cents"])
                how = {"resolution": "not_a_charge", "reference": "Agreed set-up fee"}
            await invoice_ledger.resolve(db, f["id"], how, by="adm", now="t")
        out["confirm"] = await invoice_ledger.mark_reconciled(db, by="adm", note="Checked with accounts", now="t")
        out["again"] = await invoice_ledger.mark_reconciled(db, by="adm", note="again", now="t")
        out["after"] = await invoice_ledger.billing_paused(db)
        out["invoice"] = await billing._create_invoice("D1", 2026, 11, "admin")
        return out

    out = run_with_db(monkeypatch, scenario)
    assert out["status"]["doubled"] == ["submission:x1 on INV-A and INV-B"]        # x2 was not misreported
    assert out["status"]["unresolved"] == ["INV-A: Old fee"] and out["status"]["reconciled"] is False
    assert out["paused"] and out["create"] == "paused" and out["batch"]["paused"] and out["batch"]["failed"] == 1
    assert len(out["note only"]) == 2                                   # a note alone lifts nothing (#37 RR-24)
    assert out["confirm"] == [] and out["again"] == ["There is nothing to reconcile."] and out["after"] is None
    assert out["invoice"] is not None                                              # invoicing resumes


def test_wallet_check_reads_once_and_in_flight_orders_expire(monkeypatch):
    """#37 RR-16 and RR-22: the balance and the purchases in flight come from one statement (one snapshot, so a
    vendor completion committing meanwhile is counted exactly once); stale in-flight orders are released uncharged
    (sync after an hour, CarTrust after 7 days); an unknown dealership fails closed."""
    from datetime import datetime, timedelta, timezone
    import docstore

    async def scenario(billing, db):
        now = datetime.now(timezone.utc)
        ago = lambda **kw: (now - timedelta(**kw)).isoformat()  # noqa: E731
        await db.dealerships.insert_one({"id": "D9", "name": "Race Motors"})
        await db.dealer_payments.insert_one({"id": "p9", "dealership_id": "D9", "amount_cents": 2000, "wallet_credit_cents": 2000})
        await db.vin_report_orders.insert_one({"id": "vo", "dealership_id": "D9", "status": "pending", "list_price_zar": 20,
                                               "report_type": "carvertical", "ordered_at": ago(minutes=1)})
        reads, real = [], docstore.read_together

        async def counted(db_, parts):
            reads.append([name for name, _ in parts])
            return await real(db_, parts)
        monkeypatch.setattr(docstore, "read_together", counted)
        out = {}
        try:
            await billing.assert_dealership_active("D9", "reports")   # R20 credit, R20 in flight: nothing left
            out["in_flight"] = "allowed"
        except HTTPException as e:
            out["in_flight"] = e.status_code
        await db.vin_report_orders.update_one({"id": "vo"}, {"$set": {        # the vendor completes: charged, not in flight
            "status": "completed", "billing_charge_cents": 2000, "completed_at": now.isoformat()}})
        try:
            await billing.assert_dealership_active("D9", "reports")
            out["completed"] = "allowed"
        except HTTPException as e:
            out["completed"] = e.status_code
        out["reads"] = reads
        monkeypatch.setattr(docstore, "read_together", real)
        try:
            await billing.assert_dealership_active("nope", "reports")
        except HTTPException as e:
            out["missing"] = e.status_code

        await db.vin_report_orders.insert_many([
            {"id": "sync-old", "dealership_id": "D9", "status": "pending", "list_price_zar": 20, "report_type": "carvertical", "ordered_at": ago(hours=2)},
            {"id": "sync-new", "dealership_id": "D9", "status": "pending", "list_price_zar": 20, "report_type": "carvertical", "ordered_at": ago(minutes=5)},
            {"id": "ct-old", "dealership_id": "D9", "status": "pending", "list_price_zar": 100, "report_type": "kredo_cartrust", "ordered_at": ago(days=8)},
            {"id": "ct-new", "dealership_id": "D9", "status": "pending", "list_price_zar": 100, "report_type": "kredo_cartrust", "ordered_at": ago(days=1)}])
        await db.report_orders.insert_one({"id": "ro-old", "dealership_id": "D9", "status": "processing", "type": "bmw_options",
                                           "submission_id": "s", "expected_cost_cents": 5000, "ordered_at": ago(hours=2)})
        out["in_flight_before"] = await billing._in_flight_cents("D9")          # stale ones already ignored
        out["released"] = await billing.release_stale_in_flight()
        out["statuses"] = {v["id"]: v["status"] for v in await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)}
        out["report_left"] = await db.report_orders.count_documents({"id": "ro-old"})
        return out

    out = run_with_db(monkeypatch, scenario)
    assert out["in_flight"] == 402 and out["completed"] == 402         # counted once either side of the completion
    assert len(out["reads"]) == 2 and len(out["reads"][0]) == 7         # one statement per check, all seven parts
    assert out["missing"] == 403
    assert out["in_flight_before"] == 2000 + 10000                       # sync-new and ct-new only
    assert out["released"] == 3
    assert out["statuses"] == {"vo": "completed", "sync-old": "failed", "sync-new": "pending",
                               "ct-old": "expired", "ct-new": "pending"}
    assert out["report_left"] == 0                                       # moved to the trash, uncharged


def test_payments_credit_wallet_without_vat_and_cannot_overpay(monkeypatch):
    async def scenario(billing, db):
        await seed(db)
        await db.users.insert_one({"id": "admin", "role": "admin", "active": True})  # re-checked under lock (#89)
        inv = await billing._create_invoice("D1", 2026, 11, "admin")
        keys = iter(range(100))
        admin = {"id": "admin", "role": "admin", "_session": {"sv": 0}}
        pay = lambda zar, **kw: billing.admin_record_payment(  # noqa: E731
            "D1", billing.DealerPaymentCreate(amount_zar=zar, payment_date="2026-12-05", bank_reference="EFT", **kw), current=admin,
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


def test_guarded_purchases_never_deadlock_the_pool(monkeypatch):
    """#37 RR-22: a guarded purchase needs one connection, so it completes with a pool of one, and many at once
    (more than the pool holds, same dealership and others) all finish rather than waiting on each other forever."""
    monkeypatch.setenv("DB_POOL_SIZE", "1")

    async def scenario(billing, db):
        import core.db
        monkeypatch.setattr(core.db, "db", db)  # the buyer's role is read again, under lock (core.tenancy)
        await db.users.insert_one({"id": "adm", "role": "admin"})
        await db.dealerships.insert_many([{"id": f"D{i}", "name": f"Dealer {i}"} for i in range(3)])
        await db.dealer_payments.insert_many([{"id": f"p{i}", "dealership_id": f"D{i}", "amount_cents": 100000,
                                               "wallet_credit_cents": 100000} for i in range(3)])

        async def buy(n, dealership):
            async with billing.spend_guard(dealership, "reports", {"id": "adm", "role": "admin", "_session": {"iat": 9e9, "sv": 0}}):
                await db.report_orders.insert_one({"id": f"r{n}", "dealership_id": dealership, "type": "t",
                                                   "billing_charge_cents": 1000, "status": "delivered"})
        await asyncio.wait_for(buy(0, "D0"), 15)                               # pool of one: no second connection
        await asyncio.wait_for(asyncio.gather(*(buy(n, f"D{n % 3}") for n in range(1, 9))), 30)
        return await db.report_orders.count_documents({})

    assert run_with_db(monkeypatch, scenario) == 9


def test_ledger_findings_are_resolved_one_by_one_against_the_records(monkeypatch):
    """#37 RR-24: each finding needs a resolution the records support, and the pause lifts only when every one
    still verifies. An allocation is written, so that charge can never be billed again."""
    from core import invoice_ledger
    U = invoice_ledger.Unverified

    async def scenario(billing, db):
        await seed(db)
        await db.dealerships.insert_one({"id": "D2", "name": "Other"})
        await db.submissions.insert_one({"id": "other-d", "dealership_id": "D2", "billing_charge_cents": 5000})
        await db.dealer_invoices.insert_many([
            {"id": "A", "reference": "INV-A", "dealership_id": "D1", "period_start": "2026-11-01", "generated_at": "2026-10-01", "vat_rate_percent": 15,
             "line_items": [{"type": "vin_report", "source_id": "v1", "amount_cents": 17500, "vat_inclusive": False},
                            {"type": "submission", "description": "TA-2 fee", "amount_cents": 5000, "vat_inclusive": True}]},
            {"id": "B", "reference": "INV-B", "dealership_id": "D1", "period_start": "2026-10-01", "generated_at": "2026-11-01", "vat_rate_percent": 15,
             "line_items": [{"type": "vin_report", "source_id": "v1", "amount_cents": 17500, "vat_inclusive": False}]}])
        await invoice_ledger.backfill(db, "2026-12-01T00:00:00+00:00")
        f = {x["kind"]: x for x in (await invoice_ledger.ledger_status(db))["findings"]}
        out = {"billed": f["doubled"]["billed_cents"]}

        async def attempt(fid, **how):
            try:
                await invoice_ledger.resolve(db, fid, {"reference": "Checked with accounts", **how}, by="adm", now="t")
                return "ok"
            except U as e:
                return str(e)
        line, dup = f["unresolved"]["id"], f["doubled"]["id"]
        out["wrong kind"] = await attempt(dup, resolution="not_a_charge")
        out["other dealer"] = await attempt(line, resolution="allocated", charge_key="submission:other-d")
        out["billed elsewhere"] = await attempt(line, resolution="allocated", charge_key="vin_report:v1")
        out["allocated"] = await attempt(line, resolution="allocated", charge_key="submission:s2")
        out["twice"] = await attempt(line, resolution="not_a_charge")
        await db.deposit_refunds.insert_many([{"id": "small", "dealership_id": "D1", "amount_cents": 100, "recorded_at": "2026-12-02"},
                                              {"id": "full", "dealership_id": "D1", "amount_cents": 20125, "recorded_at": "2026-12-02"}])
        out["small refund"] = await attempt(dup, resolution="credited", refund_id="small")
        out["early"] = await invoice_ledger.mark_reconciled(db, by="adm", note="All done", now="t")
        out["credited"] = await attempt(dup, resolution="credited", refund_id="full")
        await db.deposit_refunds.delete_one({"id": "full"})                  # the evidence goes away before sign-off
        out["refund gone"] = await invoice_ledger.mark_reconciled(db, by="adm", note="All done", now="t")
        await db.deposit_refunds.insert_one({"id": "full", "dealership_id": "D1", "amount_cents": 20125, "recorded_at": "2026-12-02"})
        out["lifted"] = await invoice_ledger.mark_reconciled(db, by="adm", note="All done", now="t")
        out["s2 allocation"] = await db.invoice_allocations.find_one({"charge_key": "submission:s2"}, {"_id": 0})
        nov = await billing._create_invoice("D1", 2026, 11, "admin")      # s2 is never billed again
        out["nov"] = [li["source_id"] for li in nov["line_items"]]
        return out

    out = run_with_db(monkeypatch, scenario)
    assert out["billed"] == 20125                                          # R175 excl. VAT, as billed incl. 15% VAT
    assert "can't be resolved" in out["wrong kind"]
    assert "not a charge of this dealership" in out["other dealer"]
    assert "already billed on an invoice" in out["billed elsewhere"]   # v1 is on INV-A already: not twice
    assert out["allocated"] == "ok" and "already resolved" in out["twice"]
    assert "does not cover" in out["small refund"]
    assert out["early"] and "not resolved" in out["early"][0]
    assert out["credited"] == "ok"
    assert out["refund gone"] and "No refund" in out["refund gone"][0]     # re-verified at sign-off
    assert out["lifted"] == []
    assert out["s2 allocation"]["invoice_id"] == "A"
    assert out["nov"] == ["s1"]                                            # s2 and v1 are on old invoices already


def test_reconciliation_reads_bounded_pages_and_runs_incrementally(monkeypatch):
    """#37 RR-27: charges are read a page at a time (equal times never repeat or skip one across pages); a daily
    run re-checks only from one month before its cursor; the monthly full sweep still finds an old gap."""
    from datetime import datetime, timezone
    from routes import billing_reconcile

    async def scenario(billing, db):
        monkeypatch.setattr(billing_reconcile, "PAGE", 7)
        biggest = []
        real_to_list = type(db.submissions.find({})).to_list

        async def to_list(cursor, length=None):
            out = await real_to_list(cursor, length)
            if cursor._c.name in ("submissions", "vin_report_orders", "report_orders") and length == 7:
                biggest.append(len(out))
            return out
        monkeypatch.setattr(type(db.submissions.find({})), "to_list", to_list)

        await db.dealerships.insert_many([{"id": "D1", "name": "A"}, {"id": "D2", "name": "B"}])
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "period_start": "2026-01-01",
                                             "supplement": 0, "line_items": []})
        same = "2026-05-05T10:00:00+00:00"   # 40 charges at one instant, across two dealerships: ties span pages
        await db.submissions.insert_many([{"id": f"s{i:02d}", "dealership_id": f"D{1 + i % 2}", "billing_charge_cents": 5000,
                                           "created_at": same} for i in range(40)])
        jan10 = datetime(2027, 1, 10, tzinfo=timezone.utc)
        first = await billing.reconcile_uninvoiced_charges(now=jan10)                   # no cursor yet: full sweep
        lines = sum(len(i["line_items"]) for i in await db.dealer_invoices.find({"dealership_id": {"$ne": "D0"}}).to_list(None))
        await db.submissions.insert_many([
            {"id": "late-dec", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-12-31T21:00:00+00:00"},
            {"id": "old-gap", "dealership_id": "D2", "billing_charge_cents": 5000, "created_at": "2026-03-03T10:00:00+00:00"}])
        daily = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 11, tzinfo=timezone.utc))
        after_daily = {a["source_id"] for a in await db.invoice_allocations.find({}, {"_id": 0}).to_list(None)}
        monthly = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 2, 1, 8, tzinfo=timezone.utc))
        billed = {a["source_id"] for a in await db.invoice_allocations.find({}, {"_id": 0}).to_list(None)}
        return first, lines, daily, after_daily, monthly, billed, biggest

    first, lines, daily, after_daily, monthly, billed, biggest = run_with_db(monkeypatch, scenario)
    assert first["full"] is True and first["generated"] == 2 and lines == 40        # every charge, once
    assert biggest and max(biggest) <= 7                                            # never more than a page in memory
    assert daily["full"] is False and daily["from"] == "2026-12-01" and daily["generated"] == 1   # the late December one
    assert "late-dec" in after_daily and "old-gap" not in after_daily               # March is behind the cursor
    assert monthly["full"] is True and "old-gap" in billed and "late-dec" in billed  # the 1st's sweep finds the old gap


def test_charge_keys_are_strings_so_the_ledger_lookup_is_exact(monkeypatch):
    """#37 RR-27: the database refuses a non-string charge key, which is what lets the ledger be looked up through its
    unique index (exact, fast) instead of a query that must also match arrays."""
    from core import invoice_ledger

    async def scenario(billing, db):
        await db.invoice_allocations.insert_many([{"id": f"submission:s{i}", "charge_key": f"submission:s{i}"} for i in range(5)])
        refused = None
        try:
            await db.invoice_allocations.insert_one({"id": "odd", "charge_key": ["submission:s9"]})
        except Exception as e:
            refused = type(e).__name__
        found = await invoice_ledger.already_invoiced(db, [{"type": "submission", "source_id": f"s{i}"} for i in (1, 3, 7)])
        return refused, found

    refused, found = run_with_db(monkeypatch, scenario)
    assert refused is not None                                    # a CHECK constraint violation
    assert found == {"submission:s1", "submission:s3"}


def test_ledger_resolutions_must_match_the_charge_and_are_serialised(monkeypatch):
    """#37 RR-30: an allocation must be the charge's canonical kind and match the line's amount, month and kind
    (or cite an approved adjustment); not_a_charge needs evidence; one charge and one refund can't be claimed twice,
    even concurrently; a refund older than the finding doesn't count; a missing finding record blocks sign-off."""
    from core import invoice_ledger

    async def scenario(billing, db):
        await seed(db)          # s1, s2 (November, R50 incl.), s4 (October), v1 (November VIN report, R175 excl.)
        await db.report_orders.insert_one({"id": "c1", "dealership_id": "D1", "type": "cover_offer", "billing_charge_cents": 1000,
                                           "delivered_at": "2026-11-15T08:00:00+00:00", "vat_inclusive": True})
        sub = lambda d, amt=5000: {"type": "submission", "description": d, "amount_cents": amt, "vat_inclusive": True}  # noqa: E731
        vin = {"type": "vin_report", "source_id": "v1", "amount_cents": 17500, "vat_inclusive": False}
        inv = lambda i, ref, at, lines: {"id": i, "reference": ref, "dealership_id": "D1", "period_start": "2026-11-01",  # noqa: E731
                                          "generated_at": at, "vat_rate_percent": 15, "line_items": lines}
        await db.dealer_invoices.insert_many([
            inv("A", "INV-A", "2026-12-01a", [sub("fee 1"), sub("fee 2"), sub("fee 3", 4000),
                                              {"type": "cover_fee", "description": "cover", "amount_cents": 1000, "vat_inclusive": True},
                                              {"type": "manual", "description": "set-up", "amount_cents": 900, "vat_inclusive": True}]),
            inv("B", "INV-B", "2026-12-01b", [vin]), inv("C", "INV-C", "2026-12-01c", [vin]), inv("E", "INV-E", "2026-12-01d", [vin])])
        await invoice_ledger.backfill(db, "2026-12-01T00:00:00+00:00")
        findings = (await invoice_ledger.ledger_status(db))["findings"]
        line = {f["line_index"]: f["id"] for f in findings if f["kind"] == "unresolved"}
        dups = sorted(f["id"] for f in findings if f["kind"] == "doubled")

        async def attempt(fid, **how):
            try:
                await invoice_ledger.resolve(db, fid, {"reference": "Checked with accounts", **how}, by="adm", now="t")
                return "ok"
            except invoice_ledger.Unverified as e:
                return str(e)
        out = {"alias": await attempt(line[3], resolution="allocated", charge_key="report:c1"),
               "cover": await attempt(line[3], resolution="allocated", charge_key="cover_fee:c1"),
               "mismatch": await attempt(line[2], resolution="allocated", charge_key="submission:s4"),
               "no evidence": await attempt(line[4], resolution="not_a_charge")}
        await db.users.insert_many([{"id": "fin", "finance_approver": True}, {"id": "adm", "finance_approver": True}])
        await invoice_ledger.approve(db, line[2], kind="adjustment", document_reference="Credit memo CM-12",
                                     note="Fee reduced by agreement", by="fin", now="t",
                                     charge_key="submission:s4", amount_cents=5000)
        await invoice_ledger.approve(db, line[4], kind="not_a_charge", document_reference="Signed quote Q-7",
                                     note="Set-up fee, not a tracked charge", by="adm", now="t", amount_cents=900)
        out["adjusted"] = await attempt(line[2], resolution="allocated", charge_key="submission:s4")
        out["self-approved"] = await attempt(line[4], resolution="not_a_charge")      # approved and applied by adm
        out["basis"] = (await db.invoice_ledger_findings.find_one({"id": line[2]}))["resolution"]["basis"]
        out["same charge"] = sorted(await asyncio.gather(
            attempt(line[0], resolution="allocated", charge_key="submission:s1"),
            attempt(line[1], resolution="allocated", charge_key="submission:s1")))
        await db.deposit_refunds.insert_many([{"id": "old", "dealership_id": "D1", "amount_cents": 99999, "recorded_at": "2026-11-20"},
                                              {"id": "one", "dealership_id": "D1", "amount_cents": 20125, "recorded_at": "2026-12-02"}])
        out["old refund"] = await attempt(dups[0], resolution="credited", refund_id="old")
        out["same refund"] = sorted(await asyncio.gather(*(attempt(d, resolution="credited", refund_id="one") for d in dups)))
        for fid in (line[0], line[1]):                                                  # the losing line's record
            if not (await db.invoice_ledger_findings.find_one({"id": fid}) or {}).get("resolution"):
                await db.invoice_ledger_findings.delete_one({"id": fid})               # goes missing
        out["sign-off"] = await invoice_ledger.mark_reconciled(db, by="adm", note="Done", now="t")
        return out

    out = run_with_db(monkeypatch, scenario)
    assert "is a cover_fee charge" in out["alias"] and out["cover"] == "ok"
    assert "doesn't match the line (amount, month)" in out["mismatch"] and "finance approval" in out["mismatch"]
    assert out["adjusted"] == "ok" and out["basis"] == "manual approval"          # never labelled verified
    assert "finance approval" in out["no evidence"] and "someone else" in out["self-approved"]
    assert out["same charge"].count("ok") == 1 and any("already" in r for r in out["same charge"])   # one claim wins
    assert "before this finding" in out["old refund"]
    assert out["same refund"].count("ok") == 1 and any("does not cover" in r for r in out["same refund"])
    assert any(o.startswith("Only 6 of the 7 findings") for o in out["sign-off"])    # missing record: not lifted


def test_a_missed_or_failed_full_sweep_runs_on_the_next_day(monkeypatch):
    """#37 RR-31: the monthly full sweep isn't tied to the 1st: if the service is down on the 1st it runs on the next
    run, and while one fails it runs again the next day. Charges that can't be keyed or billed are reported."""
    from datetime import datetime, timezone

    async def scenario(billing, db):
        await db.dealerships.insert_many([{"id": "D1", "name": "A"}, {"id": "D2", "name": "B"}])
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "period_start": "2026-01-01",
                                             "supplement": 0, "line_items": []})
        at = lambda d, h=8: datetime(2027, 2, d, h, tzinfo=timezone.utc)  # noqa: E731
        await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 10, tzinfo=timezone.utc))   # January's full sweep
        await db.submissions.insert_many([
            {"id": "old-gap", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-03-03T10:00:00+00:00"},
            {"id": "old-gap-2", "dealership_id": "D2", "billing_charge_cents": 5000, "created_at": "2026-04-03T10:00:00+00:00"},
            {"id": 77, "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-12-03T10:00:00+00:00"},
            {"id": "orphan", "billing_charge_cents": 5000, "created_at": "2026-12-04T10:00:00+00:00"}])
        # Down on 1 February; the first run is on the 2nd. Invoicing D2 fails that day.
        real = billing._create_invoice

        async def failing_for_d2(did, *a, **kw):
            if did == "D2":
                raise RuntimeError("mail server down")
            return await real(did, *a, **kw)
        monkeypatch.setattr(billing, "_create_invoice", failing_for_d2)
        feb2 = await billing.reconcile_uninvoiced_charges(now=at(2))
        monkeypatch.setattr(billing, "_create_invoice", real)
        feb3 = await billing.reconcile_uninvoiced_charges(now=at(3))       # retried: still February's full sweep
        feb4 = await billing.reconcile_uninvoiced_charges(now=at(4))       # done for the month: daily again
        billed = {a["source_id"] for a in await db.invoice_allocations.find({}, {"_id": 0}).to_list(None)}
        return feb2, feb3, feb4, billed

    feb2, feb3, feb4, billed = run_with_db(monkeypatch, scenario)
    assert feb2["full"] is True and feb2["failed"] == 1 and "old-gap" in billed
    assert feb3["full"] is True and feb3["failed"] == 0 and "old-gap-2" in billed
    assert feb4["full"] is False
    assert any("no usable id" in m for m in feb2["malformed"]) and any("orphan" in m for m in feb2["malformed"])


def test_backfill_reports_a_charge_billed_twice_on_one_invoice_and_restarts_cleanly(monkeypatch):
    """#37 RR-33: a charge on two lines of the same invoice is a doubled finding, not restart work; a restarted
    backfill (its marker not yet written) still doesn't misreport the lines it already allocated."""
    from core import invoice_ledger

    async def scenario(billing, db):
        await seed(db)
        line = {"type": "submission", "source_id": "s2", "amount_cents": 5000, "vat_inclusive": True}
        await db.dealer_invoices.insert_one({"id": "A", "reference": "INV-A", "dealership_id": "D1", "period_start": "2026-11-01",
                                             "generated_at": "2026-12-01", "line_items": [line, {**line, "source_id": "s1"}, line]})
        # An earlier run was interrupted after allocating line 0 (s2) and line 1 (s1).
        inv = await db.dealer_invoices.find_one({"id": "A"}, {"_id": 0})
        await db.invoice_allocations.insert_many(invoice_ledger.allocation_rows(inv, inv["line_items"][:2], "t"))
        await invoice_ledger.backfill(db, "2026-12-01T00:00:00+00:00")
        return await invoice_ledger.ledger_status(db)

    status = run_with_db(monkeypatch, scenario)
    assert status["doubled"] == ["submission:s2 on INV-A and INV-A"]            # line 2 repeats line 0's charge
    assert [f["line_index"] for f in status["findings"]] == [2]                 # lines 0 and 1 were restart work


def test_unbillable_charges_stay_on_a_durable_register_until_a_full_sweep_clears_them(monkeypatch):
    """#37 RR-34: a charge for a dealership that no longer exists, and an older malformed charge, are registered
    (not invoiced to nobody, not silently counted as done); a later daily run, which doesn't see old months, keeps
    them; once fixed, the next full sweep invoices what it can and clears them."""
    from datetime import datetime, timezone

    async def scenario(billing, db):
        await db.dealerships.insert_one({"id": "D1", "name": "A"})
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "period_start": "2026-01-01",
                                             "supplement": 0, "line_items": []})
        await db.submissions.insert_many([
            {"id": "gone1", "dealership_id": "Dgone", "billing_charge_cents": 5000, "created_at": "2026-03-03T10:00:00+00:00"},
            {"id": 5, "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-04-03T10:00:00+00:00"}])
        jan10 = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 10, tzinfo=timezone.utc))
        jan11 = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 11, tzinfo=timezone.utc))
        register = (await billing.admin_reconcile_exceptions(current={"id": "adm"}))["open"]
        await db.submissions.update_one({"id": "gone1"}, {"$set": {"dealership_id": "D1"}})   # reassigned by an admin
        await db.submissions.delete_one({"id": 5})
        feb2 = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 2, 2, tzinfo=timezone.utc))
        billed = {a["source_id"] for a in await db.invoice_allocations.find({}, {"_id": 0}).to_list(None)}
        return jan10, jan11, register, feb2, billed

    jan10, jan11, register, feb2, billed = run_with_db(monkeypatch, scenario)
    assert jan10["full"] is True and jan10["failed"] == 0 and jan10["open_exceptions"] == 2
    assert jan11["full"] is False and jan11["malformed"] == [] and jan11["open_exceptions"] == 2   # not overwritten
    assert len(register) == 2 and {e["_id"] for e in register} >= {"submissions:gone1"}
    assert sorted(e["reason"] for e in register) == ["a charge with no usable id",
                                                     "an uninvoiced charge for dealership 'Dgone', which doesn't exist"]
    assert feb2["full"] is True and feb2["open_exceptions"] == 0 and "gone1" in billed



def test_each_duplicated_line_is_its_own_finding_and_approvals_bind_exactly(monkeypatch):
    """#37 RR-35: a charge three times on one invoice, or twice on a later invoice, gives one finding per extra line
    (each needing its own credit), so sign-off can complete; a restart records nothing twice. An approval binds the
    exact charge and amount and must come from a designated finance approver."""
    from core import invoice_ledger
    U = invoice_ledger.Unverified

    async def scenario(billing, db):
        await seed(db)
        await db.users.insert_many([{"id": "fin", "finance_approver": True}, {"id": "clerk"}])
        s2 = {"type": "submission", "source_id": "s2", "amount_cents": 5000, "vat_inclusive": True}
        s1 = {**s2, "source_id": "s1"}
        inv = lambda i, at, lines: {"id": i, "reference": f"INV-{i}", "dealership_id": "D1", "period_start": "2026-11-01",  # noqa: E731
                                    "generated_at": at, "vat_rate_percent": 15, "line_items": lines}
        await db.dealer_invoices.insert_many([inv("A", "2026-12-01a", [s2, s2, s2, s1]),
                                              inv("B", "2026-12-01b", [s1, s1, {"type": "manual", "description": "x", "amount_cents": 700}])])
        await invoice_ledger.backfill(db, "2026-12-01T00:00:00+00:00")
        await db.migrations.delete_one({"_id": invoice_ledger.BACKFILL_MARKER})        # a restart re-runs it all
        await invoice_ledger.backfill(db, "2026-12-01T00:00:00+00:00")
        status = await invoice_ledger.ledger_status(db)
        dups = sorted(f["id"] for f in status["findings"] if f["kind"] == "doubled")
        manual = next(f["id"] for f in status["findings"] if f["kind"] == "unresolved")

        async def attempt(fn, *a, **kw):
            try:
                await fn(*a, **kw)
                return "ok"
            except U as e:
                return str(e)
        approve = lambda fid, by, **kw: attempt(invoice_ledger.approve, db, fid, document_reference="Memo M-1",  # noqa: E731
                                                note="Confirmed by finance", by=by, now="t", **kw)
        resolve = lambda fid, **how: attempt(invoice_ledger.resolve, db, fid, {"reference": "Checked", **how},  # noqa: E731
                                             by="adm", now="t")
        out = {"dups": dups, "reported": len(status["doubled"]),
               "clerk": await approve(manual, "clerk", kind="not_a_charge", amount_cents=700),
               "wrong amount": await approve(manual, "fin", kind="not_a_charge", amount_cents=500),
               "approved": await approve(manual, "fin", kind="not_a_charge", amount_cents=700)}
        out["not a charge"] = await resolve(manual, resolution="not_a_charge")
        await db.deposit_refunds.insert_many([{"id": f"r{i}", "dealership_id": "D1", "amount_cents": 5000,
                                               "recorded_at": "2026-12-02"} for i in range(4)])
        credits = [await resolve(d, resolution="credited", refund_id="r0") for d in dups]   # one refund, four lines
        out["one refund"] = credits.count("ok")
        for i, d in enumerate(dups):
            if credits[i] != "ok":
                await resolve(d, resolution="credited", refund_id=f"r{i}")
        out["sign-off"] = await invoice_ledger.mark_reconciled(db, by="adm", note="Done", now="t")
        return out

    out = run_with_db(monkeypatch, scenario)
    assert out["dups"] == ["dup:submission:s1:B:0", "dup:submission:s1:B:1", "dup:submission:s2:A:1", "dup:submission:s2:A:2"]
    assert out["reported"] == 4                                   # every extra line, recorded once despite the restart
    assert "designated finance approver" in out["clerk"] and "exact amount" in out["wrong amount"]
    assert out["approved"] == "ok" and out["not a charge"] == "ok"
    assert out["one refund"] == 1                                 # each duplicate needs its own credit
    assert out["sign-off"] == []                                  # and with them all resolved, sign-off completes


def test_every_unbillable_charge_is_registered_and_only_a_complete_sweep_clears(monkeypatch):
    """#37 RR-36: more than 100 charges with no usable id are all registered (no truncated scan); charges with a
    missing, non-date or out-of-range charge date are registered too; after repairing a subset, the next full sweep
    clears exactly those and invoices them."""
    from datetime import datetime, timezone

    async def scenario(billing, db):
        await db.dealerships.insert_one({"id": "D1", "name": "A"})
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "period_start": "2026-01-01",
                                             "supplement": 0, "line_items": []})
        await db.submissions.insert_many([{"id": n, "dealership_id": "D1", "billing_charge_cents": 5000,
                                           "created_at": "2026-03-03T10:00:00+00:00"} for n in range(150)])
        await db.submissions.insert_many([
            {"id": "no-date", "dealership_id": "D1", "billing_charge_cents": 5000},
            {"id": "text-date", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "yesterday"},
            {"id": "old-date", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "1999-12-31T10:00:00+00:00"}])
        jan = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 10, tzinfo=timezone.utc))
        for n in range(50):                                                             # repair a subset
            await db.submissions.update_one({"id": n}, {"$set": {"id": f"fixed{n}"}})
        feb = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 2, 2, tzinfo=timezone.utc))
        still = await db.billing_exceptions.count_documents({"open": True})
        cleared = await db.billing_exceptions.count_documents({"open": False})
        fixed_billed = await db.invoice_allocations.count_documents({"source_id": {"$regex": "^fixed"}})
        return jan, feb, still, cleared, fixed_billed

    jan, feb, still, cleared, fixed_billed = run_with_db(monkeypatch, scenario)
    assert jan["open_exceptions"] == 153                       # 150 without an id, 3 without a usable date
    assert feb["open_exceptions"] == 103 and still == 103 and cleared == 50
    assert fixed_billed == 50                                  # once repaired, invoiced


def test_impossible_dates_are_caught_and_entries_close_only_after_a_direct_recheck(monkeypatch):
    """#37 RR-37: a charge date that sorts inside a month but isn't a real timestamp is registered and left off the
    invoice; a register entry the run didn't cover (a future date that has aged into the current month, id still
    missing) is re-checked directly and stays open; once fixed it closes."""
    from datetime import datetime, timezone

    async def scenario(billing, db):
        await db.dealerships.insert_one({"id": "D1", "name": "A"})
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "period_start": "2026-01-01",
                                             "supplement": 0, "line_items": []})
        await db.submissions.insert_many([
            {"id": "feb30", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-02-30T12:00:00+00:00"},
            {"id": "xx", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-XX"},
            {"id": "good", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-02-27T12:00:00+00:00"},
            {"id": 9, "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2027-01-15T10:00:00+00:00"}])
        jan10 = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 10, tzinfo=timezone.utc))
        billed = {a["source_id"] for a in await db.invoice_allocations.find({}, {"_id": 0}).to_list(None)}
        # 20 January: the future date is now in the current month (no full scan covers it), its id still missing.
        jan20 = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 20, tzinfo=timezone.utc), full=True)
        open_jan20 = sorted(e["reason"] for e in await db.billing_exceptions.find({"open": True}).to_list(None))
        await db.submissions.update_one({"id": 9}, {"$set": {"id": "fixed9"}})
        await billing.reconcile_uninvoiced_charges(now=datetime(2027, 1, 21, tzinfo=timezone.utc))      # a daily run
        open_after = await db.billing_exceptions.count_documents({"open": True})
        return jan10, billed, jan20, open_jan20, open_after

    jan10, billed, jan20, open_jan20, open_after = run_with_db(monkeypatch, scenario)
    assert jan10["open_exceptions"] == 3 and billed == {"good"}         # feb30 and xx not invoiced, 9 future-dated
    assert jan20["open_exceptions"] == 3 and "a charge with no usable id" in open_jan20   # not falsely closed
    assert open_after == 2                                              # fixed: re-checked directly and closed


def test_only_canonical_utc_charge_dates_are_invoiced_across_the_sast_month_boundary(monkeypatch):
    """#37 RR-39, RR-41: the month windows compare text against UTC boundaries, so only the app's canonical UTC form
    is invoiced. 23:30 SAST on 30 November is a November charge: written canonically it is invoiced in November;
    written with a +02:00 offset (which would sort into December), naive, date-only, with "Z", with a space or as a
    compact date, it is registered for correction, not misbilled. A charge at exactly the SAST month start is
    December's."""
    from datetime import datetime, timezone

    async def scenario(billing, db):
        await db.dealerships.insert_one({"id": "D1", "name": "A"})
        await db.dealer_invoices.insert_one({"id": "first", "dealership_id": "D0", "period_start": "2026-01-01",
                                             "supplement": 0, "line_items": []})
        await db.submissions.insert_many([
            {"id": "utc", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-30T21:30:00.000000+00:00"},
            {"id": "dec-start", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-30T22:00:00+00:00"},
            {"id": "zulu", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-30T21:30:00Z"},
            {"id": "space", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-30 21:30:00+00:00"},
            {"id": "compact", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "20261130T213000+00:00"},
            {"id": "offset", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-30T23:30:00+02:00"},
            {"id": "naive", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-15T10:00:00"},
            {"id": "date-only", "dealership_id": "D1", "billing_charge_cents": 5000, "created_at": "2026-11-16"}])
        # 2 February: every window a stray spelling can sort into (here up to January) has been swept.
        result = await billing.reconcile_uninvoiced_charges(now=datetime(2027, 2, 2, tzinfo=timezone.utc))
        invoices = {(i["period_start"], li["source_id"]) for i in await db.dealer_invoices.find({}, {"_id": 0}).to_list(None)
                    for li in i["line_items"]}
        open_ = sorted(e["_id"] for e in await db.billing_exceptions.find({"open": True}).to_list(None))
        return result, invoices, open_

    result, invoices, open_ = run_with_db(monkeypatch, scenario)
    assert invoices == {("2026-11-01", "utc"), ("2026-12-01", "dec-start")}   # canonical forms, each in its SAST month
    assert open_ == ["submissions:compact", "submissions:date-only", "submissions:naive", "submissions:offset",
                     "submissions:space", "submissions:zulu"]


def test_overview_lists_what_each_dealer_still_owes(monkeypatch):
    """The admin cockpit's to-do list reads unpaid invoices from the overview: only the unpaid part of valid invoices;
    corrupt, negative or fractional amounts are left out and counted; orphans are counted; pages are keyset."""
    async def scenario(billing, db):
        await db.dealerships.insert_many([{"id": "D1", "name": "Owes Motors"}, {"id": "D2", "name": "Paid Up Cars"}])
        await db.dealer_invoices.insert_many([
            {"id": "i1", "dealership_id": "D1", "status": "issued", "total_cents": 11500, "total_paid_cents": 1500},
            {"id": "i2", "dealership_id": "D1", "status": "partially_paid", "total_cents": 5000, "total_paid_cents": 0},
            {"id": "i3", "dealership_id": "D2", "status": "paid", "total_cents": 9000, "total_paid_cents": 9000},
            {"id": "i4", "dealership_id": "D1", "status": "issued", "total_cents": 2000, "total_paid_cents": None},
            # malformed: never summed, never taken as zero
            {"id": "b1", "dealership_id": "D1", "status": "issued", "total_cents": "abc"},
            {"id": "b2", "dealership_id": "D1", "status": "issued"},
            {"id": "b3", "dealership_id": "D1", "status": "issued", "total_cents": 3000, "total_paid_cents": "x"},
            {"id": "b4", "dealership_id": "D1", "status": "issued", "total_cents": -500},
            {"id": "b5", "dealership_id": "D1", "status": "issued", "total_cents": 1000.5},
            {"id": "b6", "dealership_id": "D1", "status": "issued", "total_cents": 1000, "total_paid_cents": -200},
            {"id": "b7", "dealership_id": "D1", "status": "issued", "total_cents": 1000, "total_paid_cents": 0.5},
            # orphans: unpaid, for a dealership that doesn't exist (or none at all); a paid one isn't counted
            {"id": "o1", "dealership_id": "GONE", "status": "issued", "total_cents": 4000},
            {"id": "o2", "dealership_id": "GONE", "status": "paid", "total_cents": 4000, "total_paid_cents": 4000},
            {"id": "o3", "status": "issued", "total_cents": 100},
        ])
        out = await billing.admin_billing_overview(current={"role": "admin"})

        # Keyset pages: a dealership added before the cursor, and the shown one removed, shift nothing.
        await db.dealerships.insert_many([{"id": "D4", "name": "Paid Up Cars"}, {"id": "D3", "name": "Zed Cars"}])
        monkeypatch.setattr(billing, "OVERVIEW_MAX_DEALERSHIPS", 1)
        pages = [await billing.admin_billing_overview(current={"role": "admin"})]
        await db.dealerships.insert_one({"id": "A0", "name": "Aardvark Autos"})
        await db.dealerships.delete_one({"id": "D1"})
        while pages[-1]["next"]:
            nxt = pages[-1]["next"]
            pages.append(await billing.admin_billing_overview(after_name=nxt["name"], after_id=nxt["id"],
                                                              current={"role": "admin"}))
        rows = {r["id"]: (r["outstanding_zar"], r["unpaid_invoice_count"], r["malformed_invoice_count"],
                          r["totals_complete"]) for r in out["dealerships"]}
        return rows, out, [[d["id"] for d in p["dealerships"]] for p in pages], [p["truncated"] for p in pages]

    rows, out, pages, truncated = run_with_db(monkeypatch, scenario)
    assert rows == {"D1": (170.0, 3, 7, False), "D2": (0.0, 0, 0, True)}  # 100 + 50 + 20; seven left out, flagged
    assert (out["truncated"], out["next"], out["malformed_invoices"], out["orphan_invoices"]) == (False, None, 7, 2)
    assert pages == [["D1"], ["D2"], ["D4"], ["D3"]]               # (name, id) order; nothing skipped or repeated
    assert truncated == [True, True, True, False]
