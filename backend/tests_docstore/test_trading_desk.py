"""Dealer desk authorization and activity through the production read and write routes."""
import base64
import io
from datetime import datetime, timedelta, timezone

import pytest
from PIL import Image

from core.value_estimate import guide_inputs
from routes.trading_desk import _summarize
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via npm run test:backend)")


def test_dealer_image_reuse_keeps_authorisation_and_live_fields(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)
    mode = "application/json; thumbs=v1"
    stream = io.BytesIO()
    exif = Image.Exif()
    exif[270] = "example metadata"
    Image.new("RGB", (16, 16), "red").save(stream, "JPEG", exif=exif)
    image = "data:image/jpeg;base64," + base64.b64encode(stream.getvalue()).decode()

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        for url, field in (("/api/submissions/my?cover_activity=1", "front_photo"),
                           ("/api/trading-desk/receiving", "thumbnail")):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"thumbnail": image, "mileage": 100}})
            original = (await api.get(url, headers=b)).json()["submissions"][0]
            assert "thumbnail_key" not in original and original[field]
            if field == "thumbnail":
                assert original[field] != image  # desk still strips metadata
            cold = (await api.get(url, headers={**b, "Accept": mode})).json()["submissions"][0]
            key = cold.pop("thumbnail_key")
            assert cold == original
            known = {"Accept": mode + "." + key}
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 200}})
            warm = await api.get(url, headers={**b, **known})
            assert "no-store" in warm.headers["cache-control"]
            row = warm.json()["submissions"][0]
            assert row["mileage"] == 200 and row[field] is None and row["thumbnail_key"] == key
            assert (await api.get(url, headers={**a, **known})).json()["submissions"] == []
            assert (await api.get(url, headers=known)).status_code == 401
            await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"thumbnail": ""}})
            removed = (await api.get(url, headers={**b, **known})).json()["submissions"][0]
            assert removed[field] is None and "thumbnail_key" not in removed

    run(monkeypatch, scenario)


def test_giving_and_deadlines_reuse_sanitised_images_after_authorisation(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)
    mode = "application/json; thumbs=v1"
    stream = io.BytesIO()
    Image.new("RGB", (16, 16), "blue").save(stream, "JPEG")
    image = "data:image/jpeg;base64," + base64.b64encode(stream.getvalue()).decode()

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"thumbnail": image}})
        await db.cover_offers.insert_one({"id": "mine", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "agent_dealership_id": "DA", "status": "active", "price_zar": 250000,
                                          "created_at": datetime.now(timezone.utc).isoformat()})
        first = await api.get("/api/trading-desk/giving", headers={**a, "Accept": mode})
        row, = first.json()["submissions"]
        assert row["thumbnail"]
        known = {"Accept": mode + "." + row["thumbnail_key"]}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 123}})
        for path in ("/api/trading-desk/giving", "/api/trading-desk/deadlines", "/api/trading-desk/deadlines?all=1",
                     "/api/cover/mine?all=1"):
            warm = await api.get(path, headers={**a, **known})
            car, = warm.json()["submissions"]
            assert car["mileage"] == 123 and car["thumbnail"] is None and car["thumbnail_key"] == row["thumbnail_key"]
            assert (await api.get(path, headers=known)).status_code == 401

    run(monkeypatch, scenario)


