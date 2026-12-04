"""MFA_TEST_OFF: only the listed accounts skip two-factor, only on a testing stage, and the commercial service refuses
to start with it."""
import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]


def _start(**env) -> subprocess.CompletedProcess:
    base = {k: v for k, v in os.environ.items() if not k.startswith(("MFA_TEST_OFF", "APP_"))}
    return subprocess.run([sys.executable, "-c", "import core.config"], cwd=BACKEND, env={**base, **env},
                          capture_output=True, text=True)


def test_commercial_service_refuses_and_hosted_dev_needs_a_list():
    commercial = _start(APP_ENV="production", APP_STAGE="production", MFA_TEST_OFF="1", MFA_TEST_OFF_EMAILS="a@x.co")
    assert "commercial service must have two-factor" in commercial.stderr
    no_list = _start(APP_ENV="production", APP_STAGE="development", MFA_TEST_OFF="1")
    assert "needs MFA_TEST_OFF_EMAILS" in no_list.stderr
    hosted_dev = _start(APP_ENV="production", APP_STAGE="development", MFA_TEST_OFF="1", MFA_TEST_OFF_EMAILS="a@x.co")
    assert "two-factor" not in hosted_dev.stderr  # may still stop later on other settings, never on this one


def test_only_listed_accounts_skip_the_second_factor(monkeypatch):
    from core import auth
    admin = {"role": "admin", "email": "Tester@Example.com"}
    other = {"role": "admin", "email": "someone@example.com"}
    assert auth.second_factor_required(admin)  # switch off: everyone needs it
    monkeypatch.setattr(auth, "MFA_TEST_OFF", True)
    monkeypatch.setattr(auth, "MFA_TEST_OFF_EMAILS", frozenset({"tester@example.com"}))
    assert not auth.second_factor_required(admin)
    assert auth.second_factor_required(other)
    password_only = auth.sign_token("u1", "tester@example.com", "admin", amr=("pwd",))
    assert auth.recent_strong_auth(password_only)
    assert not auth.recent_strong_auth(auth.sign_token("u2", "someone@example.com", "admin", amr=("pwd",)))
    monkeypatch.setattr(auth, "MFA_TEST_OFF", False)  # unset: the password-only session no longer counts
    assert auth.second_factor_required(admin) and not auth.recent_strong_auth(password_only)
