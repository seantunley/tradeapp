"""#1459: what someone without the password can learn or try. A forgotten-password request answers before anything about
the account is read, and is limited per visitor. Deleting your account limits password guesses like a sign-in. The
public referral look-up, which named a dealer to anyone, is gone."""
import asyncio

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_passkeys_mfa import GOOD, login


def _forgot(api, email, ip="203.0.113.40"):
    return api.post("/api/auth/forgot-password", json={"email": email}, headers={"X-Forwarded-For": ip})


def test_a_reset_request_answers_before_the_account_is_looked_at(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        import routes.auth as ra
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setenv("APP_BASE_URL", "https://app.example")
        sent, gate, looked = [], asyncio.Event(), []
        real = ra._reset_link

        async def held(email, request):  # nothing about the account happens until the answers are in
            await gate.wait()
            looked.append(email)
            await real(email, request)

        async def mail(to, link, **who):
            sent.append((to, link, who))
        monkeypatch.setattr(ra, "_reset_link", held)
        monkeypatch.setattr(ra, "_send_password_reset_email", mail)
        known, unknown = (await asyncio.wait_for(_forgot(api, "a@example.com"), 20),
                          await asyncio.wait_for(_forgot(api, "nobody@example.com"), 20))
        before = (list(looked), await db.password_resets.count_documents({}))
        gate.set()
        await asyncio.gather(*ra._RESET_MAILS)
        audit = await db.audit_events.count_documents({"event": "auth.password_reset_requested"})
        rows = await db.password_resets.find({}, {"_id": 0, "email": 1, "request_ip": 1}).to_list(None)
        return (known.status_code, known.json()), (unknown.status_code, unknown.json()), before, sent, audit, rows

    known, unknown, before, sent, audit, rows = run(monkeypatch, scenario)
    assert known == unknown and known[0] == 200 and before == ([], 0)
    assert len(sent) == 1 and sent[0][0] == "a@example.com" and sent[0][1].startswith("https://app.example/reset-password?token=")
    assert audit == 1 and rows == [{"email": "a@example.com", "request_ip": "203.0.113.40"}]


def test_reset_requests_are_limited_per_visitor_whatever_address_is_typed(monkeypatch):
    async def scenario(api, tokens, db):
        import routes.auth as ra
        codes = [await _forgot(api, f"nobody{n}@example.com") for n in range(6)]
        other = await _forgot(api, "nobody@example.com", ip="203.0.113.41")
        signs_in = await login(api, "a@example.com", GOOD, ip="203.0.113.40")
        await asyncio.gather(*ra._RESET_MAILS)
        return [r.status_code for r in codes], codes[-1].json()["detail"], other.status_code, signs_in.status_code

    codes, said, other, signs_in = run(monkeypatch, scenario)
    assert codes == [200] * 5 + [429] and said == "Too many reset requests from this connection. Try again in 15 minutes."
    assert other == 200 and signs_in == 200  # someone else, and signing in from the same place, still work


def test_a_failure_after_the_answer_is_logged_without_the_link(monkeypatch, caplog):
    async def scenario(api, tokens, db):
        import routes.auth as ra

        async def broken(to, link, **_):
            raise RuntimeError(link)
        monkeypatch.setenv("APP_BASE_URL", "https://app.example")
        monkeypatch.setattr(ra, "_send_password_reset_email", broken)
        code = (await _forgot(api, "a@example.com")).status_code
        await asyncio.gather(*ra._RESET_MAILS)
        return code

    assert run(monkeypatch, scenario) == 200
    assert "Password reset could not be completed (RuntimeError)" in caplog.text and "token=" not in caplog.text


def test_guessing_the_password_to_delete_an_account_is_limited(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await db.users.insert_one({"id": "ua2", "email": "a2@example.com", "role": "dealer", "dealership_id": "DA"})
        me = auth((await login(api, "a@example.com")).json()["token"])

        def delete(password):
            return api.request("DELETE", "/api/auth/me", headers=me, json={"password": password})
        first = await delete("Not-The-Password-1")
        still = (await api.get("/api/auth/me", headers=me)).status_code  # a wrong password doesn't sign anyone out
        # The same five tries as changing the password, wherever they are spent.
        changing = (await api.post("/api/auth/change-password", headers=me, json={
            "current_password": "Not-The-Password-2", "new_password": "Brand-New-Password-9"})).status_code
        guesses = [(await delete(f"Guess-number-{n}")).status_code for n in range(4)]
        right_but_locked = (await delete(GOOD)).status_code
        await db.login_failures.delete_many({})
        done = (await delete(GOOD)).json()
        gone = await db.users.count_documents({"id": "ua"})
        refusals = await db.audit_events.count_documents({"event": "account.delete_refused"})
        return first, still, changing, guesses, right_but_locked, done, gone, refusals

    first, still, changing, guesses, locked, done, gone, refusals = run(monkeypatch, scenario)
    assert first.status_code == 400 and first.json()["detail"] == "Your current password is wrong." and still == 200
    assert changing == 400 and guesses == [400, 400, 400, 429] and locked == 429
    assert done["deleted"] is True and gone == 0 and refusals == 4


def test_the_last_two_people_of_a_dealership_cannot_both_delete_their_accounts_at_once(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        import trash
        monkeypatch.setattr(governance, "_db", db)
        a = await db.users.find_one({"id": "ua"}, {"_id": 0})
        await db.users.insert_one({**a, "id": "ua2", "email": "a2@example.com"})
        await db.users.insert_one({**a, "id": "ua3", "email": "a3@example.com", "active": False})  # doesn't count
        sessions = [auth((await login(api, email)).json()["token"]) for email in ("a@example.com", "a2@example.com")]
        real, inside = trash.move_to_trash, 0

        async def slow(*args, **kwargs):  # both past the count before either is written
            nonlocal inside
            inside += 1
            await asyncio.sleep(0.5)
            return await real(*args, **kwargs)
        monkeypatch.setattr(trash, "move_to_trash", slow)
        answers = await asyncio.gather(*(api.request("DELETE", "/api/auth/me", headers=h, json={"password": GOOD})
                                         for h in sessions))
        left = await db.users.count_documents({"dealership_id": "DA", "active": True})
        return sorted(r.status_code for r in answers), left, inside

    codes, left, inside = run(monkeypatch, scenario)
    assert codes == [200, 409] and left == 1 and inside == 1


def test_the_public_referral_look_up_is_gone(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"referral_code": "ABC123"}})
        return (await api.get("/api/referral/lookup", params={"code": "ABC123"})).status_code

    assert run(monkeypatch, scenario) == 404
