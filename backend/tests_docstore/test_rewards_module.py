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
                "rewards": (await api.get("/api/app-config")).json()["features"]["rewards"],
                "dealer": (await api.get("/api/rewards/me", headers=auth(tokens["a"]))).status_code,
                "admin": (await api.get("/api/admin/rewards/users", headers=auth(tokens["admin"]))).status_code,
                "points": await db.reward_ledger.count_documents({"type": "earn", "sub_id": "s-rw"}),
            }
        return out

    out = run(monkeypatch, scenario)
    assert out["off"] == {"rewards": False, "dealer": 404, "admin": 404, "points": 0}
    assert out["on"] == {"rewards": True, "dealer": 200, "admin": 200, "points": 1}


def test_the_admin_list_adds_up_each_persons_points(monkeypatch):
    """The balances are summed in SQL (#1444), whatever a ledger row looks like, and dealers can't read the list."""
    monkeypatch.setenv("REWARDS_ENABLED", "1")

    async def scenario(api, tokens, db):
        await db.users.insert_many([
            {"id": "u1", "role": "dealer", "email": "one@example.com", "dealership_id": "DA", "active": False,
             "dealer_info": {"first_name": "Ann", "job_title": "Buyer", "phone": "1"}},
            {"id": "u2", "role": "dealer", "email": "two@example.com", "dealer_info": None}])
        await db.reward_ledger.insert_many([{"user_id": uid, "delta": delta, "note": "a\x00b"} for uid, delta in (
            ("u1", 5), ("u1", -2), ("u1", 1.7), ("u1", None), ("u2", 1), ("u2", -4), (None, 9), ("gone", 9))])
        await db.reward_ledger.insert_one({"user_id": "u1"})
        rows = (await api.get("/api/admin/rewards/users", headers=auth(tokens["admin"]))).json()["users"]
        return {u["id"]: u for u in rows}, (await api.get("/api/admin/rewards/users", headers=auth(tokens["a"]))).status_code

    users, dealer = run(monkeypatch, scenario)
    assert dealer == 403 and users["ua"]["balance"] == 0 and "gone" not in users
    assert users["u1"] == {"id": "u1", "email": "one@example.com", "name": "Ann", "job_title": "Buyer", "active": False,
                           "dealership_id": "DA", "dealership_name": users["ua"]["dealership_name"], "balance": 4,
                           "ledger_negative": False}
    assert users["u2"] == {"id": "u2", "email": "two@example.com", "name": "two@example.com", "job_title": None, "active": True,
                           "dealership_id": None, "dealership_name": None, "balance": 0, "ledger_negative": True}


def test_a_point_queued_before_switching_off_waits_and_is_awarded_when_on_again(monkeypatch):
    """Review of #441: a point queued while rewards was on and delivered while it is off is never lost: it waits,
    without using up its attempts, and is awarded once rewards is on again."""
    monkeypatch.setenv("REWARDS_ENABLED", "1")

    async def scenario(api, tokens, db):
        from core import notify_outbox
        import services.tu_valuation  # noqa: F401  (registers the reward_award sender)
        await db.submissions.insert_one({"id": "s-q", "reference": "TA-Q", "dealer_id": "ua", "dealership_id": "DA",
                                         "price": 100000})
        await notify_outbox.enqueue("reward:s-q", "reward_award", "s-q", {})
        monkeypatch.delenv("REWARDS_ENABLED")
        await notify_outbox.drain()
        row = await db.notify_outbox.find_one({"id": "reward:s-q"}, {"_id": 0})
        paused = (row["status"], row["attempts"], await db.reward_ledger.count_documents({"sub_id": "s-q"}))
        monkeypatch.setenv("REWARDS_ENABLED", "1")
        await db.notify_outbox.update_one({"id": "reward:s-q"}, {"$set": {"next_at": "2000-01-01T00:00:00+00:00"}})
        await notify_outbox.drain()
        row = await db.notify_outbox.find_one({"id": "reward:s-q"}, {"_id": 0})
        return paused, (row["status"], await db.reward_ledger.count_documents({"type": "earn", "sub_id": "s-q"}))

    paused, after = run(monkeypatch, scenario)
    assert paused == ("pending", 0, 0)   # kept, no attempt used, nothing awarded while off
    assert after == ("sent", 1)          # awarded once on again
