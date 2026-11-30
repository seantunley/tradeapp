"""TradeAPP Rewards points: balance, spending and refunds."""
from __future__ import annotations

import uuid

from server import db, now_utc  # late import: loaded after server is defined


async def get_user_reward_balance(user_id: str) -> int:
    """Sum of all ledger deltas for this user. Never returns negative."""
    total = 0
    async for e in db.reward_ledger.find({"user_id": user_id}, {"_id": 0, "delta": 1}):
        total += int(e.get("delta") or 0)
    return max(0, total)


async def spend_points(user_id: str, points: int, redemption_id: str, note: str) -> None:
    """Debit points from a user's balance. Called at Redeem-time so the same
    user can't double-redeem before the admin actions the request."""
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "type": "spend",
        "delta": -abs(int(points)),
        "redemption_id": redemption_id,
        "note": note,
        "at": now_utc(),
    }
    await db.reward_ledger.insert_one(doc)


async def refund_points(user_id: str, points: int, redemption_id: str, note: str) -> None:
    """Refund points when an admin REJECTS a redemption."""
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "type": "refund",
        "delta": abs(int(points)),
        "redemption_id": redemption_id,
        "note": note,
        "at": now_utc(),
    }
    await db.reward_ledger.insert_one(doc)
