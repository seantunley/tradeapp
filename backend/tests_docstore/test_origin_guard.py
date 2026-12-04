"""Database-free tests: python -m unittest discover -s tests_docstore -p test_origin_guard.py."""
import asyncio
import os
import unittest
from unittest.mock import patch

from core.origin_guard import HEADER, OriginGuardMiddleware, OriginGuardSettings


SECRET = b"unit-test-only-" + b"x" * 50


class OriginGuardTests(unittest.TestCase):
    def run_request(self, *, mode="enforce", path="/api/auth/login", method="POST",
                    headers=(), kind="http", downstream_status=200):
        sent, seen, reads = [], [], []

        async def receive():
            reads.append(True)
            return {"type": "http.request", "body": b"upload", "more_body": False}

        async def send(message):
            sent.append(message)

        async def app(scope, receive, send):
            seen.append(scope)
            if scope["type"] == "http":
                message = await receive()
                await send({"type": "http.response.start", "status": downstream_status,
                            "headers": []})
                await send({"type": "http.response.body", "body": message["body"]})

        middleware = OriginGuardMiddleware(app, OriginGuardSettings(mode, SECRET))
        scope = {"type": kind, "path": path, "method": method, "headers": list(headers)}
        asyncio.run(middleware(scope, receive, send))
        return sent, seen, reads

    def test_default_off_and_secret_is_not_a_switch(self):
        for env in ({}, {"TRADEAPP_ORIGIN_SECRET": SECRET.decode()}):
            with patch.dict(os.environ, env, clear=True):
                self.assertEqual(OriginGuardSettings.from_env().mode, "off")
        sent, seen, _ = self.run_request(mode="off")
        self.assertEqual(sent[0]["status"], 200)
        self.assertEqual(len(seen), 1)

    def test_invalid_configuration_fails_without_revealing_value(self):
        for value in ("", "short", "x" * 513, "x" * 32 + " ", "x" * 32 + "\n", "é" * 64):
            with self.subTest(length=len(value)), patch.dict(os.environ, {
                "TRADEAPP_ORIGIN_MODE": "enforce", "TRADEAPP_ORIGIN_SECRET": value,
            }, clear=True):
                with self.assertRaises(RuntimeError) as exc:
                    OriginGuardSettings.from_env()
                if value:
                    self.assertNotIn(value, str(exc.exception))
        for mode in ("", "true", "observe", "enfroce"):
            with patch.dict(os.environ, {"TRADEAPP_ORIGIN_MODE": mode}, clear=True):
                with self.assertRaises(RuntimeError):
                    OriginGuardSettings.from_env()

    def test_valid_config_and_repr_does_not_show_secret(self):
        with patch.dict(os.environ, {"TRADEAPP_ORIGIN_MODE": "enforce",
                                    "TRADEAPP_ORIGIN_SECRET": SECRET.decode()}, clear=True):
            settings = OriginGuardSettings.from_env()
        self.assertEqual(settings.secret, SECRET)
        self.assertNotIn(SECRET.decode(), repr(settings))

    def test_rejects_missing_wrong_duplicate_and_combined_headers_before_read(self):
        for headers in ((), ((HEADER, b"wrong"),), ((HEADER, SECRET), (HEADER, SECRET)),
                        ((HEADER, SECRET + b", " + SECRET),)):
            with self.subTest(headers_count=len(headers)):
                sent, seen, reads = self.run_request(headers=headers)
                self.assertEqual(sent[0]["status"], 403)
                self.assertIn((b"cache-control", b"no-store"), sent[0]["headers"])
                self.assertEqual(seen, [])
                self.assertEqual(reads, [])
                self.assertNotIn(SECRET, sent[1]["body"])

    def test_valid_header_preserves_body_and_auth_but_removes_origin_secret(self):
        sent, seen, reads = self.run_request(headers=(
            (HEADER.upper(), SECRET), (b"authorization", b"Bearer user-token"),
        ))
        self.assertEqual(sent[0]["status"], 200)
        self.assertEqual(sent[1]["body"], b"upload")
        self.assertEqual(len(reads), 1)
        self.assertEqual(seen[0]["headers"], [(b"authorization", b"Bearer user-token")])

    def test_secret_removed_even_when_off(self):
        _, seen, _ = self.run_request(mode="off", headers=((HEADER, SECRET),))
        self.assertEqual(seen[0]["headers"], [])

    def test_origin_secret_does_not_bypass_application_auth(self):
        sent, _, _ = self.run_request(headers=((HEADER, SECRET),), downstream_status=401)
        self.assertEqual(sent[0]["status"], 401)

    def test_only_exact_read_only_health_paths_exempt(self):
        for path in ("/api/operations/live", "/api/operations/ready"):
            for method in ("GET", "HEAD"):
                self.assertEqual(self.run_request(path=path, method=method)[0][0]["status"], 200)
            for method in ("POST", "OPTIONS", "PUT", "DELETE"):
                self.assertEqual(self.run_request(path=path, method=method)[0][0]["status"], 403)
            for other in (path + "/", path + "/anything", path + "/../snapshot"):
                self.assertEqual(self.run_request(path=other, method="GET")[0][0]["status"], 403)

    def test_docs_callbacks_non_api_and_preflight_are_not_bypasses(self):
        for path in ("/", "/docs", "/api/docs", "/api/openapi.json", "/api/operations/status",
                     "/api/kredo/cartrust/callback", "/api", "/static/file"):
            for method in ("GET", "POST", "OPTIONS"):
                self.assertEqual(self.run_request(path=path, method=method)[0][0]["status"], 403)

    def test_spoofed_proxy_origin_and_query_cannot_authorize(self):
        sent, _, _ = self.run_request(path="/api/auth/login?x-tradeapp-origin-secret=" + SECRET.decode(),
                                     headers=((b"origin", b"https://test.workers.dev"),
                                              (b"cf-connecting-ip", b"1.1.1.1"),
                                              (b"x-forwarded-for", b"1.1.1.1")))
        self.assertEqual(sent[0]["status"], 403)

    def test_websocket_requires_secret_and_lifespan_passes_through(self):
        sent, seen, _ = self.run_request(kind="websocket", path="/api/operations/live", method="GET")
        self.assertEqual(sent, [{"type": "websocket.close", "code": 1008}])
        self.assertEqual(seen, [])
        _, seen, _ = self.run_request(kind="websocket", headers=((HEADER, SECRET),))
        self.assertEqual(seen[0]["headers"], [])
        _, seen, _ = self.run_request(kind="lifespan")
        self.assertEqual(seen[0]["type"], "lifespan")


if __name__ == "__main__":
    unittest.main()
