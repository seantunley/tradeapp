"""#799: Home's view status is idempotent and private to the viewing account and acting dealership."""
import asyncio

import docstore
import governance

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401 (skip without Postgres)


def test_cover_views_are_explicit_idempotent_and_private(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # as at server start
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.insert_many([{"id": "DC", "name": "C Motors"}, {"id": "DA2", "name": "A Branch"}])
        await db.dealer_groups.insert_one({"id": "GA", "name": "A Group", "dealership_ids": ["DA", "DA2"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "GA"}})
        await db.submissions.insert_one({
            "id": "car", "dealership_id": "DC", "status": "priced", "created_at": RECENT,
            "year": 2020, "make_name": "VW", "model_name": "Polo",
        })
        a, b = auth(tokens["a"]), auth(tokens["b"])
        branch = {**a, "X-Dealership-Id": "DA2"}
        all_dealers = {**a, "X-Dealership-Id": "all"}

        async def read(headers, worklist=True):
            response = await api.get("/api/cover/submissions", headers=headers, params={"worklist": int(worklist)})
            assert response.status_code == 200, response.text
            return {s["id"]: s for s in response.json()["submissions"]}

        async def version(headers):
            return (await api.get("/api/changes", headers=headers)).json()["version"]

        assert "viewed_before" not in (await read(a, worklist=False))["car"]
        assert (await read(a))["car"]["viewed_before"] is False
        assert (await api.get("/api/cover/submissions/car", headers=a)).status_code == 200
        assert (await read(a))["car"]["viewed_before"] is False  # reads and prefetches don't write
        assert (await read(b))["car"]["viewed_before"] is False
        before_a, before_b = await version(a), await version(b)
        assert before_a and before_b

        # Authorization is checked again on the explicit write.
        assert (await api.put("/api/cover/views/car")).status_code == 401
        assert (await api.put("/api/cover/views/missing", headers=a)).status_code == 404
        assert (await api.put("/api/cover/views/sub-b", headers=b)).status_code == 404
        assert (await api.put("/api/cover/views/car", headers=all_dealers)).status_code == 400
        assert await db.cover_vehicle_views.count_documents({}) == 0

        path = "/api/cover/views/car"
        replies = await asyncio.gather(*(api.put(path, headers=a) for _ in range(4)))
        assert all(r.status_code == 200 and r.json() == {"viewed": True} for r in replies)
        assert await db.cover_vehicle_views.count_documents({"user_id": "ua", "dealership_id": "DA"}) == 1
        assert await version(a) != before_a
        assert await version(b) == before_b
        assert (await read(a))["car"]["viewed_before"] is True
        assert (await read(branch))["car"]["viewed_before"] is False
        assert (await read(all_dealers))["car"]["viewed_before"] is True
        assert (await read(b))["car"]["viewed_before"] is False

        assert (await api.put(path, headers=branch)).status_code == 200
        assert (await read(branch))["car"]["viewed_before"] is True
        assert await db.cover_vehicle_views.count_documents({}) == 2

        # A view made for a dealership the user no longer reaches, or by someone else, never counts (#902 review).
        await db.submissions.insert_one({"id": "car2", "dealership_id": "DC", "status": "priced", "created_at": RECENT,
                                         "year": 2021, "make_name": "VW", "model_name": "Golf"})
        await db.cover_vehicle_views.insert_many([
            {"_id": "v1", "id": "v1", "user_id": "ua", "dealership_id": "DB", "submission_id": "car2"},
            {"_id": "v2", "id": "v2", "user_id": "ub", "dealership_id": "DA", "submission_id": "car2"}])
        assert {k: v["viewed_before"] for k, v in (await read(all_dealers)).items() if k.startswith("car")} == {"car": True, "car2": False}

        await db.cover_offers.insert_one({
            "id": "cover", "submission_id": "car", "agent_user_id": "ua", "agent_dealership_id": "DA",
            "status": "active", "price_zar": 100000, "created_at": RECENT,
        })
        assert "car" not in await read(a)  # placed covers leave the waiting worklist
        assert (await read(b))["car"]["viewed_before"] is False

    run(monkeypatch, scenario)


def test_a_large_group_reads_views_once_without_a_key_per_dealership_and_car(monkeypatch):
    """#902 review: 200 dealerships x 500 cars was 100,000 keys, built even for a user who had opened nothing."""
    async def scenario(api, tokens, db):
        from routes import cover
        keys = []
        real = cover._view_id
        monkeypatch.setattr(cover, "_view_id", lambda *a: keys.append(a) or real(*a))
        group, queue = [f"D{i}" for i in range(200)], [f"c{i}" for i in range(500)]
        await docstore.prepare(db, ["cover_vehicle_views"])
        empty = await cover._viewed("ua", group, queue)
        await db.cover_vehicle_views.insert_many([
            {"_id": f"x{i}", "id": f"x{i}", "user_id": u, "dealership_id": d, "submission_id": c} for i, (u, d, c) in enumerate([
                ("ua", "D7", "c1"), ("ua", "D8", "c1"), ("ua", "D199", "c499"), ("ua", "elsewhere", "c2"), ("ub", "D7", "c3"),
                ("ua", "D7", "not waiting")])])
        return empty, await cover._viewed("ua", group, queue), keys

    empty, seen, keys = run(monkeypatch, scenario)
    assert empty == set() and seen == {"c1", "c499"} and keys == []
