"""Dealerships and access: reference numbers, a user's dealership, and who may see a submission."""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import HTTPException

from core import field_crypto
from core.auth import is_cover_agent

from core.config import logger
from core.db import db
from core.keyrings import Unreadable
from core.util import now_utc


async def next_reference_number() -> str:
    """Generate an auto-incrementing TA-000001 submission reference.

    Historical note: submissions before the Feb 2027 rebrand were
    numbered ``FB-<seq>``. Those records keep their FB- prefix; NEW
    submissions get TA- (TradeAPP). The underlying auto-increment
    counter is shared so numbering continues seamlessly (e.g. if the
    last Fourbuy-era ref was FB-000218, the next new one is TA-000219).
    """
    # Skip any number already in use (a reference was once set by hand, leaving the counter behind),
    # so a new submission never collides with the unique reference index.
    while True:
        result = await db.counters.find_one_and_update(
            {"_id": "submission_ref"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=True,
        )
        ref = f"TA-{(result['seq'] if result else 1):06d}"
        if not await db.submissions.find_one({"reference": ref}, {"_id": 1}):
            return ref


async def live_names(ids) -> dict[str, str]:
    """What these dealerships are called now. A name copied onto a car or a person goes stale at a rename, and a
    group manager's own copy names their home dealership, so whatever is shown looks the name up by id (#1499)."""
    ids = [i for i in dict.fromkeys(ids) if isinstance(i, str) and i]
    rows = await db.dealerships.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1}).to_list(len(ids)) if ids else []
    return {d["id"]: d["name"] for d in rows if (d.get("name") or "").strip()}


async def name_cars(cars: list) -> None:
    """Each car's dealership as it is called now, in place of the copy made when the car was loaded. A car without a
    known dealership keeps its copy."""
    names = await live_names(c.get("dealership_id") for c in cars)
    for car in cars:
        if name := names.get(car.get("dealership_id")):
            car["company_name"] = name


# The users' record-bound identity fields re-sealed when a legacy dealer gets a dealership (#363).
IDENTITY_PATHS = tuple(field + "_enc" for owner, field, _ in field_crypto.FIELDS if owner == "users")


class IdentityUnreadable(HTTPException):
    """A legacy dealer's stored identity value fails verification, so no dealership is linked (#363 review)."""

    def __init__(self):
        super().__init__(409, "Your account needs a quick check by TradeApp support before it can be linked to a "
                              "dealership. Please contact support.")


async def _ensure_dealership_for_user(user: dict) -> str:
    """Idempotently create a Dealership for a legacy dealer user that
    doesn't have one yet. Returns the dealership id.

    Behaviour:
    - If the user already has `dealership_id`, returns it.
    - Otherwise creates a new dealership using the user's `company_info` and
      links the user to it, marking the user as an active member.
    """
    if user.get("dealership_id"):
        return user["dealership_id"]
    ci = user.get("company_info") or {}
    dealership_id = str(uuid.uuid4())
    doc = {
        "id": dealership_id,
        "name": ci.get("company_name") or f"Dealership {dealership_id[:8]}",
        "address": ci.get("company_address") or "",
        "company_reg_no": ci.get("company_reg_no"),
        "vat_no": ci.get("vat_no"),
        "active": True,
        "created_at": now_utc(),
    }
    # A version two ID number is bound to the user's dealership (#363). Joining one is a legitimate move, so the
    # value is re-sealed under the new dealership in the same write. The write matches every sealed identity field
    # exactly as read (absent included), so a value written meanwhile is never stranded under the old context.
    match = {"id": user["id"], "dealership_id": {"$in": [None, ""]}}
    changes = {"dealership_id": dealership_id}
    current = await db.users.find_one(match, {"_id": 0, "id": 1, "dealership_id": 1, "sa_id_number_enc": 1,
                                              "dealer_info.id_number_enc": 1})
    if current:
        try:
            resealed = field_crypto.rebind("users", current, {"id": user["id"], "dealership_id": dealership_id})
        except Unreadable:
            # One value doesn't open where it is. Moving the user would also strand any value that still does, so
            # nothing is linked or created; staff must repair the record first. No value is logged.
            logger.error("dealerships: a stored identity value failed verification; user %s was not linked",
                         user.get("id"))
            raise IdentityUnreadable() from None
        for path in IDENTITY_PATHS:
            match[path] = field_crypto.get(current, path)
        changes.update(resealed)
    await db.dealerships.insert_one(doc)
    # Link only if nobody linked the user meanwhile; the loser of a race removes its unused dealership (CORE-8).
    linked = await db.users.update_one(match, {"$set": changes})
    if linked.matched_count == 0:
        await db.dealerships.delete_one({"id": dealership_id})
        fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0, "dealership_id": 1}) or {}
        return fresh.get("dealership_id")
    logger.info("Migrated user %s -> dealership %s (%s)", user.get("id"), dealership_id, doc["name"])
    return dealership_id


ALL_REFUSED = 'Choose which of your dealerships this is for: "all dealerships" is for viewing only.'


async def _get_user_dealership_id(user: dict) -> Optional[str]:
    """Return the user's dealership_id, creating one on the fly for a legacy
    dealer that doesn't yet have one. Admins return None."""
    if user.get("role") != "dealer":
        return None
    if user.get("view_all") and user.get("_writing"):
        # A group manager viewing all their dealerships must name the one a change is for; it is never assumed
        # to be their home dealership (a charge or record would land somewhere they didn't choose).
        from fastapi import HTTPException
        raise HTTPException(400, ALL_REFUSED)
    if user.get("dealership_id"):
        return user["dealership_id"]
    return await _ensure_dealership_for_user(user)


async def _can_access_submission(sub: dict, user: dict) -> bool:
    """A user may access a submission when they're an admin OR when the
    submission belongs to the same dealership (all users of a dealership
    share visibility). Pricing agents may access ANY non-draft submission
    that is not from their own dealership — the response is sanitised
    downstream so they never see the TradeAPP admin offer/pricing.
    Falls back to the legacy `dealer_id == user.id` check for
    pre-migration submissions that don't yet carry a `dealership_id`.
    """
    from core.tenancy import owns  # the owner rule, dealer groups included (core.tenancy imports this module)
    if await owns(user, sub):
        return True
    # Pricing agents: cross-dealership read-only access for cover placement.
    if is_cover_agent(user):
        my_dship = await _get_user_dealership_id(user)
        if sub.get("dealership_id") and sub.get("dealership_id") != my_dship:
            return True
    return False
