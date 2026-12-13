"""Dealer groups (admin): a named set of dealerships, and the group managers who work across all of them from one
login. The access rule itself is in core/tenancy.py; this only manages groups and who belongs to them."""
from __future__ import annotations

import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import docstore
import governance
import trash
from core.auth import require_admin
from core.tenancy import live
from core.db import db
from core.util import now_utc

router = APIRouter()


class GroupIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    dealership_ids: List[str] = Field(default_factory=list, max_length=200)


class GroupPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    dealership_ids: Optional[List[str]] = Field(default=None, max_length=200)


class Membership(BaseModel):
    group_id: Optional[str] = None  # null removes the user from their group


async def _checked_dealerships(ids: List[str]) -> List[str]:
    """Existing, live dealerships only (not suspended, archived or deleted)."""
    ids = list(dict.fromkeys(ids))
    rows = await db.dealerships.find({"id": {"$in": ids}},
                                     {"_id": 0, "id": 1, "active": 1, "archived_at": 1, "deleted_at": 1}).to_list(len(ids) or 1)
    ok = {d["id"] for d in rows if live(d)}
    bad = [i for i in ids if i not in ok]
    if bad:
        raise HTTPException(400, f"Not a live dealership (unknown, suspended or archived): {', '.join(bad[:5])}")
    return ids


def _lock_key(group_id: str) -> str:
    return f"dealer-group:{group_id}"


@router.get("/admin/dealer-groups")
async def list_groups(current: dict = Depends(require_admin)):
    groups = await db.dealer_groups.find({}, {"_id": 0}).sort("name", 1).to_list(500)
    names = {d["id"]: d.get("name") for d in await db.dealerships.find({}, {"_id": 0, "id": 1, "name": 1}).to_list(5000)}
    members = await db.users.find({"dealer_group_id": {"$in": [g["id"] for g in groups]}},
                                  {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "dealer_group_id": 1,
                                   "dealership_id": 1}).to_list(2000)
    for g in groups:
        g["dealerships"] = [{"id": i, "name": names.get(i)} for i in g.get("dealership_ids") or []]
        g["managers"] = [m for m in members if m.get("dealer_group_id") == g["id"]]
    return {"groups": groups}


@router.post("/admin/dealer-groups")
async def create_group(payload: GroupIn, current: dict = Depends(require_admin)):
    group = {"id": str(uuid.uuid4()), "name": payload.name.strip(),
             "dealership_ids": await _checked_dealerships(payload.dealership_ids), "created_at": now_utc()}
    await db.dealer_groups.insert_one(dict(group))
    return {"group": group}


@router.patch("/admin/dealer-groups/{group_id}")
async def update_group(group_id: str, payload: GroupPatch, current: dict = Depends(require_admin)):
    updates = {}
    if payload.name is not None:
        updates["name"] = payload.name.strip()
    if payload.dealership_ids is not None:
        updates["dealership_ids"] = await _checked_dealerships(payload.dealership_ids)
    if not updates:
        raise HTTPException(400, "Nothing to change")
    async with docstore.transaction(db):  # serialised with membership changes and deletion of this group
        await docstore.lock(_lock_key(group_id))
        if "dealership_ids" in updates:
            previous = await db.dealer_groups.find_one({"id": group_id})
            removed = set((previous or {}).get("dealership_ids") or []) - set(updates["dealership_ids"])
            if removed:
                await db.users.update_many({"reporting_group_id": group_id, "role": "dealer",
                                            "dealership_id": {"$in": sorted(removed)}},
                                           {"$unset": {"reporting_group_id": "", "reporting_mode": "",
                                                       "managed_dealership_ids": "", "managed_provinces": ""},
                                            "$inc": {"scope_version": 1}})
                await db.users.update_many({"reporting_group_id": group_id, "managed_dealership_ids": {"$in": sorted(removed)}},
                                           {"$pull": {"managed_dealership_ids": {"$in": sorted(removed)}},
                                            "$inc": {"scope_version": 1}})
        r = await db.dealer_groups.update_one({"id": group_id}, {"$set": {**updates, "updated_at": now_utc()}})
        if not r.matched_count:
            raise HTTPException(404, "Group not found")
    return {"group": await db.dealer_groups.find_one({"id": group_id}, {"_id": 0})}


@router.delete("/admin/dealer-groups/{group_id}")
async def delete_group(group_id: str, current: dict = Depends(require_admin)):
    async with docstore.transaction(db):  # members lose the group in the same commit the group goes to the trash
        await docstore.lock(_lock_key(group_id))
        group = await db.dealer_groups.find_one({"id": group_id}, {"_id": 0})
        if not group:
            raise HTTPException(404, "Group not found")
        await db.users.update_many({"dealer_group_id": group_id}, {"$unset": {"dealer_group_id": ""}})
        # A restored group must not silently restore regional authority.
        await db.users.update_many({"reporting_group_id": group_id},
                                   {"$unset": {"reporting_group_id": "", "reporting_mode": "",
                                               "managed_dealership_ids": "", "managed_provinces": ""},
                                    "$inc": {"scope_version": 1}})
        await trash.move_to_trash(db, "dealer_groups", {"id": group_id}, label=f"Dealer group {group['name']}",
                                  reason="Removed by an admin")
        await governance.record("dealer_group.deleted", f"Dealer group {group['name']} deleted",
                                entity_type="dealer_groups", entity_id=group_id)
    # Restoring the group from the trash brings back the group, never its members: they were removed above.
    return {"status": "deleted"}


@router.put("/admin/users/{user_id}/dealer-group")
async def set_membership(user_id: str, payload: Membership, current: dict = Depends(require_admin)):
    """Make a dealer user a group manager (or stop them being one). Takes effect on their next request."""
    user = await db.users.find_one({"id": user_id, "role": "dealer"},
                                   {"_id": 0, "id": 1, "email": 1, "active": 1, "archived_at": 1, "deleted_at": 1})
    if not user:
        raise HTTPException(404, "Dealer user not found")
    if payload.group_id and (user.get("active") is False or user.get("archived_at") or user.get("deleted_at")):
        raise HTTPException(400, "A suspended or archived user can't be made a group manager.")
    async with docstore.transaction(db):  # checked and changed under the group's lock, audited in the same commit
        if payload.group_id:
            await docstore.lock(_lock_key(payload.group_id))
            if not await db.dealer_groups.find_one({"id": payload.group_id}, {"_id": 1}):
                raise HTTPException(404, "Group not found")
            r = await db.users.update_one({"id": user_id, "role": "dealer"}, {"$set": {"dealer_group_id": payload.group_id}})
            if not r.matched_count:
                raise HTTPException(409, "User role changed. Reload and retry.")
        else:
            r = await db.users.update_one({"id": user_id, "role": "dealer"}, {"$unset": {"dealer_group_id": ""}})
            if not r.matched_count:
                raise HTTPException(409, "User role changed. Reload and retry.")
        await governance.record("dealer_group.membership",
                                f"Dealer group for {user['email']}: {payload.group_id or 'none'}",
                                entity_type="users", entity_id=user_id)
    return {"ok": True, "user_id": user_id, "group_id": payload.group_id}
