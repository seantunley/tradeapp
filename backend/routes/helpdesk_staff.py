"""Dedicated support identities. Only security operators can grant or withdraw access."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StrictBool
from pymongo.errors import DuplicateKeyError

import docstore
import governance
from core import login_guard, mfa
from core.auth import HELPDESK_ROLES, SECOND_FACTORS, end_sessions, hash_password, require_admin, validate_new_password
from core.db import db
from routes.admin_staff import Name, _name
from routes.auth import cancel_password_links
from routes.helpdesk import SupportRoute, private
from routes.security_operators import STEP_UP, Reason, operator_transaction, step_up

router = APIRouter(route_class=SupportRoute, dependencies=[Depends(private)])
Role = Literal["helpdesk_agent", "helpdesk_manager"]
_FIELDS = {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "role": 1, "active": 1,
           "created_at": 1, "helpdesk_version": 1}
EXISTS = "That email address already has an account."
_STAFF = {"role": {"$in": sorted(HELPDESK_ROLES)}, "deleted_at": None, "archived_at": None}


class NewStaff(BaseModel):
    model_config = ConfigDict(extra="forbid")
    first_name: Name
    last_name: Name
    email: EmailStr
    password: str = Field(max_length=72)
    role: Role
    reason: Reason


class ChangeStaff(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Role
    active: StrictBool
    email: Optional[EmailStr] = None  # the address they sign in with; left out, it stays as it is
    version: int = Field(ge=0, strict=True)
    reason: Reason


async def _operator(current: dict = Depends(require_admin)) -> dict:
    if not current.get("security_operator"):
        raise HTTPException(403, "Security operator permission is needed for this.")
    return current


def _confirm(request: Request, current: dict):
    # A development password-only session cannot create staff accounts.
    if not SECOND_FACTORS.intersection(current["_session"]["amr"] or ()):
        return JSONResponse(STEP_UP, 403)
    return step_up(request)


@router.get("/helpdesk/staff")
async def list_staff(current: dict = Depends(_operator)):
    rows = await db.users.find(_STAFF, _FIELDS).sort("email", 1).limit(500).to_text_page()
    return {"staff": [{"id": u["id"], "email": u["email"], "name": _name(u), "role": u["role"],
                       **{k: (u.get("dealer_info") or {}).get(k) or "" for k in ("first_name", "last_name", "phone")},
                       "active": u.get("active") is not False, "created_at": u.get("created_at"),
                       "version": u.get("helpdesk_version", 0)} for u in rows]}


@router.post("/helpdesk/staff")
async def add_staff(body: NewStaff, request: Request, current: dict = Depends(_operator)):
    if (ask := _confirm(request, current)) is not None:
        return ask
    await validate_new_password(body.password)
    async with login_guard.hashing():
        hashed = await asyncio.to_thread(hash_password, body.password)
    uid, email = str(uuid.uuid4()), body.email.lower()
    await docstore.prepare(db, ["session_families"])
    async with operator_transaction(request, current) as (_, claims):
        # Re-check the sign-in family under lock after the potentially slow password checks.
        await mfa.hold(current["id"], claims, seen=current, omit_pictures=True)
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, EXISTS)
        try:
            await db.users.insert_one({
                "id": uid, "email": email, "password_hash": hashed, "role": body.role, "active": True,
                "dealer_info": {"first_name": body.first_name, "last_name": body.last_name},
                "created_at": datetime.now(timezone.utc).isoformat(), "created_by_admin_id": current["id"],
                "helpdesk_version": 0,
            })
        except DuplicateKeyError:
            raise HTTPException(409, EXISTS) from None
        await governance.record("security.helpdesk_created", "Created a helpdesk account", entity_type="users",
                                entity_id=uid, details={"role": body.role, "reason": body.reason},
                                db=db, must_commit_with_change=True)
    return {"ok": True, "id": uid}


@router.put("/helpdesk/staff/{user_id}")
async def change_staff(user_id: str, body: ChangeStaff, request: Request, current: dict = Depends(_operator)):
    if (ask := _confirm(request, current)) is not None:
        return ask
    await docstore.prepare(db, ["session_families", "password_resets"])
    async with operator_transaction(request, current) as (_, claims):
        users = await db.users.find_locked({**_STAFF, "id": user_id}, _FIELDS)
        if not users:
            raise HTTPException(404, "Helpdesk account not found.")
        await mfa.hold(current["id"], claims, seen=current, omit_pictures=True)
        user = users[0]
        if user.get("helpdesk_version", 0) != body.version:
            raise HTTPException(409, "Access changed. Reload the team and review the latest permissions.")
        changes = {"active": body.active, "role": body.role, "helpdesk_version": body.version + 1}
        email = (body.email or user["email"]).lower()
        moved = email != user["email"].lower()
        if moved:
            if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):  # an archived account keeps its address
                raise HTTPException(409, EXISTS)
            changes["email"] = email
        try:
            await db.users.update_one({"id": user_id}, end_sessions({"$set": changes}))
        except DuplicateKeyError:  # taken at the same moment (unique email index)
            raise HTTPException(409, EXISTS) from None
        if moved:
            await cancel_password_links(user_id)
        await governance.record("security.helpdesk_changed", "Changed helpdesk access and ended sessions",
                                entity_type="users", entity_id=user_id, db=db, must_commit_with_change=True,
                                details={"previous_role": user["role"], "previous_active": user.get("active", True),
                                         "role": body.role, "active": body.active, "reason": body.reason,
                                         **({"fields": ["email"]} if moved else {})})
    return {"ok": True, "id": user_id}
