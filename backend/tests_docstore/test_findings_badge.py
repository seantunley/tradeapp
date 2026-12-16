"""The desktop badge needs one number. The governance panel still needs the breakdown."""
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_findings_badge_is_admin_only_and_tracks_the_full_summary(monkeypatch):
    from core import log_scans

    async def scenario(api, tokens, db):
        path = "/api/admin/findings/summary"
        badge = path + "?badge=1"
        admin = auth(tokens["admin"])
        assert (await api.get(badge)).status_code == 401
        assert (await api.get(badge, headers=auth(tokens["a"]))).status_code == 403
        assert (await api.get(badge, headers=admin)).json() == {"open": 0}
        rows = [{"id": str(i), "severity": "low", "category": "security", "status": "open"} for i in range(100)]
        await db[log_scans.FINDINGS].insert_many(rows)
        await db[log_scans.FINDINGS].update_one({"id": "0"}, {"$set": {"status": "acknowledged"}})
        full = await api.get(path, headers=admin)
        assert full.json()["open"] == 99 and "coverage" in full.json()
        result = await api.get(badge, headers=admin)
        assert result.json() == {"open": 99}
        assert len(result.content) < len(full.content)

    run(monkeypatch, scenario)
