"""Users & permissions (#152): the admins, their two-factor set-up and security operator permission, and adding an
admin. Granting or removing the permission stays in routes/security_operators.py (PUT .../security-operator).

GET  /api/admin/staff   every admin, newest permission facts, and how many usable operators there are
POST /api/admin/staff   add an admin: a security operator with a passkey or authenticator code in the last 10
                        minutes, a reason, one transaction with its audit record. The new admin sets up two-factor
                        at their first sign-in (core.mfa: admins must).
PATCH /api/admin/staff/{user_id}  the name and mobile number of an admin, a help desk user or a regional manager
                        (#1610): a passkey or authenticator code in the last 10 minutes, recorded with the fields' names.
                        Never their email, role or permissions. Dealers have their own: routes/admin_dealers.py."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, StringConstraints
from pymongo.errors import DuplicateKeyError

import docstore
import governance
from core.auth import HELPDESK_ROLES, hash_password, require_admin, validate_new_password
from core import business_events
from core.db import db
from core.tenancy import REGIONAL_ROLE
from routes.auth import SelfProfileUpdate, admin_details
from routes.security_operators import Reason, _usable, operator_transaction, step_up

router = APIRouter()

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
FIELDS = {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "created_at": 1, "role": 1, "active": 1, "deleted_at": 1,
          "archived_at": 1, "security_operator": 1, "security_operator_by": 1, "security_operator_at": 1,
          "security_locked_at": 1, "security_hold_until": 1}


def _name(u: dict) -> str:
    info = u.get("dealer_info") or {}
    return " ".join(p for p in (info.get("first_name"), info.get("last_name")) if p) or u.get("email", "")


def _status(u: dict) -> str:
    if u.get("security_locked_at"):
        return "locked"
    if (u.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat():
        return "held"
    if u.get("active") is False or u.get("deleted_at") or u.get("archived_at"):
        return "inactive"
    return "active"


@router.get("/api/admin/staff")
async def list_staff(current: dict = Depends(require_admin)):
    admins, factors, passkeys = await docstore.read_together(db, [
        ("users", {"role": "admin"}), ("user_mfa", {"user_id": docstore.Via(0, "id"), "totp_secret": {"$nin": [None, ""]}}),
        ("passkeys", {"user_id": docstore.Via(0, "id")}),
    ], projections=[FIELDS, {"_id": 0, "user_id": 1}, {"_id": 0, "user_id": 1}], pages={0: ([("created_at", 1)], 500)})
    totp = {r["user_id"] for r in factors}
    keys: dict = {}
    for p in passkeys:
        keys[p["user_id"]] = keys.get(p["user_id"], 0) + 1
    names = {a["id"]: _name(a) for a in admins}
    rows = [{"id": a["id"], "name": _name(a), "email": a.get("email"), "me": a["id"] == current["id"],
             **{k: (a.get("dealer_info") or {}).get(k) or "" for k in ("first_name", "last_name", "phone")},
             "status": _status(a), "created_at": a.get("created_at"),
             "two_factor": {"totp": a["id"] in totp, "passkeys": keys.get(a["id"], 0)},
             "security_operator": bool(a.get("security_operator")), "operator_since": a.get("security_operator_at"),
             "operator_granted_by": ("set up with the server" if a.get("security_operator_by") == "bootstrap"
                                     else names.get(a.get("security_operator_by"), "an admin no longer listed")
                                     if a.get("security_operator_by") else None)}
            for a in admins]
    return {"admins": rows, "usable_operators": sum(1 for a in admins if _usable(a))}


class NewAdmin(BaseModel):
    email: EmailStr
    first_name: Name
    last_name: Name
    password: str
    reason: Reason


@router.post("/api/admin/staff")
async def add_admin(body: NewAdmin, request: Request, current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    email = body.email.lower()
    await validate_new_password(body.password)  # before the lock: the breach check calls out
    password_hash = await asyncio.to_thread(hash_password, body.password)
    doc = {"id": str(uuid.uuid4()), "email": email, "password_hash": password_hash, "role": "admin",
           "dealer_info": {"first_name": body.first_name, "last_name": body.last_name, "phone": ""},
           "company_info": {"company_name": "TradeApp", "company_address": ""},
           "created_at": datetime.now(timezone.utc).isoformat(), "created_by_admin_id": current["id"]}
    async with operator_transaction(request, current):
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, "That e-mail address already has an account.")
        try:
            await db.users.insert_one(dict(doc))
        except DuplicateKeyError:  # created at the same moment by another request (unique email index)
            raise HTTPException(409, "That e-mail address already has an account.")
        await governance.record("security.admin_created", f"Admin account created for {email}", entity_type="users",
                                entity_id=doc["id"], details={"reason": body.reason})
    return {"ok": True, "id": doc["id"]}


@router.patch("/api/admin/staff/{user_id}")
async def edit_staff(user_id: str, body: SelfProfileUpdate, request: Request, current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    updates = admin_details(body)
    async with business_events.change():
        done = await db.users.update_one({"id": user_id, "role": {"$in": ["admin", REGIONAL_ROLE, *sorted(HELPDESK_ROLES)]},
                                          "deleted_at": None}, {"$set": updates})
        if not done.matched_count:
            raise HTTPException(404, "Account not found")
        await business_events.emit("user.changed", "User details changed: " + ", ".join(sorted(updates)), "users",
                                   user_id, fields=sorted(updates))
    return {"ok": True}
