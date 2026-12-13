"""Regional scope administration and a deliberately narrow dealership directory."""
from __future__ import annotations

import asyncio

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
from core.auth import end_sessions, get_current_user, hash_password, require_admin
from core.util import now_utc
from core.db import db
from core.regional import network_ids, directory_page, name_pattern, next_cursor, read_cursor, scope_size, performance_report
from routes.security_operators import step_up
from core.tenancy import REGIONAL_ROLE, dealership_scope, is_regional, live, recheck_admin
from models.registration import PROVINCES

router = APIRouter()
DEALER_FIELDS = {"_id": 0, "id": 1, "name": 1, "province": 1, "address": 1,
                 "active": 1, "archived_at": 1, "deleted_at": 1}
GROUP_FIELDS = {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1, "deleted_at": 1, "archived_at": 1}
MANAGER_FIELDS = {"_id": 0, "id": 1, "email": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1,
                  "invitation_pending": 1, "scope_version": 1, "managed_group_ids": 1, "managed_dealership_ids": 1, "managed_provinces": 1, "active": 1}


class RegionalAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope_version: int = Field(ge=0, strict=True)
    group_ids: list[str] = Field(default_factory=list, max_length=50)
    dealership_ids: list[str] = Field(default_factory=list, max_length=500)
    provinces: list[Literal[PROVINCES]] = Field(default_factory=list, max_length=9)  # type: ignore[valid-type]


async def require_directory_reader(current: dict = Depends(get_current_user)):
    if current.get("role") != "admin" and not is_regional(current):
        raise HTTPException(403, "Dealer directory access required")
    return current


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
    groups, dealers, provinces = sorted(set(payload.group_ids)), sorted(set(payload.dealership_ids)), sorted(set(payload.provinces))
    if any(not x or len(x) > 100 for x in groups + dealers):
        raise HTTPException(400, "Invalid assignment identifier")
    if user_id == current["id"]:
        raise HTTPException(400, "You cannot change your own role")
    await docstore.prepare(db, ["users", "dealerships", "dealer_groups", "audit_events"])
    async with docstore.transaction(db):
        # Group deletion uses the same advisory locks. No group row lock is acquired after a user row.
        for gid in groups:
            await docstore.lock("dealer-group:" + gid)
        # Serialise with account changes and revoke sessions in the same transaction.
        for uid in sorted([current["id"], user_id]):
            await db.users.find_locked({"id": uid})
        await recheck_admin(current)
        if required := step_up(request):
            return required
        target = await db.users.find_one({"id": user_id}, {**MANAGER_FIELDS, "role": 1, "archived_at": 1, "deleted_at": 1})
        if not live(target) or not is_regional(target):
            raise HTTPException(404, "Active regional account required")
        if target.get("scope_version", 0) != payload.scope_version:
            raise HTTPException(409, "Assignments changed. Reload the manager and review the latest access.")
        if groups:
            gs = await db.dealer_groups.find({"id": {"$in": groups}}, GROUP_FIELDS).to_list(None)
            if len(gs) != len(groups) or any(g.get("deleted_at") or g.get("archived_at") for g in gs):
                raise HTTPException(400, "An assigned group is no longer available")
        added = sorted(set(dealers) - set(target.get("managed_dealership_ids") or []))
        if added:
            ds = await db.dealerships.find({"id": {"$in": added}}, DEALER_FIELDS).to_list(None)
            if len(ds) != len(added) or any(not live(d) for d in ds):
                raise HTTPException(400, "Direct assignments must reference live dealerships")
        version = payload.scope_version + 1
        await db.users.update_one({"id": user_id}, end_sessions({"$set": {
            "scope_version": version, "managed_group_ids": groups, "managed_dealership_ids": dealers,
            "managed_provinces": provinces, "is_manager": False, "is_cover_agent": False, "is_pricing_agent": False,
        }, "$unset": {"dealer_group_id": ""}}))
        await governance.record("regional_manager.scope_changed", "Regional Manager assignment changed; sessions revoked",
                                entity_type="users", entity_id=user_id,
                                db=db, must_commit_with_change=True,
                                details={"version": version,
                                         "before": {k: target.get("managed_" + k, []) for k in ("group_ids", "dealership_ids", "provinces")},
                                         "after": {"group_ids": groups, "dealership_ids": dealers, "provinces": provinces}})
    return {"ok": True, "user_id": user_id, "scope_version": version}


