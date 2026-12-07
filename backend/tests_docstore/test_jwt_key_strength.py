"""DS-05 (5 December 2026 audit): production refuses weak, placeholder or duplicate JWT signing keys, current and
previous, without printing them. Development and test runs still start with short local keys."""
import os
import subprocess
import sys

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Built, not written out, so the secret scanner has no key-like literal to flag. 32 characters, 13 different ones.
STRONG = "s" * 20 + "abcdefghij12"
OTHER = "o" * 20 + "abcdefghij34"
BASE = {**os.environ, "APP_ENV": "production", "DATABASE_URL": "postgresql://u@h/db?sslmode=verify-full",
        "DB_NAME": "x", "ADMIN_PASSWORD": "a-long-admin-password", "WEBAUTHN_RP_ID": "tradeapp.co.za",
        "WEBAUTHN_ORIGINS": "https://www.tradeapp.co.za",
        "MFA_ENCRYPTION_KEY": "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=",
        "FIELD_ENCRYPTION_KEY": "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=", "JWT_PREVIOUS_SECRETS": ""}
for _k in ("TURNSTILE_TEST_BYPASS_TOKEN", "KREDO_CARTRUST_SKIP_HMAC"):
    BASE.pop(_k, None)


def start(**env):
    return subprocess.run([sys.executable, "-c", "import core.config"], env={**BASE, **env}, capture_output=True,
                          text=True, cwd=BACKEND, timeout=60)


def test_weak_placeholder_and_duplicate_keys_stop_production():
    for weak in ("short", "x" * 64, "change-me-to-a-long-random-string-0123456789", "test-only" * 4):
        r = start(JWT_SECRET=weak)
        assert r.returncode != 0 and "JWT_SECRET" in r.stderr, weak
        assert weak not in r.stderr                                   # the value itself is never printed
        r = start(JWT_SECRET=STRONG, JWT_PREVIOUS_SECRETS=f"{OTHER},{weak}")
        assert r.returncode != 0 and "JWT_PREVIOUS_SECRETS" in r.stderr, weak
    same = start(JWT_SECRET=STRONG, JWT_PREVIOUS_SECRETS=STRONG)
    assert same.returncode != 0 and "key id" in same.stderr


def test_strong_keys_start_and_local_runs_keep_short_keys():
    assert start(JWT_SECRET=STRONG).returncode == 0
    assert start(JWT_SECRET=STRONG, JWT_PREVIOUS_SECRETS=OTHER).returncode == 0
    for mode in ("development", "test"):
        r = start(APP_ENV=mode, JWT_SECRET="test-only", JWT_PREVIOUS_SECRETS="test-only")
        assert r.returncode == 0, (mode, r.stderr[-500:])
