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


def test_analytics_large_cohort_is_complete_and_ranking_is_bounded(monkeypatch):
    async def scenario(api, tokens, db):
        recent = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"status": "draft"}})
        await db.dealerships.insert_many([{"id": f"R{i}", "name": f"Shop {i}"} for i in range(150)])
        async with (await db.submissions._conn_pool()).acquire() as conn:
            await conn.execute(f"""
                INSERT INTO {db.submissions._tbl} (_id, raw, doc)
                SELECT 'synthetic:' || i, data::text, data
                FROM (SELECT i, jsonb_build_object('id', 'unit' || i, 'dealership_id', 'R' || (i % 25),
                      'created_at', $1::text, 'status', 'pending') AS data
                      FROM generate_series(1, 50001) AS i) AS generated
            """, recent)
        path = "/api/admin/dealer-directory/analytics"
        response = await api.get(path, headers=auth(tokens["admin"]))
        assert response.status_code == 200, response.text
        assert "no-store" in response.headers["cache-control"]
        data = response.json()
        assert data["current"]["submissions"] == 50001
        assert data["current"]["conversion_pct"] is None
        assert data["inactive_dealerships"] == 127
        assert data["dealerships_with_activity"] == 25
        assert len(data["dealerships"]) == 20
        assert data["dealerships"][0]["id"] == "R1"
        assert data["dealerships"][0]["submissions"] == 2001
    run(monkeypatch, scenario)


def test_analytics_empty_scope_and_time_boundaries(monkeypatch):
    async def scenario(api, tokens, db):
        from core.regional import performance_report

        now = datetime(2026, 10, 31, tzinfo=timezone.utc)
        start, previous = now - timedelta(days=30), now - timedelta(days=60)
        await db.submissions.insert_many([
            {"id": "first", "dealership_id": "DB", "created_at": previous.isoformat()},
            {"id": "offset", "dealership_id": "DB", "created_at": "2026-09-30T22:00:00-02:00",
             "status": "priced", "priced_at": "2026-10-01T00:20:00Z"},
            {"id": "invalid", "dealership_id": "DB", "created_at": "2026-10-35T00:00:00Z"},
            {"id": "end", "dealership_id": "DB", "created_at": now.isoformat()},
        ])
        manager = {"role": "regional_manager"}
        empty = await performance_report(db, manager, previous, start, now)
        assert empty["active_users"] == empty["current"]["submissions"] == 0
        assert empty["dealerships"] == []
        manager["managed_dealership_ids"] = ["DB", "DB"]
        result = await performance_report(db, manager, previous, start, now)
        assert result["current"]["submissions"] == result["previous"]["submissions"] == 1
        assert result["current"]["average_turnaround_minutes"] == 20
    run(monkeypatch, scenario)
