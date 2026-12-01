"""Operations console, Security: what threat detection found (core/threat.py) and the admin's responses. Admin only;
every action is recorded in the audit trail."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import PlainTextResponse

import governance
from core import threat
from core.auth import end_sessions, require_admin
from core.db import db

router = APIRouter()

# Well-behaved crawlers stay out; anything that reads this and goes looking trips the honeypot.
ROBOTS = "User-agent: *\nDisallow: /api/\nDisallow: /api/internal/\n"


@router.get("/robots.txt", include_in_schema=False)
async def robots():
    return PlainTextResponse(ROBOTS)


@router.get("/api/operations/security")
async def security_overview(hours: int = Query(24, ge=1, le=24 * 30), current: dict = Depends(require_admin)):
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    events = await db[threat.EVENTS].find({"at": {"$gte": since}}, {"_id": 0}).sort("at", -1).to_list(500)
    now_iso = datetime.now(timezone.utc).isoformat()
    restricted = await db.users.find(
        {"$or": [{"security_locked_at": {"$nin": [None, ""]}}, {"security_hold_until": {"$gt": now_iso}}]},
        {"_id": 0, "id": 1, "email": 1, "role": 1, "dealership_id": 1, "security_locked_at": 1, "security_hold_until": 1},
    ).to_list(200)
    by = lambda key: {v: sum(e.get(key) == v for e in events) for v in sorted({e.get(key) for e in events})}  # noqa: E731
    return {
        "since": since.isoformat(),
        "summary": {"events": len(events), "open": sum(e.get("status") == "open" for e in events),
                    "by_severity": by("severity"), "by_signal": by("signal"),
                    "locked_users": sum(bool(u.get("security_locked_at")) for u in restricted),
                    "held_users": sum(not u.get("security_locked_at") for u in restricted),
                    "blocked_addresses": len([ip for ip in list(threat._blocked_ips) if threat.ip_blocked(ip)])},
        "events": events[:200],
        "restricted_users": restricted,
        "blocked_addresses": [{"ip": ip, "until": datetime.fromtimestamp(t, timezone.utc).isoformat()}
                              for ip, t in threat._blocked_ips.items() if threat.ip_blocked(ip)],
    }


@router.post("/api/operations/security/users/{user_id}/{action}")
async def security_user_action(user_id: str, action: Literal["lock", "unlock", "release", "sign-out"],
                               current: dict = Depends(require_admin)):
    """lock: block the account until unlocked. unlock: clear a lock and any hold. release: clear a hold.
    sign-out: end every session now (the user signs in again, with their second factor where required)."""
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "email": 1, "role": 1})
    if not user:
        raise HTTPException(404, "User not found")
    if user_id == current["id"] and action == "lock":
        raise HTTPException(400, "You can't lock your own account.")
    now = datetime.now(timezone.utc).isoformat()
    changes = {
        "lock": ({"security_locked_at": now, **end_sessions()}, {}),
        "unlock": ({}, {"security_locked_at": "", "security_hold_until": ""}),
        "release": ({}, {"security_hold_until": ""}),
        "sign-out": (end_sessions(), {}),
    }[action]
    update = {k: v for k, v in (("$set", changes[0]), ("$unset", changes[1])) if v}
    await db.users.update_one({"id": user_id}, update)
    await governance.record(f"security.{action}", f"Security: {action} {user.get('email')}", entity_type="users",
                            entity_id=user_id)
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
async def release_address(ip: str, current: dict = Depends(require_admin)):
    threat._blocked_ips.pop(ip, None)
    await governance.record("security.address_released", f"Security: released {ip}", entity_type="addresses")
    return {"ok": True}
