"""#1444: a list asked for without photos is the same list, and each photo is asked for on its own by someone who may see it."""
from datetime import datetime, timedelta, timezone

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_open_car_fast import FRONT
from test_regional_cars import _regional

NOW = datetime.now(timezone.utc)
MINE, STANDING = "/api/cover/mine?all=1", "/api/cover/mine"
GIVEN, COVER, OWN = "/api/cover/given/photos", "/api/cover/thumbnails", "/api/submissions/photos"


def test_every_list_is_the_same_without_its_photos_and_each_photo_has_its_own_check(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_many({}, {"$set": {"thumbnail": FRONT, "updated_at": "2026-12-01T08:00:00+00:00"}})
        offer = {"agent_user_id": "ua", "agent_dealership_id": "DA", "price_zar": 250000}
        await db.submissions.insert_one({"id": "sold", "dealership_id": "DB", "dealer_id": "ub", "status": "priced", "thumbnail": FRONT,
                                         "created_at": RECENT, "deal": {"done": True, "sold": True}})
        await db.cover_offers.insert_many([
            {**offer, "id": "standing", "submission_id": "sub-b", "status": "active", "created_at": (NOW - timedelta(hours=1)).isoformat()},
            {**offer, "id": "won", "submission_id": "sold", "status": "accepted", "created_at": (NOW - timedelta(hours=2)).isoformat()}])

        async def get(url, headers=a, status=200):
            r = await api.get(url, headers=headers)
            assert r.status_code == status, (url, r.status_code, r.text[:300])
            return r

        async def photos(path, *ids, headers=a):
            rows = (await get(path + "?" + "&".join("ids=" + i for i in ids), headers)).json()["submissions"]
            assert all(set(row) == {"id", "thumbnail"} for row in rows)
            return {row["id"]: row["thumbnail"] for row in rows}

        for url, path, field, headers in (
                ("/api/submissions/my?cover_activity=1", OWN, "front_photo", b), ("/api/trading-desk/receiving", OWN, "thumbnail", b),
                (MINE, GIVEN, "thumbnail", a), (STANDING, GIVEN, "thumbnail", a), ("/api/trading-desk/giving", COVER, "thumbnail", a),
                ("/api/trading-desk/deadlines", GIVEN, "thumbnail", a), ("/api/trading-desk/deadlines?all=1", GIVEN, "thumbnail", a)):
            before = (await get(url, headers)).json()["submissions"]
            bare = await get(url + ("&" if "?" in url else "?") + "pictures=0", headers)
            assert "data:image" not in bare.text
            after = bare.json()["submissions"]
            asked = await photos(path, *(row["id"] for row in after), headers=headers)
            assert before and {row["id"]: row[field] for row in before} == asked, url
            for row in after:
                assert row.pop("thumbnail_pending") is True and row.pop(field) is None
                mark = row.pop("thumbnail_rev", None)
                assert path == OWN or len(mark) == 12
                assert path == OWN or "updated_at" not in row  # another dealership's record: not when it last changed
            for row in before:
                assert row.pop(field)
                row.pop("thumbnail_rev", None)
            assert after == before, url

        # The mark holds while the photo does, and moves with the photo.
        async def mark():
            return {r["id"]: r["thumbnail_rev"] for r in (await get(MINE + "&pictures=0")).json()["submissions"]}
        first = await mark()
        assert await mark() == first
        await db.submissions.update_one({"id": "sold"}, {"$set": {"thumbnail_rev": "new"}})
        second = await mark()
        assert second["sold"] != first["sold"] and second["sub-b"] == first["sub-b"]

        # A sold car's photo stays with the dealer who covered it; nobody else can ask for it here.
        assert set(await photos(GIVEN, "sold", "sub-b", "sub-a", "gone")) == {"sold", "sub-b"}
        assert await photos(GIVEN, "sold", "sub-b", headers=b) == {}
        assert await photos(COVER, "sold") == {}
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": False}})
        await get(GIVEN + "?ids=sold", b, 403)
        await get(GIVEN + "?ids=sold", None, 401)
        await get(GIVEN + "?" + "&".join(["ids=x"] * 13), a, 422)

    run(monkeypatch, scenario)


def test_a_regional_managers_list_and_photos_stay_in_scope(monkeypatch):
    async def scenario(api, tokens, db):
        headers = await _regional(db)
        base = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "thumbnail": FRONT, "created_at": (NOW - timedelta(days=2)).isoformat()}
        await db.submissions.insert_many([{**base, "id": "car"}, {**base, "id": "elsewhere", "dealership_id": "DA"},
                                          {**base, "id": "replaced", "retracted": True}, {**base, "id": "draft", "status": "draft"}])
        cars = "/api/admin/dealer-directory/cars?dealership_id=DB"
        listed = {c["id"]: c for c in (await api.get(cars, headers=headers)).json()["cars"]}
        bare = await api.get(cars + "&pictures=0", headers=headers)
        assert "data:image" not in bare.text and "updated_at" not in bare.text
        car = next(c for c in bare.json()["cars"] if c["id"] == "car")
        assert car.pop("thumbnail_pending") and car.pop("thumbnail") is None and len(car.pop("thumbnail_rev")) == 12
        assert {**car, "thumbnail": listed["car"]["thumbnail"]} == listed["car"]
        url = "/api/admin/dealer-directory/car-photos?ids=car&ids=elsewhere&ids=replaced&ids=draft"
        assert (await api.get(url, headers=headers)).json() == {"submissions": [{"id": "car", "thumbnail": listed["car"]["thumbnail"]}]}
        assert [(await api.get(url, headers=h)).status_code for h in (None, auth(tokens["admin"]), auth(tokens["b"]))] == [401, 403, 403]

    run(monkeypatch, scenario)
