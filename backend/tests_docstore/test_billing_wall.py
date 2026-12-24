"""Accounting and access boundaries of the billing display (#1066)."""
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

from billing import config
from core.billing_wall import SAST, _age, money, month_start, snapshot, summarise


class BillingReadings(unittest.IsolatedAsyncioTestCase):
    async def test_off_never_touches_database_or_provider(self):
        with patch.object(config, "enabled", return_value=False):
            result = await snapshot(None, 0, True)
            self.assertEqual(set(result), {"enabled", "today"})
            self.assertFalse(result["enabled"])

    def test_aging_and_rollover(self):
        today = date(2027, 1, 21)
        self.assertEqual(month_start(today, -1), date(2026, 12, 1))
        for days, bucket in ((0, "current"), (1, "week"), (7, "week"), (8, "month"),
                             (30, "month"), (31, "two_months"), (60, "two_months"), (61, "older")):
            self.assertEqual(_age((today - timedelta(days=days)).isoformat(), today)[0], bucket)
        self.assertEqual(_age("2027-01-07", today)[1], "2027-01-21")
        self.assertEqual(_age(None, today), ("unknown", None))

    def test_overpayment_never_becomes_negative_debt(self):
        with self.assertRaises(ValueError):
            money({"total": 99, "paid": 100, "state": "open"})

    def test_empty_cycle_preserves_older_debt_and_unknown_due_dates(self):
        older = dict(id="i", payer="dlr-b", state="open", selected=False, due=None, total=100, paid=25)
        data = dict(groups={}, clients=[], holds=[], plan=0, invoices=[older], history=[], receipts=[],
                    charges=[], mix=[], mail={}, hooks={}, backlog={})
        result = summarise(data, date(2027, 1, 10), date(2027, 1, 1), False)
        self.assertEqual(result["history"][0]["month"], "2026-08")
        self.assertEqual(result["history"][-1]["gross"], 0)
        self.assertEqual(result["debt"]["buckets"]["unknown"], {"count": 1, "amount": 75})
        self.assertEqual(result["debt"]["at_risk"], 0)
        self.assertEqual(result["debt"]["total"], 75)

    def test_group_join_uses_group_fee_once_in_either_row_order(self):
        client = dict(id="dlr-a", active=True, started=None, stopped=None, fee=1000, pending=False, synced=["dlr-a"])
        group = dict(client, id="grp-g", mode="dealership", fee=2500, synced=["dlr-a", "dlr-b"])
        data = dict(groups={"grp-g": ["a", "b"]}, plan=0, holds=[], invoices=[], history=[], receipts=[],
                    charges=[], mix=[], mail={}, hooks={}, backlog={}, names={"dlr-a": "Private payer"})
        days = date(2026, 12, 14), date(2026, 12, 1)
        for order in ([client, group], [group, client]):
            data["clients"] = order
            summary = summarise(data, *days, False)
            self.assertEqual(summary["anomalies"], 1)
            self.assertEqual(summary["plans"]["active"], 2)
            self.assertEqual(summary["plans"]["mrr"], 5000)
            self.assertNotIn("dlr-a", str(summary))
            self.assertNotIn("Private payer", str(summary))
            people = summarise(data, *days, True)["register"]["people"]
            self.assertEqual([(p["id"], p["fee"]) for p in people], [("dlr-a", 2500), ("dlr-b", 2500)])
            self.assertEqual(people[0]["conflicts"], ["duplicate_payer"])
            self.assertNotIn("conflicts", people[1])
        group.update(mode="group", synced=["grp-g"])
        result = summarise(data, *days, True)
        self.assertEqual(result["plans"]["mrr"], 2500)
        self.assertEqual(result["plans"]["active"], 1)
        self.assertEqual(result["register"]["people"][0]["conflicts"], ["duplicate_payer"])

    def test_missing_group_or_hold_preserves_known_fees_balances_and_trigger(self):
        client = dict(id="grp-lost", active=True, fee=2000, pending=False, started=None, stopped=None, synced=[])
        hold = dict(id="grp-lost", invoice="old", since="2026-10-21")
        old = dict(id="old", payer="grp-lost", state="open", selected=False, due="2026-10-07",
                   net=10000, vat=1500, total=11500, paid=500, number="A", issued="2026-10-01", pdf="sealed", lines=[])
        data = dict(clients=[client, dict(client, id="dlr-b", fee=3000)], groups={}, plan=0,
                    holds=[hold, dict(hold, id="grp-old")], invoices=[old], history=[], receipts=[],
                    charges=[], mix=[], mail={}, hooks={}, backlog={}, names={})
        days = date(2026, 12, 14), date(2026, 12, 1)
        summary = summarise(data, *days, False)
        self.assertEqual(summary["anomalies"], 2)  # Count affected payer IDs once each.
        self.assertEqual(summary["plans"]["mrr"], 3000)
        self.assertEqual(summary["debt"]["held_due"], 11000)
        self.assertEqual(summary["debt"]["held"], 2)
        self.assertEqual(summary["debt"]["sites"], 0)
        self.assertNotIn("grp-", str(summary))
        detail = summarise(data, *days, True)["register"]
        self.assertTrue(detail["invoices"][0]["trigger"])
        people = {p["id"]: p for p in detail["people"]}
        self.assertEqual(people["grp-lost"]["conflicts"], ["missing_group", "missing_held_group"])
        self.assertEqual(people["grp-old"]["conflicts"], ["missing_held_group"])
        self.assertNotIn("fee", people["grp-lost"])
        data["holds"] = []
        people = summarise(data, *days, True)["register"]["people"]
        self.assertEqual(people[-1]["conflicts"], ["missing_group"])

    def test_two_payment_sources_previous_debt_and_group_holds(self):
        base = dict(number="A", id="i", payer="grp-a", due="2026-12-07", issued="2026-12-01",
                    total=11500, net=10000, vat=1500, paid=400, state="open", selected=True,
                    pdf="sealed", mark=None, check_state="done", lines=[])
        client = dict(id="grp-a", active=True, mode="group", started=None, stopped=None, fee=0,
                      pending=False, synced=["grp-a"])
        rows = [base, dict(base, state="paid", id="b", payer="dlr-b", paid=0),
                dict(base, selected=False, id="old", due="2026-09-07", paid=0),
                dict(base, id="c", payer="dlr-c", paid=0)]
        rows[1].update(mark="refused", check_state="incomplete", pdf="blocked")
        rows[3].update(check_state="pending", mark="pending")
        data = dict(clients=[client], groups={"grp-a": ["d", "e"]}, plan=4000, invoices=rows,
                    names={"grp-a": "Private group"}, holds=[dict(id="grp-a", invoice="old", since="2026-09-21")],
                    history=[dict(month="2026-12", count=3, gross=34500, collected=11900)], mix=[],
                    receipts=[dict(day="2026-12-10", amount=400, n=1, payer="grp-a")],
                    charges=[], mail={}, hooks={}, backlog={})
        days = date(2026, 12, 14), date(2026, 12, 1)
        result = summarise(data, *days, False)
        self.assertNotIn("register", result)
        self.assertNotIn("Private group", str(result))
        self.assertNotIn("grp-a", str(result))
        self.assertEqual(result["invoices"]["collected"], 11900)
        self.assertEqual(result["daily"]["2026-12-10"], 400)
        self.assertEqual(result["plans"]["mrr"], 0)
        debt = result["debt"]
        self.assertEqual(debt["total"], 34100)
        self.assertEqual(debt["sites"], 2)
        self.assertEqual(debt["held_due"], 22600)
        self.assertEqual(debt["risk_due"], 11500)
        self.assertEqual(debt["at_risk"], 1)
        self.assertEqual(debt["next_check"], "2026-12-21")
        self.assertEqual(sum(v["amount"] for v in debt["buckets"].values()), debt["total"])
        detail = summarise(data, *days, True)
        self.assertEqual(result["checks"]["incomplete"], 1)
        self.assertEqual(result["marks"]["refused"], 1)
        self.assertNotIn("settlement_refused", str(result))
        for key in ("settlement_refused", "check_incomplete"):
            self.assertEqual([row.get(key) for row in detail["register"]["invoices"]], [False, True, None, False])
        self.assertTrue(detail["register"]["invoices"][3]["check_pending"])
        self.assertFalse(detail["register"]["invoices"][3]["settlement_pending"])
        self.assertTrue(detail["register"]["invoices"][2]["trigger"])
        self.assertEqual(detail["register"]["invoices"][1]["balance"], 0)
        client.update(mode="dealership", fee=None, synced=[])
        self.assertEqual(summarise(data, *days, False)["plans"]["mrr"], 8000)
        data["history"] = []
        with self.assertRaises(ValueError):
            summarise(data, *days, False)


