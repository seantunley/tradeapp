"""Dealer groups (admin): a named set of dealerships, and the group managers who work across all of them from one
login. The access rule itself is in core/tenancy.py; this only manages groups and who belongs to them."""
from __future__ import annotations

import hashlib
import json
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

import docstore
import governance
import trash
from core.auth import require_admin
from core.tenancy import live
from core.db import db
from core.util import now_utc
from billing import groups as group_billing
from routes.security_operators import step_up

router = APIRouter()


class GroupIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(..., min_length=1, max_length=120)
    dealership_ids: List[str] = Field(default_factory=list, max_length=200)


class GroupPatch(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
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
    groups, dealerships, members = await docstore.read_together(
        db, [("dealer_groups", {}), ("dealerships", {}), ("users", {"dealer_group_id": docstore.Via(0, "id")})],
        projections=[{"_id": 0}, {"_id": 0, "id": 1, "name": 1},
                     {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "dealer_group_id": 1, "dealership_id": 1}],
        pages={0: ([("name", 1)], 500), 1: (None, 5000), 2: (None, 2000)})
    names = {d["id"]: d.get("name") for d in dealerships}
    for g in groups:
        g["dealerships"] = [{"id": i, "name": names.get(i)} for i in g.get("dealership_ids") or []]
        g["managers"] = [m for m in members if m.get("dealer_group_id") == g["id"]]
    return {"groups": groups}


@router.post("/admin/dealer-groups")
async def create_group(payload: GroupIn, current: dict = Depends(require_admin)):
    group = {"id": str(uuid.uuid4()), "name": payload.name.strip(),
             "dealership_ids": await _checked_dealerships(payload.dealership_ids), "created_at": now_utc()}
    await docstore.prepare(db, ["dealer_groups", governance.AUDIT_COLLECTION, *group_billing.tables()])
    async with docstore.transaction(db):  # the group and what it changes about billing, together
        was = await group_billing.before(group["dealership_ids"])
        await db.dealer_groups.insert_one(dict(group))
        billing = await group_billing.changed(was)
    return {"group": group, "billing": billing}


async def _reporting_impact(group, removed, deleting):
    """Count each affected account once, including readers whose access follows the group dynamically."""
    members = set(group.get("dealership_ids") or [])
    if not removed <= members:
        raise HTTPException(409, "Membership has changed. Reload the group before continuing.")
    provinces = set()
    if removed and not deleting:
        async for site in db.dealerships.find({"id": {"$in": sorted(removed)}}, {"_id": 0, "province": 1}):
            if site.get("province"):
                provinces.add(site["province"])
    fields = {key: 1 for key in ("id", "role", "dealership_id", "reporting_mode", "managed_dealership_ids",
                                 "managed_provinces", "scope_version")}
    fields["_id"] = 0
    affected = []
    async for user in db.users.find({"reporting_group_id": group["id"]}, fields):
        mode = user.get("reporting_mode")
        loses_home = user.get("role") == "dealer" and user.get("dealership_id") in removed
        direct = removed.intersection(user.get("managed_dealership_ids") or [])
        provincial = mode == "province" and provinces.intersection(user.get("managed_provinces") or [])
        if mode in ("direct", "province", "group") and (deleting or loses_home or direct or provincial or mode == "group"):
            affected.append((user["id"], user.get("scope_version", 0)))
    affected.sort()
    snapshot = [group["id"], sorted(members), deleting, sorted(removed), affected]
    confirmation = hashlib.sha256(json.dumps(snapshot).encode()).hexdigest()
    return confirmation, [uid for uid, _ in affected]


@router.get("/admin/dealer-groups/{group_id}/reporting-impact")
async def reporting_impact(group_id: str, response: Response, removed: list[str] = Query(default=[], max_length=200),
                           current: dict = Depends(require_admin)):
    """Preview branch removal (repeated removed parameters) or group deletion (no parameters)."""
    response.headers["Cache-Control"] = "private, no-store"
    group = await db.dealer_groups.find_one({"id": group_id}, {"_id": 0, "id": 1, "dealership_ids": 1})
    if not group:
        raise HTTPException(404, "Group not found")
    confirmation, users = await _reporting_impact(group, set(removed), not removed)
    return {"affected": len(users), "confirmation": confirmation}


async def _confirm_removal(group, removed, confirmation, *, deleting=False):
    # Recompute under the same advisory lock as assignment writes. No client-supplied counts.
    digest, users = await _reporting_impact(group, removed, deleting)
    if (users or confirmation is not None) and digest != confirmation:
        raise HTTPException(409, "Reporting access may have changed. Review the removal again.")
    # Governance bounds arrays at 200. Preserve every account ID for large changes.
    for start in range(0, len(users), 200):
        await governance.record("dealer_group.reporting_removed", "Group membership changed reporting access",
                                entity_type="dealer_groups", entity_id=group["id"], db=db, must_commit_with_change=True,
                                details={"deleted": deleting, "removed_dealership_ids": sorted(removed),
                                         "affected_user_ids": users[start:start + 200], "affected_count": len(users)})


@router.patch("/admin/dealer-groups/{group_id}")
async def update_group(group_id: str, payload: GroupPatch, confirmation: str | None = None,
                       current: dict = Depends(require_admin)):
    updates = {}
    if payload.name is not None:
        updates["name"] = payload.name.strip()
    if payload.dealership_ids is not None:
        updates["dealership_ids"] = list(dict.fromkeys(payload.dealership_ids))
    if not updates:
        raise HTTPException(400, "Nothing to change")
    await docstore.prepare(db, ["users", "dealerships", "dealer_groups", governance.AUDIT_COLLECTION, *group_billing.tables()])
    async with docstore.transaction(db):  # serialised with membership changes and deletion of this group
        await docstore.lock(_lock_key(group_id))
        was = {}
        if "dealership_ids" in updates:
            previous = await db.dealer_groups.find_one({"id": group_id})
            members, wanted = set((previous or {}).get("dealership_ids") or []), updates["dealership_ids"]
            # Only what is added must be live: a member switched off since stays, or goes, like any other.
            await _checked_dealerships([i for i in wanted if i not in members])
            removed = members - set(wanted)
            if removed:
                await _confirm_removal(previous, removed, confirmation)
                await db.users.update_many({"reporting_group_id": group_id, "role": "dealer",
                                            "dealership_id": {"$in": sorted(removed)}},
                                           {"$unset": {"reporting_group_id": "", "reporting_mode": "",
                                                       "managed_dealership_ids": "", "managed_provinces": ""},
                                            "$inc": {"scope_version": 1}})
                await db.users.update_many({"reporting_group_id": group_id, "managed_dealership_ids": {"$in": sorted(removed)}},
                                           {"$pull": {"managed_dealership_ids": {"$in": sorted(removed)}},
                                            "$inc": {"scope_version": 1}})
            was = await group_billing.before(sorted(members ^ set(wanted)))
        r = await db.dealer_groups.update_one({"id": group_id}, {"$set": {**updates, "updated_at": now_utc()}})
        if not r.matched_count:
            raise HTTPException(404, "Group not found")
        billing = await group_billing.changed(was)
    return {"group": await db.dealer_groups.find_one({"id": group_id}, {"_id": 0}), "billing": billing}


@router.delete("/admin/dealer-groups/{group_id}")
async def delete_group(group_id: str, confirmation: str | None = None, current: dict = Depends(require_admin)):
    await docstore.prepare(db, ["users", "dealerships", "dealer_groups", governance.AUDIT_COLLECTION, *group_billing.tables()])
    async with docstore.transaction(db):  # members lose the group in the same commit the group goes to the trash
        await docstore.lock(_lock_key(group_id))
        group = await db.dealer_groups.find_one({"id": group_id}, {"_id": 0})
        if not group:
            raise HTTPException(404, "Group not found")
        await _confirm_removal(group, set(), confirmation, deleting=True)
        await db.users.update_many({"dealer_group_id": group_id}, {"$unset": {"dealer_group_id": ""}})
        # A restored group must not silently restore regional authority.
        await db.users.update_many({"reporting_group_id": group_id},
                                   {"$unset": {"reporting_group_id": "", "reporting_mode": "",
                                               "managed_dealership_ids": "", "managed_provinces": ""},
                                    "$inc": {"scope_version": 1}})
        was = await group_billing.before(group.get("dealership_ids") or [])
        await trash.move_to_trash(db, "dealer_groups", {"id": group_id}, label=f"Dealer group {group['name']}",
                                  reason="Removed by an admin")
        billing = await group_billing.changed(was, deleted=group)
        await governance.record("dealer_group.deleted", f"Dealer group {group['name']} deleted",
                                entity_type="dealer_groups", entity_id=group_id)
    # Restoring the group from the trash brings back the group, never its members: they were removed above.
    return {"status": "deleted", "billing": billing}


@router.put("/admin/users/{user_id}/dealer-group")
async def set_membership(user_id: str, payload: Membership, request: Request, current: dict = Depends(require_admin)):
    """Make a dealer user a group manager (or stop them being one). Takes effect on their next request."""
    if (ask := step_up(request)) is not None:
        return ask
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
