"""#687: cars saved for later in Give cover. A cover agent's own list: save (once, however often), list, remove; an
unknown car is refused; someone who isn't a cover agent can't use it; one dealer never sees another's saved cars."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_a_cover_agent_saves_lists_and_removes_their_own_cars(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DB", "make_name": "VW", "model_name": "Polo"})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        out = {"not agent": (await api.get("/api/cover/saved-cars", headers=b)).status_code,
               "save": (await api.put("/api/cover/saved-cars/s1", headers=a)).json(),
               "again": (await api.put("/api/cover/saved-cars/s1", headers=a)).status_code,
               "unknown": (await api.put("/api/cover/saved-cars/nope", headers=a)).status_code,
               "listed": (await api.get("/api/cover/saved-cars", headers=a)).json()}
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        out["other's list"] = (await api.get("/api/cover/saved-cars", headers=b)).json()
        out["removed"] = (await api.delete("/api/cover/saved-cars/s1", headers=a)).json()
        out["removed again"] = (await api.delete("/api/cover/saved-cars/s1", headers=a)).status_code
        out["after"] = (await api.get("/api/cover/saved-cars", headers=a)).json()
        out["rows"] = await db.saved_cars.count_documents({})
        return out

    out = run(monkeypatch, scenario)
    assert out["not agent"] == 403
    assert out["save"] == {"saved": True} and out["again"] == 200
    assert out["unknown"] == 404
    assert out["listed"] == {"ids": ["s1"]}  # saved twice, kept once
    assert out["other's list"] == {"ids": []}
    assert out["removed"] == {"saved": False} and out["removed again"] == 200
    assert out["after"] == {"ids": []} and out["rows"] == 0
