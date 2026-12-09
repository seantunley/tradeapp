from datetime import datetime, timedelta, timezone
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_analytics_is_scoped_read_only_and_uses_recorded_outcomes(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        now = datetime.now(timezone.utc)
        recent = (now - timedelta(days=2)).isoformat()
        older = (now - timedelta(days=35)).isoformat()
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "managed_dealership_ids": ["DB"]}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": recent, "status": "priced",
            "priced_at": (now - timedelta(days=2, hours=-1)).isoformat(), "deal": {"done": True, "sold": True}}})
        await db.submissions.insert_many([
            {"id": "old", "dealership_id": "DB", "created_at": older, "status": "priced", "deal": {"done": False}},
            {"id": "outside", "dealership_id": "DA", "created_at": recent, "status": "priced", "deal": {"done": True, "sold": True}},
            {"id": "retracted", "dealership_id": "DB", "created_at": recent, "status": "priced", "retracted": True},
        ])
        headers = auth(server.sign_token("ua", "a@example.com", "regional_manager", amr=("pwd", "otp")))
        path = "/api/admin/dealer-directory/analytics"
        before = await db.submissions.find_one({"id": "old"})
        r = await api.get(path, headers=headers, params={"days": 30})
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["active_dealerships"] == 1 and data["active_users"] == 1
        assert data["current"]["submissions"] == data["current"]["sold"] == 1
        assert data["current"]["conversion_pct"] == 100
        assert data["current"]["average_turnaround_minutes"] == 60
        assert data["previous"]["no_deal"] == 1
        assert [d["id"] for d in data["dealerships"]] == ["DB"]
        assert await db.submissions.find_one({"id": "old"}) == before
        assert (await api.get(path, headers=auth(tokens["b"]))).status_code == 403
    run(monkeypatch, scenario)
