"""Regional scope administration and a deliberately narrow dealership directory."""
from __future__ import annotations

import asyncio
import re
import secrets
import html
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

import docstore
import governance
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from pymongo.errors import DuplicateKeyError
from core import business_events
from core.auth import end_sessions, get_current_user, hash_password, require_admin
from core.util import now_utc
from core.db import db
from core.regional import network_ids, directory_page, name_pattern, next_cursor, read_cursor, scope_size, performance_report, reporting_identity
from routes.security_operators import STEP_UP, step_up
from core.tenancy import REGIONAL_ROLE, dealership_scope, is_regional, live, recheck_admin
from models.registration import PROVINCES

router = APIRouter()
DEALER_FIELDS = {"_id": 0, "id": 1, "name": 1, "province": 1, "address": 1,
                 "active": 1, "archived_at": 1, "deleted_at": 1}
GROUP_FIELDS = {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1, "deleted_at": 1, "archived_at": 1}
MANAGER_FIELDS = {"_id": 0, "id": 1, "email": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1, "dealer_info.phone": 1,
                  "is_manager": 1, "is_cover_agent": 1, "is_pricing_agent": 1, "invitation_pending": 1,
                  "scope_version": 1, "reporting_group_id": 1, "reporting_mode": 1, "dealership_id": 1, "managed_dealership_ids": 1, "managed_provinces": 1, "active": 1}


class HomePermissions(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    dealership_id: str
    manager: bool
    cover: bool
    previous_manager: bool
    previous_cover: bool


class RegionalAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope_version: int = Field(ge=0, strict=True)
    home: HomePermissions | None = None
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
async def list_regional_managers(response: Response, search: str = Query("", max_length=120),
                                 offset: int = Query(0, ge=0, le=100000),
                                 limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_admin)):
    """List regional assignments (admin only)."""
    response.headers["Cache-Control"] = "private, no-store"
    q = {"role": REGIONAL_ROLE, "deleted_at": None, "archived_at": None}
    if search.strip():
        q["email"] = {"$regex": re.escape(search.strip()), "$options": "i"}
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
    async with business_events.change():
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
        if home := payload.home:
            from core.auth import is_manager, is_cover_agent
            if is_regional(target) or not home.dealership_id or home.dealership_id != target.get("dealership_id"):
                raise HTTPException(400, "Home dealership required")
            if (home.previous_manager, home.previous_cover) != (is_manager(target), is_cover_agent(target)):
                raise HTTPException(409, "Home permissions changed. Reload this user.")
            changes.update(is_manager=home.manager, is_cover_agent=home.cover, is_pricing_agent=home.manager or home.cover)
            await business_events.emit("user.permissions_changed", "Permissions changed", "users", user_id,
                                       dealership_id=home.dealership_id, is_manager=home.manager, is_cover_agent=home.cover)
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
                           dealership_id: str = Query("", max_length=100, pattern=r"^[^\x00]*$"),
                           after: str = Query("", max_length=2048), limit: int = Query(50, ge=1, le=100),
                           current: dict = Depends(require_directory_reader)):
    """Read a bounded page of dealerships and counts in the caller's scope, or one of them by `dealership_id`."""
    response.headers["Cache-Control"] = "private, no-store"
    if is_regional(current) and status == "with_archived_users":
        raise HTTPException(403, "Administrator access required")
    boundary = current.get("reporting_group_id") if is_regional(current) else None
    if boundary and group_id and group_id != boundary:
        return {"dealerships": [], "next_after": None}
    return await directory_page(db, await dealership_scope(current), q, province, group_id, status, after, limit, boundary, dealership_id)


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
                              limit: int = Query(50, ge=1, le=100), status: str = Query("", pattern=r"^(|new|needs_info|declined)$"),
                              current: dict = Depends(require_admin)):
    """Read pending dealer applications, excluding drafts and internal data. `status` narrows to new ones or to those
    waiting for the applicant's answer (#724), or shows the declined ones, with their reason, until they are purged
    (#1612); a reference (AP-1A2B3C4D) finds its application."""
    response.headers["Cache-Control"] = "private, no-store"
    stamp, last = read_cursor(after)
    await docstore.prepare(db, ("access_requests", "users"))
    requests = db.access_requests
    sql = f"""
        SELECT doc->>'id' AS id, doc->>'dealership' AS dealership, doc->>'first_name' AS first_name,
               doc->>'surname' AS surname, doc->>'email' AS email, doc->>'mobile' AS mobile,
               doc->>'province' AS province, doc->>'status' AS status, doc->>'created_at' AS created_at,
               doc->>'role' AS role, doc->>'referral_code' AS referral_code,
               (doc ? 'onboarding_details_enc') AS full_application, (doc ? 'last_reply_at') AS answered,
               -- shown, not hidden (#1612): it can only be declined (onboarding.onboarding_accept refuses it)
               EXISTS (SELECT 1 FROM {db.users._tbl} u WHERE lower(u.doc->>'email') = lower(r.doc->>'email')) AS has_account,
               doc->>'decided_at' AS decided_at, doc->>'decline_reason' AS decline_reason,
               coalesce(doc->>'created_at','') COLLATE "C" AS sort_key
        FROM {requests._tbl} r
        WHERE doc->>'status' = ANY(CASE WHEN $7::text = 'declined' THEN ARRAY['declined']
                                        ELSE ARRAY['new', 'pending', 'under_review', 'needs_info'] END)
          AND ($7::text = '' OR doc->>'status' = $7)
          -- past its purge date it can't be decided (onboarding.open_filter), so it isn't listed (#724 review)
          AND (NOT doc ? 'purge_at' OR (doc->>'purge_at') COLLATE "C" > $6)
          AND ($1::text IS NULL OR (coalesce(doc->>'created_at','') COLLATE "C", (doc->>'id') COLLATE "C") < ($1, $5))
          AND ($2::text = '' OR doc->>'province' = $2)
          AND ($3::text = '' OR strpos(lower(concat_ws(' ', doc->>'dealership', doc->>'first_name',
                                                       doc->>'surname', doc->>'email', doc->>'id')), lower($3)) > 0)
        ORDER BY sort_key DESC, (doc->>'id') COLLATE "C" DESC LIMIT $4
    """
    async with docstore._acquire(await requests._conn_pool()) as conn:
        term = q.strip()
        term = term[3:] if term.upper().startswith("AP-") else term  # a reference is the start of the id
        rows = await conn.fetch(sql, stamp, province, term, limit + 1, last, datetime.now(timezone.utc).isoformat(), status)
    return {"applications": [{k: v for k, v in row.items() if k != "sort_key"} for row in rows[:limit]],
            "next_after": next_cursor(rows, limit)}


