"""Who a message goes to (#866, #1130). The queue holds a reference, never an address: {"user": id} for an account,
{"application": id} for someone who applied but has no account (a declined applicant). The address is read here
when the message is queued and again when it is sent, reading only the fields needed."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from core.db import db


def ref(to: dict) -> str:
    """The delivery log's recipient: the user id, or "application:<id>"."""
    if to.get("application"):
        return f"application:{to['application']}"
    return str(to.get("user") or "")


async def reaches(user_id: Optional[str], dealership_id: Optional[str]) -> bool:
    """May this dealer still read news about this dealership's trading (#1130 review of PR 1138)? An email body
    carries the car, the amounts and the other dealer's name, and a sign-in can't protect it, so a dealer email names
    the dealership it is about and is checked when queued and again when sent: the account is live, is a dealer, and
    the dealership is live and is their own or one of their group's. A dealer who moved, an admin, or a closed
    dealership gets nothing (fails closed). Three small reads at most."""
    if not user_id or not dealership_id:
        return False
    from core.tenancy import live
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "role": 1, "dealership_id": 1, "dealer_group_id": 1,
                                                     "active": 1, "deleted_at": 1})
    if not user or user.get("deleted_at") or user.get("active") is False or user.get("role") != "dealer":
        return False
    if user.get("dealership_id") != dealership_id:
        group = await db.dealer_groups.find_one({"id": user["dealer_group_id"]}, {"_id": 0, "dealership_ids": 1}) \
            if user.get("dealer_group_id") else None
        if dealership_id not in ((group or {}).get("dealership_ids") or []):
            return False
    return live(await db.dealerships.find_one({"id": dealership_id},
                                              {"_id": 0, "active": 1, "archived_at": 1, "deleted_at": 1}))


async def address(to: dict, channel: str) -> Optional[str]:
    """The current email address or phone number for this reference, or None when there is none or the recipient
    may no longer be written to (a deleted or switched-off account)."""
    to = to or {}
    if to.get("application"):
        # Only a declined application still inside its retention: past purge_at it is treated as gone even before
        # the daily purge deletes it. A row without purge_at predates retention and counts as kept.
        now = datetime.now(timezone.utc).isoformat()
        row = await db.access_requests.find_one(
            {"id": to["application"], "status": "declined",
             "$or": [{"purge_at": {"$exists": False}}, {"purge_at": {"$gt": now}}]},
            {"_id": 0, "email": 1, "mobile": 1})
        if not row:
            return None
        return (row.get("email") if channel == "email" else row.get("mobile")) or None
    user = await db.users.find_one({"id": to.get("user")},
                                   {"_id": 0, "email": 1, "dealer_info": 1, "active": 1, "deleted_at": 1})
    if not user or user.get("deleted_at") or user.get("active") is False:
        return None
    return (user.get("email") if channel == "email" else (user.get("dealer_info") or {}).get("phone")) or None
