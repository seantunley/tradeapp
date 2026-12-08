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
