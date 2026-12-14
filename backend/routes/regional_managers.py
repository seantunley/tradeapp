"""Regional scope administration and a deliberately narrow dealership directory."""
from __future__ import annotations

from typing import Literal

import docstore
import governance
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from core.auth import end_sessions, get_current_user, require_admin
from core.db import db
from core.regional import directory_page, name_pattern, next_cursor, read_cursor, reporting_identity
from routes.security_operators import step_up
from core.tenancy import REGIONAL_ROLE, dealership_scope, is_regional, live, recheck_admin
from models.registration import PROVINCES

router = APIRouter()
DEALER_FIELDS = {"_id": 0, "id": 1, "name": 1, "province": 1, "address": 1,
                 "active": 1, "archived_at": 1, "deleted_at": 1}
GROUP_FIELDS = {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1, "deleted_at": 1, "archived_at": 1}
MANAGER_FIELDS = {"_id": 0, "id": 1, "email": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1,
                  "scope_version": 1, "reporting_group_id": 1, "reporting_mode": 1, "dealership_id": 1, "managed_dealership_ids": 1, "managed_provinces": 1, "active": 1}


class RegionalAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope_version: int = Field(ge=0, strict=True)
    group_id: str | None = Field(None, min_length=1, max_length=100, pattern=r"^[^\x00]*$")
    mode: Literal["none", "province", "direct", "group"] = "none"
    dealership_ids: list[str] = Field(default_factory=list, max_length=200)
    provinces: list[Literal[PROVINCES]] = Field(default_factory=list, max_length=9)  # type: ignore[valid-type]


async def require_directory_reader(current: dict = Depends(get_current_user)):
    return reporting_identity(current)


async def assignment(target, payload):
    dealer = target.get("role") == "dealer"
    gid = payload.group_id
    mode = payload.mode
    dealers = sorted(set(payload.dealership_ids))
    provinces = sorted(set(payload.provinces))
    if ((mode != "none" and not gid) or (mode == "province") != bool(provinces)
            or (mode == "direct" and not dealers) or (dealers and mode not in ("direct", "province"))):
        raise HTTPException(400, "Choose a group and matching reporting options")
    previous = target.get("reporting_group_id")
    if not dealer and previous and gid and gid != previous:
        raise HTTPException(400, "This account belongs to a different group office")
    if gid:
        group = await db.dealer_groups.find_one({"id": gid, "archived_at": None, "deleted_at": None}, GROUP_FIELDS)
        if not group:
            raise HTTPException(400, "Group is no longer available")
        members = set(group.get("dealership_ids") or [])
        if (dealer and target.get("dealership_id") not in members) or set(dealers) - members:
            raise HTTPException(400, "Assignments must stay within the selected group")
        added = set(dealers) - (set(target.get("managed_dealership_ids") or []) if previous == gid else set())
        if added:
            rows = await db.dealerships.find({"id": {"$in": sorted(added)}}, DEALER_FIELDS).to_list(None)
            if len(rows) != len(added) or any(not live(row) for row in rows):
                raise HTTPException(400, "Direct assignments must reference live dealerships")
    return {"reporting_group_id": (gid if mode != "none" else None) if dealer else gid or previous,
            "reporting_mode": mode, "managed_dealership_ids": dealers, "managed_provinces": provinces}


