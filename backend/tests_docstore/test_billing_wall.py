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

    def test_duplicate_payers_cannot_inflate_monthly_fees(self):
        client = dict(id="dlr-a", active=True, started=None, stopped=None, fee=1000, synced=["dlr-a"])
        data = dict(clients=[client, dict(client, id="grp-g", mode="dealership")],
                    groups={"grp-g": ["a"]}, plan=0)
        with self.assertRaisesRegex(ValueError, "Ambiguous billing client"):
            summarise(data, date(2026, 12, 14), date(2026, 12, 1), False)

    def test_two_payment_sources_previous_debt_and_group_holds(self):
        base = dict(number="A", id="i", payer="grp-a", due="2026-12-07", issued="2026-12-01",
                    total=11500, net=10000, vat=1500, paid=400, state="open", selected=True,
                    pdf="sealed", mark=None, check_state="done", lines=[])
        client = dict(id="grp-a", active=True, mode="group", started=None, stopped=None, fee=0,
                      pending=False, synced=["grp-a"])
        rows = [base, dict(base, state="paid", id="b", payer="dlr-b", paid=0),
                dict(base, selected=False, id="old", due="2026-09-07", paid=0),
                dict(base, id="c", payer="dlr-c", paid=0)]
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
        self.assertTrue(detail["register"]["invoices"][2]["trigger"])
        self.assertEqual(detail["register"]["invoices"][1]["balance"], 0)
        client.update(mode="dealership", fee=None, synced=[])
        self.assertEqual(summarise(data, *days, False)["plans"]["mrr"], 8000)
        data["history"] = []
        with self.assertRaises(ValueError):
            summarise(data, *days, False)


def test_admin_route_on_real_store(monkeypatch):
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
        await db.billing_invoices.insert_one({"id": "v", "state": "void", "currency": "ZAR", "issuing_date": today})
        await db.billing_payments.insert_one({"invoice_id": "i", "paid_on": today, "amount_cents": 5,
                                              "reference": "private-reference"})
        monkeypatch.setattr(config, "enabled", lambda: True)
        res = await api.get(path, headers=strong())
        assert res.status_code == 200 and "no-store" in res.headers["cache-control"]
        body = res.json()
        assert body["invoices"]["gross"] == 115 and body["pdf"]["blocked"] == 1
        assert body["payments"][today] == 1 and body["daily"][today] == 5
        assert body["mix"][0]["code"] == "trust_report"
        assert "register" not in body and "NOC-1" not in res.text and "A Motors" not in res.text
        assert body["hooks"]["available"] is False
        await db.billing_webhook_deliveries.insert_one({"id": "h", "type": "invoice.created",
                                                        "at": datetime.now(SAST).astimezone(timezone.utc).isoformat()})
        detail = await api.get(path + "?details=true", headers=strong())
        assert detail.json()["hooks"]["created"] == 1
        assert detail.json()["register"]["people"][0]["name"] == "A Motors"
        assert "private-" not in detail.text
        from core import billing_wall_store
        monkeypatch.setattr(billing_wall_store, "CAP", 0)
        limited = await api.get(path, headers=strong())
        assert limited.status_code == 503 and "no-store" in limited.headers["cache-control"]

    with_governance(monkeypatch, scenario)
