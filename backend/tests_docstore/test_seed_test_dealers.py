"""#1499: the script that makes the local test dealers refuses a hosted database, and refuses to make accounts without
their passwords. Run as its own process, as a person runs it; nothing here is reachable, so a miss would show."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "seed_test_dealers.py"
LOCAL = {"DATABASE_URL": "postgresql://u:not-a-secret@127.0.0.1:9/none", "DB_NAME": "none", "APP_ENV": "development",
         "TRADEAPP_TEST_DAVE_PASSWORD": "one", "TRADEAPP_TEST_DEALER_PASSWORD": "two"}


def _seed(**env):
    return subprocess.run([sys.executable, str(SCRIPT)], env={**os.environ, **LOCAL, **env}, capture_output=True, text=True,
                          timeout=120)


@pytest.mark.parametrize("env,why", [
    ({"DATABASE_URL": "postgresql://u:not-a-secret@db.example.invalid/none"}, "DATABASE_URL is not a local database"),
    ({"DATABASE_URL": "postgresql://u:not-a-secret@localhost,db.example.invalid/none"}, "DATABASE_URL is not a local database"),
    ({"DATABASE_URL": "postgresql:///none?host=db.example.invalid"}, "DATABASE_URL is not a local database"),
    ({"APP_ENV": ""}, "APP_ENV is production"),  # a tunnel to a hosted database looks local
    ({"TRADEAPP_TEST_DEALER_PASSWORD": " "}, "set TRADEAPP_TEST_DEALER_PASSWORD first"),
    ({"TRADEAPP_TEST_DAVE_PASSWORD": "", "TRADEAPP_TEST_DEALER_PASSWORD": ""},
     "set TRADEAPP_TEST_DAVE_PASSWORD and TRADEAPP_TEST_DEALER_PASSWORD first"),
])
def test_it_refuses_and_says_why(env, why):
    ran = _seed(**env)
    assert ran.returncode == 1 and f"Refusing: {why}" in ran.stderr
    assert "not-a-secret" not in ran.stderr + ran.stdout and "example.invalid" not in ran.stderr + ran.stdout


def test_a_local_database_with_both_passwords_is_tried():
    ran = _seed()  # nothing listens there: it got as far as opening the database
    assert ran.returncode == 1 and "Refusing" not in ran.stderr and "Seed failed" in ran.stderr
