"""Synthetic responses only. No marketplace or database access."""
import io
import logging
import unittest
from contextlib import redirect_stderr
from unittest.mock import AsyncMock, patch

import httpx

from services import live_listings_net as net


class MarketDiagnostics(unittest.IsolatedAsyncioTestCase):
    async def test_pause_and_privacy(self):
        for status, reason in [(403, "forbidden"), (429, "rate_limited"), (503, "service_unavailable")]:
            with self.subTest(status=status), patch.object(net, "queued", return_value=False), \
                    patch.object(net, "_blocked_until", {}), self.assertLogs(net._log) as logs:
                response = httpx.Response(status, content=b"secret", headers={
                    "retry-after": "42", "cf-ray": "ab1234567890cdef-CPT", "cf-mitigated": "challenge",
                    "x-request-id": "secret", "set-cookie": "secret",
                }, request=httpx.Request("GET", "https://www.cars.co.za/?q=secret"))
                with self.assertRaises(net.SiteUnavailable):
                    await net._body("carscoza", response)
                self.assertIn("carscoza", net._blocked_until)
                line, = logs.output
                self.assertIn(f"provider=carscoza status={status} reason={reason}", line)
                self.assertIn("signal=cf_challenge", line)
                self.assertIn("pause_seconds=42 cf_ray=ab1234567890cdef-CPT", line)
                self.assertNotIn("secret", line)

    async def test_standalone_worker_and_shared_pause(self):
        output = io.StringIO()
        queue = AsyncMock()
        with patch.object(net, "_log", logging.Logger("test_market")), \
                patch.object(logging.root, "handlers", [logging.NullHandler()]), \
                patch.object(net, "queued", return_value=True), \
                patch("services.market_queue", queue, create=True), redirect_stderr(output):
            for _ in range(2):
                net.enable_worker_diagnostics(logging.Filter())
            with self.assertRaises(net.SiteUnavailable):
                await net._body("autotrader", httpx.Response(403, headers={"cf-ray": "private text"}))
        queue.pause.assert_awaited_once_with("autotrader", 600)
        self.assertEqual(output.getvalue().count("market_http"), 1)
        self.assertIn("pause_seconds=600 cf_ray=-", output.getvalue())
        self.assertNotIn("private", output.getvalue())

    async def test_transport(self):
        def fail(request):
            raise httpx.ReadTimeout("private text")

        async with httpx.AsyncClient(transport=httpx.MockTransport(fail)) as client:
            with patch.object(net, "client", return_value=client), patch.object(net, "queued", return_value=False), \
                    patch.object(net, "_blocked_until", {}), patch.object(net, "_global", net.deque()), \
                    self.assertLogs(net._log) as logs, self.assertRaises(httpx.ReadTimeout):
                await net.fetch("autotrader", "GET", "https://www.autotrader.co.za/")
        self.assertIn("market_transport provider=autotrader error=ReadTimeout", logs.output[0])
        self.assertNotIn("private", logs.output[0])

    async def test_other_status_and_success(self):
        with patch.object(net, "_blocked_until", {}), self.assertLogs(net._log) as logs:
            self.assertEqual(await net._body("carscoza", httpx.Response(200, content=b"ok")), b"ok")
            with self.assertRaises(net.SiteUnavailable):
                await net._body("carscoza", httpx.Response(502))
            self.assertFalse(net._blocked_until)
        self.assertEqual(len(logs.output), 1)
        self.assertIn("status=502 reason=http_error", logs.output[0])
