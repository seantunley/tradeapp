"""#687/#688: cars saved for later in Give cover. Save follows the cover page's own visibility rule and says one plain 404
for anything else (no car, own stock, out of the live feed with no cover from this agent), so nothing about a record
leaks; delete only ever touches the caller's own row; the cap and "saved once" hold under concurrent saves; the saved
ids come back with the cover list; one agent never sees another's; and a deleted car's saved rows go with it."""
import asyncio
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

OLD = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat()  # past its 14 days in the live feed, not archived


async def _cars(db):
    base = {"status": "priced", "make_name": "VW", "model_name": "Polo", "created_at": OLD}
    await db.submissions.insert_many([
        {**base, "id": "own", "dealership_id": "DA", "created_at": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()},
        {**base, "id": "old", "dealership_id": "DB"},        # out of the live feed, no cover from ua
        {**base, "id": "oldmine", "dealership_id": "DB"},    # out of the live feed, but ua covered it
    ])
    await db.cover_offers.insert_one({"id": "co1", "submission_id": "oldmine", "agent_user_id": "ua", "price_zar": 100000,
                                      "status": "active", "created_at": OLD, "updated_at": OLD})


def test_save_follows_the_cover_pages_rule_and_misses_look_alike(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await _cars(db)
        a, b = auth(tokens["a"]), auth(tokens["b"])
        put = lambda i: api.put(f"/api/cover/saved-cars/{i}", headers=a)  # noqa: E731
        out = {"not agent": [(await api.put("/api/cover/saved-cars/sub-b", headers=b)).status_code,
                             (await api.delete("/api/cover/saved-cars/sub-b", headers=b)).status_code],
               "visible": (await put("sub-b")).json(), "covered, out of feed": (await put("oldmine")).status_code}
        misses = [await put(i) for i in ("nope", "own", "old")]  # no such car, own stock, out of the feed with no cover
        out["misses"] = [(r.status_code, r.json()) for r in misses]
        out["rows"] = sorted(r["submission_id"] for r in await db.saved_cars.find({}, {"_id": 0}).to_list(None))
        return out

    out = run(monkeypatch, scenario)
    assert out["not agent"] == [403, 403]
    assert out["visible"] == {"saved": True} and out["covered, out of feed"] == 200
    assert len({str(m) for m in out["misses"]}) == 1 and out["misses"][0][0] == 404  # the same answer for all three
    assert out["rows"] == ["oldmine", "sub-b"]  # nothing saved for a car this agent can't see


def test_saving_the_same_car_at_once_keeps_one_row_and_the_cap_holds(monkeypatch):
    import routes.saved_cars as sc

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_many([{"id": f"c{i}", "dealership_id": "DB", "status": "priced", "make_name": "VW",
                                           "model_name": "Polo", "created_at": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()}
                                          for i in range(4)])
        a = auth(tokens["a"])
        same = await asyncio.gather(*[api.put("/api/cover/saved-cars/c0", headers=a) for _ in range(6)])
        out = {"same": [r.status_code for r in same],
               "rows": await db.saved_cars.count_documents({"user_id": "ua", "submission_id": "c0"})}
        monkeypatch.setattr(sc, "MAX_SAVED", 2)  # the cap, small
        out["second"] = (await api.put("/api/cover/saved-cars/c1", headers=a)).status_code
        many = await asyncio.gather(*[api.put(f"/api/cover/saved-cars/c{i}", headers=a) for i in (2, 3, 2, 3)])
        out["over"] = sorted(r.status_code for r in many)
        out["again at the cap"] = (await api.put("/api/cover/saved-cars/c0", headers=a)).status_code  # already saved: fine
        out["total"] = await db.saved_cars.count_documents({"user_id": "ua"})
        return out

    out = run(monkeypatch, scenario)
    assert set(out["same"]) == {200} and out["rows"] == 1
    assert out["second"] == 200 and out["over"] == [400, 400, 400, 400]  # at the cap already: none more, however they race
    assert out["again at the cap"] == 200 and out["total"] == 2


def test_delete_only_touches_the_callers_own_row_and_says_the_same_for_any_car(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"name": "B Motors"}})
        await db.submissions.insert_one({"id": "cx", "dealership_id": "DA", "status": "priced", "make_name": "VW",
                                         "model_name": "Polo", "created_at": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await api.put("/api/cover/saved-cars/sub-b", headers=a)   # ua saves DB's car
        await api.put("/api/cover/saved-cars/cx", headers=b)      # ub saves DA's car
        before = await db.saved_cars.find({}, {"_id": 0}).to_list(None)
        answers = [(await api.delete(f"/api/cover/saved-cars/{i}", headers=a)).json() for i in ("cx", "nope", "sub-b", "sub-b")]
        after = await db.saved_cars.find({}, {"_id": 0}).to_list(None)
        listed = {k: (await api.get("/api/cover/submissions", headers=h)).json()["saved_ids"] for k, h in (("a", a), ("b", b))}
        return before, answers, after, listed

    before, answers, after, listed = run(monkeypatch, scenario)
    assert {(r["user_id"], r["submission_id"]) for r in before} == {("ua", "sub-b"), ("ub", "cx")}
    assert answers == [{"saved": False}] * 4  # never saved, gone, saved, and again: the same answer
    assert [(r["user_id"], r["submission_id"]) for r in after] == [("ub", "cx")]  # only ua's own row went
    assert listed == {"a": [], "b": ["cx"]}  # each agent's own saved ids come with the cover list


def test_the_saved_ids_come_back_newest_first_and_a_deleted_car_takes_its_saves_with_it(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_one({"id": "sub-2", "reference": "TA-10", "dealership_id": "DB", "status": "pending",
                                         "make_name": "VW", "model_name": "Golf", "year": 2019,
                                         "created_at": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()})
        a, adm = auth(tokens["a"]), auth(tokens["admin"])
        for i in ("sub-b", "sub-2"):
            await api.put(f"/api/cover/saved-cars/{i}", headers=a)
            await asyncio.sleep(0.01)
        first = (await api.get("/api/cover/submissions", headers=a)).json()["saved_ids"]
        gone = await api.delete("/api/admin/submissions/sub-2", headers=adm)
        return first, gone.status_code, await db.saved_cars.count_documents({"submission_id": "sub-2"}), \
            (await api.get("/api/cover/submissions", headers=a)).json()["saved_ids"]

    first, gone, left, after = run(monkeypatch, scenario)
    assert first == ["sub-2", "sub-b"]  # newest first
    assert gone == 200 and left == 0 and after == ["sub-b"]  # its saved row went to the trash with it