@router.get("/admin/dealer-directory")
async def dealer_directory(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                           province: str = Query("", max_length=40), group_id: str = Query("", max_length=100),
                           status: Literal["all", "current", "with_archived_users", "active", "suspended", "archived"] = "all",
                           after: str = Query("", max_length=2048), limit: int = Query(50, ge=1, le=100),
                           current: dict = Depends(require_directory_reader)):
    """Read a bounded page of dealerships and counts in the caller's scope."""
    response.headers["Cache-Control"] = "private, no-store"
    if is_regional(current) and status == "with_archived_users":
        raise HTTPException(403, "Administrator access required")
    return await directory_page(db, await dealership_scope(current), q, province, group_id, status, after, limit)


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
          AND ($2::text IS NULL OR lower(doc->>'name') LIKE lower($2) ESCAPE '!')
        ORDER BY (doc->>'id') COLLATE "C" LIMIT $3 OFFSET $4
    """
    async with docstore._acquire(await groups._conn_pool()) as conn:
        rows = await conn.fetch(sql, None if scope is None else list(scope), name_pattern(q) if q.strip() else None, limit + 1, offset)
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


@router.get("/admin/people")
async def people(response: Response, q: str = Query("", max_length=120, pattern=r"^[^\x00]*$"),
                 role: Literal["all", "admin", "regional_manager", "dealer", "group", "manager", "cover"] = "all",
                 state: Literal["all", "active", "invited", "suspended", "archived"] = "all",
                 sort: Literal["name", "role", "status", "access", "email"] = "name",
                 descending: bool = False, offset: int = Query(0, ge=0), limit: int = Query(40, ge=1, le=100),
                 current: dict = Depends(require_admin)):
    """One admin-only directory. Return display fields for a page, never password or factor data."""
    response.headers["Cache-Control"] = "private, no-store"
    await docstore.prepare(db, ("users", "dealerships", "dealer_groups"))
    order = {"name": "lower(name)", "role": "role_label", "status": "status", "access": "lower(access_label)",
             "email": "lower(email)"}[sort]
    direction = "DESC" if descending else "ASC"
    sql = f"""
        WITH people AS (
            SELECT u.doc->>'id' AS id, u.doc->>'email' AS email, u.doc->>'role' AS role,
              coalesce(nullif(trim(concat_ws(' ', u.doc#>>'{{dealer_info,first_name}}',
                  u.doc#>>'{{dealer_info,last_name}}')), ''), nullif(u.doc->>'name',''), u.doc->>'email') AS name,
              CASE WHEN coalesce(u.doc->>'archived_at','') <> '' THEN 'archived'
                   WHEN u.doc->'active' = 'false'::jsonb THEN 'suspended'
                   WHEN u.doc->'invitation_pending' = 'true'::jsonb THEN 'invited' ELSE 'active' END AS status,
              u.doc->>'dealership_id' AS dealership_id, d.doc->>'name' AS dealership,
              g.doc->>'name' AS group_name,
              coalesce(u.doc->'is_manager',u.doc->'is_pricing_agent','false'::jsonb) = 'true'::jsonb AS manager,
              coalesce(u.doc->'is_cover_agent',u.doc->'is_pricing_agent','false'::jsonb) = 'true'::jsonb AS cover,
              CASE u.doc->>'role'
                WHEN 'regional_manager' THEN concat_ws(' · ',
                    concat(jsonb_array_length(coalesce(u.doc->'managed_provinces','[]')), CASE WHEN jsonb_array_length(u.doc->'managed_provinces') = 1 THEN ' province' ELSE ' provinces' END),
                    concat(jsonb_array_length(coalesce(u.doc->'managed_group_ids','[]')), CASE WHEN jsonb_array_length(u.doc->'managed_group_ids') = 1 THEN ' group' ELSE ' groups' END),
                    concat(jsonb_array_length(coalesce(u.doc->'managed_dealership_ids','[]')), ' direct'))
                WHEN 'admin' THEN 'TradeAPP'
                ELSE concat_ws(' · ', g.doc->>'name', d.doc->>'name') END AS access_label
            FROM {db.users._tbl} u
            LEFT JOIN {db.dealerships._tbl} d ON (d.doc->>'id') COLLATE "C" = u.doc->>'dealership_id'
            LEFT JOIN {db.dealer_groups._tbl} g ON (g.doc->>'id') COLLATE "C" = u.doc->>'dealer_group_id'
              AND coalesce(g.doc->>'deleted_at','') = ''
            WHERE u.doc->>'role' IN ('admin','regional_manager','dealer') AND coalesce(u.doc->>'deleted_at','') = ''
        )
        SELECT *, count(*) OVER () AS matches, CASE WHEN role = 'admin' THEN 'Admin'
            WHEN role = 'regional_manager' THEN 'Regional manager' WHEN group_name IS NOT NULL THEN 'Group manager'
            WHEN manager THEN 'Dealership manager' ELSE 'Dealer' END AS role_label FROM people
        WHERE ($1 = 'all' OR role = $1 OR (role = 'dealer' AND
             (($1 = 'manager' AND manager) OR ($1 = 'cover' AND cover) OR ($1 = 'group' AND group_name IS NOT NULL))))
          AND ($2 = 'all' OR status = $2)
          AND ($3 = '' OR strpos(lower(concat_ws(' ', name, email, access_label)), lower($3)) > 0)
        ORDER BY {order} {direction}, id LIMIT $4 OFFSET $5
    """
    async with docstore._acquire(await db.users._conn_pool()) as conn:
        rows = await conn.fetch(sql, role, state, q.strip(), limit, offset)
    return {"people": [dict(row) for row in rows], "total": rows[0]["matches"] if rows else 0}


@router.get("/admin/regional-managers/{user_id}")
async def manager_details(user_id: str, response: Response, current: dict = Depends(require_admin)):
    """Load assignment labels only for the regional account being edited."""
    response.headers["Cache-Control"] = "private, no-store"
    person = await db.users.find_one({"id": user_id, "role": REGIONAL_ROLE, "deleted_at": None}, MANAGER_FIELDS)
    if not person:
        raise HTTPException(404, "Regional manager not found")
    names = {}
    for field, table in [("managed_group_ids", db.dealer_groups), ("managed_dealership_ids", db.dealerships)]:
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


class RegionalAccount(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    email: EmailStr
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)



@router.post("/admin/regional-managers", status_code=201)
async def create_regional_manager(payload: RegionalAccount, request: Request,
                                  current: dict = Depends(require_admin)):
    """Create a dedicated regional account with no dealership reach until assigned."""
    from email_direct import resend_configured, send_via_resend
    from routes.auth import _app_base_url_from_request, issue_password_link

    if required := step_up(request):
        return required
    base = _app_base_url_from_request(None)
    if not base or not resend_configured():
        raise HTTPException(503, "Configure the application URL and invitation email service first.")
    # The account has no known password until the recipient sets their own.
    hashed = await asyncio.to_thread(hash_password, secrets.token_urlsafe(32))
    uid, email = str(uuid.uuid4()), payload.email.lower()
    await docstore.prepare(db, ["users", "audit_events", "password_resets"])
    async with docstore.transaction(db):
        await recheck_admin(current)
        if required := step_up(request):
            return required
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, "That email already has an account")
        try:
            await db.users.insert_one({"id": uid, "email": email, "password_hash": hashed, "role": REGIONAL_ROLE,
                                       "active": True, "invitation_pending": True, "scope_version": 0,
                                       "dealer_info": {"first_name": payload.first_name, "last_name": payload.last_name, "phone": ""},
                                       "managed_group_ids": [], "managed_dealership_ids": [], "managed_provinces": [],
                                       "created_at": now_utc(), "created_by_admin_id": current["id"]})
        except DuplicateKeyError:
            raise HTTPException(409, "That email already has an account")
        await governance.record("regional_manager.created", "Dedicated Regional Manager account created with empty scope",
                                entity_type="users", entity_id=uid, db=db, must_commit_with_change=True)
        _, token = await issue_password_link({"id": uid, "email": email}, request, invitation=True)
    link = html.escape(f"{base}/reset-password?token={token}", quote=True)
    sent = await send_via_resend(to=email, subject="Your TradeAPP regional manager invitation", from_name="TradeAPP",
                                 html=f'<p>You have been invited to TradeAPP as a regional manager.</p>'
                                      f'<p><a href="{link}">Set your password</a> within 30 minutes. '
                                      'The link works once. Set up two-factor authentication when you sign in.</p>'
                                      '<p>If you did not expect this invitation, ignore it.</p>')
    return {"id": uid, "email": email, "scope_version": 0, "invitation_sent": sent}


@router.post("/admin/regional-managers/preview")
async def preview_scope(payload: RegionalAssignment, response: Response, details: bool = False,
                        after: str = Query("", max_length=2048), current: dict = Depends(require_admin)):
    """Count distinct live dealerships and optionally explain access to a page of them."""
    response.headers["Cache-Control"] = "private, no-store"
    proposed = {"role": REGIONAL_ROLE, "managed_group_ids": payload.group_ids,
                "managed_dealership_ids": payload.dealership_ids, "managed_provinces": payload.provinces}
    if not details:
        return {"dealership_count": await scope_size(db, proposed)}
    ids = await network_ids(db, proposed)
    page = await directory_page(db, ids, "", "", "", "active", after, 40)
    result = []
    for row in page["dealerships"]:
        via = [g["name"] for g in row["groups"] if g["id"] in payload.group_ids]
        if row["province"] in payload.provinces:
            via.append(row["province"])
        if row["id"] in payload.dealership_ids:
            via.append("Direct assignment")
        result.append({"name": row["name"], "id": row["id"], "via": via})
    return {"dealership_count": len(ids), "dealerships": result, "next_after": page["next_after"]}


@router.get("/admin/dealer-directory/team")
async def dealership_team(response: Response, dealership_id: str = Query(..., min_length=1, max_length=100),
                          after: str = Query("", max_length=100), limit: int = Query(50, ge=1, le=100),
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

    task = asyncio.create_task(run())
    try:
        while not task.done():
            done, _ = await asyncio.wait([task], timeout=0.25)
            if not done and await request.is_disconnected():
                raise HTTPException(499, "Report closed")
        return task.result()
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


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