@router.get("/admin/regional-managers")
async def list_regional_managers(response: Response, offset: int = Query(0, ge=0, le=100000),
                                 limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_admin)):
    """List regional assignments (admin only)."""
    response.headers["Cache-Control"] = "private, no-store"
    q = {"role": REGIONAL_ROLE, "deleted_at": None}
    rows = await db.users.find(q, MANAGER_FIELDS).sort("id", 1).skip(offset).limit(limit + 1).to_list(limit + 1)
    return {"managers": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.put("/admin/users/{user_id}/regional-scope")
async def set_regional_scope(user_id: str, payload: RegionalAssignment, request: Request,
                             current: dict = Depends(require_admin)):
    """Assign or replace regional scope; an empty assignment revokes all reach without granting dealer writes."""
    if required := step_up(request):
        return required
    if user_id == current["id"]:
        raise HTTPException(400, "You cannot change your own role")
    await docstore.prepare(db, ["users", "dealerships", "dealer_groups", "audit_events"])
    async with docstore.transaction(db):
        # Group deletion uses the same advisory locks. No group row lock is acquired after a user row.
        if payload.group_id:
            await docstore.lock("dealer-group:" + payload.group_id)
        # Serialise with account changes and revoke sessions in the same transaction.
        for uid in sorted([current["id"], user_id]):
            await db.users.find_locked({"id": uid})
        await recheck_admin(current)
        if required := step_up(request):
            return required
        target = await db.users.find_one({"id": user_id}, {**MANAGER_FIELDS, "role": 1, "archived_at": 1, "deleted_at": 1})
        if not live(target) or target.get("role") not in (REGIONAL_ROLE, "dealer"):
            raise HTTPException(404, "Active dealer or regional account required")
        if target.get("scope_version", 0) != payload.scope_version:
            raise HTTPException(409, "Assignments changed. Reload the manager and review the latest access.")
        changes = await assignment(target, payload)
        version = payload.scope_version + 1
        unset = {"managed_group_ids": ""}
        if is_regional(target):
            unset.update(dealer_group_id="", is_manager="", is_cover_agent="", is_pricing_agent="")
        await db.users.update_one({"id": user_id}, end_sessions({"$set": {**changes, "scope_version": version}, "$unset": unset}))
        await governance.record("regional_manager.scope_changed", "Reporting assignment changed and sessions revoked",
                                entity_type="users", entity_id=user_id, db=db, must_commit_with_change=True,
                                details={"version": version, "before": {k: target.get(k) for k in changes}, "after": changes})
    return {"ok": True, "user_id": user_id, "scope_version": version}


@router.get("/admin/dealer-directory")
async def dealer_directory(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                           province: str = Query("", max_length=40, pattern=r"^[^\x00]*$"), group_id: str = Query("", max_length=100, pattern=r"^[^\x00]*$"),
                           status: Literal["all", "current", "with_archived_users", "active", "suspended", "archived"] = "all",
                           after: str = Query("", max_length=2048), limit: int = Query(50, ge=1, le=100),
                           current: dict = Depends(require_directory_reader)):
    """Read a bounded page of dealerships and counts in the caller's scope."""
    response.headers["Cache-Control"] = "private, no-store"
    if is_regional(current) and status == "with_archived_users":
        raise HTTPException(403, "Administrator access required")
    boundary = current.get("reporting_group_id") if is_regional(current) else None
    if boundary and group_id and group_id != boundary:
        return {"dealerships": [], "next_after": None}
    return await directory_page(db, await dealership_scope(current), q, province, group_id, status, after, limit, boundary)


@router.get("/admin/dealer-directory/hierarchy")
async def dealer_hierarchy(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                           offset: int = Query(0, ge=0, le=100000),
                           limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_directory_reader)):
    """Read a bounded page of groups, with only in-scope dealership identifiers."""
    response.headers["Cache-Control"] = "private, no-store"
    scope = await dealership_scope(current)
    if scope == frozenset():
        return {"groups": [], "next_offset": None}
    groups = db.dealer_groups
    sql = f"""
        SELECT doc->>'id' AS id, doc->>'name' AS name,
               ARRAY(SELECT member FROM jsonb_array_elements_text(doc->'dealership_ids') member
                     WHERE $1::text[] IS NULL OR member = ANY($1)) AS dealership_ids
        FROM {groups._tbl}
        WHERE coalesce(doc->>'deleted_at','') = '' AND coalesce(doc->>'archived_at','') = ''
          AND ($1::text[] IS NULL OR (doc->'dealership_ids') ?| $1)
          AND ($5::text IS NULL OR doc->>'id' = $5)
          AND ($2::text IS NULL OR lower(doc->>'name') LIKE lower($2) ESCAPE '!')
        ORDER BY (doc->>'id') COLLATE "C" LIMIT $3 OFFSET $4
    """
    async with docstore._acquire(await groups._conn_pool()) as conn:
        rows = await conn.fetch(sql, None if scope is None else list(scope), name_pattern(q) if q.strip() else None, limit + 1, offset,
                                current.get("reporting_group_id") if scope is not None else None)
    return {"groups": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/admin/dealer-directory/applications")
async def dealer_applications(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                              province: str = Query("", max_length=40), after: str = Query("", max_length=2048),
                              limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_admin)):
    """Read pending dealer applications, excluding drafts and internal data."""
    response.headers["Cache-Control"] = "private, no-store"
    stamp, last = read_cursor(after)
    await docstore.prepare(db, ("access_requests", "users"))
    requests = db.access_requests
    sql = f"""
        SELECT doc->>'id' AS id, doc->>'dealership' AS dealership, doc->>'first_name' AS first_name,
               doc->>'surname' AS surname, doc->>'email' AS email, doc->>'mobile' AS mobile,
               doc->>'province' AS province, doc->>'status' AS status, doc->>'created_at' AS created_at,
               doc->>'role' AS role, doc->>'referral_code' AS referral_code,
               coalesce(doc->>'created_at','') COLLATE "C" AS sort_key
        FROM {requests._tbl} r
        WHERE doc->>'status' IN ('new', 'pending', 'under_review')
          AND ($1::text IS NULL OR (coalesce(doc->>'created_at','') COLLATE "C", (doc->>'id') COLLATE "C") < ($1, $5))
          AND NOT EXISTS (SELECT 1 FROM {db.users._tbl} u WHERE lower(u.doc->>'email') = lower(r.doc->>'email')
                          AND coalesce(u.doc->>'deleted_at','') = '')
          AND ($2::text = '' OR doc->>'province' = $2)
          AND ($3::text = '' OR strpos(lower(concat_ws(' ', doc->>'dealership', doc->>'first_name',
                                                       doc->>'surname', doc->>'email')), lower($3)) > 0)
        ORDER BY sort_key DESC, (doc->>'id') COLLATE "C" DESC LIMIT $4
    """
    async with docstore._acquire(await requests._conn_pool()) as conn:
        rows = await conn.fetch(sql, stamp, province, q.strip(), limit + 1, last)
    return {"applications": [{k: v for k, v in row.items() if k != "sort_key"} for row in rows[:limit]],
            "next_after": next_cursor(rows, limit)}
