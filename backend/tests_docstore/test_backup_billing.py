"""Offsite evidence is engine-specific and cannot be supplied by a volume snapshot."""
import asyncio
import json
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from core import backup_billing as billing, backup_monitor as monitor

NOW = 1800000000
POINT = str(NOW-180) + "-" + "a"*32


def record(target, **change):
    stats = {"tables": 5, "rows": 11} if target == "billing" else {"loaded": 0, "expired": 2}
    return {"version": 1, "stage": "verified", "status": "passed", "target": target,
            "point": POINT, "copied": NOW-170, "at": NOW-1, **stats, **change}


class BillingReceipts(TestCase):
    def read(self, target, document):
        with patch.object(billing.recovery_status, "read", return_value=(json.dumps(document), None)) as get:
            result = billing.receipt(target, NOW)
            get.assert_called_once_with("state/" + target + "-offsite.json", 2048)
            return result

    def test_engine_and_clock_binding(self):
        bad = [record("billing", at=NOW+70), record("billing", copied=NOW-200), record("billing", rows=True),
               record("billing", stage="restore"), record("billing", point="bad"), record("redis")]
        for doc in bad:
            with self.assertRaises(ValueError):
                self.read("billing", doc)
        with self.assertRaises(ValueError):
            self.read("redis", record("redis", expired=-1))

    def test_capture_failure_and_restore_failure(self):
        missing = {"version": 1, "stage": "inventory", "status": "failed", "target": "billing", "at": NOW}
        data, events = self.read("billing", missing)
        self.assertNotIn("latest", data)
        self.assertEqual(events[0]["result"], "failed")
        data, events = self.read("redis", record("redis", status="failed", stage="restore"))
        self.assertEqual([e["result"] for e in events], ["captured", "failed"])
        self.assertNotIn("restored", data)
        values = {"redis": {"at": NOW, "code": "ok", "data": data}}
        self.assertEqual(monitor.issues(values, NOW)["redis"]["severity"], "critical")
        self.assertTrue(any(s["id"] == "backup_redis" and s["status"] == "failed"
                            for s in monitor.signals(values, NOW)))

    def test_reread_does_not_refresh_the_archive_or_repeat_events(self):
        doc = record("billing", extra="discard")
        data, events = self.read("billing", doc)
        self.assertEqual(events, self.read("billing", doc)[1])
        self.assertNotIn("extra", data)
        later = NOW + 31*3600
        self.assertIn("overdue", monitor.issues({"billing": {"at": later, "code": "ok", "data": data}},
                                                later)["billing"]["problem"])

    def test_engine_unavailable_is_neither_a_restore_failure_nor_a_recovery(self):
        for key in ("billing", "redis"):
            doc = record(key, stage="prepare", status="unavailable")
            data, events = self.read(key, doc)
            self.assertEqual([e["result"] for e in events], ["captured", "unavailable"])
            self.assertEqual(data["latest"], doc["copied"])
            self.assertNotIn("restored", data)
            values = {key: {"at": NOW, "code": "ok", "data": data}}
            issue = monitor.issues(values, NOW)[key]
            self.assertEqual(issue["severity"], "warning")
            self.assertIn("registry", issue["action"])
            self.assertFalse(any(s["id"] == "backup_"+key for s in monitor.signals(values, NOW)))
            later = NOW + 31*3600
            values[key]["at"] = later
            self.assertEqual(monitor.issues(values, later)[key]["severity"], "critical")
            self.assertIn("overdue", monitor.issues(values, later)[key]["problem"])
            for status in ("failed", "passed"):
                with self.assertRaises(ValueError):
                    self.read(key, {**doc, "status": status})
            with self.assertRaises(ValueError):
                self.read(key, {**doc, "stage": "restore"})

    def test_native_inventory_is_supplementary(self):
        for response in (AsyncMock(return_value=({"count": 0, "schedules": 0}, [])),
                         AsyncMock(side_effect=TimeoutError())):
            with patch.object(billing, "enabled", return_value=True), \
                    patch.object(billing.recovery_status, "read", return_value=(json.dumps(record("redis")), None)), \
                    patch.object(monitor.providers, "railway", response):
                data, events = asyncio.run(monitor.capture("redis", NOW, {}))
            self.assertEqual(data.get("native_count", 0), 0)
            self.assertEqual(data["loaded"], 0)
            self.assertNotIn("redis", monitor.issues({"redis": {"code": "ok", "at": NOW, "data": data}}, NOW))
            self.assertEqual(events[1]["result"], "passed")
