"""Rewards: concurrent redemptions can't spend the same points twice, and a redemption can be fulfilled or
rejected (refunded) once, never both."""
import asyncio
import os
import uuid

import pytest
from fastapi import HTTPException

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def run(monkeypatch, scenario):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    from routes import rewards
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        monkeypatch.setattr(server, "db", db)
        monkeypatch.setattr(rewards, "db", db)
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