def test_receipts_month_comparison_and_recent_mail_on_real_store(monkeypatch):
    """Receipts keep every invoice cycle and skip void invoices. A running month is compared with the last one as it
    stood on the same day. Only recent email failures raise the alert (#1465)."""
    import docstore
    import test_api_core
    from core import billing_wall_store
    from test_api_core import run

    if not test_api_core.URL:
        raise unittest.SkipTest("Postgres integration fixture required")

    async def scenario(api, tokens, db):
        await docstore.prepare(db, ("billing_clients", "billing_invoices", "billing_payments", "billing_settings",
                                    "billing_holds", "billing_charges", "notify_outbox"))

        async def invoice(key, issued, total, paid=0, paid_at=None, state=None):
            await db.billing_invoices.insert_one({
                "id": key, "number": "N-" + key, "issuing_date": issued, "due_date": issued[:8] + "07", "payer": "dlr-DA",
                "state": state or ("paid" if paid == total else "open"), "total_cents": total, "paid_cents": paid,
                "vat_cents": 0, "subtotal_cents": total, "lines": [], "currency": "ZAR", "check": "done", "paid_at": paid_at})

        async def pay(invoice_id, day, amount):
            await db.billing_payments.insert_one({"invoice_id": invoice_id, "paid_on": day, "amount_cents": amount})

        await invoice("oct", "2026-10-01", 1000, 300)
        await invoice("nov-lago", "2026-11-01", 1000, 1000, "2026-11-10T08:00:00+00:00")   # settled through Lago in time
        await invoice("nov-late", "2026-11-01", 2000, 2000, "2026-11-22T22:30:00+00:00")   # 00:30 SAST on the 23rd: after it
        await invoice("nov-part", "2026-11-01", 4000, 4000, "2026-12-02T08:00:00+00:00")   # 500 in time, the rest later
        await invoice("nov-back", "2026-11-01", 8000, 8000, "2026-12-02T08:00:00+00:00")   # recorded late, paid in time
        await invoice("dec", "2026-12-01", 1000, 400)
        await invoice("dec-void", "2026-12-01", 9000, state="void")
        for row in (("oct", "2026-12-05", 300), ("nov-part", "2026-11-05", 500), ("nov-part", "2026-12-02", 3500),
                    ("nov-back", "2026-11-22", 8000), ("dec", "2026-12-05", 400), ("dec-void", "2026-12-05", 9000)):
            await pay(*row)
        for key, status, stamp in (("a", "dead", {"dead_at": "2026-12-20T08:00:00+00:00"}),
                                   ("b", "failed", {"failed_at": "2026-11-23T08:00:00+00:00"}),
                                   ("c", "dead", {"dead_at": "2026-11-20T08:00:00+00:00"}),
                                   ("d", "dead", {})):
            await db.notify_outbox.insert_one({"id": "billing:due:" + key, "status": status,
                                               "created_at": "2026-10-01T08:00:00+00:00", **stamp})
        late = {"state": "sent", "at": "2026-12-03T08:00:00+00:00"}
        await db.billing_charges.insert_many([{"id": f"c{n}", "item": "vin_report", "at": "2026-12-02T08:00:00+00:00", **charge}
                                              for n, charge in enumerate([
            {"status": "sent"}, {"status": "sent", "late": None}, {"status": "paid_with_credits"}, {},
            {"status": "pending", "at": "2024-01-01T00:00:00+00:00"}, {"status": "pending", "reason": "a\x00b"},
            {"status": "rejected", "attempts": 1}, {"status": "rejected", "attempts": 9999},
            {"status": "sent", "late": {"state": "pending"}}, {"status": "sent", "late": {"state": "refused"}},
            {"status": "sent", "late": late}, {"status": "sent", "late": {**late, "at": "2026-11-03T08:00:00+00:00"}}])])
        now, first = datetime(2026, 12, 22, 14, tzinfo=SAST), date(2026, 12, 1)
        read = billing_wall_store.read
        result = summarise(await read(db, first, False, now), now.date(), first, False)
        detail = summarise(await read(db, first, True, now), now.date(), first, True)
        for body in (result, detail):
            assert dict(body["daily"]) == {"2026-12-02": 3500, "2026-12-05": 700}  # October's and December's, not the void
            assert dict(body["payments"]) == {"2026-12-02": 1, "2026-12-05": 2}
            assert body["base"] == {"day": "2026-11-22", "gross": 15000, "collected": 1000 + 500 + 8000}
            assert (body["mail"]["failed"], body["mail"]["failed_older"]) == (2, 2)
            assert body["backlog"] == {"pending": 2, "oldest": "2024-01-01T00:00:00+00:00", "rejected": 2,
                                       "oldest_rejected": "2026-12-02T08:00:00+00:00", "exhausted": 1,
                                       "late": 1, "late_failed": 1, "carried": 1}
            assert body["charges"] == [{"code": "vin_report", "total": 11, "credits": 0, "sent": 6, "pending": 1, "rejected": 2}]
        assert sorted((r["day"], r["number"], r["payer"], r["amount"]) for r in detail["register"]["receipts"]) == [
            ("2026-12-02", "N-nov-part", "dlr-DA", 3500), ("2026-12-05", "N-dec", "dlr-DA", 400),
            ("2026-12-05", "N-oct", "dlr-DA", 300)]
        earlier = date(2026, 11, 1)
        assert "base" not in summarise(await read(db, earlier, False, now), now.date(), earlier, False)
        month_end = datetime(2026, 12, 31, 9, tzinfo=SAST)  # November has no 31st
        assert (await read(db, first, False, month_end))["base"]["day"] == "2026-11-30"
        await db.billing_invoices.update_one({"id": "nov-lago"}, {"$set": {"paid_at": None}})
        undated = summarise(await read(db, first, False, now), now.date(), first, False)["base"]
        assert undated == {"day": "2026-11-22", "gross": 15000, "collected": None}  # never a figure that is too low

    run(monkeypatch, scenario)


