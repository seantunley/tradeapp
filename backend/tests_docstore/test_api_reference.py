"""#307 review: API_REFERENCE.md is generated from the app's routes and must stay current. The generator, run in its
own process with placeholder settings (it clears keys and database addresses from its environment), refuses on no
routes, a duplicate route or an override for a route that no longer exists, and --check fails when the file differs
from what it would write. Regenerate with `cd backend && python scripts/gen_api_reference.py`."""
import os
import subprocess
import sys

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _run(*args):
    return subprocess.run([sys.executable, "scripts/gen_api_reference.py", *args], cwd=BACKEND, capture_output=True,
                          text=True, timeout=300)


def test_the_api_reference_is_current():
    r = _run("--check")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "is current" in r.stdout


def test_the_reference_lists_each_route_once_with_its_reviewed_access():
    with open(os.path.join(BACKEND, "..", "API_REFERENCE.md"), encoding="utf-8") as f:
        lines = [x for x in f.read().splitlines() if x.startswith("| ") and not x.startswith("| Method")]
    keys = [tuple(x.split(" | ")[:2]) for x in lines]
    assert len(keys) > 100 and len(keys) == len(set(keys))
    row = {k: x for k, x in zip(keys, lines)}
    assert "signed webhook" in row[("| POST", "`/api/kredo/cartrust/callback`")]
    assert "admin (checked in the handler)" in row[("| DELETE", "`/api/admin/users/{user_id}/mfa`")]
    assert "Needs a recent step-up (428)" in row[("| POST", "`/api/auth/mfa/totp/setup`")]
