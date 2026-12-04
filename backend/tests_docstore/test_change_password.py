"""Changing the password in the app: the current password first (wrong attempts counted and locked like sign-in),
then the rules; every other session ends, and this device gets a new session with the new password."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_passkeys_mfa import GOOD, login

NEW = "Brand-New-Password-9"


def test_change_password_needs_the_current_one_and_ends_other_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import auth as core_auth

        async def never_breached(pw):
            return False
        monkeypatch.setattr(core_auth, "_breached", never_breached)
        monkeypatch.setattr(governance, "_db", db)
        here = (await login(api, "a@example.com")).json()["token"]
        other = (await login(api, "a@example.com", ip="203.0.113.10")).json()["token"]  # another device

        async def change(tok, current, new):
            return await api.post("/api/auth/change-password", headers=auth(tok),
                                  json={"current_password": current, "new_password": new})
        r = {"wrong": await change(here, "Not-The-Password-1", NEW), "same": await change(here, GOOD, GOOD),
             "short": await change(here, GOOD, "short"), "no_session": await api.post("/api/auth/change-password",
                                                                                     json={"current_password": GOOD, "new_password": NEW})}
        done = await change(here, GOOD, NEW)
        r["done"] = done
        new_tok = done.json().get("token")
        me = lambda tok: api.get("/api/auth/me", headers=auth(tok))  # noqa: E731
        r["here_old"], r["other"], r["here_new"] = (await me(here)).status_code, (await me(other)).status_code, (await me(new_tok)).status_code
        r["old_pw"], r["new_pw"] = (await login(api, "a@example.com")).status_code, (await login(api, "a@example.com", NEW)).status_code
        # Guessing the current password is limited like sign-in: wrong attempts end in 429.
        r["guesses"] = [(await change(new_tok, f"Guess-number-{i}", "Another-Password-77")).status_code for i in range(12)]
        return r

    r = run(monkeypatch, scenario)
    assert r["wrong"].status_code == 400 and r["wrong"].json()["detail"] == "Your current password is wrong."
    assert r["same"].status_code == 400 and r["short"].status_code == 400 and r["no_session"].status_code == 401
    assert r["done"].status_code == 200
    assert (r["here_old"], r["other"], r["here_new"]) == (401, 401, 200)  # every other session ended; this one renewed
    assert (r["old_pw"], r["new_pw"]) == (401, 200)
    assert set(r["guesses"]) <= {400, 429} and r["guesses"][-1] == 429


def test_a_sign_out_or_reset_during_the_change_wins(monkeypatch):
    """#250 review: between the password check and the write, a sign-out everywhere (or a reset) must win: the
    change is refused, the password stays, and no session is minted in the newer generation."""
    async def scenario(api, tokens, db):
        import governance
        from core import auth as core_auth
        monkeypatch.setattr(governance, "_db", db)
        here = (await login(api, "a@example.com")).json()["token"]
        meanwhile = {}

        async def racing(pw):  # runs after the current password was checked, before the write
            await db.users.update_one({"id": "ua"}, meanwhile["update"])
            return False
        monkeypatch.setattr(core_auth, "_breached", racing)

        async def change(tok):
            return await api.post("/api/auth/change-password", headers=auth(tok),
                                  json={"current_password": GOOD, "new_password": NEW})
        meanwhile["update"] = core_auth.end_sessions()  # signed out everywhere meanwhile
        r = {"signed_out": await change(here)}
        r["pw_kept"] = (await login(api, "a@example.com")).status_code
        again = (await login(api, "a@example.com")).json()["token"]
        meanwhile["update"] = {"$set": {"password_hash": core_auth.hash_password("Reset-Elsewhere-123")}}  # a reset
        r["reset"] = await change(again)
        r["reset_pw"] = (await login(api, "a@example.com", "Reset-Elsewhere-123")).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["signed_out"].status_code == 401 and "token" not in r["signed_out"].json()
    assert r["pw_kept"] == 200
    assert r["reset"].status_code in (401, 409) and r["reset_pw"] == 200  # the reset's password stands