def test_an_unpaid_credit_bundle_is_owed_but_never_overdue_or_close_to_a_hold(monkeypatch):
    """It is never chased and never causes a hold (billing.invoices.NOT_CREDITS), so no screen says it might (#1499)."""
    import docstore
    import test_api_core
    from core import billing_wall_store, noc_status
    from test_api_core import run

    if not test_api_core.URL:
        raise unittest.SkipTest("Postgres integration fixture required")

    async def scenario(api, tokens, db):
        await docstore.prepare(db, ("billing_clients", "billing_invoices", "billing_payments", "billing_settings",
                                    "billing_holds", "billing_charges", "notify_outbox"))
        for key, due, extra in (("bundle", "2026-12-08", {"credit_request": "cr-1", "credits": 50}), ("usual", "2026-12-20", {})):
            await db.billing_invoices.insert_one({
                "id": key, "number": "N-" + key, "issuing_date": "2026-12-01", "due_date": due, "payer": "dlr-DA", "state": "open",
                "total_cents": 1000, "paid_cents": 0, "vat_cents": 0, "subtotal_cents": 1000, "lines": [], "currency": "ZAR",
                "check": "done", **extra})
        now, first = datetime(2026, 12, 23, 14, tzinfo=SAST), date(2026, 12, 1)
        read = billing_wall_store.read
        return [summarise(await read(db, first, d, now), now.date(), first, d) for d in (False, True)]

    result, detail = run(monkeypatch, scenario)
    debt = result["debt"]
    assert (debt["total"], debt["open"], debt["at_risk"], debt["risk_due"], debt["next_check"]) == (2000, 2, 1, 1000, "2027-01-03")
    assert debt["buckets"]["current"] == {"count": 1, "amount": 1000} and debt["buckets"]["week"] == {"count": 1, "amount": 1000}
    assert {r["number"]: (r["credit"], r["hold_on"]) for r in detail["register"]["invoices"]} == {
        "N-bundle": (True, None), "N-usual": (False, "2027-01-03")}
    job = {"health": "healthy"}
    status = noc_status.billing({**result, "jobs": {"sync": job, "checks": job, "circuit_open": False, "seller_ready": True,
                                                    "webhook_ready": True}})
    assert "1 account close to a hold" in str(status)


