"""#1063 (owner, 14 December 2026): the dealer chooses how many days a car stays in the live feed when loading it, 1 to 30,
14 unless changed. A condition change that puts it back in the feed gives it the same days; a re-submit may change them."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR


def _ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def _older_release(monkeypatch):
    """Writes as a release from before the choice does: nothing is worked out. Returns the call that puts this one back."""
    import docstore
    worked_out = docstore.DERIVED["submissions"]
    monkeypatch.delitem(docstore.DERIVED, "submissions")
    return lambda: monkeypatch.setitem(docstore.DERIVED, "submissions", worked_out)


def test_the_days_are_chosen_on_loading_and_kept_or_changed_on_a_resubmit(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                          "company_info": {"company_name": "A Motors"}}})
        load = lambda path="", **days: api.post(f"/api/submissions{path}", headers=a, json={**CAR, **days})  # noqa: E731
        stored = lambda sid: db.submissions.find_one({"id": sid}, {"_id": 0, "feed_days": 1})  # noqa: E731
        assert (await stored((await load()).json()["id"]))["feed_days"] == 14
        assert [(await load(feed_days=n)).status_code for n in (0, 31, -7, 7.5, 7.0, "7", "soon", True, [7])] == [422] * 9
        assert [(await stored((await load(feed_days=n)).json()["id"]))["feed_days"] for n in (1, 30)] == [1, 30]
        features = (await api.get("/api/app-config")).json()["features"]
        assert features["feed_days"] is True  # the app offers the choice on this
        assert features["billing"] is False  # billing off in tests: managers' apps skip the account read (#924)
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
    from core import deals
    from routes import cover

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
        # Two cars this release knows as out of the feed, two it knows as in it. Then an older release (a deploy half
        # done, or a rollback) puts the first two back in, takes the others out, and writes cars of its own.
        await db.submissions.insert_many([
            {**car, "id": "back-7", "created_at": _ago(29), "feed_days": 7},
            {**car, "id": "back-21", "created_at": _ago(40), "cover_relisted_at": _ago(25), "feed_days": 21},
            {**car, "id": "gone-7", "created_at": _ago(2), "feed_days": 7},
            {**car, "id": "gone-21", "created_at": _ago(28), "cover_relisted_at": _ago(1), "feed_days": 21}])
        put_back = _older_release(monkeypatch)
        for sid, change in (("back-7", {"cover_relisted_at": _ago(6)}), ("back-21", {"cover_relisted_at": _ago(20)}),
                            ("gone-7", {"created_at": _ago(8)}), ("gone-21", {"cover_relisted_at": _ago(22)})):
            await db.submissions.update_one({"id": sid}, {"$set": change})
        await db.submissions.insert_many([
            {**car, "id": "old-in", "created_at": _ago(13)}, {**car, "id": "old-out", "created_at": _ago(15)},
            {**car, "id": "old-7-in", "created_at": _ago(6), "feed_days": 7}, {**car, "id": "old-7-out", "created_at": _ago(8), "feed_days": 7},
            {**car, "id": "old-21-in", "created_at": _ago(20), "feed_days": 21}, {**car, "id": "old-21-out", "created_at": _ago(22), "feed_days": 21},
            {**car, "id": "old-sent", "submitted_at": _ago(20), "feed_days": 21}])
        put_back()

        async def shown():
            rows = (await api.get("/api/cover/submissions", headers=a)).json()["submissions"]
            return {s["id"] for s in rows} - {"sub-b"}

        inside = {"short-in", "long-in", "plain-in", "old-in", "back-7", "back-21", "old-7-in", "old-21-in", "old-sent"}
        assert await shown() == inside
        found = await db.submissions.find(deals.in_feed_now(), {"_id": 0, "id": 1}).to_list(None)  # SQL alone agrees
        assert {s["id"] for s in found} - {"sub-a", "sub-b"} == inside
        monkeypatch.setattr(cover, "WAITING_CAP", len(inside))  # cars out of the feed, newer ones too, use up no row of the cap
        listing = (await api.get("/api/cover/submissions", headers=a)).json()
        assert len(listing["submissions"]) == len(inside) and listing["truncated"] is True  # sub-b is the one over
        monkeypatch.setattr(cover, "WAITING_CAP", 500)
        await deals.backfill_list_until()
        assert await shown() == inside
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
    from core.deals import auto_expire_pending_deal_outcomes

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DZ", "dealer_id": "ub", "status": "priced"}
        await db.submissions.insert_many([
            {**car, "id": "waits", "created_at": _ago(40), "cover_relisted_at": _ago(16), "feed_days": 21},
            {**car, "id": "over", "created_at": _ago(40), "cover_relisted_at": _ago(8), "feed_days": 7},
            {**car, "id": "reused", "created_at": _ago(40), "cover_relisted_at": _ago(20), "feed_days": 7}])
        put_back = _older_release(monkeypatch)  # relisted again yesterday, by an older release
        await db.submissions.update_one({"id": "reused"}, {"$set": {"cover_relisted_at": _ago(1)}})
        put_back()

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
        ago = lambda days: (now - timedelta(days=days)).isoformat()  # noqa: E731
        for sid, days, dates in (("long", 21, {}), ("plain", 14, {}),
                                 ("restarted", 7, {"created_at": ago(40), "cover_relisted_at": ago(1)}),
                                 ("restarted-over", 7, {"created_at": ago(40), "cover_relisted_at": ago(9)})):
            await db.submissions.insert_one({"id": sid, "dealership_id": "DZ", "status": "priced", "created_at": created,
                                             "feed_days": days, **dates})
            await db.cover_offers.insert_one({"id": f"c-{sid}", "submission_id": sid, "created_at": at(90), "updated_at": at(30), "price_zar": 120,
                                              "history": [{"at": at(90), "price_zar": 100}, {"at": at(60), "price_zar": 120}]})
        for month in (0, 1, 4):  # today's changes are the same whichever month is open
            result = await home.dashboard_summary(db, {"dealership_id": "DZ"}, now, month)
            assert {r["id"] for r in result["revisions"]} == {"long", "restarted"}, month

    run(monkeypatch, scenario)


def test_every_read_of_the_relist_date_reads_the_days_too():
    """core.deals works the feed out from both: a read with only one would fall back to 14 days without a sound."""
    from core import car_fields, deals
    from routes import cover, submissions
    from services import home_analytics
    for fields in (home_analytics.CAR_FIELDS, car_fields.DEAL, deals.LIST_DEPENDS, cover._LIST_FIELDS, submissions._LIST_FIELDS, submissions._BUCKET_FIELDS):
        assert {"cover_relisted_at", "feed_days"} <= set(fields)
