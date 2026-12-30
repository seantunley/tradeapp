"""#1613: a saved search can be corrected after it is saved, and its list tells the truth about its channels."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

URL = "/api/cover/saved-searches"


def test_the_name_and_channels_can_be_corrected(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        sid = (await api.post(URL, headers=a, json={"name": "Polo", "filters": {"q": "polo"}, "channels": []})).json()["saved_search"]["id"]
        await db.saved_searches.insert_one({"id": "old", "user_id": "ua", "name": "Before channels", "filters": {}, "alerts": True,
                                            "created_at": "2026-01-01T00:00:00+00:00"})
        change = lambda body, h=a: api.patch(f"{URL}/{sid}", headers=h, json=body)  # noqa: E731
        return {"changed": (await change({"name": "  Polos  ", "channels": ["Email", "Push", "Email"]})).json()["saved_search"],
                "blank": (await change({"name": "   "})).status_code,
                "someone else": (await change({"name": "Mine"}, b)).status_code,
                "listed": {s["id"]: (s["name"], s["channels"]) for s in (await api.get(URL, headers=a)).json()["saved_searches"]},
                "sid": sid}

    out = run(monkeypatch, scenario)
    assert (out["changed"]["name"], out["changed"]["channels"], out["changed"]["filters"]["q"]) == ("Polos", ["Email", "Push"], "polo")
    assert out["blank"] == 422 and out["someone else"] == 404
    assert out["listed"] == {"old": ("Before channels", ["Push"]), out["sid"]: ("Polos", ["Email", "Push"])}
