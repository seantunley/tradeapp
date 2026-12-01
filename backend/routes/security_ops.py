"""Operations console, Security: what threat detection found (core/threat.py) and the admin's responses. Admin only.

Every action on a user or an address needs a reason and a recent strong sign-in (passkey or authenticator code in
the last 10 minutes), or the admin's password again. Locking or signing out another admin needs `force`, the last
admin who can still sign in is never locked, and nobody locks themselves. The change and its audit record commit
together or not at all."""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel, Field

import docstore
import governance
from core import login_guard, threat
from core.auth import end_sessions, recent_strong_auth, require_admin, verify_password
from core.db import db

router = APIRouter()

# Well-behaved crawlers stay out; anything that reads this and goes looking trips the honeypot.
ROBOTS = "User-agent: *\nDisallow: /api/\nDisallow: /api/internal/\n"
STEP_UP = "Enter your password to confirm this action."
LOCKED = {"security_locked_at": {"$nin": [None, ""]}}


class ActionBody(BaseModel):
    reason: str = Field(min_length=1, max_length=500)
    password: Optional[str] = Field(None, max_length=200)  # when the session has no recent strong sign-in
    force: bool = False  # lock or sign out another admin


@router.get("/robots.txt", include_in_schema=False)
async def robots():
    return PlainTextResponse(ROBOTS)


def _iso(v) -> str:
    return v.isoformat() if isinstance(v, datetime) else v


@router.get("/api/operations/security")
async def security_overview(hours: int = Query(24, ge=1, le=24 * threat.RETENTION_DAYS),
                            before: Optional[datetime] = None, limit: int = Query(100, ge=1, le=200),
                            current: dict = Depends(require_admin)):
    """Counts are exact; `events` is one page, newest first. Pass `next_before` back as `before` for the next."""
    now = datetime.now(timezone.utc)
    since = now - timedelta(hours=hours)
    window = {"at": {"$gte": since}}
    events = await db[threat.EVENTS].find({"at": {"$gte": since, **({"$lt": before} if before else {})}},
                                          {"_id": 0}).sort("at", -1).to_list(limit)
    ids = list({e["user_id"] for e in events if e.get("user_id")})  # e-mails are looked up, not kept on events
    emails = {u["id"]: u.get("email") for u in await db.users.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "email": 1})
              .to_list(len(ids) or 1)} if ids else {}
    for e in events:
        e["email"] = emails.get(e.get("user_id"))
    restricted_q = {"$or": [LOCKED, {"security_hold_until": {"$gt": now.isoformat()}}]}
    restricted = await db.users.find(
        restricted_q, {"_id": 0, "id": 1, "email": 1, "role": 1, "dealership_id": 1, "security_locked_at": 1,
                       "security_hold_until": 1}).to_list(200)
    locked, restricted_total = await db.users.count_documents(LOCKED), await db.users.count_documents(restricted_q)
    addresses = sorted(threat.blocked_addresses(time.time()), key=lambda a: -a[1])
    return {
        "since": since.isoformat(),
        "summary": {"events": await db[threat.EVENTS].count_documents(window),
                    "open": await db[threat.EVENTS].count_documents({**window, "status": "open"}),
                    "locked_users": locked, "held_users": restricted_total - locked,
                    "blocked_addresses": len(addresses)},
        "events": events,
        "next_before": _iso(events[-1]["at"]) if len(events) == limit else None,
        "restricted_users": restricted,
        "blocked_addresses": [{"ip": ip, "until": datetime.fromtimestamp(t, timezone.utc).isoformat()}
                              for ip, t in addresses[:200]],
    }


