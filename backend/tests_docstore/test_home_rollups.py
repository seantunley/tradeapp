"""Revision and scope fences, refresh bounds, and expanded Home calculations."""
import asyncio
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

from core.util import SAST
from services import home_analytics as home, home_rollups as rollups

NOW = datetime(2026, 12, 17, 12, tzinfo=SAST)


class _Pool:
    def __init__(self):
        self.client = self._pool = self
        self.idle = 2

    async def get(self):
        return self

    def get_idle_size(self):
        return self.idle


def test_rollup_scope_revision_clock_reconciliation_and_shutdown():
    async def scenario():
        db = _Pool()
        version = AsyncMock(return_value="initial")
        builds = []

        async def compute(db, scope, now, offset, *, expanded=False):
            builds.append((scope, now, offset, expanded))
            await asyncio.sleep(0)
            return {"vehicle": [len(builds)]}

        scope = {"$or": [{"dealership_id": {"$in": ["one", "two"]}}, {"dealer_id": "A"}]}

        async def read(query=scope, now=NOW, offset=0):
            return await home.dashboard_summary(db, query, now, offset)

        with patch.object(rollups.scale_store, "enabled", return_value=True), \
                patch.object(rollups.live_changes, "rollup_version", version), \
                patch.object(home, "_compute", compute):
            values = await asyncio.gather(*(read() for _ in range(10)))
            assert len(builds) == 1 and builds[0][-1]
            values[0]["vehicle"].clear()
            assert (await read())["vehicle"] == [1]
            assert (await read({"$or": [scope["$or"][0], {"dealer_id": "B"}]}))["vehicle"] == [2]
            assert (await read({"$or": [{"dealership_id": "one"}, {"dealer_id": "A"}]}))["vehicle"] == [3]
            assert (await read(offset=1))["vehicle"] == [4]
            store = rollups._state.get()
            version.return_value = "write"
            db.idle = 1
            await store.reconcile(NOW)
            assert len(builds) == 4
            db.idle = 2
            await store.reconcile(NOW)
            assert len(builds) == 5  # only the repeated scope
            assert (await read())["vehicle"] == [5]
            version.return_value = "another-write"
            assert (await read())["vehicle"] == [6]
            entry = next(reversed(store.entries.values()))
            entry.saved -= rollups.MAX_AGE
            assert (await read())["vehicle"] == [7]
            version.return_value = None
            assert (await read())["vehicle"] == [8] and entry.body is None
            version.side_effect = ["before", "during"]
            assert (await read())["vehicle"] == [9] and entry.body is None
            version.side_effect = None
            version.return_value = "during"
            assert (await read())["vehicle"] == [10]
            assert (await read(now=NOW + timedelta(days=1)))["vehicle"] == [11]
            token = home.docstore._TX_CONN.set(object())
            try:
                assert (await read())["vehicle"] == [12] and not builds[-1][-1]
            finally:
                home.docstore._TX_CONN.reset(token)
            worker = store.worker
            await rollups.close()
            assert worker.done() and not store.entries

    asyncio.run(scenario())


def test_expanded_summary_twenty_thousand_matching_cars_and_forty_thousand_offers():
    listed = (NOW - timedelta(hours=2)).isoformat()
    placed = (NOW - timedelta(hours=1)).isoformat()

    class Cursor:
        def __init__(self, rows):
            self.rows = rows

        def limit(self, n):
            self.limit_n = n
            return self

        async def to_list(self, n):
            assert self.limit_n == n
            return self.rows[:n]

    class Store(_Pool):
        many_offers = False
        changed = False

        def __init__(self):
            super().__init__()
            self.submissions = self.cover_offers = self
            self.reads = 0

        def find(self, query, fields):
            self.reads += 1
            if query.get("seeking_cover"):
                return Cursor([])
            if "submission_id" in query:
                ids = query["submission_id"]["$in"]
                assert len(ids) == 5000
                if "updated_at" in query:
                    if self.changed:
                        return Cursor([{"submission_id": ids[0], "price_zar": 1100, "created_at": placed,
                                       "updated_at": NOW.isoformat(), "history": [{"at": placed, "price_zar": 1000}]}])
                    return Cursor([])
                if self.many_offers:
                    return Cursor([{"submission_id": ids[0], "created_at": placed}] * 25001)
                return Cursor([{"submission_id": sid, "created_at": placed} for sid in ids for _ in range(2)])
            assert query["$and"][0] == {"dealership_id": "large"}
            return Cursor([{"id": str(i), "created_at": listed} for i in range(20000)])

    async def scenario():
        db = Store()
        with patch.object(rollups.scale_store, "enabled", return_value=True), \
                patch.object(rollups.live_changes, "rollup_version", AsyncMock(return_value="stable")), \
                patch.object(home, "_make_cache", {}):
            for _ in range(2):
                result = await home.dashboard_summary(db, {"dealership_id": "large"}, NOW, 0)
                assert not result["partial"] and not result["revisions_partial"]
                assert result["current"]["vehicles"] == 20000
                assert result["current"]["average"] == 2 and result["current"]["first_minutes"] == 60
                assert db.reads == 10
            await rollups.close()
            # A limit applies across batches. Never return understated averages.
            db.many_offers = True
            result = await home._compute(db, {"dealership_id": "large"}, NOW, 0, expanded=True)
            assert result["partial"] and "current" not in result
            db.many_offers = False
            db.changed = True
            with patch.object(home, "COVER_LIMIT", 1):
                result = await home._compute(db, {"dealership_id": "large"}, NOW, 0, expanded=True)
                assert not result["partial"] and result["revisions_partial"]
                assert len(result["revisions"]) == 1 and result["current"]["vehicles"] == 20000

    asyncio.run(scenario())


def test_year_boundary_offsets_and_bounded_memory():
    before = datetime(2026, 12, 31, 23, 59, 59, tzinfo=SAST)
    after = before + timedelta(seconds=1)

    class Empty(_Pool):
        def __init__(self):
            super().__init__()
            self.submissions = self
            self.scoped_reads = 0

        def find(self, query, fields):
            if "$and" in query:
                self.scoped_reads += 1
            return self

        def limit(self, n):
            return self

        async def to_list(self, n):
            return []

    async def scenario():
        db = Empty()
        scope = {"dealer_id": "one"}
        with patch.object(rollups.scale_store, "enabled", return_value=True) as enabled, \
                patch.object(rollups.live_changes, "rollup_version", AsyncMock(return_value="stable")), \
                patch.object(home, "_make_cache", {}), patch.object(rollups, "MAX_SCOPES", 2):
            december = await home.dashboard_summary(db, scope, before, 0)
            assert december["day"] == "2026-12-31" and december["month"] == "2026-12"
            january = await home.dashboard_summary(db, scope, after, 0)
            assert january["day"] == "2027-01-01" and january["month"] == "2027-01"
            assert len(january["current"]["daily"]) == 1
            history = await home.dashboard_summary(db, scope, after, 1)
            assert history["day"] == "2027-01-01" and history["month"] == "2026-12"
            assert len(history["current"]["daily"]) == 31 and len(history["previous"]["daily"]) == 30
            assert len(rollups._state.get().entries) == 2
            assert await home.dashboard_summary(db, scope, after, 1) == history and db.scoped_reads == 3
            with patch.object(rollups, "MAX_BYTES", 1):
                for _ in range(2):
                    assert await home.dashboard_summary(db, scope, after, 2) != history
                assert db.scoped_reads == 5
            enabled.return_value = False
            assert await home.dashboard_summary(db, scope, after, 1) == history and db.scoped_reads == 6
            await rollups.close()

    asyncio.run(scenario())
