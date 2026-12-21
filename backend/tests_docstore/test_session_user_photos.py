"""#548: the signed-in user is read on every request without the account's two photos (base64 in the users row, up
to ~0.7 MB), so they stay in Postgres; the screens that show them still get them (sign-in, GET /auth/me, a car's
submitter)."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_passkeys_mfa import login

PIC = "data:image/png;base64," + "A" * 300_000
COVER = "data:image/jpeg;base64," + "B" * 500_000
PHOTOS = ("profile_pic", "cover_photo")


def test_requests_read_the_user_without_photos_and_the_profile_still_shows_them(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import auth as core_auth
        monkeypatch.setattr(governance, "_db", db)
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PIC, "cover_photo": COVER}})
        seen = await core_auth._user_from_token(tokens["b"])  # what every route's `current` is
        again = await core_auth.reload_user(seen)  # stored PDFs and CarTrust re-read the same way
        me = (await api.get("/api/auth/me", headers=auth(tokens["b"]))).json()["user"]
        signed_in = (await login(api, "b@example.com")).json()["user"]
        media = (await api.get("/api/submissions/sub-b/media", headers=auth(tokens["b"]))).json()["media"]
        return seen, again, me, signed_in, media

    seen, again, me, signed_in, media = run(monkeypatch, scenario)
    assert seen["id"] == "ub" and not set(PHOTOS) & set(seen) and not set(PHOTOS) & set(again)
    assert (me["profile_pic"], me["cover_photo"]) == (PIC, COVER)  # the profile screen
    assert (signed_in["profile_pic"], signed_in["cover_photo"]) == (PIC, COVER)
    assert (media["submitter_profile_pic"], media["submitter_cover_photo"]) == (PIC, COVER)  # a car's submitter


def test_a_user_without_photos_gets_none_back(monkeypatch):
    async def scenario(api, tokens, db):
        return (await api.get("/api/auth/me", headers=auth(tokens["a"]))).json()["user"]

    me = run(monkeypatch, scenario)
    assert me["id"] == "ua" and not set(PHOTOS) & set(me)  # as before: no keys, not nulls


def test_compact_sign_in_matches_restore_for_dealer_and_group_manager(monkeypatch):
    from test_passkeys_mfa import GOOD, _setup, code

    async def scenario(api, tokens, db):
        from routes import auth as routes

        _setup(monkeypatch, db)

        async def no_pictures(user):
            raise AssertionError("dealer startup must not read original pictures")

        monkeypatch.setattr(routes, "_own_pictures", no_pictures)
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Western Cape",
                                                                 "bank_account_no": "private"}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        await db.dealerships.insert_one({"id": "DC", "active": False})
        await db.dealer_groups.insert_one({"id": "g", "name": "North", "dealership_ids": ["DA", "DB", "DC"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": PIC, "cover_photo": COVER,
                                                           "referral_code": "DEALER", "private_note": "private"}})
        for manager in (False, True):
            if manager:
                await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "g"}})
            signed = (await api.post("/api/auth/login?startup=1",
                                     json={"email": "a@example.com", "password": GOOD})).json()
            if manager:
                assert "user" not in signed and "token" not in signed
                ticket = {"ticket": signed["ticket"]}
                start = (await api.post("/api/auth/mfa/enrol/start", json=ticket)).json()
                signed = (await api.post("/api/auth/mfa/enrol/confirm?startup=1",
                                         json={**ticket, "code": code(start["secret"])})).json()
            user = signed["user"]
            restored = await api.get("/api/auth/me?startup=1", headers=auth(signed["token"]))
            assert user == restored.json()["user"]
            assert len(restored.content) < 2048
            assert not {"password_hash", "private_note", "_session", "session_gen", *PHOTOS} & user.keys()
            assert user["dealership"] == {"id": "DA", "name": "A Motors", "province": "Western Cape"}
            if manager:
                assert user["dealer_group"] == {"id": "g", "name": "North", "dealerships": [
                    {"id": "DA", "name": "A Motors", "province": "Western Cape"},
                    {"id": "DB", "name": "B Motors", "province": "Gauteng"}]}
                switched = await api.get("/api/auth/me?startup=1",
                                         headers={**auth(signed["token"]), "X-Dealership-Id": "DB"})
                assert switched.json()["user"]["dealership"]["province"] == "Gauteng"
            else:
                assert "dealer_group" not in user and "dealership_ids" not in user

    run(monkeypatch, scenario)


def test_sign_in_timings_have_no_account_dimensions_and_require_operator_opt_in(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core.ops_telemetry import Meter
        from routes import auth as route
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(route, "sign_in_timings", Meter())
        assert (await login(api, "a@example.com")).status_code == 200
        path = "/api/operations/flows"
        opt_in = path + "?sign_in_timings=1"
        assert (await api.get(opt_in, headers=auth(tokens["a"]))).status_code == 403
        admin = auth(tokens["admin"])
        wall = "/api/operations/snapshot?wall=true"
        assert "sign_in_timings" not in (await api.get(wall, headers=admin)).json()
        assert "sign_in_timings" not in (await api.get(opt_in, headers=admin)).json()
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        assert "sign_in_timings" not in (await api.get(path, headers=admin)).json()
        result = await api.get(opt_in, headers=admin)
        assert "no-store" in result.headers["Cache-Control"]
        rows = result.json()["sign_in_timings"]
        assert {r["key"] for r in rows} == {"turnstile", "admission", "account_read", "password_check", "release_attempt", "account_status",
                                             "issue", "audit", "profile"}
        assert all(r["requests"] == 1 for r in rows)
        assert "a@example.com" not in str(rows)
        wall_rows = (await api.get(wall, headers=admin)).json()["sign_in_timings"]
        assert {r["key"] for r in wall_rows} == {r["key"] for r in rows}
        assert all(set(r) == {"key", "requests", "p95_ms"} for r in wall_rows)

    run(monkeypatch, scenario)


def test_compact_login_restore_and_renewal_read_only_the_profile_data_needed(monkeypatch):
    """A real sign-in and renewal must still lock both rows, and restore must reuse the checked home row."""
    async def scenario(api, tokens, db):
        from test_passkeys_mfa import GOOD
        from core import auth as core_auth
        import governance

        monkeypatch.setattr(governance, "_db", db)
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": PIC, "cover_photo": COVER,
                                                           "referral_code": "DEALER"}})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": True, "private_note": "hidden"}})
        locked, homes = [], []
        real_user, real_account = db.users.find_locked, core_auth._account_snapshot

        async def lock_user(*args, **kwargs):
            rows = await real_user(*args, **kwargs)
            locked.extend(rows)
            return rows

        async def account(*args, **kwargs):
            user, home, family = await real_account(*args, **kwargs)
            assert not set(PHOTOS) & user.keys()
            homes.append(home)
            return user, home, family

        async def unexpected_home(*args, **kwargs):
            raise AssertionError("Restore read the dealership twice")

        monkeypatch.setattr(db.users, "find_locked", lock_user)
        monkeypatch.setattr(core_auth, "_account_snapshot", account)
        signed = await api.post("/api/auth/login?startup=1", json={"email": "a@example.com", "password": GOOD})
        assert signed.status_code == 200
        headers = auth(signed.json()["token"])
        assert any(row.get("id") == "ua" and not set(PHOTOS) & row.keys() for row in locked)
        homes.clear()
        with monkeypatch.context() as guard:
            guard.setattr(db.dealerships, "find_one", unexpected_home)
            restored = await api.get("/api/auth/me?startup=1", headers=headers)
        assert restored.status_code == 200
        assert restored.json()["user"] == signed.json()["user"]
        assert len(homes) == 1 and homes[0]["id"] == "DA" and set(homes[0]) <= set(core_auth.SESSION_DEALER)
        assert "_session_dealership" not in restored.json()["user"]
        locked.clear()
        renewal = await api.post("/api/auth/renew", headers=headers)
        assert renewal.status_code == 200
        assert any(row.get("id") == "ua" and not set(PHOTOS) & row.keys() for row in locked)
        full = await api.get("/api/auth/me", headers=auth(renewal.json()["token"]))
        assert full.json()["user"]["profile_pic"] == PIC

    run(monkeypatch, scenario)
