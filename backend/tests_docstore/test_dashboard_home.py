from test_api_core import RECENT, auth, run

def test_dashboard_home_scope_projection_and_cover_policy(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "dealer_email": "private@example.com", "deal": {"done": None, "sale_price_zar": 999999},
            "reconditioning_items": [{"amount_zar": 900}], "market_values": {"secret": "never-return"},
        }})
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua",
            "status": "priced", "created_at": RECENT, "make_name": "Ford", "model_name": "Ranger"})
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 300000},
            {"id": "c2", "submission_id": "sub-b", "agent_user_id": "other", "price_zar": 400000, "status": "declined"},
        ])
        ordinary = await api.get("/api/dashboard/home", headers=auth(tokens["b"]))
        full = await api.get("/api/submissions/my", headers=auth(tokens["b"]))
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent = await api.get("/api/dashboard/home", headers=auth(tokens["a"]))
        queue = await api.get("/api/cover/submissions", headers=auth(tokens["a"]))
        unsigned = await api.get("/api/dashboard/home")
        return ordinary, full, agent, queue, unsigned
    ordinary, full, agent, queue, unsigned = run(monkeypatch, scenario)
    assert ordinary.status_code == full.status_code == agent.status_code == queue.status_code == 200
    assert unsigned.status_code == 401
    assert {"private", "no-store"} <= {part.strip() for part in ordinary.headers["cache-control"].split(",")}
    assert ordinary.json()["queue"] is None
    rows = ordinary.json()["mine"]["submissions"]
    assert [r["id"] for r in rows] == ["sub-b"]
    row = rows[0]
    for key in ("cover_count", "open_cover_count", "top_cover_zar", "feed_until"):
        assert row[key] == full.json()["submissions"][0][key]
    assert row["top_cover_zar"] == 300000 and row["open_cover_count"] == 1
    assert not {"vin", "dealer_email", "reconditioning_items", "market_values"} & row.keys()
    assert "sale_price_zar" not in row["deal"]
    assert [r["id"] for r in agent.json()["mine"]["submissions"]] == ["sub-a"]
    assert [r["id"] for r in agent.json()["queue"]["submissions"]] == [r["id"] for r in queue.json()["submissions"]]
    assert not agent.json()["coverage"]["history_complete"]

def test_dashboard_agent_sees_only_allowed_queue_fields(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "price": 555555, "dealer_email": "private@example.com",
            "deal": {"done": None, "dealer_offer_zar": 111111},
        }})
        return await api.get("/api/dashboard/home", headers=auth(tokens["a"]))
    response = run(monkeypatch, scenario)
    assert response.status_code == 200
    rows = response.json()["queue"]["submissions"]
    assert [r["id"] for r in rows] == ["sub-b"]
    assert not {"price", "dealer_email", "deal", "dealer_offer_zar", "market_values"} & rows[0].keys()
