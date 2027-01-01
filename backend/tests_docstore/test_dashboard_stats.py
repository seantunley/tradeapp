"""Month totals must match document semantics. Outcome images are opt-in and scoped."""
from datetime import datetime, timedelta, timezone

from core.util import SAST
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
            {"status": "priced", "priced_at": 20261212}, {"status": "priced", "priced_at": None}, {"status": "priced"},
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
        for odd in ({"priced_at": [stamp]}, {"priced_at": stamp, "note": "a\x00b"}, {"priced_at": stamp, "status": ["priced"]}):
            await db.submissions.insert_one({"id": "legacy", "status": "priced", **odd})
            assert await stats._month_totals(stamp) is None, odd
            await db.submissions.delete_one({"id": "legacy"})
        await db.cover_offers.insert_many([{"created_at": 20261212, "price_zar": 5}, {"price_zar": 5}])
        assert await stats._month_totals(stamp) == totals
        await db.cover_offers.insert_one({"created_at": stamp, "price_zar": "900"})
        assert await stats._month_totals(stamp) is None
        assert (await stats._month_documents(start))[4] == 1022
        assert (await api.get("/api/admin/stats/home-mtd", headers=auth(tokens["a"]))).status_code == 403
        mtd = await api.get("/api/admin/stats/home-mtd", headers=auth(tokens["admin"]))
        period = mtd.json()["period"]  # labelled with the South African month it covers, not the one before (#1499)
        assert mtd.status_code == 200
        assert period["month"] == datetime.fromisoformat(period["start"]).astimezone(SAST).strftime("%Y-%m")

    run(monkeypatch, scenario)


def test_covers_of_30_days_add_up_as_the_stored_amounts_do(monkeypatch):
    """The sum is SQL (#1444). Each car's amount is its price, else the offer, else the offer in admin_pricing."""
    async def scenario(api, tokens, db):
        from routes import stats

        class NewYear(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2027, 1, 1, 12, tzinfo=timezone.utc).astimezone(tz)

        monkeypatch.setattr(stats, "datetime", NewYear)
        today = NewYear.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        day, million = (today - timedelta(days=3)).isoformat(), 1_000_000
        counted = [{"price": million}, {"price": 2.5 * million}, {"price": "4000000"}, {"price": True},
                   {"price": 0, "offer_to_dealer_zar": 8 * million}, {"price": None, "offer_to_dealer_zar": 0},
                   {"price": "", "admin_pricing": {"offer_to_dealer_zar": 16 * million}},
                   {"offer_to_dealer_zar": 32 * million, "admin_pricing": {"offer_to_dealer_zar": 1}},
                   {"price": 64 * million, "retracted": False, "note": "a\x00b"},
                   {"price": 128 * million, "priced_at": (today - timedelta(days=30)).isoformat()}]
        left_out = [{}, {"price": "about 5"}, {"price": [5]}, {"price": 0}, {"admin_pricing": [{"offer_to_dealer_zar": 5}]},
                    {"price": million, "retracted": True}, {"price": million, "status": "pending"},
                    {"price": million, "priced_at": today.isoformat()}, {"price": million, "priced_at": 20261222},
                    {"price": million, "priced_at": "20261222"},
                    {"price": million, "priced_at": "2026-12-15T99:00:00Z"},
                    {"price": million, "priced_at": (today - timedelta(days=31)).isoformat()}]
        await db.submissions.insert_many([{"id": f"c{n}", "status": "priced", "priced_at": day, **car}
                                          for n, car in enumerate([*counted[1:], *left_out])])
        url, headers = "/api/stats/covers-30d", auth(tokens["a"])
        few = (await api.get(url, headers=headers)).json()
        await db.submissions.insert_one({"id": "one-more", "status": "priced", "priced_at": day, **counted[0]})
        return few, (await api.get(url, headers=headers)).json(), (await api.get(url)).status_code

    few, full, signed_out = run(monkeypatch, scenario)
    assert few["total_zar"] is None and few["count"] == 9
    assert full["count"] == 10 and full["total_zar"] == 255_500_000 and signed_out == 401


def test_outcome_counts_are_those_of_the_cars_the_caller_may_see(monkeypatch):
    """The counts are SQL (#1444): every car for an admin, the dealership's and one's own for a dealer. A car past its
    days without an outcome is closed first, but never another dealership's."""
    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        fresh, old = now.isoformat(), (now - timedelta(days=40)).isoformat()
        home = {uid: (await db.users.find_one({"id": uid}))["dealership_id"] for uid in ("ua", "ub")}
        await db.submissions.delete_many({})
        cars = [{"deal": {"done": True, "sold": True}}, {"deal": {"done": True, "sold": "yes"}, "note": "a\x00b"},
                {"deal": {"done": False}}, {"deal": {"done": None}}, {"deal": None}, {}, {"deal": {"done": "true"}},
                {"status": "pending"}, {"status": "pending", "deal": {"done": False}}, {"status": None},
                {"retracted": True, "deal": {"done": True}}, {"retracted": "true"}, {"created_at": old},
                {"created_at": old, "cover_relisted_at": fresh}, {"created_at": old, "deal": {"done": True}}]
        await db.submissions.insert_many([
            {"id": f"{uid}{n}", "status": "priced", "created_at": fresh, "dealership_id": home[uid], "dealer_id": uid, **car}
            for uid in home for n, car in enumerate(cars)])
        await db.submissions.insert_many([{"id": "legacy", "status": "priced", "created_at": fresh, "dealer_id": "ua"},
                                          {"id": "nobody", "status": "priced", "created_at": fresh}])
        url = "/api/stats/deal-outcomes"
        out = {"a": (await api.get(url, headers=auth(tokens["a"]))).json()}
        out["b untouched"] = "deal" not in await db.submissions.find_one({"id": "ub12"})
        out["admin"] = (await api.get(url, headers=auth(tokens["admin"]))).json()
        out["admin again"] = (await api.get(url, headers=auth(tokens["admin"]))).json()
        out["closed"] = [(await db.submissions.find_one({"id": f"{uid}12"}))["deal"]["done"] for uid in home]
        return out

    out = run(monkeypatch, scenario)
    assert out["a"] == {"pending": 8, "deal_done": 3, "no_deal": 3, "sold": 1, "total": 14} and out["b untouched"]
    assert out["admin"] == out["admin again"] == {"pending": 16, "deal_done": 6, "no_deal": 6, "sold": 2, "total": 28}
    assert out["closed"] == [False, False]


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


def test_the_admin_covers_list_refuses_text_that_is_no_date(monkeypatch):
    """Review (#1499). Ten characters that weren't a date failed with a 500; other text quietly listed the wrong covers."""
    async def scenario(api, tokens, db):
        await db.cover_offers.insert_many([{"id": f"c{day}", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000,
                                            "status": "active", "created_at": f"2026-12-{day}T10:00:00+00:00"} for day in (10, 11, 12)])

        async def ask(**dates):
            r = await api.get("/api/admin/covers", headers=auth(tokens["admin"]), params=dates)
            return [c["id"] for c in r.json()["covers"]] if r.status_code == 200 else (r.status_code, r.json()["detail"])
        return ([await ask(**{key: bad}) for key in ("from", "to") for bad in ("2026-13-45", "not a date", "9999-12-31")],
                await ask(**{"from": "2026-12-11"}), await ask(to="2026-12-11"), await ask(to="2026-12-11T09:00:00+00:00"))

    bad, since, until, before = run(monkeypatch, scenario)
    assert bad == [(400, "Use a date such as 2026-12-31.")] * 6
    assert (since, until, before) == (["c12", "c11"], ["c11", "c10"], ["c10"])
