"""Month totals must match document semantics. Outcome images are opt-in and scoped."""
from datetime import datetime, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401


def test_month_counts_labels_and_lossless_fallback(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import stats
        start = datetime(2026, 11, 30, 22, tzinfo=timezone.utc)
        stamp = start.isoformat()
        assert await stats._month_totals(stamp) == (0, 0, [], 0, 0)
        await db.submissions.insert_many([
            {"status": "priced", "priced_at": stamp},
            {"status": "priced", "priced_at": "2026-11-30T21:59:59+00:00"},
            {"status": "priced", "priced_at": "2026-12-01T12:00:00.000001Z"},
            {"status": "pending", "priced_at": stamp},
        ])
        await db.report_orders.insert_many([
            {"type": kind, "name": name, "ordered_at": stamp}
            for kind, name in [("zz", "Old"), ("aa", "A"), ("aa", "A"), ("zz", "New"), (None, None)]
        ])
        await db.cover_offers.insert_many([{"created_at": stamp, "price_zar": x} for x in (23.7, 100, None, -1.8)])
        totals = await stats._month_totals(stamp)
        assert totals == await stats._month_documents(start)
        assert totals[0:2] == (2, 5) and totals[3:] == (4, 122)
        assert [r["name"] for r in totals[2]] == ["New", "A", "Unknown"]
        for invalid in ("2026-12-10T23:59:60+00:00", "2026-12-03T00:00:00+02:00", "2026-12-32T01:00:00Z"):
            await db.submissions.insert_one({"id": "legacy", "status": "priced", "priced_at": invalid})
            assert await stats._month_totals(stamp) is None, invalid
            await db.submissions.delete_one({"id": "legacy"})
        await db.cover_offers.insert_one({"created_at": stamp, "price_zar": "900"})
        assert await stats._month_totals(stamp) is None
        assert (await stats._month_documents(start))[4] == 1022
        assert (await api.get("/api/admin/stats/home-mtd", headers=auth(tokens["a"]))).status_code == 403
        assert (await api.get("/api/admin/stats/home-mtd", headers=auth(tokens["admin"]))).status_code == 200

    run(monkeypatch, scenario)


def test_outcome_reuse_requires_current_authorisation_and_matching_photo(monkeypatch):
    async def scenario(api, tokens, db):
        url = "/api/stats/deal-outcomes/list?snapshot=1"
        image = "data:image/jpeg;base64,YQ=="
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "priced_at": datetime.now(timezone.utc).isoformat(), "thumbnail": image}})
        headers = auth(tokens["b"])
        legacy = (await api.get(url, headers=headers)).json()["pending"][0]
        assert legacy["front_photo"] == image and "thumbnail_key" not in legacy
        headers["Accept"] = "application/json; thumbs=v1"
        first = (await api.get(url, headers=headers)).json()["pending"][0]
        headers["Accept"] += "." + first["thumbnail_key"]
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"done": True}}})
        moved = (await api.get(url, headers=headers)).json()
        assert not moved["pending"] and moved["deal_done"][0]["front_photo"] is None
        assert moved["deal_done"][0]["thumbnail_key"] == first["thumbnail_key"]
        denied = await api.get(url, headers={**headers, **auth(tokens["a"])})
        assert denied.json()["deal_done"] == []
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"thumbnail": image + "new"}})
        assert (await api.get(url, headers=headers)).json()["deal_done"][0]["front_photo"] == image + "new"

    run(monkeypatch, scenario)


def test_an_edited_car_counts_once_this_month(monkeypatch):
    """Review L26 (#1499). A car edited and sent again leaves its withdrawn first version behind, priced too, so the
    admin Overview counted both."""
    async def scenario(api, tokens, db):
        from routes import stats
        start = datetime(2026, 11, 30, 22, tzinfo=timezone.utc)
        stamp = start.isoformat()
        await db.submissions.insert_many([
            {"id": "first", "status": "priced", "priced_at": stamp, "retracted": True},
            {"id": "edited", "status": "priced", "priced_at": stamp, "retracted": False},
            {"id": "other", "status": "priced", "priced_at": stamp, "retracted": None}])
        assert (await stats._month_totals(stamp))[0] == 2
        assert (await stats._month_documents(start))[0] == 2

    run(monkeypatch, scenario)
