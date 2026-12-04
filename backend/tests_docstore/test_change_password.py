"""Changing the password in the app: the request must be for the signed-in account, the current password comes first
(wrong attempts counted and locked like sign-in), then the rules. Under the account's lock the asking session must
still be live; then every session ends, this one too, and no new session is issued (sign in again)."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_passkeys_mfa import GOOD, login

NEW = "Brand-New-Password-9"


async def _no_breach(pw):
    return False


def _change(api, tok, current=GOOD, new=NEW, expected="ua"):
    body = {"current_password": current, "new_password": new}
    if expected:
        body["expected_user_id"] = expected
    return api.post("/api/auth/change-password", headers=auth(tok) if tok else {}, json=body)


def test_change_password_needs_the_current_one_and_ends_every_session(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import auth as core_auth
        monkeypatch.setattr(core_auth, "_breached", _no_breach)
        monkeypatch.setattr(governance, "_db", db)
        here = (await login(api, "a@example.com")).json()["token"]
        other = (await login(api, "a@example.com", ip="203.0.113.10")).json()["token"]  # another device
        r = {"other_account": await _change(api, here, expected="ub"), "wrong": await _change(api, here, current="Not-The-Password-1"),
             "same": await _change(api, here, new=GOOD), "short": await _change(api, here, new="short"),
             "no_session": await _change(api, None)}
        r["done"] = await _change(api, here)
        me = lambda tok: api.get("/api/auth/me", headers=auth(tok))  # noqa: E731
        r["here"], r["other"] = (await me(here)).status_code, (await me(other)).status_code
        r["old_pw"], r["new_pw"] = (await login(api, "a@example.com")).status_code, (await login(api, "a@example.com", NEW)).status_code
        fresh = (await login(api, "a@example.com", NEW)).json()["token"]
        # Guessing the current password is limited like sign-in: wrong attempts end in 429.
        r["guesses"] = [(await _change(api, fresh, current=f"Guess-number-{i}", new="Another-Password-77")).status_code
                        for i in range(12)]
        return r

    r = run(monkeypatch, scenario)
    assert r["other_account"].status_code == 409  # sent for another account: nothing checked or changed
    assert r["wrong"].status_code == 400 and r["wrong"].json()["detail"] == "Your current password is wrong."
    assert r["same"].status_code == 400 and r["short"].status_code == 400 and r["no_session"].status_code == 401
    assert r["done"].status_code == 200 and r["done"].json() == {"changed": True, "sign_in_again": True}
    assert (r["here"], r["other"]) == (401, 401)  # every session ended, this one too; no new one issued
    assert (r["old_pw"], r["new_pw"]) == (401, 200)
    assert set(r["guesses"]) <= {400, 429} and r["guesses"][-1] == 429


def test_a_sign_out_or_reset_during_the_change_wins(monkeypatch):
    """Between the password check and the write, a sign-out everywhere (or a reset) must win: the change is refused
    and the password stays."""
    async def scenario(api, tokens, db):
        import governance
        from core import auth as core_auth
        monkeypatch.setattr(governance, "_db", db)
        meanwhile = {}

        from routes import auth as auth_routes

        async def racing(pw):  # the password rules: after the current password was checked, before the write
            await db.users.update_one({"id": "ua"}, meanwhile["update"])
        monkeypatch.setattr(auth_routes, "validate_new_password", racing)
        here = (await login(api, "a@example.com")).json()["token"]
        meanwhile["update"] = core_auth.end_sessions()  # signed out everywhere meanwhile
        r = {"signed_out": await _change(api, here)}
        r["pw_kept"] = (await login(api, "a@example.com", ip="203.0.113.11")).status_code
        again = (await login(api, "a@example.com", ip="203.0.113.12")).json()["token"]
        meanwhile["update"] = {"$set": {"password_hash": core_auth.hash_password("Reset-Elsewhere-123")}}  # a reset
        r["reset"] = await _change(api, again)
        r["reset_pw"] = (await login(api, "a@example.com", "Reset-Elsewhere-123", ip="203.0.113.13")).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["signed_out"].status_code == 401
    assert r["pw_kept"] == 200
    assert r["reset"].status_code in (401, 409) and r["reset_pw"] == 200  # the reset's password stands
