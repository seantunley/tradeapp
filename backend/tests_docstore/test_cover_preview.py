from test_api_core import auth, run

def test_preview_is_scoped_and_contains_only_read_only_fields(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": "private"}, "price": 999999, "report_orders": [{"secret": "x"}], "dealer_email": "private@example.com"}})
        path = "/api/cover/submissions/sub-b/preview"
        allowed = await api.get(path, headers=auth(tokens["a"]))
        owner = await api.get(path, headers=auth(tokens["b"]))
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"retracted": True}})
        expired = await api.get(path, headers=auth(tokens["a"]))
        await db.cover_offers.insert_one({"id": "offer", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000})
        prior = await api.get(path, headers=auth(tokens["a"]))
        return allowed, owner, expired, prior
    allowed, owner, expired, prior = run(monkeypatch, scenario)
    assert allowed.status_code == prior.status_code == 200
    assert owner.status_code == expired.status_code == 404
    row = allowed.json()["submission"]
    assert row["id"] == "sub-b"
    assert not {"vin", "price", "photos", "report_orders", "dealer_email", "can_place_cover", "deal"} & row.keys()
    assert "no-store" in allowed.headers["cache-control"]