@router.post("/auth/regional-sign-out")
async def end_regional_sessions(current: dict = Depends(get_current_user)):
    """End all sessions for the signed-in regional manager."""
    if not is_regional(current):
        raise HTTPException(403, "Regional account required")
    await docstore.prepare(db, ["users", "audit_events"])
    async with docstore.transaction(db):
        result = await db.users.update_one({"id": current["id"], "role": REGIONAL_ROLE}, end_sessions())
        if not result.matched_count:
            raise HTTPException(409, "Your account changed. Sign in again.")
        await governance.record("regional_manager.signed_out", "Regional manager ended all sessions",
                                entity_type="users", entity_id=current["id"], db=db, must_commit_with_change=True)
    return {"ok": True}


@router.get("/admin/access-network")
async def access_network(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                         offset: int = Query(0, ge=0, le=100000), limit: int = Query(30, ge=1, le=100),
                         current: dict = Depends(require_admin)):
    """Search organisations by their own name or any branch. Fetch branches only on selection."""
    response.headers["Cache-Control"] = "private, no-store"
    await docstore.prepare(db, ("dealer_groups", "dealerships", "users"))
    sql = f"""
        WITH organisations AS MATERIALIZED (
            SELECT doc->>'id' AS id, doc->>'name' AS name, doc->'dealership_ids' AS members
            FROM {db.dealer_groups._tbl}
            WHERE coalesce(doc->>'archived_at','') = '' AND coalesce(doc->>'deleted_at','') = ''
        ), memberships AS (
            SELECT id, jsonb_array_elements_text(members) AS branch FROM organisations
        ), locations AS (
            SELECT doc->>'id' AS id, doc->>'name' AS name, doc->>'province' AS province
            FROM {db.dealerships._tbl} WHERE coalesce(doc->>'deleted_at','') = ''
        ), choices AS (
            SELECT 'group' AS kind, g.id, g.name, count(l.id) AS size
            FROM organisations g LEFT JOIN memberships m ON m.id = g.id LEFT JOIN locations l ON m.branch = l.id
            GROUP BY g.id, g.name HAVING $1 = '' OR strpos(lower(g.name),lower($1)) > 0
                OR bool_or(strpos(lower(l.name), lower($1)) > 0)
            UNION ALL
            SELECT 'independent', l.id, l.name, 1 FROM locations l
            WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.branch = l.id)
              AND ($1 = '' OR strpos(lower(l.name),lower($1)) > 0)
            UNION ALL
            SELECT 'unassigned', '', 'Unassigned regional accounts', 0 WHERE $1 = '' AND EXISTS (
                SELECT 1 FROM {db.users._tbl} WHERE doc->>'role' = 'regional_manager'
                  AND coalesce(doc->>'deleted_at','') = '' AND coalesce(doc->>'reporting_group_id','') = '')
        )
        SELECT * FROM choices ORDER BY kind, lower(name), id LIMIT $2 OFFSET $3
    """
    async with docstore._acquire(await db.users._conn_pool()) as conn:
        rows = await conn.fetch(sql, q.strip(), limit + 1, offset)
    return {"items": [dict(row) for row in rows[:limit]], "next_offset": offset + limit if len(rows) > limit else None}