def test_charges_paid_with_credits_and_carried_ones_are_counted_once_and_apart(monkeypatch):
    """Paid with credits, a charge never goes to Lago, so it isn't one Lago didn't accept; carried to the next invoice
    after a refusal, it is a late one, not a refused one as well (#1499)."""
    import docstore
    import test_api_core
    from core import billing_wall_store
    from test_api_core import run

    if not test_api_core.URL:
        raise unittest.SkipTest("Postgres integration fixture required")

    async def scenario(api, tokens, db):
        await docstore.prepare(db, ("billing_clients", "billing_invoices", "billing_payments", "billing_settings",
                                    "billing_holds", "billing_charges", "notify_outbox"))
        for n, extra in enumerate(({"status": "sent"}, {"status": "credits"}, {"status": "credits"},
                                   {"status": "rejected", "attempts": 5}, {"status": "rejected", "attempts": 5, "late": {"state": "refused"}},
                                   {"status": "by_hand", "attempts": 5, "late": {"state": "by_hand"}})):  # settled outside Lago (#1499)
            await db.billing_charges.insert_one({"id": f"c{n}", "at": "2026-12-15T08:00:00+00:00", "item": "finance_history", **extra})
        now, first = datetime(2026, 12, 23, 14, tzinfo=SAST), date(2026, 12, 1)
        return summarise(await billing_wall_store.read(db, first, False, now), now.date(), first, False)

    body = run(monkeypatch, scenario)
    assert body["charges"] == [{"code": "finance_history", "total": 3, "credits": 2, "sent": 1, "pending": 0, "rejected": 2}]
    assert {k: body["backlog"][k] for k in ("rejected", "exhausted", "late_failed")} == {"rejected": 1, "exhausted": 1, "late_failed": 1}


