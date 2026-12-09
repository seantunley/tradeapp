"""SEC-05: every token names its signing key, so JWT_SECRET rotates without signing everyone out (and removing a key
ends its tokens at once); admin, manager and group-manager sessions last 12 hours, not JWT_EXPIRES_IN."""
import os

import jwt as pyjwt
import pytest
from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

for _k in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):  # as run() sets them, so core modules import here
    os.environ.setdefault(_k, "unused" if _k == "DB_NAME" else "test-only")


def test_rotation_keeps_old_tokens_until_the_old_key_is_removed(monkeypatch):
    from core import jwt_keys
    old_secret, new_secret = jwt_keys.JWT_SECRET, "n" * 48
    old, legacy = jwt_keys.encode({"sub": "u"}), pyjwt.encode({"sub": "u"}, old_secret, algorithm="HS256")
    assert pyjwt.get_unverified_header(old)["kid"] == jwt_keys.kid(old_secret)
    assert jwt_keys.decode(legacy)["sub"] == "u"  # no key id (issued before this release): the current key

    monkeypatch.setattr(jwt_keys, "JWT_SECRET", new_secret)  # rotated, with the old key kept for the overlap
    monkeypatch.setattr(jwt_keys, "KEYS", {jwt_keys.kid(s): s for s in (old_secret, new_secret)})
    new = jwt_keys.encode({"sub": "v"})
    assert pyjwt.get_unverified_header(new)["kid"] == jwt_keys.kid(new_secret)
    assert jwt_keys.decode(old)["sub"] == "u" and jwt_keys.decode(new)["sub"] == "v"
    with pytest.raises(pyjwt.InvalidTokenError):
        jwt_keys.decode(legacy)  # a token without a key id is checked against the current key only

    monkeypatch.setattr(jwt_keys, "KEYS", {jwt_keys.kid(new_secret): new_secret})  # the old key removed
    with pytest.raises(pyjwt.InvalidTokenError):
        jwt_keys.decode(old)
    assert jwt_keys.decode(new)["sub"] == "v"


def test_an_ended_session_says_so_in_plain_words(monkeypatch):
    """#520: the app shows a 401's reason on the sign-in screen, so it is never "Token expired" or a header name."""
    import time
    from core import jwt_keys
    from core.auth import LINK_ENDED, SESSION_ENDED

    async def scenario(api, tokens, db):
        expired = jwt_keys.encode({"sub": "ua", "sv": 0, "iat": int(time.time()) - 7200, "exp": int(time.time()) - 60})
        bearer = {"Authorization": f"Bearer {expired}"}
        out = [await api.get("/api/auth/me", headers=bearer), await api.get("/api/auth/me"),
               await api.get("/api/changes", headers=bearer),
               await api.get("/api/submissions/s1/valuation.pdf", params={"access_token": expired})]
        return [(r.status_code, r.json()["detail"]) for r in out]

    assert run(monkeypatch, scenario) == [(401, SESSION_ENDED)] * 3 + [(401, LINK_ENDED)]


def test_admin_sessions_are_shorter(monkeypatch):
    from core import mfa
    from core.config import ADMIN_SESSION_SECONDS, JWT_EXPIRES_IN, SESSION_IDLE_SECONDS

    async def scenario(api, tokens, db):
        dealer, _ = await mfa.issue_token("ua", epoch_was=0, pwv=None, amr=("pwd",))
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "admin"}})
        admin, _ = await mfa.issue_token("ua", epoch_was=0, pwv=None, amr=("pwd", "otp"))
        return [pyjwt.decode(t, options={"verify_signature": False}) for t in (dealer, admin)]

    dealer, admin = run(monkeypatch, scenario)
    # a session lasts the idle window, renewed while the person works (#714): 1 hour for a dealer, 30 minutes for an admin
    assert ADMIN_SESSION_SECONDS == 1800 < SESSION_IDLE_SECONDS == 3600 < JWT_EXPIRES_IN
    assert abs(dealer["exp"] - dealer["iat"] - SESSION_IDLE_SECONDS) <= 1  # exp is whole seconds
    assert abs(admin["exp"] - admin["iat"] - ADMIN_SESSION_SECONDS) <= 1