def test_receiving_separates_recent_activity_from_highest_open_price(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.setenv("TRADING_DESK_DEALERSHIPS", "DB")

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "dealer_info": {"first_name": "Ann", "last_name": "A"}}})
        assert (await api.get("/api/trading-desk/access", headers=a)).json() == {"receiving": False, "giving": False}
        assert (await api.get("/api/trading-desk/access", headers=b)).json() == {"receiving": True, "giving": False}
        assert (await api.get("/api/trading-desk/receiving", headers=a)).status_code == 404
        assert (await api.get("/api/trading-desk/giving", headers=b)).status_code == 403
        assert (await api.get("/api/trading-desk/receiving")).status_code == 401

        ago = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
        # Put the eventual latest revision outside the comparison's top 100.
        await db.cover_offers.insert_many([
            {"id": f"older-{i}", "submission_id": "sub-b", "agent_user_id": f"agent-{i}", "agent_dealership_id": "DA",
             "price_zar": 500000 + i, "created_at": ago, "updated_at": ago, "status": "active"} for i in range(102)
        ])
        await db.submissions.insert_one({"id": "listed", "dealer_id": "ub", "status": "pending", "created_at": ago})
        path = "/api/submissions/sub-b/covers"
        for amount in (425000, 435000):
            assert (await api.post(path, headers=a, json={"price_zar": amount})).status_code == 200
        first = (await api.get("/api/trading-desk/receiving?limit=1", headers=b)).json()
        car = first["submissions"][0]
        assert car["id"] == "sub-b" and car["open_cover_count"] == 103
        assert car["top"]["amount"] == 500101
        assert car["open_amounts"][0] == [435000, 1] and car["open_amounts"][-1] == [500101, 1] and len(car["open_amounts"]) == 103
        assert car["latest_placement"]["amount"] == 425000
        change = car["latest_revision"]
        assert (change["dealer"], change["agent"], change["previous"], change["amount"]) == ("A Motors", "Ann A", 425000, 435000)
        assert car["latest"] == change and car["activity_complete"]
        next_page = (await api.get("/api/trading-desk/receiving", params=first["next"], headers=b)).json()
        assert [row["id"] for row in next_page["submissions"]] == ["listed"]
        assert next_page["submissions"][0]["listed_at"] and next_page["submissions"][0]["latest"] is None

        assert (await api.post(path, headers=a, json={"price_zar": 435000})).status_code == 200
        # A long sequence of same-price renewals can roll the old versions out of retention.
        await db.cover_offers.update_one({"id": change["cover_id"]}, {"$set": {"history": []}})
        renewed = (await api.get("/api/trading-desk/receiving?limit=1", headers=b)).json()["submissions"][0]
        assert renewed["latest_revision"] == change and renewed["latest_placement"]["amount"] == 425000

    run(monkeypatch, scenario)


def test_receiving_says_how_many_covers_stand_at_each_price():
    def amounts(*prices):
        return _summarize([{"id": f"c{i}", "price_zar": price, "status": "active"} for i, price in enumerate(prices)])["open_amounts"]

    assert amounts(410000, 400000, 400000) == [(400000, 2), (410000, 1)]
    assert amounts(410000, 400000, 410000) == [(400000, 1), (410000, 2)]
    assert amounts(400000, 400000) == [(400000, 2)]
    assert amounts() == []