def test_admin_route_on_real_store(monkeypatch, caplog):
    import docstore
    import test_api_core
    from test_threat import as_dealer, strong, with_governance

    if not test_api_core.URL:
        raise unittest.SkipTest("Postgres integration fixture required")

    async def scenario(api, tokens, db):
        path = "/api/operations/billing/wall"
        monkeypatch.setattr(config, "enabled", lambda: False)
        assert (await api.get(path)).status_code in (401, 403)
        assert (await api.get(path + "?details=true", headers=as_dealer(tokens))).status_code == 403
        assert (await api.get(path + "?months_ago=12", headers=strong())).status_code == 422
        off = await api.get(path, headers=strong())
        assert not off.json()["enabled"] and "no-store" in off.headers["cache-control"]
        await docstore.prepare(db, ("billing_clients", "billing_invoices", "billing_payments", "billing_settings",
                                    "billing_holds", "billing_charges", "notify_outbox"))
        today = datetime.now(SAST).date().isoformat()
        await db.billing_invoices.insert_one({
            "id": "i", "number": "NOC-1", "issuing_date": today, "due_date": today, "state": "open",
            "payer": "dlr-DA", "total_cents": 115, "paid_cents": 5, "vat_cents": 15, "subtotal_cents": 100,
            "lines": [{"type": "charge", "code": "trust_report", "units": 1, "amount_cents": 100}],
            "currency": "ZAR", "check": "done", "pdf_error": "private-error"})
        await db.billing_charges.insert_one({"id": "old-rejection", "at": "2020-01-01T00:00:00+00:00",
                                              "status": "rejected", "attempts": 100, "reason": "private-reason"})
        await db.billing_invoices.insert_one({"id": "v", "state": "void", "currency": "ZAR", "issuing_date": today})
        await db.billing_payments.insert_one({"invoice_id": "i", "paid_on": today, "amount_cents": 5,
                                              "reference": "private-reference"})
        monkeypatch.setattr(config, "enabled", lambda: True)
        res = await api.get(path, headers=strong())
        assert res.status_code == 200 and "no-store" in res.headers["cache-control"]
        body = res.json()
        assert body["invoices"]["gross"] == 115 and body["pdf"]["blocked"] == 1
        assert body["backlog"]["oldest_rejected"] == "2020-01-01T00:00:00+00:00"
        assert body["backlog"]["rejected"] == 1 and not body["charges"]
        assert "private-reason" not in res.text and "old-rejection" not in res.text
        assert body["payments"][today] == 1 and body["daily"][today] == 5
        assert body["mix"][0]["code"] == "trust_report" and '"units":1.0' in res.text
        assert "register" not in body and "NOC-1" not in res.text and "A Motors" not in res.text
        assert body["hooks"]["available"] is False
        assert "has_register" not in body["backlog"]
        assert body["anomalies"] == 0
        await db.billing_clients.insert_one({"id": "grp-gone", "active": True, "payer_mode": "group"})
        await db.dealer_groups.insert_one({"id": "g", "name": "Test group", "dealership_ids": ["DA"]})
        await db.billing_clients.insert_one({"id": "dlr-DA", "active": True, "overrides": {"subscription": 500}})
        await db.billing_clients.insert_one({"id": "grp-g", "active": True, "payer_mode": "dealership",
                                             "overrides": {"subscription": 900}})
        aggregate = await api.get(path, headers=strong())
        assert aggregate.json()["anomalies"] == 2 and aggregate.json()["plans"]["mrr"] == 900
        assert "grp-gone" not in aggregate.text and "dlr-DA" not in aggregate.text
        await db.billing_webhook_deliveries.insert_one({"id": "h", "type": "invoice.created",
                                                        "at": datetime.now(SAST).astimezone(timezone.utc).isoformat()})
        detail = await api.get(path + "?details=true", headers=strong())
        assert detail.json()["hooks"]["created"] == 1
        assert detail.json()["hooks"]["available"] is True
        assert "has_register" not in detail.json()["backlog"]
        people = detail.json()["register"]["people"]
        assert people[0]["name"] == "A Motors" and people[0]["conflicts"] == ["duplicate_payer"]
        assert people[1]["id"] == "grp-gone" and people[1]["conflicts"] == ["missing_group"]
        assert "private-" not in detail.text
        from core import billing_wall_store
        monkeypatch.setattr(billing_wall_store, "CAP", 0)
        limited = await api.get(path, headers=strong())
        assert limited.status_code == 503 and "no-store" in limited.headers["cache-control"]
        assert "Billing wall unavailable (LimitReached)" in caplog.messages

        async def failed_read(*args):
            raise ValueError("private-client-details")

        caplog.clear()
        monkeypatch.setattr(billing_wall_store, "read", failed_read)
        failed = await api.get(path, headers=strong())
        assert failed.status_code == 503 and failed.json() == limited.json()
        warnings = [r for r in caplog.records if r.name == "routes.operations_insights" and r.levelname == "WARNING"]
        assert [r.getMessage() for r in warnings] == ["Billing wall unavailable (ValueError)"]
        assert not warnings[0].exc_info and "private-client-details" not in caplog.text

    with_governance(monkeypatch, scenario)
