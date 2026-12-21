"""Bounded Home ranking, placement and Give Cover viewer reads."""
from datetime import datetime, timedelta

import pytest

from core.util import SAST
from services import home_analytics as home
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="Requires disposable PostgreSQL")


def test_make_pairs_keep_original_spelling_scope_and_cap(monkeypatch):
    async def scenario(api, tokens, db):
        start = datetime(2026, 12, 1, tzinfo=SAST)
        stop = start + timedelta(days=4)
        when = start.isoformat()
        await db.submissions.insert_many([
            {"id": str(i), "seeking_cover": True, "make_name": "  VW  ", "created_at": when, **extra}
            for i, extra in enumerate([
                {}, {}, {"make_name": "vw"}, {"created_at": None, "submitted_at": when},
                {"status": "draft"}, {"retracted": True}, {"seeking_cover": False},
                {"created_at": stop.isoformat()}, {"created_at": "2026-11-30T21:59:59Z"},
                {"created_at": "2026-10-01T00:00:00Z", "submitted_at": when},
            ])])
        expected = [{"name": "VW", "count": 4}]
        for cap, result in [(6, expected), (5, None)]:
            monkeypatch.setattr(home, "_make_cache", {})
            monkeypatch.setattr(home, "MAKE_LIMIT", cap)
            assert await home._read_makes(db, start, stop) == result
        # A legacy array forces the original, lossless matcher.
        await db.submissions.insert_one({"id": "legacy", "seeking_cover": [True], "make_name": "vw", "created_at": when})
        monkeypatch.setattr(home, "_make_cache", {})
        monkeypatch.setattr(home, "MAKE_LIMIT", 7)
        assert await home._read_makes(db, start, stop) == [{"name": "VW", "count": 5}]

    run(monkeypatch, scenario)


def test_scoped_offers_and_personal_window(monkeypatch):
    async def scenario(api, tokens, db):
        await db.cover_offers.insert_many([
            {"id": str(i), "submission_id": sid, "created_at": "2026-12-10", "updated_at": "2026-12-12",
             "agent_user_id": "third", "price_zar": 1000 + i}
            for i, sid in enumerate(("x", "y", "x", "x", "x\x00"))])
        assert len(await home._scope_offers(db, ["x", "x"], 5)) == 3
        rows = await home._scope_offers(db, ["x"], 1, updated={"$gte": "2026-12-11", "$lt": "2026-12-13"})
        assert [r["price_zar"] for r in rows] == [1000, 1002]
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        headers = auth(tokens["a"])
        path = "/api/cover/submissions?worklist=1&personal=1&window=40"
        before = (await api.get(path, headers=headers)).json()["submissions"]
        assert len(before) == 1 and before[0]["viewed_before"] is False
        assert (await api.put("/api/cover/views/sub-b", headers=headers)).status_code == 200
        after = (await api.get(path, headers=headers)).json()["submissions"]
        assert len(after) == 1 and after[0]["viewed_before"] is True

    run(monkeypatch, scenario)
