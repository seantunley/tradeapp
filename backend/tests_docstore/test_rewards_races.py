"""Rewards: concurrent redemptions can't spend the same points twice, and a redemption can be fulfilled or
rejected (refunded) once, never both."""
from conftest import use_test_db
import asyncio
import docstore
import os
import uuid

import pytest
from fastapi import HTTPException

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def run(monkeypatch, scenario):
    monkeypatch.setenv("REWARDS_ENABLED", "1")  # the rewards module, switched on for these tests (#440)
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    from routes import rewards
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        # In one process the calls happen to run back to back; real requests (or servers) overlap.
        # A short pause after each read lets the concurrent requests interleave the way they do live.
        real_balance, coll = rewards.get_user_reward_balance, type(db.reward_redemptions)
        real_find_one = coll.find_one

        async def slow_balance(uid):
            b = await real_balance(uid)
            await asyncio.sleep(0.05)
            return b

        async def slow_find_one(self, *a, **k):
            doc = await real_find_one(self, *a, **k)
            if self.name == "reward_redemptions":
                await asyncio.sleep(0.05)
            return doc

        monkeypatch.setattr(rewards, "get_user_reward_balance", slow_balance)
        monkeypatch.setattr(coll, "find_one", slow_find_one)
        await db.users.insert_one({"id": "u1", "role": "dealer", "email": "d@example.com"})
        await db.reward_ledger.insert_many([{"id": f"e{i}", "user_id": "u1", "type": "earn", "delta": 1, "sub_id": f"s{i}"}
                                            for i in range(rewards.REWARD_POINTS_PER_VOUCHER)])
        try:
            return await scenario(rewards, db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    return asyncio.run(go())


DEALER = {"id": "u1", "role": "dealer", "email": "d@example.com"}
ADMIN = {"id": "a1", "role": "admin"}


def test_double_tap_redeems_once(monkeypatch):
    async def scenario(rewards, db):
        results = await asyncio.gather(*(rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER) for _ in range(4)),
                                       return_exceptions=True)
        return results, await db.reward_redemptions.count_documents({}), await rewards.get_user_reward_balance("u1")

    results, redemptions, balance = run(monkeypatch, scenario)
    assert sum(isinstance(r, dict) for r in results) == 1
    assert all(isinstance(r, HTTPException) for r in results if not isinstance(r, dict))
    assert redemptions == 1 and balance == 0


def test_failure_between_request_and_debit_leaves_neither(monkeypatch):
    """#243: the voucher request and its points debit commit together: a failure after the request is written
    leaves no unfunded request, and the same attempt can then be retried."""
    async def scenario(rewards, db):
        real_spend = rewards.spend_points

        async def failing_spend(*a, **k):
            raise RuntimeError("injected: the debit never happens")
        monkeypatch.setattr(rewards, "spend_points", failing_spend)
        try:
            await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER, idempotency_key="k1")
            failed = None
        except RuntimeError as e:
            failed = str(e)
        after_failure = await db.reward_redemptions.count_documents({}), await rewards.get_user_reward_balance("u1")
        monkeypatch.setattr(rewards, "spend_points", real_spend)
        retried = await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER, idempotency_key="k1")
        return failed, after_failure, retried, await db.reward_redemptions.count_documents({})

    failed, after_failure, retried, redemptions = run(monkeypatch, scenario)
    assert failed and after_failure == (0, 50)  # nothing left behind; the points are still there
    assert retried["redemption"]["status"] == "pending" and retried["balance"] == 0 and redemptions == 1


def test_same_idempotency_key_redeems_once(monkeypatch):
    """#243: a double tap or a retry after a lost response sends the attempt's key again and gets the original
    request back, never a second funded one; the database refuses a second row with that key too."""
    async def scenario(rewards, db):
        from pymongo.errors import DuplicateKeyError
        from unique_indexes import ensure_unique_indexes
        assert await ensure_unique_indexes(db) == []
        concurrent = await asyncio.gather(*(rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER, idempotency_key="k1")
                                            for _ in range(3)))
        retry = await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER, idempotency_key="k1")
        try:
            await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER, idempotency_key="k2")
            new_attempt = 200
        except HTTPException as e:
            new_attempt = e.status_code
        try:
            await db.reward_redemptions.insert_one({"id": "dup", "user_id": "u1", "idempotency_key": "k1"})
            unique = False
        except DuplicateKeyError:
            unique = True
        spends = await db.reward_ledger.count_documents({"type": "spend"})
        return concurrent, retry, new_attempt, unique, await db.reward_redemptions.count_documents({}), spends

    concurrent, retry, new_attempt, unique, redemptions, spends = run(monkeypatch, scenario)
    ids = {r["redemption"]["id"] for r in [*concurrent, retry]}
    assert len(ids) == 1 and all(r["balance"] == 0 for r in [*concurrent, retry])
    assert new_attempt == 400  # a genuinely new attempt is a new request: here, not enough points left
    assert unique and redemptions == 1 and spends == 1


