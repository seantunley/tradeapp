"""Tenancy: which dealerships' data a user may see and change. The one place this is decided, so every endpoint
answers the same way and wider access (dealer groups) is added here, not in each route.

- TradeAPP admins: every dealership (scope None).
- Dealer users: their own dealership.
Cover agents' blind read of other dealerships' submissions is a separate, narrower rule
(core.dealerships._can_access_submission) used only where the response hides the owner and TradeAPP's price."""
from __future__ import annotations

from typing import Optional

from fastapi import HTTPException

from core.dealerships import _get_user_dealership_id


async def dealership_scope(user: dict) -> Optional[frozenset[str]]:
    """None means every dealership. Otherwise the dealerships this user acts for (possibly none)."""
    if user.get("role") == "admin":
        return None
    own = await _get_user_dealership_id(user)
    return frozenset([own]) if own else frozenset()


async def owns(user: dict, record: dict) -> bool:
    """May this user act on this record as its dealership? Rows from before dealerships existed carry only the
    submitting user's id, so they belong to that user alone."""
    scope = await dealership_scope(user)
    if scope is None:
        return True
    if record.get("dealership_id"):
        return record["dealership_id"] in scope
    return bool(record.get("dealer_id")) and record.get("dealer_id") == user.get("id")


async def require_owner(user: dict, record: dict, message: str = "Not authorized") -> None:
    if not await owns(user, record):
        raise HTTPException(403, message)
