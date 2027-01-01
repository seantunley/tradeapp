"""Exercise both rotation boundaries with ephemeral identities and the real openssl binary."""
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import observe


class RelayHealth(unittest.TestCase):
    def test_read_only_bind(self):
        run = observe.run
        with tempfile.TemporaryDirectory() as tmp:
            for role, days in (("client", "7"), ("server", "90")):
                subprocess.run(["sh", Path(__file__).parent / "autotrader/identity.sh", role,
                                Path(tmp) / role, days], check=True, capture_output=True)
            for role, filename in (("client", "client.pem"), ("server", "server.crt")):
                (Path(tmp) / role / filename).rename(Path(tmp) / filename)
            with patch.object(observe, "run", side_effect=lambda *cmd:
                              f"link:false:{tmp}" if cmd[0] == "docker" else run(*cmd)):
                self.assertEqual(observe.relay_health(), {"relay_client": False, "relay_server": True})
                (Path(tmp) / "server.crt").unlink()
                self.assertFalse(observe.relay_health()["relay_server"])

    def test_direct_or_unknown(self):
        with patch.object(observe, "run", return_value="link"):
            self.assertEqual(observe.relay_health(), {})
        for result in (None, "link:true:/bad", "link:false:relative"):
            with patch.object(observe, "run", return_value=result):
                self.assertEqual(observe.relay_health(), {"relay_client": False, "relay_server": False})
