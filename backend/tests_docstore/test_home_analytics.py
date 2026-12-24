"""Home analytics through the authenticated route, plus deterministic SAST boundaries."""
import asyncio
from collections import Counter
from datetime import datetime, timedelta

from core.util import SAST
from services import home_analytics as home
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_home_read_capacity_and_cancellation():
    class Pool:
        idle = 2

        async def get(self):
            return self

        def get_idle_size(self):
            return self.idle

    async def scenario():
        pool = Pool()
        pool.client = pool._pool = pool
        order = []

        async def read():
            order.append("start")
            await asyncio.sleep(0)
            order.append("finish")
            return 1

        assert await home.read_pair(pool, read, read) == (1, 1)
        assert order == ["start", "start", "finish", "finish"]
        for transaction in (False, True):
            order.clear()
            pool.idle = 2 if transaction else 1
            token = home.docstore._TX_CONN.set(object() if transaction else None)
            try:
                await home.read_pair(pool, read, read)
            finally:
                home.docstore._TX_CONN.reset(token)
            assert order == ["start", "finish", "start", "finish"]

        started, ended = asyncio.Event(), asyncio.Event()

        async def slow():
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                ended.set()

        task = asyncio.create_task(home.read_pair(pool, read, slow))
        await asyncio.wait_for(started.wait(), 1)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        assert ended.is_set()

    asyncio.run(scenario())


def test_simultaneous_dashboard_visits_share_one_aggregate(monkeypatch):
    monkeypatch.setattr(home, "_make_cache", {})
    start = datetime(2026, 12, 1, tzinfo=SAST)

    class Leaderboard:
        reads = 0

        def find(self, query, fields):
            assert query["seeking_cover"] is True and "dealer_id" not in fields
            return self

        def limit(self, n):
            assert n == home.MAKE_LIMIT + 1
            return self

        async def to_list(self, n):
            self.reads += 1
            await asyncio.sleep(0)
            return [{"make_name": "Ford", "created_at": start.isoformat()}]

    async def scenario():
        db = Leaderboard()
        db.submissions = db
        results = await asyncio.gather(*(home._makes(db, start, start + timedelta(days=1)) for _ in range(5)))
        assert db.reads == 1 and results == [[{"name": "Ford", "count": 1}]] * 5
        monkeypatch.setattr(home, "MAKE_LIMIT", 0)
        home._make_cache.clear()
        assert await home._makes(db, start, start + timedelta(days=1)) is None
        assert await home._makes(db, start, start + timedelta(days=1)) is None
        assert db.reads == 2

    asyncio.run(scenario())


def test_postgres_twenty_thousand_cars_and_forty_thousand_offers(monkeypatch):
    """Real storage, private temporary test schema. Include setup in CI duration, never in the read timings."""
    from time import perf_counter

    monkeypatch.setattr(home, "_make_cache", {})

    async def scenario(api, tokens, db):
        from routes.cover import _LIST_FIELDS, _open_for_cover_query

        now = datetime.now(SAST)
        # Standalone clock for analytics, keeping every car inside the same reporting month.
        report_now = now.replace(day=17, hour=12, minute=0, second=0, microsecond=0)
        created = report_now - timedelta(days=1)
        for start in range(0, 20000, 1000):
            await db.submissions.insert_many([
                {"id": f"scale-{i}", "dealership_id": f"group-{i % 100}", "make_name": "Fixture",
                 "status": "pending", "seeking_cover": True, "created_at": created.isoformat()}
                for i in range(start, start + 1000)])
            await db.cover_offers.insert_many([
                {"id": f"offer-{i}-{agent}", "agent_user_id": f"agent-{agent}", "submission_id": f"scale-{i}",
                 "created_at": (created + timedelta(minutes=15 + agent)).isoformat(), "status": "active"}
                for i in range(start, start + 1000) for agent in (0, 1)])
        started = perf_counter()
        for dealer in ("group-0", "group-99"):
            result = await home.dashboard_summary(db, {"dealership_id": dealer}, report_now, 0)
            elapsed = perf_counter() - started
            assert not result["partial"]
            assert result["current"]["vehicles"] == 200
            assert result["current"]["average"] == 2
            assert result["current"]["first_minutes"] == 15
            assert result["makes"] == [{"name": "Fixture", "count": 20000}]
            print(f"Home {dealer} {elapsed * 1000:.1f} ms")
            started = perf_counter()
        # A skewed manager group beyond the former direct-read cap. The summary
        # includes all of its placements, not just the first batch of IDs.
        large = await home.dashboard_summary(db, {"dealership_id": {"$in": [f"group-{i}" for i in range(33)]}},
                                             report_now, 0)
        assert not large["partial"] and large["current"]["vehicles"] == 6600
        assert large["current"]["average"] == 2 and large["current"]["first_minutes"] == 15
        # Use the stock read's filter, projection and order with a deterministic clock.
        from core import deals

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return report_now.astimezone(tz)

        monkeypatch.setattr(deals, "datetime", Clock)
        allowed = _open_for_cover_query(["group-0", "DB"])
        started = perf_counter()
        cars = await db.submissions.find(allowed, _LIST_FIELDS).sort("created_at", -1).limit(501).to_list(501)
        print(f"Waiting first window {(perf_counter() - started) * 1000:.1f} ms")
        assert len(cars) == len({car["id"] for car in cars}) == 501
        assert all(car["dealership_id"] not in ("group-0", "DB") for car in cars)

    run(monkeypatch, scenario)


