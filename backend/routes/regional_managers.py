"""Regional scope administration and a deliberately narrow dealership directory."""
from __future__ import annotations

import asyncio
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

import docstore
import governance
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from pymongo.errors import DuplicateKeyError
from core.auth import end_sessions, get_current_user, hash_password, recent_session, require_admin, validate_new_password
from core.util import now_utc
from core.db import db
from core.tenancy import REGIONAL_ROLE, REGIONAL_SCOPE_LIMIT, dealership_scope, is_regional, live, recheck_admin
from models.registration import PROVINCES

router = APIRouter()
DEALER_FIELDS = {"_id": 0, "id": 1, "name": 1, "province": 1, "address": 1,
                 "active": 1, "archived_at": 1, "deleted_at": 1}
GROUP_FIELDS = {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1, "deleted_at": 1, "archived_at": 1}
MANAGER_FIELDS = {"_id": 0, "id": 1, "email": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1,
                  "managed_group_ids": 1, "managed_dealership_ids": 1, "managed_provinces": 1, "active": 1}


class RegionalAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    group_ids: list[str] = Field(default_factory=list, max_length=50)
    dealership_ids: list[str] = Field(default_factory=list, max_length=500)
    provinces: list[Literal[PROVINCES]] = Field(default_factory=list, max_length=9)  # type: ignore[valid-type]


async def require_directory_reader(current: dict = Depends(get_current_user)):
    if current.get("role") != "admin" and not is_regional(current):
        raise HTTPException(403, "Dealer directory access required")
    return current