async def organisation_sites(group_id, independent_id):
    if group_id:
        group = await db.dealer_groups.find_one({"id": group_id, "deleted_at": None, "archived_at": None}, GROUP_FIELDS)
        if not group:
            raise HTTPException(404, "Group no longer available")
        ids = group.get("dealership_ids") or []
    else:
        ids = [independent_id] if independent_id else []
    if not ids:
        return []
    fields = {"_id": 0, "id": 1, "name": 1, "province": 1, "active": 1, "archived_at": 1}
    return await db.dealerships.find({"id": {"$in": ids}, "deleted_at": None}, fields).sort("name", 1).to_list(None)


@router.get("/admin/people")
async def people(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                 group_id: str = Query("", max_length=100, pattern=r"^[^\x00]*$"), independent_id: str = Query("", max_length=100, pattern=r"^[^\x00]*$"),
                 branch_id: str = Query("", max_length=100, pattern=r"^[^\x00]*$"), unassigned: bool = False,
                 person_id: str = Query("", max_length=100, pattern=r"^[^\x00]*$"),
                 view: Literal["all", "home", "office", "reporting"] = "all",
                 role: Literal["all", "network", "admin", "regional_manager", "dealer", "group", "manager", "cover"] = "all",
                 state: Literal["all", "active", "invited", "suspended", "archived"] = "all",
                 sort: Literal["name", "role", "status", "access", "email", "base", "grouped"] = "name",
                 descending: bool = False, offset: int = Query(0, ge=0, le=100000), limit: int = Query(40, ge=1, le=100),
                 current: dict = Depends(require_admin)):
    """One admin-only directory. Return display fields for a page, never password or factor data.
    `person_id` reads one person, for a page opened from its own address (#1536)."""
    response.headers["Cache-Control"] = "private, no-store"
    await docstore.prepare(db, ("users", "dealerships", "dealer_groups"))
    if sum(map(bool, (group_id, independent_id, unassigned))) > 1:
        raise HTTPException(400, "Choose one organisation")
    sites = await organisation_sites(group_id, independent_id)
    ids = [d["id"] for d in sites]
    branch = next((d for d in sites if d["id"] == branch_id), None)
    if branch_id and not branch:
        raise HTTPException(400, "Choose a dealership in the selected organisation")
    # Sort the same distinct live dealerships displayed in the editor, across pages.
    coverage = """CASE WHEN reporting_group_id = $8 AND mode <> 'none' THEN
              (SELECT count(*) FROM unnest($15::text[], $16::text[]) s(id, province)
               WHERE mode = 'group' OR s.id = ANY(direct) OR (mode = 'province' AND s.province = ANY(provinces)))
              ELSE 0 END"""
    order = {"base": "lower(base)", "grouped": "external_reader, office DESC, lower(base), lower(name)","name": "lower(name)", "role": "role_label", "status": "status", "access": coverage,
             "email": "lower(email)"}[sort]
    direction = "DESC" if descending else "ASC"
    sql = f"""
        WITH operational_groups AS MATERIALIZED (
            SELECT (doc->>'id') COLLATE "C" AS id, doc->>'name' AS name FROM {db.dealer_groups._tbl}
            WHERE coalesce(doc->>'deleted_at','') = '' AND coalesce(doc->>'archived_at','') = ''
        ), accounts AS (
            SELECT u.doc->>'id' AS id, u.doc->>'email' AS email, u.doc->>'role' AS role,
              coalesce(nullif(trim(concat_ws(' ', u.doc#>>'{{dealer_info,first_name}}',
                  u.doc#>>'{{dealer_info,last_name}}')), ''), nullif(u.doc->>'name',''), u.doc->>'email') AS name,
              CASE WHEN coalesce(u.doc->>'archived_at','') <> '' THEN 'archived'
                   WHEN u.doc->'active' = 'false'::jsonb THEN 'suspended'
                   WHEN u.doc->'invitation_pending' = 'true'::jsonb THEN 'invited' ELSE 'active' END AS status,
              u.doc->>'dealership_id' AS dealership_id, CASE WHEN coalesce(d.doc->>'deleted_at','') = '' THEN d.doc->>'name' END AS dealership,
              g.name AS group_name,
              coalesce(u.doc->'is_manager',u.doc->'is_pricing_agent','false'::jsonb) = 'true'::jsonb AS manager,
              coalesce(u.doc->'is_cover_agent',u.doc->'is_pricing_agent','false'::jsonb) = 'true'::jsonb AS cover,
              coalesce((u.doc->>'scope_version')::int, 0) AS scope_version,
              u.doc->>'reporting_group_id' AS reporting_group_id,
              coalesce(u.doc->>'reporting_mode','none') AS mode,
              ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(u.doc->'managed_dealership_ids') = 'array'
                    THEN u.doc->'managed_dealership_ids' ELSE '[]'::jsonb END)) AS direct,
              ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(u.doc->'managed_provinces') = 'array'
                    THEN u.doc->'managed_provinces' ELSE '[]'::jsonb END)) AS provinces,
              u.doc->>'role' = 'regional_manager' AS office,
              CASE WHEN u.doc->>'role' = 'regional_manager' THEN 'Group office'
                   WHEN coalesce(d.doc->>'deleted_at','') <> '' THEN 'Deleted dealership'
                   ELSE coalesce(d.doc->>'name','No dealership') END AS base
            FROM {db.users._tbl} u
            LEFT JOIN {db.dealerships._tbl} d ON (d.doc->>'id') COLLATE "C" = u.doc->>'dealership_id'
            LEFT JOIN operational_groups g ON g.id = u.doc->>'dealer_group_id'
            WHERE u.doc->>'role' IN ('admin','regional_manager','dealer') AND coalesce(u.doc->>'deleted_at','') = ''
              AND ($14 = '' OR (u.doc->>'id') COLLATE "C" = $14)
              AND (NOT $6::boolean
                OR (u.doc->>'role' = 'dealer' AND (u.doc->>'dealership_id') COLLATE "C" = ANY($7::text[]))
                OR (u.doc->>'role' = 'regional_manager' AND ($8 <> '' OR $9::boolean)
                    AND coalesce(u.doc->>'reporting_group_id','') = $8))
        ), people AS (
            SELECT *, ($10 <> '' AND (office OR dealership_id IS DISTINCT FROM $10)) AS external_reader,
                CASE WHEN mode = 'group' THEN 'Entire group'
                     WHEN mode = 'province' THEN array_to_string(provinces, ', ')
                     WHEN mode = 'direct' THEN concat(cardinality(direct), ' direct')
                     ELSE 'Off' END AS access_label
            FROM accounts
            WHERE ($10 = '' OR (NOT office AND dealership_id = $10) OR
                ($11::boolean AND reporting_group_id = $8 AND status = 'active' AND
                 (mode = 'group' OR (mode = 'province' AND $12 = ANY(provinces))
                   OR (mode IN ('direct','province') AND $10 = ANY(direct)))))
              AND ($13 = 'all' OR ($13 = 'office' AND office) OR ($13 = 'home' AND NOT office AND ($10 = '' OR dealership_id = $10))
                OR ($13 = 'reporting' AND reporting_group_id = $8 AND mode <> 'none'))
        )
        SELECT *, count(*) OVER () AS matches, CASE WHEN role = 'admin' THEN 'Admin'
            WHEN role = 'regional_manager' THEN 'Regional manager' WHEN group_name IS NOT NULL THEN 'Group manager'
            WHEN manager THEN 'Dealership manager' ELSE 'Dealer' END AS role_label FROM people
        WHERE ($1 = 'all' OR ($1 = 'network' AND role <> 'admin') OR (role = $1 AND ($1 <> 'dealer' OR (NOT manager AND group_name IS NULL))) OR (role = 'dealer' AND
             (($1 = 'manager' AND manager) OR ($1 = 'cover' AND cover) OR ($1 = 'group' AND group_name IS NOT NULL))))
          AND ($2 = 'all' OR status = $2)
          AND ($3 = '' OR strpos(lower(concat_ws(' ', name, email, base, group_name, access_label)), lower($3)) > 0)
        ORDER BY {order} {direction}, id LIMIT $4 OFFSET $5
    """
    active_sites = [s for s in sites if live(s)]
    extra = ([s["id"] for s in active_sites], [s.get("province") or "" for s in active_sites]) if sort == "access" else ()
    async with docstore._acquire(await db.users._conn_pool()) as conn:
        rows = await conn.fetch(sql, role, state, q.strip(), limit, offset, bool(group_id or independent_id or unassigned),
                                ids, group_id, unassigned, branch_id, bool(group_id and branch and live(branch)),
                                (branch or {}).get('province') or '', view, person_id, *extra)
        if ids:
            counts = await conn.fetch(f"""
                SELECT (doc->>'dealership_id') COLLATE "C" AS site_id, count(*) AS users
                FROM {db.users._tbl}
                WHERE doc->>'role' = 'dealer' AND coalesce(doc->>'deleted_at', '') = ''
                  AND (doc->>'dealership_id') COLLATE "C" = ANY($1::text[])
                GROUP BY 1
            """, ids)
            totals = {r["site_id"]: r["users"] for r in counts}
            for site in sites:
                site["users"] = totals.get(site["id"], 0)
    result = [dict(row) for row in rows]
    if role == "network" and result:
        # Only hydrate destinations for matching users on this page. Never scan groups per person.
        homes = {r["dealership_id"] for r in result if r["dealership"] and not r["office"]}
        reporting = {r["reporting_group_id"] for r in result if r["reporting_group_id"]}
        destinations = {}
        by_site = {}
        async for group in db.dealer_groups.find({"deleted_at": None, "archived_at": None, "$or": [
            {"id": {"$in": sorted(reporting)}}, {"dealership_ids": {"$in": sorted(homes)}}]}, GROUP_FIELDS):
            option = {"id": group["id"], "name": group["name"], "kind": "group", "size": len(group["dealership_ids"])}
            destinations[group["id"]] = option
            for site_id in homes.intersection(group["dealership_ids"]):
                by_site.setdefault(site_id, []).append(option)
        for person in result:
            office = destinations.get(person["reporting_group_id"])
            if person["office"]:
                person["destinations"] = [office or {"id": "", "name": "Unassigned regional accounts", "kind": "unassigned", "size": 0}]
            elif person["dealership"]:
                choices = by_site.get(person["dealership_id"], [])
                person["destinations"] = ([office] if office in choices else choices) or [
                    {"id": person["dealership_id"], "name": person["dealership"], "kind": "independent", "size": 1}]
            else:
                person["destinations"] = []
    return {"sites": sites, "people": result, "total": rows[0]["matches"] if rows else 0}


