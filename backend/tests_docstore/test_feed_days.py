"""#1063 (owner, 14 December 2026): the dealer chooses how many days a car stays in the live feed when loading it, 1 to 30,
14 unless changed. A condition change that puts it back in the feed gives it the same days; a re-submit may change them."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR


def _ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def test_the_days_are_chosen_on_loading_and_kept_or_changed_on_a_resubmit(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                          "company_info": {"company_name": "A Motors"}}})
        load = lambda path="", **days: api.post(f"/api/submissions{path}", headers=a, json={**CAR, **days})  # noqa: E731
        stored = lambda sid: db.submissions.find_one({"id": sid}, {"_id": 0, "feed_days": 1})  # noqa: E731
        assert (await stored((await load()).json()["id"]))["feed_days"] == 14
        assert [(await load(feed_days=n)).status_code for n in (0, 31, 7.5, "soon")] == [422] * 4
        sid = (await load(feed_days=21)).json()["id"]
        mine = next(s for s in (await api.get("/api/submissions/my", headers=a)).json()["submissions"] if s["id"] == sid)
        assert datetime.fromisoformat(mine["feed_until"]) - datetime.fromisoformat(mine["created_at"]) == timedelta(days=21)

        for days, kept in (({}, 21), ({"feed_days": 5}, 5)):  # an app that doesn't send them keeps the car's own
            await db.submissions.update_one({"id": sid}, {"$set": {"status": "priced", "priced_at": _ago(0)}})
            again = await load(f"/{sid}/resubmit", **days)
            assert again.status_code == 200, again.text
            sid = again.json()["id"]
            assert (await stored(sid))["feed_days"] == kept

    run(monkeypatch, scenario)


def test_the_feed_follows_each_cars_own_days(monkeypatch):
    import docstore
    from core import deals

    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "pending", "make_name": "VW"}
        await db.submissions.insert_many([
            {**car, "id": "short-in", "created_at": _ago(6), "feed_days": 7},
            {**car, "id": "short-out", "created_at": _ago(8), "feed_days": 7},
            {**car, "id": "long-in", "created_at": _ago(20), "feed_days": 21},
            {**car, "id": "long-out", "created_at": _ago(22), "feed_days": 21},
            {**car, "id": "plain-in", "created_at": _ago(13)}, {**car, "id": "plain-out", "created_at": _ago(15)},
            {**car, "id": "no-date", "feed_days": 21}, {**car, "id": "bad", "created_at": _ago(15), "feed_days": 99}])
        # written by a release from before this one: no stored end, judged by its dates
        worked_out = docstore.DERIVED["submissions"]
        monkeypatch.delitem(docstore.DERIVED, "submissions")
        await db.submissions.insert_many([{**car, "id": "old-in", "created_at": _ago(13)},
                                          {**car, "id": "old-out", "created_at": _ago(15)}])
        monkeypatch.setitem(docstore.DERIVED, "submissions", worked_out)

        async def shown():
            rows = (await api.get("/api/cover/submissions", headers=a)).json()["submissions"]
            return {s["id"] for s in rows} - {"sub-b"}

        inside = {"short-in", "long-in", "plain-in", "old-in"}
        assert await shown() == inside
        found = await db.submissions.find(deals.in_feed_now(), {"_id": 0, "id": 1}).to_list(None)  # SQL alone agrees
        assert {s["id"] for s in found} - {"sub-a", "sub-b"} == inside
        await deals.backfill_list_until()
        assert await shown() == inside
        assert (await db.submissions.find_one({"id": "old-in"}))["feed_ends_at"]
        give = lambda sid: api.post(f"/api/submissions/{sid}/covers", headers=a, json={"price_zar": 100000})  # noqa: E731
        assert (await give("long-in")).status_code == 200 and (await give("short-out")).status_code == 409

        # A condition change cancels the cover and puts the car back in the feed for its own 21 days, not 14.
        change = {"revision": 0, "overall_condition": "Fair"}
        asked = (await api.patch("/api/submissions/long-in/condition", headers=b, json=change)).json()["detail"]
        back = await api.patch("/api/submissions/long-in/condition", headers=b, json={**change, "confirm_covers": asked["token"]})
        assert back.status_code == 200, back.text
        left = datetime.fromisoformat(back.json()["feed_until"]) - datetime.now(timezone.utc)
        assert timedelta(days=20, hours=23) < left <= timedelta(days=21)
        detail = (await api.get("/api/cover/submissions/long-in", headers=a)).json()
        assert detail["can_place_cover"] is True and detail["feed_until"] == back.json()["feed_until"]

    run(monkeypatch, scenario)


def test_the_automatic_no_deal_waits_for_the_cars_own_days(monkeypatch):
    import docstore
    from core.deals import auto_expire_pending_deal_outcomes

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DZ", "dealer_id": "ub", "status": "priced"}
        await db.submissions.insert_many([
            {**car, "id": "waits", "created_at": _ago(40), "cover_relisted_at": _ago(16), "feed_days": 21},
            {**car, "id": "over", "created_at": _ago(40), "cover_relisted_at": _ago(8), "feed_days": 7},
            {**car, "id": "reused", "created_at": _ago(40), "cover_relisted_at": _ago(20), "feed_days": 7}])
        # relisted yesterday by an older release, which left the stored end behind: never closed on that old end
        worked_out = docstore.DERIVED["submissions"]
        monkeypatch.delitem(docstore.DERIVED, "submissions")
        await db.submissions.update_one({"id": "reused"}, {"$set": {"cover_relisted_at": _ago(1)}})
        monkeypatch.setitem(docstore.DERIVED, "submissions", worked_out)

        await auto_expire_pending_deal_outcomes({"dealership_id": "DZ"})
        closed = await db.submissions.find({"deal.done": False}, {"_id": 0, "id": 1}).to_list(None)
        assert {s["id"] for s in closed} == {"over"}

    run(monkeypatch, scenario)


def test_home_counts_todays_changes_on_a_car_still_in_a_longer_feed(monkeypatch):
    from core.util import SAST
    from services import home_analytics as home

    async def scenario(api, tokens, db):
        now = datetime(2026, 12, 12, 12, tzinfo=SAST)
        at = lambda minutes: (now - timedelta(minutes=minutes)).isoformat()  # noqa: E731
        created = (now - timedelta(days=18)).isoformat()
        for sid, days in (("long", 21), ("plain", 14)):
            await db.submissions.insert_one({"id": sid, "dealership_id": "DZ", "status": "priced", "created_at": created, "feed_days": days})
            await db.cover_offers.insert_one({"id": f"c-{sid}", "submission_id": sid, "created_at": at(90), "updated_at": at(30), "price_zar": 120,
                                              "history": [{"at": at(90), "price_zar": 100}, {"at": at(60), "price_zar": 120}]})
        result = await home.dashboard_summary(db, {"dealership_id": "DZ"}, now, 0)
        assert [r["id"] for r in result["revisions"]] == ["long"]

    run(monkeypatch, scenario)


def test_every_read_of_the_relist_date_reads_the_days_too():
    """core.deals works the feed out from both: a read with only one would fall back to 14 days without a sound."""
    from core import car_fields, deals
    from routes import cover, submissions
    for fields in (car_fields.DEAL, deals.LIST_DEPENDS, cover._LIST_FIELDS, submissions._LIST_FIELDS, submissions._BUCKET_FIELDS):
        assert {"cover_relisted_at", "feed_days"} <= set(fields)
