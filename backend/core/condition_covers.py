"""What a change to a car's details does to its covers: cancel only the exact standing ones the editor confirmed, under
the car's cover lock, and tell their dealers."""
import hashlib
import json
from html import escape
from urllib.parse import quote

from fastapi import HTTPException

import notifications
from core import business_events, notify_outbox
from core.car_name import car_name
from core.db import db


async def check_covers(sub, confirmation):
    from routes.submission_edits import OPEN_COVER

    covers = await db.cover_offers.find(
        {"submission_id": sub["id"], "status": {"$in": OPEN_COVER}},
        {"_id": 0, "id": 1, "agent_user_id": 1, "agent_dealership_id": 1, "price_zar": 1,
         "created_at": 1, "updated_at": 1},
    ).to_list(None)
    if not covers:
        if confirmation:
            raise HTTPException(409, "The covers changed. Reopen the editor to check the vehicle.")
        return []
    # Bind confirmation to the actual prices and versions, including a renewal at the same amount.
    versions = sorted(covers, key=lambda row: row["id"])
    key = json.dumps([sub["id"], sub.get("condition_revision") or 0, versions], sort_keys=True)
    token = hashlib.sha256(key.encode()).hexdigest()
    if confirmation != token:
        raise HTTPException(409, {"code": "confirm_cover_cancellation", "count": len(covers), "token": token})
    return covers


def car_title(sub):
    return car_name(sub.get("year") or sub.get("year_registered"), sub.get("make_name"), sub.get("model_name"))


async def _dealers(covers):
    """(cover, its dealer) for whoever still acts for the dealership the cover was given for: a group manager's branch
    too (#1499)."""
    from notifications.recipients import reaches

    agents = {c["agent_user_id"] for c in covers if c.get("agent_user_id")}
    users = {u["id"]: u for u in await db.users.find(
        {"id": {"$in": list(agents)}, "active": {"$ne": False}},
        {"_id": 0, "id": 1, "email": 1, "dealership_id": 1},
    ).to_list(None)} if agents else {}
    return [(c, user) for c in covers if (user := users.get(c.get("agent_user_id")))
            and await reaches(user["id"], c.get("agent_dealership_id") or user.get("dealership_id"))]


async def tell_completed(sub, revision):
    """A car loaded unseen now has its condition and recon, added after its deal (#1533): the dealers whose covers stood
    until that deal are told, and how many is returned. Nothing about the deal or a cover changes. Runs in the write's
    transaction."""
    from routes.submission_edits import settled_covers

    covers = await db.cover_offers.find(settled_covers(sub["id"]), {
        "_id": 0, "id": 1, "agent_user_id": 1, "agent_dealership_id": 1}).to_list(None)
    name, path = car_title(sub) or "A vehicle you covered", "/cover/" + quote(sub["id"], safe="")
    told = await _dealers(covers)
    for cover, user in told:
        key = f"condition:{sub['id']}:{revision}:{cover['id']}"
        await notify_outbox.enqueue(key + ":push", "push", [user["id"]], {
            "title": "Vehicle condition added",
            "message": f"{name}: the dealer has now seen it and added its condition and recon. The deal has not changed.",
            "action_url": path, "kind": "update", "pref": "cover_completed", "dealership_id": cover.get("agent_dealership_id"),
        })
        await notifications.email("cover_completed", user_id=user["id"], key=key + ":email",
                                  dealership_id=cover.get("agent_dealership_id"), data={"car": name, "path": path})
    return len({user["id"] for _, user in told})


async def cancel_covers(sub, covers, revision, now, what="condition", link_id=None):
    """`what` names the change in the notices: "condition" (condition, recon or panels) or "details" (the vehicle was
    edited and loaded again as a new version, #1117). `link_id`: the car the notices open, when not this one."""
    from routes.scan_links import base_url
    from routes.submission_edits import OPEN_COVER

    sid = sub["id"]
    changed = await db.cover_offers.update_many(
        {"submission_id": sid, "status": {"$in": OPEN_COVER}},
        {"$set": {"status": "cancelled", "cancelled_at": now, "cancelled_reason": "vehicle details changed" if what == "details" else "vehicle changed"}},
    )
    if changed.modified_count != len(covers):
        raise HTTPException(409, "The covers changed. Reopen the editor to check the vehicle.")
    name, path = car_title(sub), "/cover/" + quote(link_id or sid, safe="")
    base = base_url()
    for cover, user in await _dealers(covers):
        cid = cover["id"]
        key = f"condition:{sid}:{revision}:{cid}"
        amount = business_events.rand(cover.get("price_zar"))
        message = (f"{name or 'The vehicle'} changed after you covered it. Your cover of {amount} has been cancelled. "
                   "Check the vehicle again before giving a new cover.")
        await notify_outbox.enqueue(key + ":push", "push", [user["id"]], {
            "title": f"Vehicle {what} changed", "message": message, "action_url": path,
            "kind": "lost", "pref": "cover_lost", "dealership_id": cover.get("agent_dealership_id"),
        })
        if notifications.enabled():  # the branded email through the notification layer (#1130 part C)
            await notifications.email("cover_cancelled_condition", user_id=user["id"], key=key + ":email.v2",
                                      dealership_id=cover.get("agent_dealership_id"), data={
                "amount": amount, "car": name or "The vehicle", "change": what, "path": path})
        elif user.get("email"):  # the layer is off: the old email, unchanged
            link = f'<p><a href="{escape(base + path)}">Review vehicle in Give cover</a></p>' if base else ""
            await notify_outbox.enqueue(key + ":email", "email", user["email"], {
                "subject": f"TradeApp vehicle {what} changed", "html": f"<p>{escape(message)}</p>{link}",
            })