def test_twenty_thousand_cars_two_hundred_visits_and_skew(monkeypatch):
    """Exercise the real summary with bounded logical reads. This is not a PostgreSQL timing test."""
    now = datetime(2026, 12, 17, 12, tzinfo=SAST)
    created = (now - timedelta(days=1)).isoformat()
    placed = (now - timedelta(days=1) + timedelta(minutes=15)).isoformat()
    monkeypatch.setattr(home, "_make_cache", {})
    monkeypatch.setattr(home, "monotonic", lambda: 1.0)  # every visit in this test shares one cache interval

    class Cursor:
        def __init__(self, db, key, rows):
            self.db, self.key, self.rows = db, key, rows

        def limit(self, size):
            self.cap = size
            return self

        async def to_list(self, n):
            assert n == self.cap
            await asyncio.sleep(0)
            result = self.rows[:n]
            self.db.reads[self.key] += 1
            self.db.rows[self.key] += len(result)
            return result

    class Store:
        def __init__(self):
            self.submissions = self.cover_offers = self.client = self._pool = self
            self.reads, self.rows = Counter(), Counter()
            self.cars = [{"id": str(i), "created_at": created} for i in range(20000)]
            self.makes = [{"created_at": created, "make_name": "Ford"} for _ in self.cars]

        async def get(self):
            return self

        def get_idle_size(self):
            return 2

        def find(self, query, fields):
            if query.get("seeking_cover"):
                assert set(fields) == {"_id", "make_name", "created_at", "submitted_at"}
                return Cursor(self, "makes", self.makes)
            if "submission_id" in query:
                ids = query["submission_id"]["$in"]
                assert len(ids) == 200
                if "updated_at" in query:
                    changes = [{"submission_id": ids[0], "price_zar": 1100, "created_at": placed,
                                "updated_at": now.isoformat(), "history": [{"at": placed, "price_zar": 1000}]}]
                    return Cursor(self, "changes", changes)
                return Cursor(self, "offers", [{"submission_id": sid, "created_at": placed} for sid in ids for _ in range(2)])
            dealer = query["$and"][0]["dealership_id"]
            assert fields == home.CAR_FIELDS
            if dealer == "large":
                return Cursor(self, "cars", self.cars + [{"id": "over", "created_at": created}])
            start = int(dealer) * 200
            return Cursor(self, "cars", self.cars[start:start + 200])

    async def scenario():
        db = Store()
        for start in range(0, 200, 10):
            dealers = [str(n % 100) for n in range(start, start + 10)]
            visits = await asyncio.gather(*(home.dashboard_summary(db, {"dealership_id": dealer}, now, 0)
                                            for dealer in dealers))
            for dealer, result in zip(dealers, visits, strict=True):
                assert not result["partial"] and not result["revisions_partial"]
                assert result["makes"] == [{"name": "Ford", "count": 20000}]
                assert result["current"]["vehicles"] == 200 and result["current"]["average"] == 2
                assert result["current"]["first_minutes"] == 15
                assert [r["id"] for r in result["revisions"]] == [str(int(dealer) * 200)]
        assert db.reads == {"makes": 1, "cars": 200, "offers": 200, "changes": 200}
        assert db.rows == {"makes": 20000, "cars": 40000, "offers": 80000, "changes": 200}
        large = await home.dashboard_summary(db, {"dealership_id": "large"}, now, 0)
        assert large["partial"] and "current" not in large and "revisions" not in large
        assert db.reads == {"makes": 1, "cars": 201, "offers": 200, "changes": 200}
        assert db.rows["cars"] == 60001

    asyncio.run(scenario())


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


def test_dashboard_open_totals_and_followups_are_scoped_and_independent_of_preview(monkeypatch, sent):
    async def scenario(api, tokens, db):
        now = datetime.now(SAST)
        base = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "dealer_offer_zar": 90000,
                "created_at": (now - timedelta(hours=36)).isoformat(), "feed_days": 2}
        await db.submissions.insert_many([
            *[{**base, "id": f"open-{i}"} for i in range(55)],
            {**base, "id": "gap", "deal": {"dealer_offer_zar": 80000}},
            {**base, "id": "cleared", "deal": {"dealer_offer_zar": None}},
            {**base, "id": "foreign", "dealership_id": "DB"},
            {**base, "id": "withdrawn", "retracted": True},
            {**base, "id": "closed", "deal": {"done": False}},
            {**base, "id": "archived", "created_at": "2001-01-01T08:00:00Z"},
        ])
        await db.cover_offers.insert_many([
            {"id": sid, "agent_user_id": "ub", "submission_id": sid, "status": "active", "price_zar": 70000}
            for sid in ("gap", "cleared", "foreign")])
        path = "/api/submissions/my?dashboard=1&totals=1"
        assert (await api.get(path)).status_code == 401
        result = (await api.get(path, headers=auth(tokens["a"]))).json()
        counts = result["totals"]
        assert counts.pop("oldest") >= 36 * 3600000
        assert counts == dict(mine=57, listed=58, open=57, mineDue=57, calls=2, hasCover=2, needsCover=55, gaps=1, gapTotal=10000, waiting=55)
        ids = {r["id"] for r in result["submissions"]}
        assert "gap" in ids and "foreign" not in ids and len(ids) <= 57
        assert result["truncated"] == (len(ids) < 57)
        sent.clear()
        assert (await api.get(path, headers=auth(tokens["a"]))).status_code == 200
        assert len(sent) == 4, sent  # sign-in, every listed car, their covers, the rows shown (#1444)
        monkeypatch.setattr(home, "CAR_LIMIT", 4)
        assert "totals" not in (await api.get(path, headers=auth(tokens["a"]))).json()

    run(monkeypatch, scenario)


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
