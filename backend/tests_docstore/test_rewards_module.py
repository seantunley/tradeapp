"""#440: TradeAPP Rewards is a module switched on later. Off (the default): the rewards routes answer 404 for dealers
and admins, no points are earned, and the app is told it is off. On: as before. Points already recorded are kept."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_rewards_are_off_unless_switched_on(monkeypatch):
    monkeypatch.delenv("REWARDS_ENABLED", raising=False)

    async def scenario(api, tokens, db):
        from routes.admin_submissions import award_reward_point_for_submission
        car = {"id": "s-rw", "reference": "TA-RW", "dealer_id": "ua", "dealership_id": "DA", "price": 100000}
        out = {}
        for state in ("off", "on"):
            if state == "on":
                monkeypatch.setenv("REWARDS_ENABLED", "1")
            await award_reward_point_for_submission(car)
            out[state] = {
                "features": (await api.get("/api/app-config")).json().get("features"),
                "dealer": (await api.get("/api/rewards/me", headers=auth(tokens["a"]))).status_code,
                "admin": (await api.get("/api/admin/rewards/users", headers=auth(tokens["admin"]))).status_code,
                "points": await db.reward_ledger.count_documents({"type": "earn", "sub_id": "s-rw"}),
            }
        return out

    out = run(monkeypatch, scenario)
    assert out["off"] == {"features": {"rewards": False}, "dealer": 404, "admin": 404, "points": 0}
    assert out["on"] == {"features": {"rewards": True}, "dealer": 200, "admin": 200, "points": 1}
