"""#307 review: API_REFERENCE.md is generated from the app's routes and must stay current. The generator reads the
routes in its own child process with an allowlisted environment (placeholders only, `.env` loading off, network
refused), refuses on no routes, a duplicate route, an override for a route that no longer exists or a secret setting
loaded during the import, and --check fails when the file differs from what it would write. Regenerate with
`cd backend && python scripts/gen_api_reference.py`."""
import os
import subprocess
import sys

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _run(*args, env=None):
    return subprocess.run([sys.executable, "scripts/gen_api_reference.py", *args], cwd=BACKEND, capture_output=True,
                          text=True, timeout=300, env=env)


def test_the_api_reference_is_current_and_the_callers_secrets_never_reach_the_import():
    # A secret in the caller's environment is not passed on: the child gets the allowlist and placeholders only, so
    # the run still succeeds (it would refuse if the secret had come through).
    r = _run("--check", env={**os.environ, "OPENAI_API_KEY": "sk-must-not-leak", "SOME_PROVIDER_TOKEN_PREVIOUS": "x"})
    assert r.returncode == 0, r.stdout + r.stderr
    assert "is current" in r.stdout


def test_a_secret_present_during_the_import_stops_the_generator():
    from_child = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP") if k in os.environ}
    env = {**from_child, "GEN_API_REFERENCE_CHILD": "1", "APP_ENV": "development", "PYTHON_DOTENV_DISABLED": "1",
           "DATABASE_URL": "postgresql://placeholder.invalid/x", "JWT_SECRET": "placeholder-" + "x" * 40,
           "ADMIN_PASSWORD": "placeholder", "DB_NAME": "placeholder", "KREDO_API_KEY": "real-looking"}
    r = _run("--check", env=env)
    assert r.returncode != 0
    assert "KREDO_API_KEY" in r.stderr and "refusing" in r.stderr


def test_the_reference_lists_each_route_once_with_its_reviewed_access():
    with open(os.path.join(BACKEND, "..", "API_REFERENCE.md"), encoding="utf-8") as f:
        lines = [x for x in f.read().splitlines() if x.startswith("| ") and not x.startswith("| Method")]
    keys = [tuple(x.split(" | ")[:2]) for x in lines]
    assert len(keys) > 100 and len(keys) == len(set(keys))
    row = {k: x for k, x in zip(keys, lines)}
    assert "signed webhook" in row[("| POST", "`/api/kredo/cartrust/callback`")]
    assert "admin (checked in the handler)" in row[("| DELETE", "`/api/admin/users/{user_id}/mfa`")]
    assert "Needs a recent step-up (428)" in row[("| POST", "`/api/auth/mfa/totp/setup`")]
    assert "download grant" in row[("| GET", "`/api/submissions/{sub_id}/valuation.pdf`")]
    assert ("| GET", "`/api/submissions/{sub_id}/media`") in row