@router.get("/admin/regional-managers/{user_id}")
async def manager_details(user_id: str, response: Response, current: dict = Depends(require_admin)):
    """Load assignment labels only for the regional account being edited."""
    response.headers["Cache-Control"] = "private, no-store"
    person = await db.users.find_one({"id": user_id, "role": REGIONAL_ROLE, "deleted_at": None}, MANAGER_FIELDS)
    if not person:
        raise HTTPException(404, "Regional manager not found")
    names = {}
    for field, table in [("managed_dealership_ids", db.dealerships)]:
        ids = person.get(field) or []
        if ids:
            async for row in table.find({"id": {"$in": ids}}, DEALER_FIELDS):
                names[row["id"]] = (row.get("name") or "Unnamed") + ("" if live(row) else " (inactive)")
    return {**person, "labels": names}


class AccountState(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    active: bool
    scope_version: int = Field(ge=0)


@router.put("/admin/regional-managers/{user_id}/status")
async def set_manager_status(user_id: str, payload: AccountState, request: Request, current: dict = Depends(require_admin)):
    """Suspend or restore a dedicated regional account and revoke existing sessions."""
    if required := step_up(request):
        return required
    await docstore.prepare(db, ["users", "audit_events", "password_resets"])
    async with docstore.transaction(db):
        for uid in sorted({current["id"], user_id}):
            await db.users.find_locked({"id": uid})
        await recheck_admin(current)
        if required := step_up(request):
            return required
        target = await db.users.find_one({"id": user_id, "role": REGIONAL_ROLE, "deleted_at": None, "archived_at": None}, MANAGER_FIELDS)
        if not target:
            raise HTTPException(404, "Regional manager not found")
        if target.get("scope_version", 0) != payload.scope_version:
            raise HTTPException(409, "Access has changed. Reopen the user and try again.")
        version = payload.scope_version + 1
        await db.users.update_one({"id": user_id, "role": REGIONAL_ROLE},
                                  end_sessions({"$set": {"active": payload.active, "scope_version": version}}))
        if not payload.active:
            await db.password_resets.delete_many({"user_id": user_id})
        await governance.record("regional_manager.status", "Restored regional manager" if payload.active else "Suspended regional manager",
                                entity_type="users", entity_id=user_id, db=db, must_commit_with_change=True)
    return {"active": payload.active, "scope_version": version}


async def _lock_manager(user_id: str, request: Request, current: dict) -> dict:
    """Inside a transaction: the admin and the regional account, locked, with the admin's session and recent passkey or
    code checked again under the lock."""
    for uid in sorted({current["id"], user_id}):
        await db.users.find_locked({"id": uid}, {"_id": 0, "id": 1})
    await recheck_admin(current)
    if step_up(request) is not None:
        raise HTTPException(403, STEP_UP["detail"])
    target = await db.users.find_one({"id": user_id, "role": REGIONAL_ROLE, "deleted_at": None, "archived_at": None}, MANAGER_FIELDS)
    if not target:
        raise HTTPException(404, "Regional manager not found")
    return target


class SignInEmail(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr
    scope_version: int = Field(ge=0, strict=True)


@router.put("/admin/regional-managers/{user_id}/email")
async def set_manager_email(user_id: str, payload: SignInEmail, request: Request, current: dict = Depends(require_admin)):
    """Correct a regional manager's sign-in email, end their sessions and cancel their unused password links (#1611)."""
    from routes.auth import cancel_password_links
    if required := step_up(request):
        return required
    email, taken = payload.email.lower(), "That email already has an account"
    await docstore.prepare(db, ["users", "audit_events", "password_resets"])
    async with docstore.transaction(db):
        target = await _lock_manager(user_id, request, current)
        if target.get("scope_version", 0) != payload.scope_version:
            raise HTTPException(409, "Access has changed. Reopen the user and try again.")
        if email == target["email"]:
            raise HTTPException(400, "That is already the email they sign in with.")
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):  # an archived account keeps its address
            raise HTTPException(409, taken)
        version = payload.scope_version + 1
        try:
            await db.users.update_one({"id": user_id}, end_sessions({"$set": {"email": email, "scope_version": version}}))
        except DuplicateKeyError:  # taken at the same moment (unique email index)
            raise HTTPException(409, taken) from None
        await cancel_password_links(user_id)
        await governance.record("regional_manager.email_changed", "Changed a regional manager's sign-in email and ended their sessions",
                                entity_type="users", entity_id=user_id, db=db, must_commit_with_change=True,
                                details={"fields": ["email"]})
    return {"ok": True, "email": email, "scope_version": version}


class RegionalAccount(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    group_id: str = Field(min_length=1, max_length=100, pattern=r"^[^\x00]*$")
    email: EmailStr
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)


async def _invitation_base() -> str:
    """The address the invitation link opens, once email can be sent. 503 before anything is made or cancelled."""
    from notifications.dispatch import email_ready
    from routes.auth import _app_base_url_from_request
    base = _app_base_url_from_request(None)
    if not base or not await email_ready():
        raise HTTPException(503, "Configure the application URL and invitation email service first.")
    return base


async def _send_invitation(base: str, email: str, token: str) -> bool:
    from core.util import send_email
    url = f"{base}/reset-password?token={token}"
    link = html.escape(url, quote=True)
    # The text part carries the same link: a client that shows only text must still be able to set the password.
    return await send_email(to=email, subject="Your TradeApp regional manager invitation",
                            html=('<p>You’ve been invited to join TradeApp as a regional manager.</p>'
                                  '<p>Choose a password within 30 minutes. This link works once. '
                                  'Set up two-factor authentication when you sign in.</p>'
                                  f'<p><a href="{link}">Set your password</a></p>'
                                  '<p>If you didn’t expect this invitation, ignore this email.</p>'),
                            text="You’ve been invited to join TradeApp as a regional manager.\n\n"
                                 "Choose a password within 30 minutes. This link works once. "
                                 "Set up two-factor authentication when you sign in.\n\n"
                                 f"Set your password: {url}\n\n"
                                 "If you didn’t expect this invitation, ignore this email.")


@router.post("/admin/regional-managers", status_code=201)
async def create_regional_manager(payload: RegionalAccount, request: Request,
                                  current: dict = Depends(require_admin)):
    """Create a dedicated regional account with no dealership reach until assigned."""
    from routes.auth import issue_password_link

    if required := step_up(request):
        return required
    base = await _invitation_base()
    # The account has no known password until the recipient sets their own.
    hashed = await asyncio.to_thread(hash_password, secrets.token_urlsafe(32))
    uid, email = str(uuid.uuid4()), payload.email.lower()
    await docstore.prepare(db, ["users", "audit_events", "password_resets", "dealer_groups"])
    async with docstore.transaction(db):
        await docstore.lock("dealer-group:" + payload.group_id)
        if not await db.dealer_groups.find_one({"id": payload.group_id, "deleted_at": None, "archived_at": None}):
            raise HTTPException(400, "Group no longer available")
        await recheck_admin(current)
        if required := step_up(request):
            return required
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, "That email already has an account")
        try:
            await db.users.insert_one({"id": uid, "email": email, "password_hash": hashed, "role": REGIONAL_ROLE,
                                       "active": True, "invitation_pending": True, "scope_version": 0,
                                       "dealer_info": {"first_name": payload.first_name, "last_name": payload.last_name, "phone": ""},
                                       "reporting_group_id": payload.group_id, "reporting_mode": "none",
                                        "managed_dealership_ids": [], "managed_provinces": [],
                                       "created_at": now_utc(), "created_by_admin_id": current["id"]})
        except DuplicateKeyError:
            raise HTTPException(409, "That email already has an account")
        await governance.record("regional_manager.created", "Dedicated Regional Manager account created with empty scope",
                                entity_type="users", entity_id=uid, db=db, must_commit_with_change=True)
        _, token = await issue_password_link({"id": uid, "email": email}, request, invitation=True)
    return {"id": uid, "email": email, "scope_version": 0, "invitation_sent": await _send_invitation(base, email, token)}