def _grant(rewards, points):
    return rewards.admin_grant_reward_points(rewards.RewardGrantRequest(user_id="u1", points=points, reason="test"), current=ADMIN)


def test_admin_debits_and_redemptions_cannot_overspend(monkeypatch):
    """#243 re-review: an admin debit takes the same lock as a redemption and checks the balance inside it, so a debit
    racing a redemption, or two debits, never take the ledger below 0."""
    async def scenario(rewards, db):
        from core.rewards import ledger_totals
        out = {}
        results = await asyncio.gather(rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER), _grant(rewards, -50),
                                       return_exceptions=True)
        out["debit vs redeem"] = (sum(isinstance(r, dict) for r in results), (await ledger_totals("u1"))["net"])
        await _grant(rewards, 50)
        results = await asyncio.gather(_grant(rewards, -30), _grant(rewards, -30), return_exceptions=True)
        out["two debits"] = (sum(isinstance(r, dict) for r in results), (await ledger_totals("u1"))["net"])
        return out

    out = run(monkeypatch, scenario)
    assert out["debit vs redeem"] == (1, 0)
    assert out["two debits"] == (1, 20)


def test_negative_ledger_is_flagged_not_hidden(monkeypatch, caplog):
    """#243 re-review: points taken after they were spent leave the ledger below 0: the dealer sees 0, the error is
    logged and the admin list flags it. Totals come from the whole ledger, not the 200 rows listed."""
    async def scenario(rewards, db):
        await db.reward_ledger.insert_many([{"id": f"x{i}", "user_id": "u1", "type": "earn", "delta": 1, "sub_id": f"x{i}"}
                                            for i in range(200)])
        me = await rewards.rewards_me(current=DEALER)
        await db.reward_ledger.insert_one({"id": "neg", "user_id": "u1", "type": "adjust", "delta": -300})
        users = (await rewards.admin_list_reward_users(current=ADMIN))["users"]
        return me, await rewards.get_user_reward_balance("u1"), users

    me, balance, users = run(monkeypatch, scenario)
    assert me["totals"]["earned"] == 250 and me["balance"] == 250 and len(me["ledger"]) == 200
    assert balance == 0 and "negative (-50)" in caplog.text
    assert [(u["balance"], u["ledger_negative"]) for u in users if u["id"] == "u1"] == [(0, True)]


def test_same_key_with_another_email_is_refused(monkeypatch):
    """#243 re-review: a key names one request; reusing it with another delivery email is a 409, not a retry."""
    async def scenario(rewards, db):
        await rewards.rewards_redeem(rewards.RedeemRequest(desired_email="a@example.com"), current=DEALER, idempotency_key="k1")
        same = await rewards.rewards_redeem(rewards.RedeemRequest(desired_email="A@Example.com "), current=DEALER, idempotency_key="k1")
        try:
            await rewards.rewards_redeem(rewards.RedeemRequest(desired_email="b@example.com"), current=DEALER, idempotency_key="k1")
            other = 200
        except HTTPException as e:
            other = e.status_code
        return same["redemption"]["requested_email"], other, await db.reward_redemptions.count_documents({})

    assert run(monkeypatch, scenario) == ("a@example.com", 409, 1)