@router.get("/admin/regional-managers")
async def list_regional_managers(response: Response, offset: int = Query(0, ge=0, le=100000),
                                 limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_admin)):
    """List regional assignments (admin only)."""
    response.headers["Cache-Control"] = "private, no-store"
    q = {"role": REGIONAL_ROLE, "deleted_at": None}
    rows = await db.users.find(q, MANAGER_FIELDS).sort("id", 1).skip(offset).limit(limit + 1).to_list(limit + 1)
    return {"managers": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.put("/admin/users/{user_id}/regional-scope")
async def set_regional_scope(user_id: str, payload: RegionalAssignment, current: dict = Depends(require_admin)):
    """Assign or replace regional scope; an empty assignment revokes all reach without granting dealer writes."""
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
        target = await db.users.find_one({"id": user_id})
        if not live(target) or target.get("role") not in ("dealer", REGIONAL_ROLE):
            raise HTTPException(404, "Active dealer or regional manager account not found")
        if target.get("role") == "dealer" and not (groups or dealers or provinces):
            raise HTTPException(400, "Choose at least one assignment to create a regional manager")
        for g in await db.dealer_groups.find({"id": {"$in": groups}}, GROUP_FIELDS).to_list(len(groups) or 1):
            if g.get("deleted_at") or g.get("archived_at"):
                raise HTTPException(400, "An assigned group is no longer available")
        if groups and await db.dealer_groups.count_documents({"id": {"$in": groups}}) != len(groups):
            raise HTTPException(400, "An assigned group does not exist")
        ds = await db.dealerships.find({"id": {"$in": dealers}}, DEALER_FIELDS).to_list(len(dealers) or 1)
        if len(ds) != len(dealers) or any(not live(d) for d in ds):
            raise HTTPException(400, "Direct assignments must reference live dealerships")
        await db.users.update_one({"id": user_id}, end_sessions({"$set": {
            "role": REGIONAL_ROLE, "managed_group_ids": groups, "managed_dealership_ids": dealers,
            "managed_provinces": provinces, "is_manager": False, "is_cover_agent": False, "is_pricing_agent": False,
        }, "$unset": {"dealer_group_id": ""}}))
        await governance.record("regional_manager.scope_changed", "Regional Manager assignment changed; sessions revoked",
                                entity_type="users", entity_id=user_id,
                                details={"group_ids": groups, "dealership_ids": dealers, "provinces": provinces})
    return {"ok": True, "user_id": user_id}


async def _scope_query(current: dict) -> dict:
    scope = await dealership_scope(current)
    return {} if scope is None else {"id": {"$in": sorted(scope)}}


@router.get("/admin/dealer-directory")
async def dealer_directory(response: Response, q: str = Query("", max_length=120),
                           province: str = Query("", max_length=40), group_id: str = Query("", max_length=100),
                           status: Literal["all", "current", "active", "suspended", "archived"] = "all",
                           after: str = Query("", max_length=100), limit: int = Query(50, ge=1, le=100),
                           current: dict = Depends(require_directory_reader)):
    """Read a bounded page of dealerships and counts in the caller's scope."""
    response.headers["Cache-Control"] = "private, no-store"
    clauses = [await _scope_query(current), {"deleted_at": None}]
    if province:
        clauses.append({"province": province})
    if group_id:
        group = await db.dealer_groups.find_one({"id": group_id, "deleted_at": None, "archived_at": None}, GROUP_FIELDS)
        clauses.append({"id": {"$in": (group or {}).get("dealership_ids", [])}})
    if q.strip():
        clauses.append({"name": {"$regex": re.escape(q.strip()), "$options": "i"}})
    if status == "current":
        clauses.append({"archived_at": None})
    elif status == "active":
        clauses.append({"active": {"$ne": False}, "archived_at": None})
    elif status == "suspended":
        clauses.append({"active": False, "archived_at": None})
    elif status == "archived":
        clauses.append({"archived_at": {"$nin": [None, ""]}})
    if after:
        clauses.append({"id": {"$gt": after}})
    rows = await db.dealerships.find({"$and": clauses}, DEALER_FIELDS).sort("id", 1).limit(limit + 1).to_list(limit + 1)
    more = len(rows) > limit
    rows = rows[:limit]
    ids = [d["id"] for d in rows]
    counts = {}
    if ids:
        async for u in db.users.find({"role": "dealer", "dealership_id": {"$in": ids}, "deleted_at": None},
                                     {"_id": 0, "dealership_id": 1, "active": 1, "archived_at": 1}):
            entry = counts.setdefault(u["dealership_id"], {"users": 0, "active_users": 0, "archived_users": 0})
            entry["users"] += 1
            entry["active_users"] += int(live(u))
            entry["archived_users"] += int(bool(u.get("archived_at")))
        groups = await db.dealer_groups.find({"dealership_ids": {"$in": ids}, "deleted_at": None, "archived_at": None},
                                              GROUP_FIELDS).to_list(None)
    else:
        groups = []
    for d in rows:
        d.update(counts.get(d["id"], {"users": 0, "active_users": 0, "archived_users": 0}))
        d["groups"] = [{"id": g["id"], "name": g["name"]} for g in groups if d["id"] in (g.get("dealership_ids") or [])]
    return {"dealerships": rows, "next_after": rows[-1]["id"] if more else None}


@router.get("/admin/dealer-directory/hierarchy")
async def dealer_hierarchy(response: Response, offset: int = Query(0, ge=0, le=100000),
                           limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_directory_reader)):
    """Read a bounded page of groups, with only in-scope dealership identifiers."""
    response.headers["Cache-Control"] = "private, no-store"
    scope = await dealership_scope(current)
    query = {"deleted_at": None, "archived_at": None}
    if scope is not None:
        query["dealership_ids"] = {"$in": sorted(scope)}
    rows = await db.dealer_groups.find(query, GROUP_FIELDS).sort("id", 1).skip(offset).limit(limit + 1).to_list(limit + 1)
    for g in rows:
        if scope is not None:
            g["dealership_ids"] = [i for i in g.get("dealership_ids", []) if i in scope]
    return {"groups": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/admin/dealer-directory/applications")
async def dealer_applications(response: Response, q: str = Query("", max_length=120),
                              province: str = Query("", max_length=40), after: str = Query("", max_length=100),
                              limit: int = Query(50, ge=1, le=100), current: dict = Depends(require_admin)):
    """Read pending dealer applications, excluding drafts and internal data."""
    response.headers["Cache-Control"] = "private, no-store"
    clauses = [{"status": {"$in": ["new", "pending", "under_review"]}}]
    if province:
        clauses.append({"province": province})
    if q.strip():
        search = {"$regex": re.escape(q.strip()), "$options": "i"}
        clauses.append({"$or": [{f: search} for f in ("dealership", "first_name", "surname", "email")]})
    if after:
        clauses.append({"id": {"$gt": after}})
    fields = {"_id": 0, "id": 1, "dealership": 1, "first_name": 1, "surname": 1, "email": 1,
              "mobile": 1, "province": 1, "role": 1, "status": 1, "created_at": 1}
    rows = await db.access_requests.find({"$and": clauses}, fields).sort("id", 1).limit(limit + 1).to_list(limit + 1)
    return {"applications": rows[:limit], "next_after": rows[limit - 1]["id"] if len(rows) > limit else None}


class RegionalAccount(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    email: EmailStr
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=12, max_length=128)


@router.post("/admin/regional-managers", status_code=201)
async def create_regional_manager(payload: RegionalAccount, session: tuple = Depends(recent_session),
                                  current: dict = Depends(require_admin)):
    """Create a dedicated regional account with no dealership reach until assigned."""
    await validate_new_password(payload.password)
    hashed = await asyncio.to_thread(hash_password, payload.password)
    uid, email = str(uuid.uuid4()), payload.email.lower()
    await docstore.prepare(db, ["users", "audit_events"])
    async with docstore.transaction(db):
        await recheck_admin(current)
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, "That email already has an account")
        try:
            await db.users.insert_one({"id": uid, "email": email, "password_hash": hashed, "role": REGIONAL_ROLE,
                                       "active": True, "dealer_info": {"first_name": payload.first_name, "last_name": payload.last_name, "phone": ""},
                                       "managed_group_ids": [], "managed_dealership_ids": [], "managed_provinces": [],
                                       "created_at": now_utc(), "created_by_admin_id": current["id"]})
        except DuplicateKeyError:
            raise HTTPException(409, "That email already has an account")
        await governance.record("regional_manager.created", "Dedicated Regional Manager account created with empty scope",
                                entity_type="users", entity_id=uid)
    return {"id": uid, "email": email}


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
              "active": 1, "archived_at": 1, "dealer_group_id": 1}
    rows = await db.users.find(query, fields).sort("id", 1).limit(limit + 1).to_list(limit + 1)
    return {"users": rows[:limit], "next_after": rows[limit - 1]["id"] if len(rows) > limit else None}


