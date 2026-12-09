from datetime import datetime, timedelta, timezone
from test_api_core import auth, run


def test_monthly_history_sast_scope_and_deleted_car(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        now = datetime.now(timezone.utc)
        start = now.astimezone(timezone(timedelta(hours=2))).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start = start.astimezone(timezone.utc)
        rows = [
            {"id": "in", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000, "created_at": start.isoformat(), "status": "declined"},
            {"id": "out", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 2000, "created_at": (start - timedelta(seconds=1)).isoformat()},
            {"id": "future", "submission_id": "sub-b", "agent_user_id": "ua", "created_at": (now + timedelta(days=1)).isoformat()},
            {"id": "deleted", "submission_id": "deleted-car", "agent_user_id": "ua", "created_at": now.isoformat()},
            {"id": "other", "submission_id": "sub-b", "agent_user_id": "ub", "created_at": now.isoformat()},
        ]
        await db.cover_offers.insert_many(rows)
        good = await api.get("/api/cover/home-history", headers=auth(tokens["a"]))
        denied = await api.get("/api/cover/home-history", headers=auth(tokens["b"]))
        await db.cover_offers.update_one({"id": "in"}, {"$set": {"created_at": "legacy date"}})
        legacy = await api.get("/api/cover/home-history", headers=auth(tokens["a"]))
        return good, denied, legacy
    good, denied, legacy = run(monkeypatch, scenario)
    assert good.status_code == 200 and good.json()["complete"] is True
    assert good.json()["count"] == 1
    assert {r["my_cover"]["id"] for r in good.json()["recent"]} == {"in", "out"}
    assert all("vin" not in r for r in good.json()["recent"])
    assert denied.status_code == 403
    assert legacy.status_code == 200 and legacy.json()["complete"] is False
    assert legacy.json()["count"] is None
