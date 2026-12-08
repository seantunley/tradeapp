"""TradeAPP Rewards points: balance, spending and refunds.

Every write that lowers a balance (a redemption, an admin debit) runs inside one docstore.transaction, takes
`docstore.lock(balance_lock(user))` first and checks the balance after it, so two of them can't both pass the check
and overspend (#243)."""
from __future__ import annotations

import logging
import uuid

import docstore
from core.db import db
from core.util import now_utc

logger = logging.getLogger(__name__)


def balance_lock(user_id: str) -> str:
    """The lock every balance-lowering write for this user takes inside its transaction."""
    return "rewards-balance:" + user_id


async def ledger_totals(user_id: str) -> dict:
    """The user's whole ledger summed by type (no row cap), and the net balance, which may be negative."""
    by_type: dict[str, int] = {}
    async for e in db.reward_ledger.find({"user_id": user_id}, {"_id": 0, "delta": 1, "type": 1}):
        by_type[e.get("type") or ""] = by_type.get(e.get("type") or "", 0) + int(e.get("delta") or 0)
    return {"net": sum(by_type.values()), "by_type": by_type}


def shown_balance(user_id: str, net: int) -> int:
    """What a dealer sees: never below 0. A negative ledger is a fault (points taken after they were spent, e.g. a
    deleted submission's point), so it is logged as an error rather than hidden."""
    if net < 0:
        logger.error("Reward ledger for user %s is negative (%s); shown as 0", user_id, net)
    return max(0, net)


async def points_already_spent(sub_id: str) -> bool:
    """Inside a transaction, before a submission's points are removed: True when removing them would take its
    submitter's or referrer's ledger below 0 (the point was spent on a voucher). Takes each owner's balance lock,
    in one order, so a redemption can't spend the point between this check and the removal."""
    owed: dict[str, int] = {}
    async for e in db.reward_ledger.find({"sub_id": sub_id}, {"_id": 0, "user_id": 1, "delta": 1}):
        owed[e["user_id"]] = owed.get(e["user_id"], 0) + int(e.get("delta") or 0)
    for user_id in sorted(owed):
        await docstore.lock(balance_lock(user_id))
    for user_id, points in owed.items():
        if (await ledger_totals(user_id))["net"] - points < 0:
            return True
    return False


async def get_user_reward_balance(user_id: str) -> int:
    """Sum of all ledger deltas for this user, shown as never below 0 (a negative sum is logged)."""
    return shown_balance(user_id, (await ledger_totals(user_id))["net"])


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