def test_fulfil_records_and_notifies_together(monkeypatch):
    """#243 re-review: issuing a voucher, its audit entry and the dealer's durable notice commit together."""
    async def scenario(rewards, db):
        from core import notify_outbox
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        red = (await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER))["redemption"]
        req = rewards.RedemptionActionRequest(voucher_code="CODE<1234>")
        real = notify_outbox.enqueue

        async def failing(*a, **k):
            raise RuntimeError("injected: the notice can't be queued")
        monkeypatch.setattr(notify_outbox, "enqueue", failing)
        try:
            await rewards.admin_fulfill_redemption(red["id"], req, current=ADMIN)
        except RuntimeError:
            pass
        after_failure = ((await db.reward_redemptions.find_one({"id": red["id"]}))["status"],
                         await db.reward_ledger.count_documents({"type": "fulfill"}))
        monkeypatch.setattr(notify_outbox, "enqueue", real)
        done = (await rewards.admin_fulfill_redemption(red["id"], req, current=ADMIN))["redemption"]["status"]
        notice = await db.notify_outbox.find_one({"id": f"reward-voucher:{red['id']}"})
        email = await db.notify_outbox.find_one({"id": f"reward-voucher-email:{red['id']}"})
        return after_failure, done, notice["to"], await db.reward_ledger.count_documents({"type": "fulfill"}), email

    after_failure, done, to, audits, email = run(monkeypatch, scenario)
    assert after_failure == ("pending", 0)
    assert done == "fulfilled" and to == ["u1"] and audits == 1
    # #230 owner's decision: the code is emailed, durably, to the delivery address, escaped.
    assert email["channel"] == "email" and email["to"] == "d@example.com"
    assert "<b>CODE&lt;1234&gt;</b>" in email["payload"]["html"]


def test_a_request_made_for_another_account_is_refused(monkeypatch):
    """#230 re-review: a redeem queued for A and sent after B signed in is refused before any write."""
    async def scenario(rewards, db):
        try:
            await rewards.rewards_redeem(rewards.RedeemRequest(desired_email="a@example.com", expected_user_id="someone-else"),
                                         current=DEALER, idempotency_key="kA")
            status = 200
        except HTTPException as e:
            status = e.status_code
        own = await rewards.rewards_redeem(rewards.RedeemRequest(expected_user_id="u1"), current=DEALER, idempotency_key="kB")
        return status, await db.reward_redemptions.count_documents({"idempotency_key": "kA"}), own["redemption"]["status"]

    assert run(monkeypatch, scenario) == (409, 0, "pending")


def test_submission_with_a_spent_point_cannot_be_deleted(monkeypatch):
    """#230 owner's decision: deleting a submission whose point was spent on a voucher is refused (409) and the
    submission stays; with the point still unspent it is deleted and its point goes to the trash with it."""
    async def scenario(rewards, db):
        from routes import admin_submissions
        await db.submissions.insert_many([{"id": s, "reference": s} for s in ("s0", "s1")])
        await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER)  # spends every point
        try:
            await admin_submissions.admin_delete_submission("s0", current=ADMIN)
            spent = 200
        except HTTPException as e:
            spent = e.status_code
        kept = await db.submissions.count_documents({"id": "s0"})
        await _grant(rewards, 1)  # one point to spare: s1's point can go
        deleted = (await admin_submissions.admin_delete_submission("s1", current=ADMIN))["status"]
        from core.rewards import ledger_totals
        return spent, kept, deleted, await db.submissions.count_documents({"id": "s1"}), (await ledger_totals("u1"))["net"]

    assert run(monkeypatch, scenario) == (409, 1, "deleted", 0, 0)


def test_referral_link_uses_the_configured_address(monkeypatch):
    """#243: the referral link is built on APP_BASE_URL; without it there is no link, never a guessed host."""
    async def scenario(rewards, db):
        me = {**DEALER, "referral_code": "AB12"}
        monkeypatch.setenv("APP_BASE_URL", "https://app.example/")
        configured = (await rewards.rewards_me(current=me))["referral_url"]
        monkeypatch.delenv("APP_BASE_URL")
        return configured, (await rewards.rewards_me(current=me))["referral_url"]

    assert run(monkeypatch, scenario) == ("https://app.example/register?ref=AB12", None)


def test_fulfil_and_reject_cannot_both_apply(monkeypatch):
    async def scenario(rewards, db):
        red = (await rewards.rewards_redeem(rewards.RedeemRequest(), current=DEALER))["redemption"]
        req = rewards.RedemptionActionRequest(voucher_code="CODE-1234", admin_note="duplicate")
        results = await asyncio.gather(
            rewards.admin_fulfill_redemption(red["id"], req, current=ADMIN),
            rewards.admin_reject_redemption(red["id"], req, current=ADMIN),
            return_exceptions=True,
        )
        return results, await db.reward_redemptions.find_one({"id": red["id"]}, {"_id": 0}), await rewards.get_user_reward_balance("u1")

    results, red, balance = run(monkeypatch, scenario)
    assert sum(isinstance(r, dict) for r in results) == 1
    # Either fulfilled with the points spent, or rejected with them refunded: never fulfilled and refunded.
    assert (red["status"], balance) in {("fulfilled", 0), ("rejected", 50)}
