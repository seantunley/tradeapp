"""Home analytics through the authenticated route, plus deterministic SAST boundaries."""
from datetime import datetime, timedelta

from core.util import SAST
from services import home_analytics as home
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_calendar_comparisons_and_revisions():
    now = datetime(2026, 3, 31, 12, tzinfo=SAST)
    current, previous = home._periods(now, 0)
    assert previous[1] == current[0] == datetime(2026, 3, 1, tzinfo=SAST)
    assert home._periods(now, 2)[1][0] == datetime(2025, 12, 1, tzinfo=SAST)
    today = now.replace(hour=0)
    start = "2026-03-30T21:59:59Z"
    raised = "2026-03-30T22:00:00Z"
    reduced = "2026-03-31T01:00:00Z"
    versions = [{"at": start, "price_zar": 100}, {"at": raised, "price_zar": 110}, {"at": reduced, "price_zar": 105}]
    cover = {"created_at": start, "updated_at": now.isoformat(), "price_zar": 105, "history": versions,
             "last_price_change": {"at": reduced, "previous": 110, "amount": 105}}
    events, incomplete = home._changes(cover, today, now)
    assert not incomplete
    assert list(events.values()) == [(100, 110), (110, 105)]
    assert home._changes({**cover, "history": versions[1:]}, today, now)[1]


def test_dashboard_is_scoped_and_only_shares_make_totals(monkeypatch):
    from routes import submissions

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 12, 12, tzinfo=SAST).astimezone(tz)

    monkeypatch.setattr(home, "_make_cache", {})

    async def scenario(api, tokens, db):
        path = "/api/dealer/home-analytics"
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        assert (await api.get(path)).status_code == 401
        # FastAPI reads each route's types on the first request: the fake clock waits until after it (#955)
        monkeypatch.setattr(submissions, "datetime", Clock)
        assert (await api.get(path, headers=auth(tokens["admin"]))).status_code == 403
        assert (await api.get(path + "?months_back=6", headers=a)).status_code == 422
        now = Clock.now(SAST)
        at = lambda minutes: (now - timedelta(minutes=minutes)).isoformat()  # noqa: E731
        base = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": at(120),
                "make_name": "Ford", "seeking_cover": True, "dealer_offer_zar": 987654}
        done = {"done": True, "buyer": {"kind": "cover"}, "sold_at": "2026-11-30T22:00:00Z"}
        await db.submissions.insert_many([
            {**base, "id": "sold", "created_at": "2026-09-01T15:00:00Z", "deal": done},
            {**base, "id": "open"}, {**base, "id": "lost", "deal": {"done": False, "updated_at": at(60)}},
            {**base, "id": "old", "retracted": True, "deal": done},
            {**base, "id": "other-branch", "dealership_id": "DB", "dealer_id": "ub", "make_name": "BMW", "deal": done},
            {**base, "id": "draft", "status": "draft", "deal": done},
        ])
        archived = {**base, "created_at": "2025-09-01T15:00:00Z", "seeking_cover": False}
        await db.submissions.insert_many([
            {**archived, "id": "first", "deal": {**done, "sold_at": "2026-11-12T22:00:00Z"}},
            {**archived, "id": "expired", "deal": {**done, "sold_at": "2026-11-12T21:59:59Z"}},
            {**archived, "id": "january", "deal": {**done, "sold_at": "2026-01-30T22:00:00Z"}},
            {**archived, "id": "foreign", "dealership_id": "DB", "dealer_id": "ub",
             "deal": {**done, "sold_at": "2026-11-29T15:00:00Z"}},
        ])
        await db.cover_offers.insert_many([
            {"id": "one", "submission_id": "open", "created_at": at(90), "updated_at": at(30),
             "price_zar": 120, "history": [{"at": at(90), "price_zar": 100}, {"at": at(60), "price_zar": 120}]},
            {"id": "other", "submission_id": "other-branch", "created_at": at(100), "updated_at": at(50),
             "price_zar": 400, "history": [{"at": at(100), "price_zar": 300}]},
        ])
        response = await api.get(path, headers=a)
        assert response.status_code == 200, response.text
        result = response.json()
        before = (await api.get("/api/changes", headers=a)).json()
        assert result["change_version"] and result["change_version"] == before["dealer_version"]
        from core import live_changes
        live_changes.bump({"queue", "d:DB", "u:ua"})
        after = (await api.get("/api/changes", headers=a)).json()
        assert after["version"] != before["version"] and after["dealer_version"] == before["dealer_version"]
        live_changes.bump({"d:DA"})
        assert (await api.get("/api/changes", headers=a)).json()["dealer_version"] != before["dealer_version"]
        assert result["makes"] == [{"name": "Ford", "count": 2}, {"name": "BMW", "count": 1}]
        assert "other-branch" not in response.text and "987654" not in response.text
        current = result["current"]
        assert current["daily"] == [1] + [0] * 11 and current["outcomes"] == 2
        assert [r["id"] for r in current["deals"]] == ["sold"]
        assert [r["id"] for r in current["earlier_deals"]] == ["first"]
        november = (await api.get(path + "?months_back=1", headers=a)).json()["current"]
        assert "earlier_deals" not in november
        assert [r["id"] for r in november["deals"]] == ["first", "expired"]
        march = await home.dashboard_summary(db, {"dealership_id": "DA"}, datetime(2026, 3, 1, tzinfo=SAST), 0)
        assert [r["id"] for r in march["current"]["earlier_deals"]] == ["january"]
        assert march["current"]["deals"] == [] and march["previous"]["daily"] == [0]
        assert current["first_minutes"] == 30 and current["average"] == 0.5
        assert [(r["id"], r["before"], r["after"]) for r in result["revisions"]] == [("open", 100, 120)]
        assert result["previous"]["average"] is None
        monkeypatch.setattr(home, "CAR_LIMIT", 1)
        incomplete = (await api.get(path, headers=a)).json()
        assert incomplete["partial"] and "current" not in incomplete

    run(monkeypatch, scenario)