def test_receiving_gives_the_values_and_closing_time_without_the_guide_behind_them(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")

    async def scenario(api, tokens, db):
        made = datetime.now(timezone.utc) - timedelta(hours=2)
        car = {"dealer_id": "ub", "status": "priced", "created_at": made.isoformat(), "feed_days": 7}
        details = {"make_name": "Kia", "model_name": "Rio", "year_of_production": 2020, "mileage": 5, "mm_code": "123"}
        guide = {"status": "ok", "mm_code": "123", "resolved_year": 2020, "input_mileage": 5, "trade_price_zar": 90000,
                 "inputs": guide_inputs(details)}
        await db.submissions.insert_many([
            {**car, "id": "valued", "tu_values_trade": 100000, "tu_values_retail": 120000},
            {**car, "id": "guided", **details, "market_values": guide},
            {**car, "id": "outdated", "tu_values_trade": 100000, "tu_values_fetched_at": "2026-01-01T00:00:00+00:00",
             "tu_values_attempt": {"at": "2026-02-01T00:00:00+00:00"}}])
        rows = (await api.get("/api/trading-desk/receiving", params={"pictures": 0}, headers=auth(tokens["b"]))).json()["submissions"]
        rows = {row["id"]: row for row in rows}
        assert (rows["valued"]["tu_values_trade"], rows["valued"]["tu_values_retail"], rows["valued"]["value_estimate"]) == (100000, 120000, None)
        assert datetime.fromisoformat(rows["valued"]["open_until"]) == made + timedelta(days=7)
        assert rows["guided"]["value_estimate"]["trade"] == 90000
        assert rows["outdated"]["tu_values_trade"] is None  # an older price is never shown as the car's value now
        for row in rows.values():
            assert not {"market_values", "tu_values_attempt", "mm_code", "feed_days", "updated_at"} & set(row)

    run(monkeypatch, scenario)


def test_giving_keeps_standing_covers_after_expiry_and_only_shows_the_callers_amount(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "true")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        placed = datetime.now(timezone.utc) - timedelta(hours=1)
        expired = (datetime.now(timezone.utc) - timedelta(days=16)).isoformat()
        await db.submissions.insert_many([
            {"id": "ended", "dealer_id": "ub", "dealership_id": "DB", "created_at": expired, "status": "priced", "make_name": "Toyota"},
            {"id": "unknown", "dealer_id": "ub", "dealership_id": "DB", "status": "priced", "make_name": "BMW"},
        ])
        await db.cover_offers.insert_many([
            {"id": "mine-ended", "submission_id": "ended", "agent_user_id": "ua", "agent_dealership_id": "DA", "status": "active", "price_zar": 495000, "created_at": placed.isoformat()},
            {"id": "mine-unknown", "submission_id": "unknown", "agent_user_id": "ua", "agent_dealership_id": "DA", "status": "active", "price_zar": 250000, "created_at": placed.isoformat()},
            {"id": "competitor", "submission_id": "sub-b", "agent_user_id": "other-agent", "agent_dealership_id": "other-dealer", "status": "active", "price_zar": 717171, "created_at": placed.isoformat()},
        ])
        first = (await api.get("/api/trading-desk/giving?limit=1", headers=a)).json()
        assert first["submissions"][0]["id"] == "sub-b" and first["submissions"][0]["my_cover"] is None
        response = await api.get("/api/trading-desk/giving", params=first["next"], headers=a)
        assert [row["id"] for row in response.json()["submissions"]] == ["unknown", "ended"]
        lookup = {row["id"]: row for row in response.json()["submissions"]}
        assert lookup["unknown"]["open_until"] is None and lookup["unknown"]["can_place_cover"] is None
        assert lookup["ended"]["my_cover"]["price_zar"] == 495000 and lookup["ended"]["can_place_cover"] is False
        other = await api.get("/api/trading-desk/giving", headers=b)
        assert not other.json()["submissions"]
        assert all(secret not in response.text + str(first) for secret in ("717171", "other-agent", "competitor"))
        assert (await db.users.find_one({"id": "ua"})).get("cover_visit_at") is None
        assert await db.cover_offers.count_documents({}) == 3

    run(monkeypatch, scenario)


def test_desk_and_history_lists_take_few_trips_and_match_give_cover(monkeypatch, sent):
    """Giving took 13 round trips and every standing car's photo, whatever page was asked for (#1444)."""
    monkeypatch.setenv("TRADING_DESK_ENABLED", "true")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        now = datetime.now(timezone.utc)
        at = [(now - timedelta(hours=h)).isoformat() for h in range(10)]
        template = {"dealer_id": "ub", "dealership_id": "DB", "status": "priced", "make_name": "VW", "tu_values_trade": 100000}
        await db.submissions.delete_many({})
        await db.submissions.insert_many([{**template, "id": f"g{i}", "created_at": at[i], "feed_days": 14 - i} for i in range(8)]
                                         + [{**template, "id": "own", "dealership_id": "DA", "created_at": at[0]},
                                            {**template, "id": "gone", "created_at": at[0], "retracted": True},
                                            {**template, "id": "sold", "created_at": at[0], "deal": {"done": True}}])
        mine = {"agent_user_id": "ua", "agent_dealership_id": "DA", "price_zar": 90000}
        await db.cover_offers.insert_many([
            {**mine, "id": "o1", "submission_id": "g1", "status": "active", "created_at": at[1]},
            {**mine, "id": "o2", "submission_id": "g2", "status": "declined", "created_at": at[2]},
            {**mine, "id": "o3", "submission_id": "g3", "status": "cancelled", "created_at": at[3]},
            {**mine, "id": "o4", "submission_id": "g4", "status": "declined", "agent_dealership_id": "former", "created_at": at[4]},
            {**mine, "id": "o5", "submission_id": "sold", "status": "active", "created_at": at[5]},
            {**mine, "id": "o6", "submission_id": "g1", "agent_user_id": "uz", "price_zar": 717171, "status": "active", "created_at": at[1]}])
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "g5", "declined_at": at[0]})
        await db.stored_documents.insert_one({"submission_id": "g0", "audience": "owner", "kind": "valuation"})

        async def get(path, trips, headers=a):
            (await api.get(path, headers=headers)).raise_for_status()  # its statements are prepared
            sent.clear()
            answer = (await api.get(path, headers=headers)).json()
            assert len(sent) == trips, sent
            return answer
        queue = (await get("/api/cover/submissions?queue_only=1", 4))["ids"]  # the fourth reads the saved marks (#1536)
        assert queue == [s["id"] for s in (await api.get("/api/cover/submissions", headers=a)).json()["submissions"]]
        assert queue == ["g2", "g3", "g4", "g0", "g6", "g7"]
        desk = await get("/api/trading-desk/giving", 6)
        # Ending soonest first; g4's declined cover was another dealership's, so it isn't this desk's to renew.
        assert [s["id"] for s in desk["submissions"]] == ["g7", "g6", "g3", "g2", "g1", "g0"]
        rows = {s["id"]: s for s in desk["submissions"]}
        assert {k: (v["my_cover"] or {}).get("id") for k, v in rows.items() if v["my_cover"]} == {"g1": "o1", "g2": "o2"}
        assert rows["g0"]["has_trust_report"] and not rows["g1"]["has_trust_report"] and rows["g0"]["tu_values_trade"] == 100000
        paged = await get("/api/trading-desk/giving?limit=2&offset=2", 6)
        assert [s["id"] for s in paged["submissions"]] == ["g3", "g2"] and paged["next"] == {"offset": 4}
        assert [s["id"] for s in (await get("/api/trading-desk/deadlines", 4))["submissions"]] == ["g1"]
        got = await get("/api/trading-desk/receiving", 3, b)
        top = next(s for s in got["submissions"] if s["id"] == "g1")["top"]
        assert top["amount"] == 717171 and next(s for s in got["submissions"] if s["id"] == "g2")["latest"]["dealer"] == "A Motors"
        home = await get("/api/cover/mine?all=1&activity=1&limit=4", 2)
        full = await get("/api/cover/mine?all=1&limit=4", 4)
        assert [s["my_cover"]["id"] for s in full["submissions"]] == ["o1", "o2", "o3", "o4"] == [s["my_cover"]["id"] for s in home["submissions"]]
        assert home["has_more"] and full["submissions"][0]["open_cover_count"] == 2 and "717171" not in str(full)
        assert [s["id"] for s in (await get("/api/cover/mine", 4))["submissions"]] == ["g1"]

    run(monkeypatch, scenario)


