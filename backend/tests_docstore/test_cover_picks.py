"""Give cover personal order, including matches outside the original read window."""
import asyncio
from time import perf_counter
from unittest.mock import AsyncMock

import pytest
from test_api_core import RECENT, URL, auth, run
from core.cover_picks import rank, score


async def catalogue(monkeypatch, db):
    from routes import vehicles
    monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
    monkeypatch.setattr(vehicles, "db", db)
    await db.vehicle_specs.insert_many([
        {"make": name, "model": "One"}
        for name in ("Volkswagen", "VW", "Ford", "BMW", "Citroen", "Land Rover", "Hidden", "Disabled")])
    await db.catalogue_settings.insert_one({"_id": "singleton", "disabled_makes": ["Hidden"],
                                            "disabled_models": {"Disabled": ["One"]}})


@pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
def test_full_catalogue_and_aliases(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import vehicles
        await catalogue(monkeypatch, db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        path = "/api/cover/preferences"
        h = auth(tokens["a"])
        assert (await api.get(path + "/makes", headers=auth(tokens["b"]))).status_code == 403
        options = (await api.get(path + "/makes", headers=h)).json()
        assert sorted(options["makes"]) == ["BMW", "Citroen", "Ford", "Land Rover", "Volkswagen"]
        for key in ["disabled", "hidden", "vw", "unknown", "km5", "__proto__", "future"]:
            assert (await api.put(path, headers=h, json={"picks": {key: 1}})).status_code == 422
        await db.vehicle_specs.insert_one({"make": "Future", "model": "One"})
        vehicles._forget_options()
        assert "Future" in (await api.get(path + "/makes", headers=h)).json()["makes"]
        picks = {"land rover": 1, "citroen": 2, "future": -1}
        assert (await api.put(path, headers=h, json={"picks": picks})).json()["picks"] == picks
        await db.submissions.insert_many([
            {"id": f"car-{i}", "make_name": make, "status": "pending", "created_at": RECENT,
             "dealership_id": "DB", "dealer_id": "ub"} for i, make in enumerate(["Future", "Land Rover", " CITROËN "])])
        rows = (await api.get("/api/cover/submissions?worklist=1&personal=1", headers=h)).json()["submissions"]
        assert [rank(c, picks) for c in rows][:2] == [36, 4]
        assert rank(rows[-1], picks) == -1
    run(monkeypatch, scenario)


@pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
def test_make_discovery_and_single_make_edits(monkeypatch):
    async def scenario(api, tokens, db):
        from core import make_popularity
        await catalogue(monkeypatch, db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        path = "/api/cover/preferences"
        h = auth(tokens["a"])
        cars = [{"id": f"{name}-{i}", "make_name": name, "dealership_id": f"D{i % 3}",
                 "status": "priced", "created_at": RECENT, "deal": {"done": name == "BMW"}}
                for name in ("BMW", "Ford", "Hidden", "Rare") for i in range(9 if name == "Rare" else 10)]
        # These nine plus the fixture's VW at DB reach both thresholds only as one make.
        cars.extend({"id": f"vw-{i}", "make_name": " VW " if i < 4 else "Volkswagen",
                     "dealership_id": f"D{i % 2}", "status": "priced", "created_at": RECENT}
                    for i in range(9))
        await db.submissions.insert_many(cars)
        await db.cover_offers.insert_many([{"id": str(i), "submission_id": f"Ford-{i}", "created_at": RECENT}
                                           for i in range(5)])
        await db.cover_vehicle_views.insert_one({"submission_id": "BMW-1", "viewed_at": RECENT})
        order = await make_popularity.measure(db)
        assert order == ("ford", "bmw", "hidden", "volkswagen")
        monkeypatch.setattr(make_popularity, "_order", order)
        assert (await api.get(path + "/makes", headers=h)).json()["popular"] == ["Ford", "BMW", "Volkswagen"]
        initial = {"picks": {"ford": 1, "km0": -1}, "learning": True}
        assert (await api.put(path, headers=h, json=initial)).status_code == 200
        edit = path + "/make"
        vote = {"make": "VW", "vote": 2}
        assert (await api.patch(edit, headers=auth(tokens["b"]), json=vote)).status_code == 403
        for invalid in [dict(vote, user_id="ub"), dict(vote, vote=True), dict(vote, make="Hidden"),
                        dict(vote, make="km0"), dict(vote, vote=3)]:
            assert (await api.patch(edit, headers=h, json=invalid)).status_code == 422
        assert (await api.patch(edit, headers=h, json=vote)).json() == {
            "picks": {**initial["picks"], "volkswagen": 2}, "learning": True}
        assert (await api.patch(edit, headers=h, json=dict(vote, vote=0))).json() == initial
    run(monkeypatch, scenario)


def test_make_popularity_is_tracked_and_keeps_the_last_order_on_failure(monkeypatch):
    from core import economy, job_loop, make_popularity, ops_jobs
    from routes import operations

    monkeypatch.setattr(operations, "_jobs", {})
    monkeypatch.setattr(ops_jobs, "_readings", {})
    monkeypatch.setattr(make_popularity, "_order", ())
    measure = AsyncMock(side_effect=[("ford",), TimeoutError(), ("bmw",)])
    monkeypatch.setattr(make_popularity, "measure", measure)
    monkeypatch.setattr(economy, "enabled", lambda: True)
    monkeypatch.setattr(economy, "interval", lambda seconds: seconds - 60)
    observations = []

    async def wait(seconds, *_):
        job, = operations.job_health()
        observations.append((job["id"], job["health"], seconds, make_popularity._order))
        if len(observations) == 3:
            raise asyncio.CancelledError
        return False

    async def scenario():
        background = set()
        monkeypatch.setattr(job_loop, "_wait", wait)
        make_popularity.start(object(), background)
        task, = background
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, timeout=2)

    asyncio.run(scenario())
    assert observations == [
        ("make_popularity", "healthy", 86340, ("ford",)),
        ("make_popularity", "failed", 86340, ("ford",)),
        ("make_popularity", "healthy", 86340, ("bmw",)),
    ]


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
        await catalogue(monkeypatch, db)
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

        # Cars needing another price stay ahead of favourites, even outside the normal window.
        await db.submissions.update_one({"id": "507"}, {"$set": {"make_name": "BMW", "mileage": 100000}})
        await db.submissions.update_one({"id": "508"}, {"$set": {"make_name": "Ford", "mileage": 100000}})
        await db.cover_offers.insert_many([
            {"id": f"offer-{sid}", "submission_id": sid, "agent_user_id": "ua", "agent_dealership_id": "DA",
             "status": status, "price_zar": 10000, "created_at": RECENT, "updated_at": RECENT}
            for sid, status in [("508", "declined"), ("507", "cancelled")]
        ])
        priority = (await read())["submissions"][:4]
        assert [row["id"] for row in priority] == ["507", "508", "502", "499"]
        assert all(row["needs_new_cover"] for row in priority[:2])
        assert all("needs_new_cover" not in row for row in priority[2:])
        assert priority[0]["my_cover"] is None and priority[1]["my_cover"]["status"] == "declined"
        ordinary = (await api.get("/api/cover/submissions?worklist=1", headers=h)).json()
        assert "picks" not in ordinary and all("needs_new_cover" not in row for row in ordinary["submissions"])
        assert "cover_picks" not in await db.users.find_one({"id": "ua"})
        assert await db.cover_preferences.find_one({"_id": "ua"}, {"_id": 0}) == body
        assert await db.cover_preferences.find_one({"_id": "ub"}) is None
        assert (await api.put(put, headers=h, json={"picks": {}})).is_success
        assert (await read())["picks"] == {}

        import trash
        removed = await trash.move_to_trash(db, "users", {"id": "ua"}, label="Cover agent", reason="fixture")
        assert await db.cover_preferences.find_one({"_id": "ua"}) is None
        await trash.restore(db, removed["id"])
        assert await db.cover_preferences.find_one({"_id": "ua"}, {"_id": 0}) == {"picks": {}, "learning": False}
    run(monkeypatch, scenario)


@pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
def test_views_and_covers_learn_only_from_my_reachable_dealership(monkeypatch):
    async def scenario(api, tokens, db):
        await catalogue(monkeypatch, db)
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


@pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
def test_refresh_reuses_unchanged_ranking_and_invalidates_on_live_writes(monkeypatch):
    async def scenario(api, tokens, db):
        import docstore
        import governance
        from core import cover_picks

        await catalogue(monkeypatch, db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        path = "/api/cover/submissions?worklist=1&personal=1"
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        learn = AsyncMock(wraps=cover_picks._learn_from_history)
        monkeypatch.setattr(cover_picks, "_learn_from_history", learn)
        ranks = []
        read_sorted = db.submissions._read_sorted

        async def count_ranks(conn, flt, base, args, order, *rest, **kwargs):
            if "concat_ws" in order:
                ranks.append(order)
            return await read_sorted(conn, flt, base, args, order, *rest, **kwargs)

        monkeypatch.setattr(db.submissions, "_read_sorted", count_ranks)
        await api.put("/api/cover/preferences", headers=h, json={"learning": True, "picks": {"ford": 2}})
        first = (await api.get(path, headers=h)).json()
        second = (await api.get(path + "&visit=1", headers=h)).json()
        assert first["change_version"] == second["change_version"] and first["change_version"]
        assert len(ranks) == learn.await_count == 1

        await db.submissions.insert_one({"id": "new", "make_name": "Ford", "status": "pending", "created_at": RECENT,
                                         "dealership_id": "DB", "dealer_id": "ub"})
        after_stock = (await api.get(path, headers=h)).json()
        assert after_stock["submissions"][0]["id"] == "new"
        assert len(ranks) == 2 and learn.await_count == 1

        (await api.put("/api/cover/views/new", headers=h)).raise_for_status()
        await api.get(path, headers=h)
        assert len(ranks) == 3 and learn.await_count == 2
    run(monkeypatch, scenario)
