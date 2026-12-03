"""Give cover lists (#211, review #233): the "new since your last visit" baseline and the row caps."""
import asyncio
from datetime import datetime, timedelta, timezone

from test_api_core import URL, auth, run  # noqa: F401  (URL: the skip marker below)
import pytest

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def _naive(delta):
    return (datetime.now(timezone.utc) - delta).replace(tzinfo=None).isoformat()  # a legacy row: no timezone


def test_visit_baseline_reads_naive_legacy_times_and_two_clients_agree(monkeypatch):
    old = _naive(timedelta(hours=2))

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "cover_visit_last": old,
                                                          "cover_visit_prev": _naive(timedelta(days=3))}})
        h = auth(tokens["a"])
        both = await asyncio.gather(api.get("/api/cover/submissions?visit=1", headers=h),
                                    api.get("/api/cover/submissions?visit=1", headers=h))
        user = await db.users.find_one({"id": "ua"})
        # A naive "recent" visit (5 minutes ago) is still recent: no new visit starts.
        await db.users.update_one({"id": "ua"}, {"$set": {"cover_visit_last": _naive(timedelta(minutes=5))}})
        again = await api.get("/api/cover/submissions?visit=1", headers=h)
        return both, user, again, await db.users.find_one({"id": "ua"})

    both, user, again, after = run(monkeypatch, scenario)
    expected = datetime.fromisoformat(old).replace(tzinfo=timezone.utc).isoformat()
    assert [r.status_code for r in both] == [200, 200]
    assert [r.json()["last_visit_at"] for r in both] == [expected, expected]  # same baseline for both clients
    assert user["cover_visit_prev"] == expected  # the visit before was kept, not overwritten by the second client
    assert again.status_code == 200 and again.json()["last_visit_at"] == expected
    assert after["cover_visit_prev"] == expected


def test_lists_say_when_they_are_cut(monkeypatch):
    import routes.cover as cover
    monkeypatch.setattr(cover, "WAITING_CAP", 1)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        one = (await api.get("/api/cover/submissions", headers=h)).json()
        await db.submissions.insert_one({"id": "sub-b2", "reference": "TA-10", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "make_name": "VW", "model_name": "Golf",
                                         "created_at": "2026-11-02T00:00:00+00:00"})
        two = (await api.get("/api/cover/submissions", headers=h)).json()
        mine = (await api.get("/api/cover/mine", headers=h)).json()
        declined = (await api.get("/api/cover/declined-submissions", headers=h)).json()
        return one, two, mine, declined

    one, two, mine, declined = run(monkeypatch, scenario)
    assert one["truncated"] is False and [s["id"] for s in one["submissions"]] == ["sub-b"]
    assert two["truncated"] is True and two["limit"] == 1 and [s["id"] for s in two["submissions"]] == ["sub-b2"]
    assert mine["truncated"] is False and declined["truncated"] is False
