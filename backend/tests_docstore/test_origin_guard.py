"""Database-free tests: python -m unittest discover -s tests_docstore -p test_origin_guard.py."""
import asyncio
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from core import origin_guard
from core.origin_guard import (HEADER, CLIENT_IP_HEADER, CLIENT_IP_SCOPE_KEY,
                               OriginGuardMiddleware, OriginGuardSettings)


SECRET = b"unit-test-only-" + b"x" * 50
RECOVERY_SECRET = b"unit-test-recovery-" + b"y" * 50


class OriginGuardTests(unittest.TestCase):
    def setUp(self):
        for target, values in ((origin_guard.REFUSED,
                               {"count": 0, "first": 0.0, "last": 0.0, "warned": 0.0, "reason": "",
                                "unauthenticated": 0, "unauthenticated_monotonic": 0.0}),
                              (origin_guard.VERIFIED,
                               {"accepted": 0, "refused": 0, "state": "unseen", "updated": 0.0,
                                "updated_monotonic": 0.0, "reason": ""})):
            patcher = patch.dict(target, values, clear=True)
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_request(self, *, mode="enforce", path="/api/auth/login", method="POST",
                    headers=(), kind="http", downstream_status=200, secret=SECRET, recovery_secret=b""):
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

        middleware = OriginGuardMiddleware(app, OriginGuardSettings(mode, secret, recovery_secret))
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

    def test_recovery_settings_on_hosted_development(self):
        env = {
            **({"SystemRoot": os.environ["SystemRoot"]} if "SystemRoot" in os.environ else {}),
            "APP_ENV": "production",
            "DATABASE_URL": "postgresql://unit@localhost/unit?sslmode=verify-full",
            "DB_NAME": "unit",
            "JWT_SECRET": "unit-" + "0123456789abcdef" * 3,
            "ADMIN_PASSWORD": "unit-admin-password",
            "CORS_ALLOWED_ORIGINS": "https://web.invalid",
            "WEBAUTHN_RP_ID": "web.invalid",
            "WEBAUTHN_ORIGINS": "https://web.invalid",
            "MFA_ENCRYPTION_KEY": "unit-config-only",
            "FIELD_ENCRYPTION_KEY": "unit-config-only",
            "TRADEAPP_ORIGIN_MODE": "enforce",
            "TRADEAPP_ORIGIN_SECRET": SECRET.decode(),
            "TRADEAPP_RECOVERY_ORIGIN_SECRET": RECOVERY_SECRET.decode(),
        }
        command = (
            "from unittest.mock import patch\n"
            "with patch('dotenv.load_dotenv'):\n"
            "    from core.config import IS_PRODUCTION\n"
            "    from core.origin_guard import OriginGuardSettings\n"
            "    import os\n"
            "    settings = OriginGuardSettings.from_env()\n"
            "    assert IS_PRODUCTION and settings.mode == 'enforce'\n"
            "    secret = os.environ['TRADEAPP_RECOVERY_ORIGIN_SECRET']\n"
            "    assert settings.recovery_secret == secret.encode() and secret not in repr(settings)\n"
        )

        for overrides, error in (
            ({"APP_STAGE": "development"}, None),
            ({}, "restricted to the development API"),
            ({"APP_STAGE": ""}, "restricted to the development API"),
            ({"APP_STAGE": "production"}, "restricted to the development API"),
            ({"APP_STAGE": "staging"}, "APP_STAGE must be one of"),
            ({"APP_STAGE": "development", "TRADEAPP_ORIGIN_MODE": "off"}, "separate strong recovery origin credential"),
            ({"APP_STAGE": "development", "TRADEAPP_RECOVERY_ORIGIN_SECRET": SECRET.decode()},
             "separate strong recovery origin credential"),
        ):
            with self.subTest(stage=overrides.get("APP_STAGE"), expected_error=error):
                result = subprocess.run(
                    [sys.executable, "-c", command], cwd=Path(__file__).resolve().parents[1],
                    env={**env, **overrides}, capture_output=True, text=True, timeout=10,
                )
                if error is None:
                    self.assertEqual(result.returncode, 0, result.stderr)
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(error, result.stderr)

    def test_recovery_credential_requires_a_single_header_and_is_not_forwarded(self):
        for key in (SECRET, RECOVERY_SECRET):
            sent, seen, _ = self.run_request(recovery_secret=RECOVERY_SECRET,
                                             headers=((HEADER, key), (CLIENT_IP_HEADER, b"8.8.8.8")))
            self.assertEqual(sent[0]["status"], 200)
            self.assertEqual(seen[0]["headers"], [])
        for recovery, headers in ((b"", ((HEADER, RECOVERY_SECRET),)),
                                  (RECOVERY_SECRET, ((HEADER, SECRET), (HEADER, RECOVERY_SECRET)))):
            sent, _, reads = self.run_request(recovery_secret=recovery, headers=headers)
            self.assertEqual(sent[0]["status"], 403)
            self.assertEqual(reads, [])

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

    def test_authenticated_visitor_ips_remain_distinct_in_both_modes(self):
        for mode in ("off", "enforce"):
            for literal in (b"203.0.113.10", b"203.0.113.11", b"2001:db8::1"):
                _, seen, _ = self.run_request(mode=mode, headers=(
                    (HEADER, SECRET), (CLIENT_IP_HEADER, literal),
                    (b"x-forwarded-for", b"198.51.100.1")))
                self.assertEqual(seen[0][CLIENT_IP_SCOPE_KEY], literal.decode())
                self.assertEqual(seen[0]["headers"], [(b"x-forwarded-for", b"198.51.100.1")])

    def test_unauthenticated_forwarded_ip_never_trusted_even_when_off(self):
        for credential in (b"", b"wrong"):
            _, seen, _ = self.run_request(mode="off", headers=(
                (HEADER, credential), (CLIENT_IP_HEADER, b"203.0.113.10"),
                (b"cf-connecting-ip", b"203.0.113.20")))
            self.assertNotIn(CLIENT_IP_SCOPE_KEY, seen[0])
            self.assertNotIn(CLIENT_IP_HEADER, dict(seen[0]["headers"]))

    def test_unconfigured_or_weak_matching_secret_cannot_authenticate_ip(self):
        for secret in (b"", b"short", b"x" * 32 + b" "):
            _, seen, _ = self.run_request(mode="off", secret=secret, headers=(
                (HEADER, secret), (CLIENT_IP_HEADER, b"203.0.113.10")))
            self.assertNotIn(CLIENT_IP_SCOPE_KEY, seen[0])

    def test_invalid_or_duplicate_client_ips_fall_back_without_header_leak(self):
        for values in ((b"not-an-ip",), (b"203.0.113.1, 203.0.113.2",),
                       (b"203.0.113.1", b"203.0.113.2"), (b"fe80::1%eth0",),
                       (b"\xff",), (b" 203.0.113.1",), (b"x" * 500,)):
            _, seen, _ = self.run_request(headers=((HEADER, SECRET),) + tuple(
                (CLIENT_IP_HEADER, v) for v in values))
            self.assertNotIn(CLIENT_IP_SCOPE_KEY, seen[0])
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

    def test_refused_visitor_ips_are_counted_and_warned_at_most_once_a_minute(self):
        """#259 review: a visitor IP without a valid secret (a mismatch) must not be silent."""
        with patch.dict(origin_guard.REFUSED, {"count": 0, "first": 0.0, "last": 0.0, "warned": 0.0, "reason": ""}):
            with self.assertLogs("core.origin_guard", "WARNING") as logs:
                for _ in range(3):
                    _, seen, _ = self.run_request(mode="off", headers=((HEADER, b"stale-secret"), (CLIENT_IP_HEADER, b"203.0.113.10")))
                    self.assertNotIn(CLIENT_IP_SCOPE_KEY, seen[0])
            self.assertEqual(len(logs.output), 1)  # warned once, counted every time
            self.assertEqual(origin_guard.refused_client_ips()["count"], 3)
            self.assertEqual(origin_guard.refused_client_ips()["reason"], "no valid origin secret")
            self.run_request(mode="off", headers=((HEADER, SECRET),))  # no visitor IP header: nothing to count
            self.assertEqual(origin_guard.refused_client_ips()["count"], 3)

    def test_mapped_ipv6_is_its_ipv4_and_non_public_addresses_are_refused(self):
        _, seen, _ = self.run_request(headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"::ffff:203.0.113.10")))
        self.assertEqual(seen[0][CLIENT_IP_SCOPE_KEY], "203.0.113.10")
        with patch.dict(origin_guard.REFUSED, {"count": 0, "first": 0.0, "last": 0.0, "warned": 0.0, "reason": ""}):
            for addr in (b"10.0.0.5", b"127.0.0.1", b"192.168.1.2", b"100.64.1.1", b"169.254.0.1", b"fe80::1",
                         b"fd00::1", b"::1", b"::ffff:10.0.0.5"):
                with self.assertLogs("core.origin_guard", "WARNING"):
                    origin_guard.REFUSED["warned"] = 0.0
                    _, seen, _ = self.run_request(headers=((HEADER, SECRET), (CLIENT_IP_HEADER, addr)))
                self.assertNotIn(CLIENT_IP_SCOPE_KEY, seen[0], addr)
            self.assertEqual(origin_guard.refused_client_ips()["reason"], "not a public address")

    def test_the_origin_gate_stays_the_outermost_middleware(self):
        """It must wrap governance (audit ctx, threat scoring, request_ip), or they would never see the visitor IP:
        Starlette runs the middleware added last first."""
        with open(os.path.join(os.path.dirname(__file__), "..", "server.py"), encoding="utf-8") as source_file:
            source = source_file.read()
        last = source.rsplit("app.add_middleware(", 1)[1]
        self.assertTrue(last.startswith("OriginGuardMiddleware"), last[:80])

    def test_no_authenticated_samples_are_not_reported_as_healthy(self):
        self.assertEqual(origin_guard.visitor_ip_health()["status"], "not_measured")
        self.run_request(mode="off", headers=((CLIENT_IP_HEADER, b"1.1.1.1"),))
        health = origin_guard.visitor_ip_health()
        self.assertEqual(health["status"], "warn")  # claims without a secret and none with one: a mismatch looks so
        self.assertEqual(health["counts"]["unauthenticated_refusals"], 1)
        self.assertIn("may not match", health["detail"])

    def test_spoofed_direct_requests_do_not_poison_verified_worker_health(self):
        for mode in ("off", "enforce"):
            with self.subTest(mode=mode):
                self.run_request(mode=mode, headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"8.8.8.8")))
                self.assertEqual(origin_guard.visitor_ip_health()["status"], "ok")
                self.run_request(mode=mode, headers=((CLIENT_IP_HEADER, b"1.1.1.1"),))
                health = origin_guard.visitor_ip_health()
                self.assertEqual(health["status"], "ok")
                self.assertEqual(health["counts"]["authenticated_refusals"], 0)
                self.assertNotIn("share the Worker's address", health["detail"])

    def test_authenticated_failure_recovers_without_erasing_history(self):
        self.run_request(headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"10.0.0.5")))
        health = origin_guard.visitor_ip_health()
        self.assertEqual(health["status"], "fail")
        self.assertEqual(health["counts"]["authenticated_refusals"], 1)
        self.run_request(headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"8.8.4.4")))
        health = origin_guard.visitor_ip_health()
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["counts"]["authenticated_refusals"], 1)
        self.assertEqual(health["counts"]["accepted"], 1)
        # It must fail again if new authenticated metadata is bad.
        self.run_request(headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"bad")))
        self.assertEqual(origin_guard.visitor_ip_health()["status"], "fail")

    def test_health_expires_without_authenticated_traffic(self):
        for start, literal, expected in ((100, b"8.8.8.8", "ok"), (1000, b"10.0.0.5", "fail")):
            with patch.object(origin_guard.time, "monotonic", return_value=start):
                self.run_request(headers=((HEADER, SECRET), (CLIENT_IP_HEADER, literal)))
                self.assertEqual(origin_guard.visitor_ip_health()["status"], expected)
            with patch.object(origin_guard.time, "monotonic", return_value=start + 301):
                self.assertEqual(origin_guard.visitor_ip_health()["status"], "not_measured")  # idle: no samples, no claims
                self.run_request(mode="off", headers=((CLIENT_IP_HEADER, b"1.1.1.1"),))
                self.assertEqual(origin_guard.visitor_ip_health()["status"], "warn")  # only untrusted claims lately

    def test_warning_does_not_attribute_unauthenticated_traffic_to_worker(self):
        with self.assertLogs("core.origin_guard", "WARNING") as logs:
            self.run_request(mode="off", headers=((HEADER, b"wrong-secret"),
                                                  (CLIENT_IP_HEADER, b"1.1.1.1")))
        message = " ".join(logs.output)
        self.assertIn("source unknown", message)
        self.assertNotIn("wrong-secret", message)
        self.assertNotIn("1.1.1.1", message)
        self.assertNotIn("from the Worker refused", message)

    def test_a_worker_secret_mismatch_warns_until_trusted_traffic_returns(self):
        """#259 re-review: the Worker sending visitor IPs with a stale secret must not look neutral."""
        with patch.object(origin_guard.time, "monotonic", return_value=1000):
            self.run_request(mode="off", headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"8.8.8.8")))
            self.assertEqual(origin_guard.visitor_ip_health()["status"], "ok")
        with patch.object(origin_guard.time, "monotonic", return_value=1400):  # trusted sample now stale
            for _ in range(3):  # the Worker's secret was rotated on one side only
                self.run_request(mode="off", headers=((HEADER, b"stale-" + b"s" * 40), (CLIENT_IP_HEADER, b"8.8.8.8")))
            health = origin_guard.visitor_ip_health()
            self.assertEqual(health["status"], "warn")
            self.assertEqual(health["counts"]["unauthenticated_refusals"], 3)
            self.run_request(mode="off", headers=((HEADER, SECRET), (CLIENT_IP_HEADER, b"8.8.4.4")))  # fixed
            self.assertEqual(origin_guard.visitor_ip_health()["status"], "ok")  # trusted traffic wins over claims
        with patch.object(origin_guard.time, "monotonic", return_value=2000):  # quiet: nothing in the window
            self.assertEqual(origin_guard.visitor_ip_health()["status"], "not_measured")

    def test_one_strong_secret_rule(self):
        self.assertTrue(origin_guard.strong_secret(SECRET))
        for weak in (b"", b"short", b"x" * 31, b"x" * 32 + b" ", b"x" * 513, "é".encode() * 20):
            self.assertFalse(origin_guard.strong_secret(weak), weak[:10])
        with patch.dict(os.environ, {"TRADEAPP_ORIGIN_MODE": "enforce", "TRADEAPP_ORIGIN_SECRET": "x" * 31}):
            with self.assertRaises(RuntimeError):
                OriginGuardSettings.from_env()


if __name__ == "__main__":
    unittest.main()