ANALYTICS_ROW_LIMIT = 50000
ANALYTICS_BATCH = 200


def _batches(ids):
    for i in range(0, len(ids), ANALYTICS_BATCH):
        yield ids[i:i + ANALYTICS_BATCH]


def _instant(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else None
    except (ValueError, OverflowError):
        return None


def _totals():
    return {"submissions": 0, "priced": 0, "deals_done": 0, "no_deal": 0, "sold": 0,
            "turnaround_samples": 0, "turnaround_seconds": 0.0}


def _accumulate(total, row, created):
    total["submissions"] += 1
    deal = row.get("deal") or {}
    if deal.get("done") is True:
        total["deals_done"] += 1
        if deal.get("sold") is True:
            total["sold"] += 1
    elif deal.get("done") is False:
        total["no_deal"] += 1
    if row.get("status") == "priced":
        total["priced"] += 1
        priced = _instant(row.get("priced_at"))
        if priced is not None and priced >= created:
            total["turnaround_samples"] += 1
            total["turnaround_seconds"] += (priced - created).total_seconds()


def _present_metrics(total):
    decided = total["deals_done"] + total["no_deal"]
    samples = total["turnaround_samples"]
    return {**{k: v for k, v in total.items() if k != "turnaround_seconds"},
            "conversion_pct": round(100 * total["deals_done"] / decided, 1) if decided else None,
            "average_turnaround_minutes": round(total["turnaround_seconds"] / samples / 60, 1) if samples else None}


@router.get("/admin/dealer-directory/analytics")
async def dealer_analytics(response: Response, days: int = Query(30, ge=30, le=90),
                           current: dict = Depends(require_directory_reader)):
    """Compare two bounded submission cohorts using read-only scoped aggregates."""
    if days not in (30, 60, 90):
        raise HTTPException(422, "Choose 30, 60 or 90 days")
    response.headers["Cache-Control"] = "private, no-store"
    scope = await dealership_scope(current)
    # Reuse the existing live-dealership definition. No legacy home fallback for regional users.
    names = {}
    if scope is None:
        async for d in db.dealerships.find({"deleted_at": None}, DEALER_FIELDS):
            if live(d):
                names[d["id"]] = d.get("name") or d["id"]
                if len(names) > REGIONAL_SCOPE_LIMIT:
                    raise HTTPException(503, "Analytics scope exceeds the current service limit")
    else:
        for batch in _batches(sorted(scope)):
            async for d in db.dealerships.find({"id": {"$in": batch}}, DEALER_FIELDS):
                if live(d):
                    names[d["id"]] = d.get("name") or d["id"]
    now = datetime.now(timezone.utc)
    start = now - timedelta(days=days)
    previous = start - timedelta(days=days)
    totals, prior = _totals(), _totals()
    by_dealer = {}
    active_users = 0
    seen = 0
    fields = {"_id": 0, "dealership_id": 1, "created_at": 1, "priced_at": 1, "status": 1, "deal.done": 1, "deal.sold": 1}
    for batch in _batches(sorted(names)):
        active_users += await db.users.count_documents({"role": "dealer", "dealership_id": {"$in": batch},
                                                        "active": {"$ne": False}, "archived_at": None, "deleted_at": None})
        query = {"dealership_id": {"$in": batch}, "created_at": {"$gte": previous.isoformat(), "$lt": now.isoformat()},
                 "status": {"$ne": "draft"}, "retracted": {"$ne": True}, "deleted_at": None}
        rows = await db.submissions.find(query, fields).limit(ANALYTICS_ROW_LIMIT - seen + 1).to_list(ANALYTICS_ROW_LIMIT - seen + 1)
        seen += len(rows)
        if seen > ANALYTICS_ROW_LIMIT:
            raise HTTPException(503, "Analytics volume exceeds the current limit; choose a shorter period")
        for row in rows:
            created = _instant(row.get("created_at"))
            if created is None or not previous <= created < now:
                continue
            if created >= start:
                _accumulate(totals, row, created)
                _accumulate(by_dealer.setdefault(row["dealership_id"], _totals()), row, created)
            else:
                _accumulate(prior, row, created)
    ranked = sorted(by_dealer, key=lambda i: (-by_dealer[i]["submissions"], i))[:20]
    return {"days": days, "as_of": now.isoformat(), "active_dealerships": len(names), "active_users": active_users,
            "inactive_dealerships": len(names) - len(by_dealer),
            "current": _present_metrics(totals), "previous": _present_metrics(prior),
            "dealerships": [{"id": i, "name": names[i], **_present_metrics(by_dealer[i])} for i in ranked],
            "dealerships_with_activity": len(by_dealer)}
