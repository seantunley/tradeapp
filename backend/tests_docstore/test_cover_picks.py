"""Give cover personal order, including matches outside the original read window."""
import pytest
from time import perf_counter
from test_api_core import RECENT, URL, auth, run
from core.cover_picks import rank, score


def test_mileage_edges_and_conflicts():
    votes = {"km0": 2, "km1": 1, "km2": -1, "km3": 1, "km4": 2}
    assert [rank({"mileage": n}, votes) for n in
            (None, -1, True, "10", 0, 49999, 50000, 99999, 100000, 149999, 150000, 199999, 200000, 400000)
            ] == [0, 0, 0, 0, 36, 36, 4, 4, -1, -1, 4, 4, 36, 36]
    assert score([2, 0, 0]) > score([2, 2, -1]) > score([2, -1, -1]) > score([1, 1, 1])
    assert score([1, -1, -1]) > 0 > score([-1, 0, 0])
    assert rank({"make_name": "SUV"}, {"suv": 2}) == 0


@pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
def test_personal_worklist(monkeypatch):
    async def scenario(api, tokens, db):
        path, put = "/api/cover/submissions?worklist=1&personal=1", "/api/cover/preferences"
        h, other = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        body = {"learning": True, "picks": {"volkswagen": 2, "km0": 2, "km1": 1, "ford": -1, "bakkie": 1}}
        assert (await api.put(put, headers=other, json=body)).status_code == 403
        for bad in [{"picks": {"ford": v}} for v in (True, 0, "2", 3)] + [
                {**body, "user_id": "ub"}, {"picks": {"unknown": 1}}]:
            assert (await api.put(put, headers=h, json=bad)).status_code == 422
        cars = [{"id": str(i), "dealership_id": "DB", "dealer_id": "ub", "status": "pending",
                 "created_at": RECENT, "make_name": "Toyota", "mileage": 60000} for i in range(510)]
        cars[499].update(make_name="FORD", mileage=20000)
        cars[502].update(make_name="VW", mileage=0, body_type="Bakkie")
        cars[505].update(dealership_id="DA", make_name="VW", mileage=0)
        cars[506].update(make_name="VW", mileage=0, retracted=True)
        cars[509].update(make_name="VW", mileage=0)
        await db.submissions.insert_many(cars)
        await db.cover_declines.insert_one({"submission_id": "509", "agent_user_id": "ua"})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Toyota"}})

        async def read():
            start = perf_counter()
            resp = await api.get(path, headers=h)
            resp.raise_for_status()
            print("worklist", len(resp.content), "bytes", round(1000 * (perf_counter() - start), 1), "ms")
            return resp.json()

        await read()
        plain = await read()
        assert plain["picks"] is None and "502" not in [s["id"] for s in plain["submissions"]]
        await db.cover_vehicle_views.insert_many([
            {"user_id": "ua", "dealership_id": "DA", "submission_id": str(i), "viewed_at": RECENT}
            for i in range(40)])
        assert (await api.put(put, headers=h, json=body)).json() == body
        page = await read()
        assert (await read())["submissions"][0]["id"] == "502"
        ids = [s["id"] for s in page["submissions"]]
        assert page["picks"] == body["picks"] and page["truncated"]
        assert ids[:2] == ["502", "499"] and not {"505", "506", "509"}.intersection(ids)
        assert "picks" not in (await api.get("/api/cover/submissions?worklist=1", headers=h)).json()
        assert "cover_picks" not in await db.users.find_one({"id": "ub"})
        assert (await api.put(put, headers=h, json={"picks": {}})).is_success
        assert (await read())["picks"] == {}
    run(monkeypatch, scenario)


@pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
def test_views_and_covers_learn_only_from_my_reachable_dealership(monkeypatch):
    async def scenario(api, tokens, db):
        h = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        path = "/api/cover/submissions?worklist=1&personal=1"

        async def save(learn, picks):
            response = await api.put("/api/cover/preferences", headers=h, json={"learning": learn, "picks": picks})
            response.raise_for_status()

        async def feed():
            result = await api.get(path, headers=h)
            result.raise_for_status()
            rows = result.json()["submissions"]
            return {c["id"]: c.get("preference_bonus", 0) for c in rows}

        await db.submissions.insert_many([
            {"id": sid, "make_name": make, "dealer_id": "ub", "dealership_id": "DB",
             "status": "pending", "created_at": RECENT}
            for sid, make in [("a", "Ford"), ("b", "Ford"), ("liked", "Ford"),
                              ("bid", "BMW"), ("other", "BMW"), ("target", "BMW")]])
        await save(True, {})
        for sid in ("a", "a"):
            (await api.put("/api/cover/views/" + sid, headers=h)).raise_for_status()
        assert (await feed())["liked"] == 0
        (await api.put("/api/cover/views/b", headers=h)).raise_for_status()
        assert (await feed())["liked"] == 2
        await db.cover_offers.insert_many([
            {"id": str(i), "agent_user_id": agent, "agent_dealership_id": dealer, "created_at": at,
             "submission_id": sid, "status": "active", "price_zar": 10000}
            for i, (agent, dealer, at, sid) in enumerate([
                ("ub", "DB", RECENT, "other"), ("ua", "DB", RECENT, "other"),
                ("ua", "DA", "2018-01-01", "sub-b"), ("ua", "DA", RECENT, "bid")])])
        page = await feed()
        assert page["target"] == 4 and next(iter(page)) == "target" and "bid" not in page
        await save(True, {"ford": 2, "bmw": -1})
        page = await feed()
        assert page["target"] == 4 and list(page)[-1] == "target"
        await save(False, {})
        assert not any((await feed()).values())
    run(monkeypatch, scenario)
