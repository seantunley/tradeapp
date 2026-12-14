"""The business database meter never needs a database, a request or a driver record."""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

from core import ops_telemetry as telemetry


class DatabaseTimings(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.meter = telemetry.DatabaseMeter()

    async def test_exact_counts_fixed_labels_window_and_recent_events(self):
        token = telemetry.db_workload.set("private job name")
        try:
            for minute in range(100, 150):
                for _ in range(10):
                    self.meter.add("query", "ok", 20, 0, minute * 60)
                self.meter.add("acquire", "timeout", 10000, 0, minute * 60)
                self.meter.add("connect", "ok", 400, 0, minute * 60)
            self.meter.add("private query", "ok", 20, 0, 149 * 60)
        finally:
            telemetry.db_workload.reset(token)
        report = self.meter.summary(now=149 * 60)
        self.assertEqual(len(self.meter.minutes), 15)
        self.assertNotIn("private", json.dumps(report))
        self.assertEqual(report["dropped_since_start"], 1)
        rows = {r["call"]: r for r in report["rows"]}
        self.assertEqual(rows["query"]["attempts"], 150)
        self.assertAlmostEqual(rows["query"]["p95_ms"], 20, delta=0.5)
        self.assertEqual(rows["acquire"]["timeouts"], 15)
        self.assertEqual(rows["acquire"]["total_ms"], 150000)
        self.assertEqual(len(report["recent_connections"]), 16)
        self.assertEqual(len(report["recent_acquire_failures"]), 16)
        self.assertEqual(self.meter.summary(now=165 * 60)["rows"], [])

    async def test_concurrent_workloads_errors_and_cancellation(self):
        async def observe(label, outcome):
            token = telemetry.db_workload.set(label)
            try:
                async def pending():
                    await asyncio.sleep(0)
                    if outcome:
                        raise outcome
                    return ["private row"]
                return await self.meter.wait("acquire" if outcome else "lookback", pending())
            finally:
                telemetry.db_workload.reset(token)

        error = OSError("private connection text")
        results = await asyncio.gather(observe("api", error), observe("operations", TimeoutError()),
                                       observe("readiness", asyncio.CancelledError()),
                                       observe("audit_seal", None), return_exceptions=True)
        self.assertIs(results[0], error)
        self.assertIsInstance(results[1], TimeoutError)
        self.assertIsInstance(results[2], asyncio.CancelledError)
        self.assertEqual(results[3], ["private row"])
        report = self.meter.summary()
        self.assertNotIn("private", json.dumps(report))
        rows = {r["workload"]: r for r in report["rows"]}
        self.assertEqual(rows["api"]["errors"], 1)
        self.assertEqual(rows["operations"]["timeouts"], 1)
        self.assertEqual(rows["readiness"]["cancelled"], 1)
        self.assertEqual(rows["audit_seal"]["returned_rows"], 1)
        self.assertEqual(len(report["recent_acquire_failures"]), 3)

    async def test_recording_failure_never_changes_result_or_resource_cleanup(self):
        pool = AsyncMock()
        conn = object()
        pool.acquire.return_value = conn
        with patch.object(telemetry, "database", self.meter), patch.object(self.meter, "add", side_effect=RuntimeError):
            with self.assertRaisesRegex(ValueError, "inside probe"):
                async with telemetry.probe_connection(pool, timeout=1) as acquired:
                    self.assertIs(acquired, conn)
                    raise ValueError("inside probe")
            pool.acquire.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                async with telemetry.probe_connection(pool, timeout=1):
                    self.fail("failed acquisition yielded a connection")
        pool.release.assert_awaited_once_with(conn)
        self.assertEqual(self.meter.dropped, 2)
