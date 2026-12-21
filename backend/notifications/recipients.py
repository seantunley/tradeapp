"""Who a message goes to (#866, #1130). The queue holds a reference, never an address: {"user": id} for an account,
{"application": id} for someone who applied but has no account (a declined applicant). The address is read here
when the message is queued and again when it is sent, reading only the fields needed."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from core.db import db

# The application states an applicant can be written to (#724, #727): its draft, the receipt, a question, a decline.
APPLICATION_STATUSES = ("draft", "new", "pending", "under_review", "needs_info", "declined", "accepted")


def ref(to: dict) -> str:
    """The delivery log's recipient: the user id, or "application:<id>"."""
    if to.get("application"):
        return f"application:{to['application']}"
    return str(to.get("user") or "")


async def reaches(user_id: Optional[str], dealership_id: Optional[str], *, covering_for: Optional[str] = None) -> bool:
    """May this dealer still read news about this dealership's trading (#1130 review of PR 1138)? An email body
    carries the car, the amounts and the other dealer's name, and a sign-in can't protect it, so a dealer email names
    the dealership it is about and is checked when queued and again when sent.

    The same checks as a request and as a saved-search alert (core/saved_searches.may_receive, re-review of PR 1138):
    a dealer account that is live (not switched off, archived or deleted), not locked or on a security hold, whose home
    dealership is live; then the request's own reach (tenancy.attach_group: home plus the group's live dealerships;
    tenancy.dealership_scope) must include the dealership. A user with no home dealership gets nothing: nothing is
    made for them here. A dealer who moved, an admin, or a closed dealership gets nothing (fails closed)."""
    if not user_id or not dealership_id:
        return False
    from core.tenancy import attach_group, dealership_scope, live
    user = await db.users.find_one({"id": user_id}, {
        "_id": 0, "id": 1, "role": 1, "dealership_id": 1, "dealer_group_id": 1, "active": 1, "archived_at": 1,
        "deleted_at": 1, "security_locked_at": 1, "security_hold_until": 1,
        **({"is_cover_agent": 1, "is_pricing_agent": 1} if covering_for else {})})
    if not user or user.get("role") != "dealer" or not live(user) or user.get("security_locked_at"):
        return False
    if (user.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat() or not user.get("dealership_id"):
        return False
    if not live(await db.dealerships.find_one({"id": user["dealership_id"]},
                                              {"_id": 0, "active": 1, "archived_at": 1, "deleted_at": 1})):
        return False
    if user.get("dealer_group_id"):
        await attach_group(user, None)  # the group's live dealerships, as for a request
    scope = await dealership_scope(user) or frozenset()
    if covering_for:
        from core.auth import is_cover_agent
        if not is_cover_agent(user) or covering_for in scope:
            return False
    return dealership_id in scope


async def address(to: dict, channel: str) -> Optional[str]:
    """The current email address or phone number for this reference, or None when there is none or the recipient
    may no longer be written to (a deleted or switched-off account)."""
    to = to or {}
    if to.get("application"):
        # Only an application still inside its retention: past purge_at it is treated as gone even before the daily
        # purge deletes it. A row without purge_at predates retention and counts as kept. A discarded draft gets
        # nothing. An open draft (#727: a code or a link to continue) has no plain address: its email goes to the
        # address sealed on it when the applicant asked, by email only.
        now = datetime.now(timezone.utc).isoformat()
        row = await db.access_requests.find_one(
            {"id": to["application"], "status": {"$in": list(APPLICATION_STATUSES)},
             "$or": [{"purge_at": {"$exists": False}}, {"purge_at": {"$gt": now}}]},
            {"_id": 0, "id": 1, "status": 1, "email": 1, "mobile": 1, "contact_email_enc": 1})
        if not row:
            return None
        if row["status"] == "draft":
            from core.onboarding import contact
            return (contact(row) if channel == "email" else None) or None
        return (row.get("email") if channel == "email" else row.get("mobile")) or None
    user = await db.users.find_one({"id": to.get("user")},
                                   {"_id": 0, "email": 1, "dealer_info": 1, "active": 1, "deleted_at": 1})
    if not user or user.get("deleted_at") or user.get("active") is False:
        return None
    return (user.get("email") if channel == "email" else (user.get("dealer_info") or {}).get("phone")) or None
