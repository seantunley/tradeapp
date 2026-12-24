"""The alert for a voucher request opens a page that exists for an admin (#1499): /rewards, on a phone and in the cockpit."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_a_voucher_request_alert_opens_rewards(monkeypatch):
    monkeypatch.setenv("REWARDS_ENABLED", "1")
    sent = []

    async def scenario(api, tokens, db):
        from routes import rewards

        async def push(recipients, data, **_kw):
            sent.append((recipients, data["action_url"]))

        monkeypatch.setattr(rewards, "send_push", push)
        await db.reward_ledger.insert_one({"id": "l1", "user_id": "ua", "type": "adjust", "delta": 1000, "note": "test",
                                           "at": "2026-12-23T08:00:00+00:00"})
        r = await api.post("/api/rewards/redeem", headers=auth(tokens["a"]), json={"desired_email": "a@example.com"})
        admins = [a["id"] async for a in db.users.find({"role": "admin"}, {"_id": 0, "id": 1})]
        return r.status_code, admins

    code, admins = run(monkeypatch, scenario)
    assert code == 200
    assert sent == [(admins, "/rewards")]
