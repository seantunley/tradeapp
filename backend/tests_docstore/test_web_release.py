"""Manual Railway recovery publishes only what the commit's newest CI run built (#1573, #1653). Runs the workflow's own
step with a stand-in for gh, so nothing is asked of GitHub."""
import os
import shutil
import subprocess
import textwrap
from pathlib import Path

import pytest

BASH = "C:/Program Files/Git/bin/bash.exe" if os.name == "nt" else "bash"
FLOW = Path(__file__).parents[2] / ".github/workflows/web-release.yml"
# RUNS: the newest run's answer, one line per time it is asked; the last line is repeated.
FAKE = r"""
sleep() { echo x >> "$T/slept"; }
gh() {
  case "$*" in
    *"--status success"*) echo "an older green run was looked for" >&2; exit 9;;
    "run list"*) n=$(cat "$T/asked" 2>/dev/null || echo 0); echo $((n+1)) > "$T/asked"
      total=$(printf '%s' "$RUNS" | grep -c '') ; if [ "$n" -ge "$total" ]; then n=$((total-1)); fi
      printf '%s' "$RUNS" | sed -n "$((n+1))p";;
    *"runs/$KEPT/artifacts"*) echo 1;;
    *artifacts*) echo 0;;
  esac
}
"""


def test_railway_status_cannot_publish_and_both_recovery_switches_are_required():
    flow = FLOW.read_text(encoding="utf-8")
    assert flow.split("\non:\n", 1)[1].split("\npermissions:", 1)[0].strip() == "workflow_dispatch:"
    gate = flow.split("cloudflare-web-dev:", 1)[1].split("runs-on:", 1)[0]
    assert "github.ref == 'refs/heads/main'" in gate
    assert "github.event_name == 'workflow_dispatch'" in gate
    for switch in ("CLOUDFLARE_WEB_DEV_ENABLED", "RAILWAY_DR_PUBLICATION_ENABLED"):
        assert f"&& vars.{switch} == 'true'" in gate


@pytest.mark.skipif(not shutil.which(BASH), reason="needs bash")
@pytest.mark.parametrize("runs, kept, code, published, waits", [
    ("77 completed success", "77", 0, "run=77", 0),                                        # the API was released: CI is done
    ("77 in_progress \n" * 9 + "77 completed success", "77", 0, "run=77", 9),               # only the app changed
    ("77 queued \n77 completed failure", "77", 1, "", 1),
    ("77 completed cancelled", "77", 1, "", 0),
    ("88 completed failure", "77", 1, "", 0),                                              # an older run 77 is green
    ("88 in_progress ", "77", 1, "", 60),                                                  # the newest never finishes
    ("77 in_progress \n88 in_progress \n88 completed success", "88", 0, "run=88", 2),     # a second run began meanwhile
    ("88 completed success", "77", 1, "", 0),                                              # manual recovery needs a fresh export
])
def test_only_the_newest_ci_run_is_published(tmp_path, runs, kept, code, published, waits):
    build = FLOW.read_text(encoding="utf-8").split("id: build", 1)[1].split("run: |\n", 1)[1].split("\n      - uses:", 1)[0]
    script = tmp_path / "step.sh"
    script.write_bytes((FAKE + textwrap.dedent(build) + "\n").encode())
    env = {**os.environ, "T": tmp_path.as_posix(), "RUNS": runs, "KEPT": kept, "GITHUB_SHA": "abc", "GH_REPO": "o/r",
           "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_OUTPUT": (tmp_path / "out").as_posix()}
    ran = subprocess.run([BASH, "-e", script.as_posix()], env=env, capture_output=True, text=True, timeout=60)
    said = ran.stdout + ran.stderr
    assert ran.returncode == code, said
    if runs == "88 completed success":
        assert "Run ci.yml on main" in said
    assert ((tmp_path / "out").read_text().strip() if (tmp_path / "out").exists() else "") == published, said
    assert (len((tmp_path / "slept").read_text().split()) if (tmp_path / "slept").exists() else 0) == waits
