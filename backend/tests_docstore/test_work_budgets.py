"""#361. The minute counter is deterministic and requires no database."""
import json
import unittest
from unittest.mock import patch

from core import read_budget


def policy(**limits):
    return json.dumps({k: limits.get(k, [20, 40]) for k in read_budget.WORK})


def user(name, office="office"):
    return {"id": name, "role": "dealer", "dealership_id": office}


class WorkBudgets(unittest.TestCase):
    def test_expensive_routes_and_polls(self):
        for kind, method, paths in [
            ("pdf", "GET", ["/submissions/x/valuation.pdf", "/kredo/cartrust/pdf/x", "/vin-reports/x/pdf"]),
            ("export", "GET", ["/stock/export.csv", "/admin/audit/export.csv"]),
            ("ocr", "POST", ["/vehicles/license-disk/decode"]),
            ("lookup", "POST", ["/kredo/value", "/kredo/tu-values", "/kredo/vin-history", "/kredo/cartrust/order",
                                "/vin-reports/order", "/submissions/x/market-values/refresh", "/submissions/x/reports",
                                "/submissions/x/market-analysis", "/submissions/x/ad-blurb"]),
            (None, "GET", ["/vin-reports/mine", "/kredo/cartrust/status/x", "/submissions/x/market-values"]),
        ]:
            for path in paths:
                self.assertEqual(read_budget.work_kind(method, "/api" + path), kind, path)

    def test_account_and_dealership_quota_are_charged_together_before_work(self):
        budgets = read_budget.RequestBudgets("enforce", policy(lookup=[1, 2]))
        def lookup(who, now=12.1):
            return budgets.charge(who, "POST", "/api/kredo/value", now)
        self.assertEqual(lookup(user("alice")), 0)
        self.assertEqual(lookup(user("alice", "other")), 48)  # changing office does not reset a person's cap
        self.assertEqual(lookup(user("bob")), 0)  # Alice's rejection did not consume Bob's place
        self.assertEqual(lookup(user("casey")), 48)
        self.assertEqual(lookup(user("casey", "other")), 0)  # shared refusal did not debit Casey
        self.assertEqual(budgets.charge(user("alice"), "GET", "/api/stock", 13), 0)
        self.assertEqual(lookup(user("alice"), now=60), 0)
        self.assertEqual(budgets.summary()["over_limit"], 2)
        self.assertNotIn("alice", json.dumps(budgets.summary()))
        self.assertNotIn("office", json.dumps(budgets.summary()))

    def test_observe_by_default_and_enforce_only_a_complete_policy(self):
        for bad in ("", "{}", "null", "broken", policy(pdf=[True, 7]), policy(lookup=[4, 3]), policy(ocr=[0, 0])):
            with self.assertRaises(RuntimeError):
                read_budget.RequestBudgets("enforce", bad)
        meter = read_budget.RequestBudgets("observe", policy(all=[1, 2]))
        for _ in range(4):
            self.assertEqual(meter.charge(user("account"), "GET", "/api/stock", 7), 0)
        self.assertEqual(meter.summary()["peaks"]["all"], [4, 4])
        self.assertEqual(meter.summary()["over_limit"], 3)
        unconfigured = read_budget.RequestBudgets("observe", "")
        self.assertEqual(unconfigured.charge({"id": "admin", "role": "admin"}, "GET", "/api/admin/audit/export.csv", 7), 0)
        self.assertEqual(unconfigured.counts, {})
        self.assertEqual(unconfigured.charge(user("account"), "GET", "/api/stock", 7), 0)
        self.assertIsNone(unconfigured.summary()["limits"])
        disabled = read_budget.RequestBudgets("off", "")
        self.assertEqual(disabled.charge(user("account"), "GET", "/api/stock", 7), 0)
        self.assertEqual(disabled.counts, {})

    def test_capacity_never_evicts_an_active_limit(self):
        with patch.object(read_budget, "MAX_KEYS", 2):
            budgets = read_budget.RequestBudgets("enforce", policy(all=[1, 4]))
            self.assertEqual(budgets.charge(user("first"), "GET", "/api/stock", 58), 0)
            self.assertEqual(budgets.charge(user("new"), "GET", "/api/stock", 58), 2)
            self.assertEqual(budgets.charge(user("first"), "GET", "/api/stock", 58), 2)
            self.assertEqual(budgets.summary()["capacity_exceeded"], 1)
            self.assertEqual(budgets.charge(user("new"), "GET", "/api/stock", 60), 0)
