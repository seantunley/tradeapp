"""Accepting a cover, declining them all, and undoing (#193, Get cover 4b / 4c): the outcome and the covers' statuses
change together, only a manager on the owning dealership can do it (a refusal changes nothing), and the cover dealers
are told without anyone else's price."""
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_owner_list_names_the_top_cover(monkeypatch):
    """The submissions board (#193): each car carries its cover count, highest cover, and that cover's id and dealer."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Sipho", "last_name": "Ndlovu"}}})
        await db.cover_offers.insert_many([
            {"id": "low", "submission_id": "sub-b", "agent_user_id": "uz", "price_zar": 300000},
            {"id": "top", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 338000}])
        r = await api.get("/api/submissions/my", headers=auth(tokens["b"]))
        return [s for s in r.json()["submissions"] if s["id"] == "sub-b"]

    rows = run(monkeypatch, scenario)  # sub-b is pending, so always listed (never archived)
    assert len(rows) == 1
    s = rows[0]
    assert (s["cover_count"], s["highest_cover_zar"], s["top_cover_id"], s["top_cover_name"]) == (2, 338000, "top", "Sipho Ndlovu")


def test_accept_decline_and_undo(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import cover_accept
        pushes: list = []

        async def fake_push(ids, pref, data):
            pushes.append((sorted(ids), pref, data["title"], data["message"]))
        monkeypatch.setattr(cover_accept, "send_push_gated", fake_push)
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Sipho", "last_name": "Ndlovu"}}})
        await db.cover_offers.insert_many([
            {"id": "cov-1", "submission_id": "sub-b", "agent_user_id": "ua", "agent_dealership_id": "DA", "price_zar": 338000, "status": "active"},
            {"id": "cov-2", "submission_id": "sub-b", "agent_user_id": "uz", "agent_dealership_id": "DZ", "price_zar": 331500, "status": "active"}])
        h = auth(tokens["b"])
        status = lambda: db.cover_offers.find({"submission_id": "sub-b"}, {"_id": 0, "id": 1, "status": 1}).to_list(10)  # noqa: E731
        out = {"not manager": (await api.post("/api/submissions/sub-b/covers/cov-1/accept", headers=h)).status_code}
        out["untouched"] = sorted((c["id"], c["status"]) for c in await status())
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        out["wrong cover"] = (await api.post("/api/submissions/sub-b/covers/nope/accept", headers=h)).status_code
        accepted = await api.post("/api/submissions/sub-b/covers/cov-1/accept", headers=h)
        out["accepted"] = accepted.status_code, accepted.json()["deal"], sorted((c["id"], c["status"]) for c in await status())
        out["twice"] = (await api.post("/api/submissions/sub-b/covers/cov-2/accept", headers=h)).status_code
        out["accept pushes"] = list(pushes)
        pushes.clear()
        undone = await api.post("/api/submissions/sub-b/covers/undo", headers=h)
        out["undone"] = undone.json()["deal"], sorted((c["id"], c["status"]) for c in await status()), list(pushes)
        pushes.clear()
        declined = await api.post("/api/submissions/sub-b/covers/decline-all", headers=h)
        out["declined"] = declined.json()["deal"], sorted((c["id"], c["status"]) for c in await status()), list(pushes)
        return out

    out = run(monkeypatch, scenario)
    assert out["not manager"] == 403
    assert out["untouched"] == [("cov-1", "active"), ("cov-2", "active")]     # a refusal changes nothing
    assert out["wrong cover"] == 404
    code, deal, covers = out["accepted"]
    assert code == 200 and deal["done"] is True and deal["final_price_zar"] == 338000
    assert deal["buyer"]["cover_id"] == "cov-1" and deal["buyer"]["name"] == "Sipho Ndlovu"
    assert covers == [("cov-1", "accepted"), ("cov-2", "not_taken")]
    assert out["twice"] == 409                                                  # undo first
    told = {ids[0]: (pref, title, msg) for ids, pref, title, msg in out["accept pushes"]}
    assert told["ua"][1] == "Cover accepted" and "R338,000" in told["ua"][2]
    assert told["uz"][1] == "Vehicle no longer available" and "R" not in told["uz"][2].replace("TA-", "")  # no price
    assert {p[0] for p in told.values()} == {"cover_outcome"}
    deal, covers, pushes = out["undone"]
    assert deal["done"] is None and deal["buyer"] is None and deal["final_price_zar"] is None
    assert covers == [("cov-1", "active"), ("cov-2", "active")]
    assert {(p[0][0], p[2]) for p in pushes} == {("ua", "Cover acceptance undone"), ("uz", "Vehicle open again")}
    deal, covers, pushes = out["declined"]
    assert deal["done"] is False and deal["no_deal_reason"] == "Covers too low"
    assert covers == [("cov-1", "declined"), ("cov-2", "declined")]
    assert pushes and pushes[0][0] == ["ua", "uz"] and pushes[0][2] == "Cover not taken"
