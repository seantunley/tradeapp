"""Execute the workflow probe with local HTTP fixtures. Never contact GitHub or the site."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import textwrap
import unittest


@unittest.skipUnless(os.name == "posix" and shutil.which("bash") and shutil.which("jq"), "Linux workflow runner")
class UptimeTest(unittest.TestCase):
    def probe(self, header, origin="https://dev.tradeapp.co.za", config=True):
        workflow = Path(__file__).resolve().parents[2] / ".github/workflows/uptime.yml"
        step = workflow.read_text().split("id: probe", 1)[1].split("run: |", 1)[1].split("\n      - name:", 1)[0]
        stubs = r"""
sleep() { :; }
curl() {
  local headers body
  while [ "$#" -gt 1 ]; do
    case "$1" in
      -D) headers=$2; shift ;;
      -o) body=$2; shift ;;
    esac
    shift
  done
  printf '%s\n' "$1" >> calls
  printf 'HTTP/2 200\r\n%s\r\n\r\n' "$HEADER" > "$headers"
  printf '%s' "$CONFIG" > "$body"
  printf '200'
}
"""
        with tempfile.TemporaryDirectory() as tmp:
            env = dict(PATH=os.environ["PATH"], API_URL=origin, WEB_URL=origin, EDGE_API_URL=origin,
                       GITHUB_OUTPUT="output", HEADER=header,
                       CONFIG='{"latest_version":"1","min_app_version":"1"}' if config else "<html/>")
            subprocess.run(["bash", "-eu", "-c", stubs + textwrap.dedent(step)], cwd=tmp, env=env,
                           capture_output=True, check=True, timeout=8)
            return (Path(tmp) / "output").read_text(), (Path(tmp) / "calls").read_text().count("/live")

    def test_http_200_with_failed_or_missing_observer_retries_and_reports(self):
        for header in ("X-TradeApp-Dev-Check: attention", "", "X-TradeApp-Dev-Check: okay"):
            result, attempts = self.probe(header)
            self.assertIn("development-check-failed", result)
            self.assertEqual(attempts, 3)

    def test_healthy_dev_and_unrelated_origins(self):
        self.assertEqual(self.probe("x-tradeapp-dev-check: ok"), ("down<<EOF\nEOF\n", 1))
        self.assertEqual(self.probe("", "https://example.invalid"), ("down<<EOF\nEOF\n", 1))
        self.assertIn("invalid-api-response", self.probe("x-tradeapp-dev-check: ok", config=False)[0])