class InvitationAgain(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope_version: int = Field(ge=0, strict=True)


@router.post("/admin/regional-managers/{user_id}/invitation")
async def resend_invitation(user_id: str, payload: InvitationAgain, request: Request, current: dict = Depends(require_admin)):
    """Send the invitation again while the manager hasn't set a password; the earlier link stops working (#1611)."""
    from routes.auth import cancel_password_links, issue_password_link, too_many_links

    if required := step_up(request):
        return required
    base = await _invitation_base()
    await docstore.prepare(db, ["users", "audit_events", "password_resets"])
    async with docstore.transaction(db):
        target = await _lock_manager(user_id, request, current)
        if target.get("scope_version", 0) != payload.scope_version:  # the address may have changed since it was confirmed
            raise HTTPException(409, "Access has changed. Reopen the user and try again.")
        if target.get("active") is not True:
            raise HTTPException(409, "Restore this account before sending the link.")
        if target.get("invitation_pending") is not True:
            raise HTTPException(409, "They have already set a password. They can use Forgot password on the sign-in screen.")
        if await too_many_links(target["email"]):
            raise HTTPException(429, "Three links have gone to this address in the last hour. Try again later.")
        await cancel_password_links(user_id)
        await governance.record("regional_manager.invited_again", "Sent a regional manager's invitation again",
                                entity_type="users", entity_id=user_id, db=db, must_commit_with_change=True)
        _, token = await issue_password_link({"id": user_id, "email": target["email"]}, request, invitation=True)
    return {"invitation_sent": await _send_invitation(base, target["email"], token)}


@router.post("/admin/regional-managers/preview")
async def preview_scope(payload: RegionalAssignment, response: Response, details: bool = False,
                        after: str = Query("", max_length=2048), current: dict = Depends(require_admin)):
    """Count distinct live dealerships and optionally explain access to a page of them."""
    response.headers["Cache-Control"] = "private, no-store"
    proposed = {"role": REGIONAL_ROLE, "reporting_mode": payload.mode, "reporting_group_id": payload.group_id,
                "managed_dealership_ids": payload.dealership_ids, "managed_provinces": payload.provinces}
    if not details:
        return {"dealership_count": await scope_size(db, proposed)}
    ids = await network_ids(db, proposed)
    page = await directory_page(db, ids, "", "", "", "active", after, 40)
    result = []
    for row in page["dealerships"]:
        via = [g["name"] for g in row["groups"] if payload.mode == "group" and g["id"] == payload.group_id]
        if row["province"] in payload.provinces:
            via.append(row["province"])
        if row["id"] in payload.dealership_ids:
            via.append("Direct assignment")
        result.append({"name": row["name"], "id": row["id"], "via": via})
    return {"dealership_count": len(ids), "dealerships": result, "next_after": page["next_after"]}


@router.get("/admin/dealer-directory/team")
async def dealership_team(response: Response, dealership_id: str = Query(..., min_length=1, max_length=100),
                          after: str = Query("", max_length=100, pattern=r"^[^\x00]*$"), limit: int = Query(50, ge=1, le=100),
                          current: dict = Depends(require_directory_reader)):
    """Read the minimal team directory for one authorised dealership."""
    response.headers["Cache-Control"] = "private, no-store"
    scope = await dealership_scope(current)
    if scope is not None and dealership_id not in scope:
        raise HTTPException(404, "Dealership not found")
    if not await db.dealerships.find_one({"id": dealership_id, "deleted_at": None}, {"_id": 0, "id": 1}):
        raise HTTPException(404, "Dealership not found")
    query = {"dealership_id": dealership_id, "role": "dealer", "deleted_at": None}
    if after:
        query["id"] = {"$gt": after}
    fields = {"_id": 0, "id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1, "dealer_info.job_title": 1,
              "active": 1, "archived_at": 1}
    rows = await db.users.find(query, fields).sort("id", 1).limit(limit + 1).to_list(limit + 1)
    return {"users": rows[:limit], "next_after": rows[limit - 1]["id"] if len(rows) > limit else None}


_report_lock = asyncio.Lock()


async def _connected_report(request, current, period, now):
    # A disconnect cancels both pool waiting and asyncpg's in-flight statement.
    async def run():
        async with _report_lock:
            return await performance_report(db, current, now - period * 2, now - period, now)

    # Polling is_disconnected() misses disconnects through HTTP middleware.
    # This GET has no body consumer. Wait for the ASGI event even while queued.
    # The first event is the empty body, and a cancel that lands while the middleware hands it over is lost there. So
    # look whether the report is done before waiting again, or a quick report would never be sent (#1459).
    async def disconnected():
        while not task.done() and (await request.receive())["type"] != "http.disconnect":
            continue

    task = asyncio.create_task(run())
    closed = asyncio.create_task(disconnected())
    try:
        done, _ = await asyncio.wait({task, closed}, return_when=asyncio.FIRST_COMPLETED)
        if task not in done:
            raise HTTPException(499, "Report closed")
        return task.result()
    finally:
        for pending in (task, closed):
            if not pending.done():
                pending.cancel()
        await asyncio.gather(task, closed, return_exceptions=True)


@router.get("/admin/dealer-directory/analytics")
async def dealer_analytics(request: Request, response: Response, days: int = Query(30, ge=30, le=90),
                           current: dict = Depends(require_directory_reader)):
    """Compare two bounded submission cohorts using read-only scoped aggregates."""
    if days not in (30, 60, 90):
        raise HTTPException(422, "Choose 30, 60 or 90 days")
    response.headers["Cache-Control"] = "private, no-store"
    now = datetime.now(timezone.utc)
    period = timedelta(days=days)
    metrics = await _connected_report(request, current, period, now)
    return {"days": days, "as_of": now.isoformat(), **metrics}
