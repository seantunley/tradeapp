import unittest

from render import DIRECT, render

ENDPOINT = "sample.proxy.rlwy.net:23456"
OTHERS = "backend dest1\n    server public1 img.autotrader.co.za:443\n"
BASE = ("frontend approved_read_sites\n"
        "    acl site0 req.ssl_sni -i www.autotrader.co.za\n"
        "    tcp-request content reject\n"
        "    use_backend dest0 if site0\n"
        "backend dest0\n" + DIRECT + "\n" + OTHERS)


class TestRoute(unittest.TestCase):
    def test_single_route(self):
        result = render(BASE, ENDPOINT)
        self.assertIn("verify required verifyhost autotrader-relay.tradeapp.invalid", result)
        self.assertIn("crt /run/at/client.pem", result)
        self.assertIn("ca-file /run/at/server.crt", result)
        self.assertIn("retries 0", result)
        self.assertNotIn(DIRECT, result)
        self.assertEqual(result.count(ENDPOINT), 1)
        self.assertTrue(result.endswith(OTHERS))
        self.assertEqual(BASE.partition("backend dest0")[0], result.partition("backend dest0")[0])

    def test_no_config_injection(self):
        for value in ("example.com:443", ENDPOINT + "\n    server x localhost:443",
                      ENDPOINT + " verify none", "x.proxy.rlwy.net:0", "sample.proxy.rlwy.net:65536"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                render(BASE, value)

    def test_fail_closed_on_drift(self):
        for value in (BASE + BASE, render(BASE, ENDPOINT), BASE.replace("site0", "site3"),
                      BASE.replace("reject", "accept"), BASE.replace(DIRECT, DIRECT + "\n" + DIRECT)):
            with self.assertRaises(ValueError):
                render(value, ENDPOINT)


if __name__ == "__main__":
    unittest.main()