def test_rollout_and_feed_reads_follow_the_acting_dealership(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.setenv("TRADING_DESK_DEALERSHIPS", "DA,DB")

    from test_dealer_groups import acting, with_group

    async def scenario(api, tokens, db, group):
        from routes import trading_desk
        monkeypatch.setattr(trading_desk, "MY_CAP", 1)
        now = datetime.now(timezone.utc).isoformat()
        await db.submissions.update_many({}, {"$set": {"created_at": now}})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.cover_offers.insert_one({"id": "across-branches", "submission_id": "sub-c", "agent_user_id": "ua",
            "agent_dealership_id": "DB", "status": "active", "price_zar": 330000, "created_at": now})
        home, branch, all_branches = (acting(tokens["a"], key) for key in ("DA", "DB", "all"))
        receiving = "/api/trading-desk/receiving"
        giving = "/api/trading-desk/giving"
        assert (await api.get(receiving, headers=home)).json()["submissions"][0]["id"] == "sub-a"
        assert (await api.get(receiving, headers=branch)).json()["submissions"][0]["id"] == "sub-b"
        assert (await api.get(receiving, headers=all_branches)).json()["truncated"] is True
        assert (await api.get(giving, headers=home)).json()["submissions"] == []
        assert (await api.get(giving, headers=branch)).json()["submissions"][0]["my_cover"]["price_zar"] == 330000
        await db.cover_offers.insert_one({"id": "former-branch", "submission_id": "sub-c", "agent_user_id": "ua",
            "agent_dealership_id": "removed-branch", "status": "active", "price_zar": 222222, "created_at": now})
        for path in (giving, "/api/trading-desk/deadlines?all=1"):
            response = await api.get(path, headers=all_branches)
            assert response.status_code == 200 and "330000" in response.text and "222222" not in response.text
        assert (await api.get("/api/trading-desk/deadlines?all=1", headers=home)).json()["submissions"] == []
        monkeypatch.setenv("TRADING_DESK_DEALERSHIPS", "DB")
        assert (await api.get(receiving, headers=all_branches)).status_code == 404
        assert (await api.get(receiving, headers=branch)).status_code == 200
        monkeypatch.delenv("TRADING_DESK_ENABLED")
        assert (await api.get(receiving, headers=branch)).status_code == 404

    with_group(monkeypatch, scenario)


def test_unknown_versions_cannot_create_a_desk_price_change():
    from core.desk_cover_activity import cover_activity

    placed = "2026-12-01T10:00:00Z"
    _, change, complete = cover_activity({"created_at": placed, "updated_at": "2026-12-03T10:00:00Z",
        "price_zar": 435000, "history": [{"at": placed, "price_zar": 425000}, None]})
    assert change is None and not complete
