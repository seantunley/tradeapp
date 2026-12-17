"""MFA_TEST_OFF: only the listed accounts skip two-factor, only on a testing stage; their sessions keep the privileged
length, are tagged, end when the switch is turned off and don't revive when it is turned on again; the commercial
service (and any Railway server not on the development stage) refuses to start with it."""
import asyncio
import os
import subprocess
import sys
from pathlib import Path

import jwt as pyjwt
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_passkeys_mfa import login

BACKEND = Path(__file__).resolve().parents[1]


def _start(**env) -> subprocess.CompletedProcess:
    base = {k: v for k, v in os.environ.items() if not k.startswith(("MFA_TEST_OFF", "APP_", "RAILWAY_"))}
    return subprocess.run([sys.executable, "-c", "import core.config; print('started')"], cwd=BACKEND,
                          env={**base, "JWT_SECRET": "test-only", **env}, capture_output=True, text=True)


def test_start_up_refuses_except_on_a_testing_stage_with_a_list():
    on = {"MFA_TEST_OFF": "1", "MFA_TEST_OFF_EMAILS": "a@x.co"}
    assert "commercial service" in _start(APP_ENV="production", APP_STAGE="production", **on).stderr
    # A Railway server with APP_ENV mistyped as development still fails closed unless it is the development stage.
    assert "commercial service" in _start(APP_ENV="development", RAILWAY_ENVIRONMENT="x", **on).stderr
    assert "needs MFA_TEST_OFF_EMAILS" in _start(APP_ENV="development", APP_STAGE="development", RAILWAY_ENVIRONMENT="x",
                                                 MFA_TEST_OFF="1").stderr
    hosted_dev = _start(APP_ENV="development", APP_STAGE="development", RAILWAY_ENVIRONMENT="x", **on)
    assert hosted_dev.returncode == 0 and "started" in hosted_dev.stdout, hosted_dev.stderr
    local = _start(APP_ENV="development", MFA_TEST_OFF="1")  # locally, no list: every account
    assert local.returncode == 0 and "started" in local.stdout, local.stderr


def test_a_listed_admin_signs_in_with_a_password_until_the_switch_is_turned_off(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import auth as core_auth, ops_operator
        from core.config import ADMIN_SESSION_SECONDS
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF", True)
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF_EMAILS", frozenset({"admin@example.com"}))
        monkeypatch.setitem(core_auth.MFA_TEST, "accounts", {})
        await core_auth.load_mfa_test_since()
        r = {}
        signed = (await login(api, "admin@example.com")).json()
        tok = signed.get("token")
        claims = pyjwt.decode(tok, options={"verify_signature": False})
        r["amr"], r["ttl"] = sorted(claims["amr"]), round(claims["exp"] - claims["iat"])
        # #1308: no passkey offer after a test account skipped its code; a dealer's password sign-in is offered.
        r["offers"] = (signed.get("passkey_offer"), (await login(api, "a@example.com")).json().get("passkey_offer"))
        r["me"] = (await api.get("/api/auth/me", headers=auth(tok))).status_code
        r["strong"], r["ops_strong"] = core_auth.recent_strong_auth(tok), ops_operator.strong(claims)
        r["dealer_untagged"] = "tst" not in pyjwt.decode((await login(api, "a@example.com")).json()["token"],
                                                         options={"verify_signature": False})["amr"]
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF_EMAILS", frozenset({"someone@else.co"}))  # delisted
        r["delisted"] = (await api.get("/api/auth/me", headers=auth(tok))).status_code
        r["delisted_login"] = "token" in (await login(api, "admin@example.com")).json()
        await core_auth.load_mfa_test_since()  # the list changed (a restart with the new settings)
        await asyncio.sleep(0.01)
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF_EMAILS", frozenset({"admin@example.com"}))  # added back, switch on
        await core_auth.load_mfa_test_since()
        r["relisted"] = (await api.get("/api/auth/me", headers=auth(tok))).status_code
        relisted = (await login(api, "admin@example.com")).json()["token"]
        await core_auth.load_mfa_test_since()  # a restart with the same settings keeps sessions
        r["same_settings"] = (await api.get("/api/auth/me", headers=auth(relisted))).status_code
        # Someone else added to the list (a restart with the new settings): this account's session goes on (#1129).
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF_EMAILS", frozenset({"admin@example.com", "new@tester.co"}))
        await core_auth.load_mfa_test_since()
        r["other_added"] = (await api.get("/api/auth/me", headers=auth(relisted))).status_code
        tok = relisted
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF", False)  # turned off (a restart records it)
        await core_auth.load_mfa_test_since()
        r["off"] = (await api.get("/api/auth/me", headers=auth(tok))).status_code
        r["off_strong"] = core_auth.recent_strong_auth(tok)
        await asyncio.sleep(0.01)
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF", True)  # and on again: the old session doesn't come back
        await core_auth.load_mfa_test_since()
        r["revived"] = (await api.get("/api/auth/me", headers=auth(tok))).status_code
        fresh = (await login(api, "admin@example.com")).json()["token"]
        r["fresh"] = (await api.get("/api/auth/me", headers=auth(fresh))).status_code
        return r, ADMIN_SESSION_SECONDS

    r, admin_ttl = run(monkeypatch, scenario)
    assert r["offers"] == (False, True)
    assert r["amr"] == ["pwd", "tst"] and abs(r["ttl"] - admin_ttl) <= 1  # tagged, the admin idle length (exp is whole seconds)
    assert r["me"] == 200 and r["strong"] and r["ops_strong"] and r["dealer_untagged"]
    assert r["delisted"] == 401 and not r["delisted_login"]
    assert r["relisted"] == 401 and r["same_settings"] == 200  # re-adding doesn't revive; a plain restart keeps it
    assert r["other_added"] == 200
    assert r["off"] == 401 and not r["off_strong"]
    assert r["revived"] == 401 and r["fresh"] == 200


def test_the_record_from_before_1129_keeps_its_time(monkeypatch):
    """The single time stored before #1129 carries over to each listed account when the list is the same, so the release
    itself signs no one out; a different list starts from now."""
    async def scenario(api, tokens, db):
        import hashlib
        from core import auth as core_auth
        listed = frozenset({"admin@example.com", "b@x.co"})
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF", True)
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF_EMAILS", listed)
        old = {"on": True, "since": 1000.0, "listed": hashlib.sha256(",".join(sorted(listed)).encode()).hexdigest()}
        await db.operations_settings.update_one({"_id": "mfa_test_off"}, {"$set": old}, upsert=True)
        await core_auth.load_mfa_test_since()
        same = dict(core_auth.MFA_TEST["accounts"])
        await db.operations_settings.update_one({"_id": "mfa_test_off"}, {"$set": old, "$unset": {"accounts": ""}})
        monkeypatch.setattr(core_auth, "MFA_TEST_OFF_EMAILS", frozenset({"admin@example.com"}))
        await core_auth.load_mfa_test_since()
        return same, dict(core_auth.MFA_TEST["accounts"])

    same, changed = run(monkeypatch, scenario)
    assert len(same) == 2 and set(same.values()) == {1000.0}
    assert len(changed) == 1 and list(changed.values())[0] > 1000.0