async def _confirm(request: Request, current: dict, body: ActionBody) -> Optional[JSONResponse]:
    """None when the action may go ahead; otherwise the 403 that asks the app for the admin's password."""
    if not body.reason.strip():
        raise HTTPException(422, "Give a reason for this action.")
    if recent_strong_auth((request.headers.get("authorization") or "")[7:]):
        return None
    if not body.password:
        return JSONResponse({"detail": STEP_UP, "step_up": "password"}, 403)
    key = f"step-up:{current['id']}"
    await login_guard.reserve(key, governance.request_ip(request) or "unknown")  # 5 tries per 15 minutes
    stored = await db.users.find_one({"id": current["id"]}, {"_id": 0, "password_hash": 1}) or {}
    async with login_guard.hashing():
        ok = await asyncio.to_thread(verify_password, body.password, stored.get("password_hash"))
    if not ok:
        return JSONResponse({"detail": "That password is not right.", "step_up": "password"}, 403)
    await login_guard.clear(key)
    return None


@router.post("/api/operations/security/users/{user_id}/{action}")
async def security_user_action(user_id: str, action: Literal["lock", "unlock", "release", "sign-out"],
                               body: ActionBody, request: Request, current: dict = Depends(require_admin)):
    """lock: block the account until unlocked. unlock: clear a lock and any hold. release: clear a hold.
    sign-out: end every session now (the user signs in again, with their second factor where required)."""
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "email": 1, "role": 1})
    if not user:
        raise HTTPException(404, "User not found")
    if user_id == current["id"] and action == "lock":
        raise HTTPException(400, "You can't lock your own account.")
    other_admin = user.get("role") == "admin" and user_id != current["id"]
    if other_admin and action in ("lock", "sign-out") and not body.force:
        raise HTTPException(409, "That is an admin account. Confirm it is an admin you mean to act on.")
    if (ask := await _confirm(request, current, body)) is not None:
        return ask
    now = datetime.now(timezone.utc).isoformat()
    changes = {
        "lock": ({"security_locked_at": now, **end_sessions()}, {}),
        "unlock": ({}, {"security_locked_at": "", "security_hold_until": ""}),
        "release": ({}, {"security_hold_until": ""}),
        "sign-out": (end_sessions(), {}),
    }[action]
    update = {k: v for k, v in (("$set", changes[0]), ("$unset", changes[1])) if v}
    await docstore.prepare(db, ["users", governance.AUDIT_COLLECTION])  # before the transaction takes its connection
    async with docstore.transaction(db):
        if action == "lock" and other_admin:
            await docstore.lock("security:admin-lock")  # two admins locking each other at once take turns here
            others = await db.users.find({"role": "admin", "id": {"$ne": user_id}},
                                         {"_id": 0, "security_locked_at": 1, "deleted_at": 1, "archived_at": 1}).to_list(None)
            if not any(not (a.get("security_locked_at") or a.get("deleted_at") or a.get("archived_at")) for a in others):
                raise HTTPException(409, "That is the last admin who can sign in, so it can't be locked.")
        await db.users.update_one({"id": user_id}, update)
        await governance.record(f"security.{action}", f"Security: {action} {user.get('email')}", entity_type="users",
                                entity_id=user_id, details={"reason": body.reason.strip(), "force": body.force})
    if action in ("unlock", "release"):
        threat._blocked.pop(user_id, None)  # this server's throttle too
    return {"ok": True, "user_id": user_id, "action": action}


@router.post("/api/operations/security/events/{event_id}/close")
async def close_security_event(event_id: str, current: dict = Depends(require_admin)):
    r = await db[threat.EVENTS].update_one({"id": event_id, "status": "open"},
                                           {"$set": {"status": "closed", "closed_by": current["id"],
                                                     "closed_at": datetime.now(timezone.utc).isoformat()}})
    if not r.matched_count:
        raise HTTPException(404, "No open event with that id")
    await governance.record("security.event_closed", "Security event closed", entity_type=threat.EVENTS, entity_id=event_id)
    return {"ok": True}


@router.post("/api/operations/security/addresses/{ip}/release")
async def release_address(ip: str, body: ActionBody, request: Request, current: dict = Depends(require_admin)):
    if (ask := await _confirm(request, current, body)) is not None:
        return ask
    threat._blocked.pop(f"ip:{ip}", None)
    await governance.record("security.address_released", f"Security: released {ip}", entity_type="addresses",
                            details={"reason": body.reason.strip()})
    return {"ok": True}
