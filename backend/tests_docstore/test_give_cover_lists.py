"""Give cover lists (#211, review #233): the "new since your last visit" baseline and the row caps."""
import asyncio
import json
from datetime import datetime, timedelta, timezone

from test_api_core import RECENT, URL, auth, run  # noqa: F401  (URL: the skip marker below)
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


def test_lists_hold_only_cars_open_for_cover_and_closed_ones_use_no_cap(monkeypatch):
    """Review #233: Waiting and Declined use core.deals.open_for_cover, before the cap. A closed (deal done),
    retracted, archived (priced over 30 days ago) or re-submitting car is not listed and takes no row of the cap."""
    import routes.cover as cover
    monkeypatch.setattr(cover, "WAITING_CAP", 1)
    now = datetime.now(timezone.utc)
    recent, old = (now - timedelta(hours=1)).isoformat(), (now - timedelta(days=40)).isoformat()
    base = {"dealership_id": "DB", "dealer_id": "ub", "make_name": "VW", "model_name": "Polo", "created_at": recent}
    closed = [
        {**base, "id": "done", "status": "priced", "deal": {"done": True}},
        {**base, "id": "nodeal", "status": "priced", "deal": {"done": False}},
        {**base, "id": "retracted", "status": "pending", "retracted": True},
        {**base, "id": "aged", "status": "priced", "created_at": old},
        {**base, "id": "resubmit", "status": "pending", "resubmit_in_progress": "sub-new"},
    ]

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_many([dict(c) for c in closed] + [{**base, "id": "open-priced", "status": "priced",
                                                                        "created_at": (now - timedelta(hours=2)).isoformat()}])  # newer than sub-b
        h = auth(tokens["a"])
        waiting = (await api.get("/api/cover/submissions", headers=h)).json()
        await db.cover_declines.insert_many([{"agent_user_id": "ua", "submission_id": c["id"], "declined_at": recent}
                                             for c in closed] + [{"agent_user_id": "ua", "submission_id": "sub-b",
                                                                  "declined_at": recent}])
        declined = (await api.get("/api/cover/declined-submissions", headers=h)).json()
        return waiting, declined

    waiting, declined = run(monkeypatch, scenario)
    # Five newer closed cars, cap 1: the newest open car is still listed.
    assert [s["id"] for s in waiting["submissions"]] == ["open-priced"]
    assert waiting["truncated"] is True  # open-priced and sub-b are both open: the cap of 1 cuts the list
    assert [s["id"] for s in declined["submissions"]] == ["sub-b"]


def test_lists_say_when_they_are_cut(monkeypatch):
    import routes.cover as cover
    monkeypatch.setattr(cover, "WAITING_CAP", 1)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        one = (await api.get("/api/cover/submissions", headers=h)).json()
        await db.submissions.insert_one({"id": "sub-b2", "reference": "TA-10", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "make_name": "VW", "model_name": "Golf",
                                         "created_at": datetime.now(timezone.utc).isoformat()})  # newer than sub-b
        two = (await api.get("/api/cover/submissions", headers=h)).json()
        mine = (await api.get("/api/cover/mine", headers=h)).json()
        declined = (await api.get("/api/cover/declined-submissions", headers=h)).json()
        return one, two, mine, declined

    one, two, mine, declined = run(monkeypatch, scenario)
    assert one["truncated"] is False and [s["id"] for s in one["submissions"]] == ["sub-b"]
    assert two["truncated"] is True and two["limit"] == 1 and [s["id"] for s in two["submissions"]] == ["sub-b2"]
    assert mine["truncated"] is False and declined["truncated"] is False


def test_list_rows_carry_the_trade_and_retail_values_and_a_count_of_standing_covers(monkeypatch):
    """#615: Give cover's table shows each car's TransUnion trade and retail values and how many covers stand on it,
    the agent's own included. Declined covers don't count, and no other agent's price or name is in the row."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"tu_values_trade": 250000, "tu_values_retail": 290000}})
        await db.submissions.insert_one({"id": "sub-c", "reference": "TA-11", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "make_name": "VW", "model_name": "Golf",
                                         "created_at": RECENT})
        offer = {"agent_user_id": "uz", "price_zar": 123457, "created_at": RECENT, "updated_at": RECENT}
        await db.cover_offers.insert_many([
            {**offer, "id": "c1", "submission_id": "sub-c", "status": "active"},
            {**offer, "id": "c2", "submission_id": "sub-c"},  # a cover from before statuses: standing
            {**offer, "id": "c3", "submission_id": "sub-c", "status": "declined"},
            {**offer, "id": "c4", "submission_id": "sub-b", "status": "declined"},
        ])
        h = auth(tokens["a"])
        waiting = (await api.get("/api/cover/submissions", headers=h)).json()["submissions"]
        await api.post("/api/submissions/sub-c/covers", headers=h, json={"price_zar": 240000})
        given = (await api.get("/api/cover/mine", headers=h)).json()["submissions"]
        return waiting, given

    waiting, given = run(monkeypatch, scenario)
    rows = {s["id"]: s for s in waiting}
    assert (rows["sub-b"]["tu_values_trade"], rows["sub-b"]["tu_values_retail"]) == (250000, 290000)
    assert rows["sub-b"]["open_cover_count"] == 0 and rows["sub-c"]["open_cover_count"] == 2
    assert [(s["id"], s["open_cover_count"]) for s in given] == [("sub-c", 3)]  # the agent's own cover counts too
    assert "123457" not in json.dumps(waiting + given) and "uz" not in json.dumps(waiting + given)


def test_received_cover_batch_reuses_individual_access_and_limits(monkeypatch):
    """Owners receive the same rows; another ordinary dealer cannot read them through a batch."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": False, "is_pricing_agent": False}})
        owner = auth(tokens["b"])
        other = auth(tokens["a"])
        single = await api.get("/api/submissions/sub-b/covers", headers=owner)
        batch = await api.get("/api/cover/received-batch?ids=sub-b&ids=sub-b&ids=missing", headers=owner)
        denied_single = await api.get("/api/submissions/sub-b/covers", headers=other)
        denied = await api.get("/api/cover/received-batch?ids=sub-b", headers=other)
        too_many = await api.get("/api/cover/received-batch?" + "&".join("ids=sub-b" for _ in range(13)), headers=owner)
        return single, batch, denied_single, denied, too_many

    single, batch, denied_single, denied, too_many = run(monkeypatch, scenario)
    assert single.status_code == batch.status_code == 200
    assert batch.json()["rows"] == [{"submission_id": "sub-b", "covers": single.json()["covers"]}]
    assert denied_single.status_code == 403
    assert denied.status_code == 200 and denied.json()["rows"] == []
    assert too_many.status_code == 422
