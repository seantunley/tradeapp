"""Execute both uptime workflow steps with local HTTP and GitHub fixtures."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import textwrap
import unittest


@unittest.skipUnless(os.name == "posix" and shutil.which("bash") and shutil.which("jq"), "Linux workflow runner")
class UptimeTest(unittest.TestCase):
    workflow = Path(__file__).resolve().parents[2] / ".github/workflows/uptime.yml"

    def probe(self, header, origin="https://dev.tradeapp.co.za", config=True, code=200):
        step = self.workflow.read_text().split("id: probe", 1)[1].split("run: |", 1)[1].split("\n      - name:", 1)[0]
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
  printf 'HTTP/2 %s\r\n%s\r\n\r\n' "$CODE" "$HEADER" > "$headers"
  printf '%s' "$CONFIG" > "$body"
  printf '%s' "$CODE"
}
"""
        with tempfile.TemporaryDirectory() as tmp:
            env = dict(PATH=os.environ["PATH"], API_URL=origin, WEB_URL=origin, EDGE_API_URL=origin,
                       GITHUB_OUTPUT="output", HEADER=header, CODE=str(code),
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

    def test_open_issue_reports_changed_failures_until_full_recovery(self):
        step = self.workflow.read_text().split("DOWN: ", 1)[1].split("run: |", 1)[1]
        stubs = r"""
gh() {
  case "$1 $2" in
    "issue list") printf '%s' "$OPEN" ;;
    "issue create") cp body.md created ;;
    "issue view")
      if [[ "$*" == *createdAt* ]]; then date -Iseconds; else jq -Rs '{body: .}' < created; fi ;;
    "api --paginate") cat comments ;;
    "issue comment")
      if [ "$4" = "--body-file" ]; then cp "$5" changed; else printf '%s' "$5" > recovered; fi ;;
    "issue close") touch closed ;;
    *) exit 2 ;;
  esac
}
"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            comments = []

            def run(down):
                (root / "comments").write_text(json.dumps(comments))
                env = dict(PATH=os.environ["PATH"], DOWN=down, GH_REPO="example/fixture", OWNER="fixture",
                           OPEN="42" if (root / "created").exists() else "")
                script = textwrap.dedent(step)
                script = script.replace(next(line for line in script.splitlines() if line.startswith("run=")),
                                        'run="https://example.invalid/check"')
                subprocess.run(["bash", "-eu", "-c", stubs + script], cwd=tmp, env=env,
                               capture_output=True, check=True, timeout=8)
                if (root / "changed").exists():
                    body = (root / "changed").read_text()
                    comments.append(dict(user=dict(login="github-actions[bot]"), body=body))
                    (root / "changed").unlink()
                    return body
                return ""

            def failures(header, code):
                result, _ = self.probe(header, code=code)
                return "\n".join(result.splitlines()[1:-1])

            drill = failures("X-TradeApp-Dev-Check: attention", 200)
            renew = failures("X-TradeApp-Dev-Check: renew", 200)
            outage = failures("", 502)
            healthy = failures("X-TradeApp-Dev-Check: ok", 200)
            run(drill)
            self.assertIn("development-check-failed", (root / "created").read_text())
            self.assertEqual(run(drill), "")
            self.assertIn("development-certificate-renewal-required", run(renew))
            self.assertEqual(run(renew), "")
            self.assertIn("development-check-failed", run(drill))
            self.assertIn("502", run(outage))
            comments.append(dict(user=dict(login="operator"), body=(root / "created").read_text()))
            self.assertEqual(run(outage), "")
            self.assertIn("development-check-failed", run(drill))
            self.assertEqual(run(drill), "")
            # A subset is a change too, even when it is a literal substring of the last report.
            self.assertIn("502", run(drill + "\n" + outage))
            self.assertIn("development-check-failed", run(drill))
            self.assertFalse((root / "closed").exists())
            run(healthy)
            self.assertIn("SAST", (root / "recovered").read_text())
            self.assertTrue((root / "closed").exists())
