"""Fail-closed eligibility for the private covering dealer certificate.

Covers are per submitting user in the existing offer book; the stored dealership
must also match the authenticated acting dealership. No inference for legacy offers
missing their dealership or timestamp. Feed expiry alone does not expire a standing
cover (#454); archived, retracted, decided and expired/withdrawn covers are denied.
"""
from core.cover_versions import cover_time, valid_cover_price
from core.deals import deal_open
from core.db import db
from fastapi import HTTPException


def eligible_cover(user: dict, sub: dict, cover: dict | None) -> bool:
    return bool(cover and user.get("active") is not False and not user.get("view_all") and user.get("dealership_id")
                and cover.get("agent_user_id") == user.get("id")
                and cover.get("agent_dealership_id") == user["dealership_id"]
                and cover.get("submission_id") == sub.get("id")
                and cover.get("status") == "active" and not cover.get("declined")
                and not any(cover.get(k) for k in ("expired_at", "withdrawn_at", "cancelled_at", "declined_at"))
                and valid_cover_price(cover.get("price_zar"))
                and cover_time(cover.get("updated_at") or cover.get("created_at"))
                and cover.get("id") and deal_open(sub))


async def certificate_for(user: dict, sub: dict) -> dict:
    from routes.cover import _agent_display_name

    cover = await db.cover_offers.find_one(
        {"submission_id": sub["id"], "agent_user_id": user["id"], "agent_dealership_id": user.get("dealership_id")},
        {"_id": 0, **dict.fromkeys(("id", "submission_id", "agent_user_id", "agent_dealership_id", "status",
                                    "declined", "expired_at", "withdrawn_at", "cancelled_at", "declined_at",
                                    "price_zar", "created_at", "updated_at"), 1)})
    if not eligible_cover(user, sub, cover):
        raise HTTPException(403, "Submit an active cover to unlock your private Cover Certificate.")
    dealership = await db.dealerships.find_one({"id": cover["agent_dealership_id"]}, {"_id": 0, "name": 1})
    person = _agent_display_name(user)
    if not dealership or not dealership.get("name") or not person:
        raise HTTPException(409, "The covering dealership or submitting user details are unavailable.")
    return {"id": cover["id"], "dealership_id": cover["agent_dealership_id"],
            "dealership": dealership["name"], "person": person, "price_zar": cover["price_zar"],
            "at": cover_time(cover.get("updated_at") or cover["created_at"]).isoformat()}
