import unittest

from market_apify import render

SOURCE = ("frontend approved_read_sites\n"
          "    acl site7 req.ssl_sni -i dev.tradeapp.co.za\n"
          "    tcp-request content reject\n"
          "    use_backend dest7 if site7\n"
          "backend dest0\n    server at_relay example.invalid:443 ssl verify required\n"
          "backend dest7\n    server public7 dev.tradeapp.co.za:443\n")


class MarketLink(unittest.TestCase):
    def test_only_the_api(self):
        result = render(SOURCE)
        self.assertEqual(result.count("api.apify.com"), 2)
        self.assertIn("server fixed_api api.apify.com:443 resolvers docker", result)
        self.assertLess(result.index("acl apify_api"), result.index("content reject"))
        self.assertIn("backend dest0\n" + SOURCE.split("backend dest0\n")[1], result)
        self.assertIn("use_backend market_api if apify_api", result)
        self.assertNotIn("default_backend", result)

    def test_refuse_drift_or_repeat(self):
        for bad in (render(SOURCE), SOURCE.replace("reject", "accept"), SOURCE.replace("dest7", "other"),
                    SOURCE.replace("approved_read_sites", "unrelated")):
            with self.assertRaises(ValueError):
                render(bad)
