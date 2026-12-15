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
