"""Tenancy: which dealerships' data a user may see and change. The one place this is decided, so every endpoint
answers the same way and wider access (dealer groups) is added here, not in each route.

- TradeAPP admins: every dealership (scope None).
- Dealer users: their own dealership.
- Group managers (a dealer user with dealer_group_id): their own dealership plus every dealership in the group.
  They act for one of them at a time (the app's X-Dealership-Id header, checked in attach_group), so records
  they create and bill go to that dealership, or view all of them at once ("all") on list screens.
Cover agents' blind read of other dealerships' submissions is a separate, narrower rule
(core.dealerships._can_access_submission) used only where the response hides the owner and TradeAPP's price."""
from __future__ import annotations

from typing import Optional

from fastapi import HTTPException

from core.dealerships import ALL_REFUSED, _get_user_dealership_id


def live(d: Optional[dict]) -> bool:
    """A dealership that may act: exists, not suspended, archived or deleted."""
    return d is not None and d.get("active") is not False and not d.get("archived_at") and not d.get("deleted_at")


async def dealership_scope(user: dict) -> Optional[frozenset[str]]:
    """None means every dealership. Otherwise the dealerships this user acts for (possibly none)."""
    if user.get("role") == "admin":
        return None
    if user.get("dealership_ids"):
        return frozenset(user["dealership_ids"])
    own = await _get_user_dealership_id(user)
    return frozenset([own]) if own else frozenset()


async def visible_dealerships(user: dict):
    """The `dealership_id` value for a list query: the acting dealership, or all of a group manager's dealerships
    when they view them together. Admins are handled by the caller (no filter)."""
    if user.get("view_all") and user.get("dealership_ids"):
        return {"$in": list(user["dealership_ids"])}
    return await _get_user_dealership_id(user)


async def attach_group(user: dict, acting: Optional[str], writing: bool = False) -> None:
    """For a group manager: the group's live dealerships, and the one this request acts for. Called for every
    request by core.auth, so removing someone from a group, or a dealership from a group, or suspending, archiving
    or deleting a dealership, applies at once. A group that no longer exists gives no reach at all. A request that
    changes data may only touch the dealership it acts for (see owns)."""
    from core.db import db
    home = user.get("dealership_id")
    group = await db.dealer_groups.find_one({"id": user["dealer_group_id"]}, {"_id": 0, "dealership_ids": 1, "name": 1})
    if not group:  # removed group (or a stale id): an ordinary dealer again
        if acting and acting not in ("all", home):
            raise HTTPException(403, "That dealership is not one of yours.")
        return
    others = [d for d in group.get("dealership_ids") or [] if d and d != home]
    rows = await db.dealerships.find({"id": {"$in": others}},
                                     {"_id": 0, "id": 1, "active": 1, "archived_at": 1, "deleted_at": 1}).to_list(500)
    ok = {d["id"] for d in rows if live(d)}
    ids = list(dict.fromkeys([d for d in [home, *others] if d and (d == home or d in ok)]))
    user.update(dealership_ids=ids, home_dealership_id=home, dealer_group_name=group.get("name"), _writing=writing)
    if acting == "all":
        user["view_all"] = True
    elif acting and acting != home:
        if acting not in ids:
            raise HTTPException(403, "That dealership is not one of yours.")
        user["dealership_id"] = acting


async def in_scope(user: dict, record: dict) -> bool:
    """Is this record one of the user's dealerships at all (the whole group, reading or writing)? For rules such as
    "a group never covers its own cars"; changing a record is decided by owns()."""
    scope = await dealership_scope(user)
    return scope is None or (bool(record.get("dealership_id")) and record["dealership_id"] in scope)


async def owns(user: dict, record: dict, write: Optional[bool] = None) -> bool:
    """May this user act on this record as its dealership? Rows from before dealerships existed carry only the
    submitting user's id, so they belong to that user alone.

    write: does the caller change anything (a write, a charge, a vendor lookup)? By default a request that isn't
    GET/HEAD/OPTIONS is a write; a read with a side effect passes write=True for that side effect."""
    scope = await dealership_scope(user)
    if scope is None:
        return True
    if (user.get("_writing") if write is None else write) and user.get("dealership_ids"):
        # A group manager changes only the dealership they act for, so a charge, invoice or audit entry can never
        # land on a different dealership from the record it concerns. "All" names no dealership: no change at all.
        if user.get("view_all"):
            return False
        scope = frozenset([user.get("dealership_id")])
    if record.get("dealership_id"):
        return record["dealership_id"] in scope
    return bool(record.get("dealer_id")) and record.get("dealer_id") == user.get("id")


async def recheck_reach(user: dict, dealership_id: str) -> None:
    """Inside a paid write's transaction (billing.spend_guard): may this user still charge this dealership? Sign-in
    read their account, group and dealerships at the start of the request; a suspension, archive, lock or group
    change committed since then is seen here. Each revocation takes one of the locks taken here (the dealership's
    wallet-spend lock is the caller's, then user-reach, then dealer-group), so none can commit between this check
    and the charge."""
    import docstore
    from core.db import db
    if user.get("role") == "admin":
        return
    if user.get("view_all"):
        raise HTTPException(400, ALL_REFUSED)
    await docstore.lock(f"user-reach:{user['id']}")
    me = await db.users.find_one({"id": user["id"]}, {"_id": 0, "active": 1, "archived_at": 1, "deleted_at": 1,
                                                       "security_locked_at": 1, "dealership_id": 1, "dealer_group_id": 1})
    if not me or not live(me) or me.get("security_locked_at"):
        raise HTTPException(403, "Your account is no longer active.")
    if not live(await db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "active": 1, "archived_at": 1,
                                                                         "deleted_at": 1})):
        raise HTTPException(403, "That dealership is suspended or no longer exists.")
    if dealership_id == me.get("dealership_id"):
        return
    gid = me.get("dealer_group_id")
    if gid:
        await docstore.lock(f"dealer-group:{gid}")
        group = await db.dealer_groups.find_one({"id": gid}, {"_id": 0, "dealership_ids": 1})
        if group and dealership_id in (group.get("dealership_ids") or []):
            return
    raise HTTPException(403, "That dealership is not one of yours.")


async def require_owner(user: dict, record: dict, message: str = "Not authorized") -> None:
    if not await owns(user, record):
        raise HTTPException(403, message)
