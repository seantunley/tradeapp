"""Operations console, Security: what threat detection found (core/threat.py) and the responses to it.

Reading is for admins. Every action (on a user, an address or a finding) needs a reason, a security operator, and a
passkey or authenticator-code sign-in in the last 10 minutes (routes/security_operators.py; no password fallback).
The console takes the passkey or code in place when an action is refused for want of one. Acting on another admin
also needs a second operator's approval, and nobody locks themselves. The last admin who can sign in is never locked:
the actor is re-checked as an unlocked admin under a row lock, and every security action takes one advisory lock, so
two admins can't lock each other at once. The target is re-read under its row lock too, and the change and its audit
record commit together or not at all.

An operator can also block an address by hand for up to a day (#96). That block, a release and an unlock hold on every
server (core/threat.py), and a block made by hand also outlives a restart."""
from __future__ import annotations

import ipaddress
import time
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

import docstore
import governance
from core import mfa, read_budget, threat
from core.auth import end_sessions, require_admin
from core.db import db
from core.regional import instant_sql
from query_indexes import DATE_SECOND
from routes.security_operators import Reason, UserAction, operator_transaction, step_up, use_approval

router = APIRouter()

# Well-behaved crawlers stay out; anything that reads this and goes looking trips the honeypot.
ROBOTS = "User-agent: *\nDisallow: /api/\nDisallow: /api/internal/\n"
LIST_CAP = 200
RESTRICTED = {"_id": 0, "id": 1, "email": 1, "role": 1, "dealership_id": 1, "security_locked_at": 1, "security_hold_until": 1}


class ReasonBody(BaseModel):
    reason: Reason


class ActionBody(ReasonBody):
    second_approver_id: Optional[str] = None  # another operator's approval, when the target is another admin


@router.get("/robots.txt", include_in_schema=False)
async def robots():
    return PlainTextResponse(ROBOTS)


def _cursor(e: dict) -> str:
    at = e["at"].isoformat() if isinstance(e["at"], datetime) else e["at"]
    return f"{at}|{e['id']}"


@router.get("/api/operations/security/wall")
async def security_wall(response: Response, replay: bool = False, current: dict = Depends(require_admin),
                        part: Literal["full", "local", "analytics"] = "full"):
    """A masked 15-minute wall or one frozen 24-hour replay. No live user directory or request bodies."""
    from core import security_wall as wall
    response.headers["Cache-Control"] = "private, no-store"
    if replay and part != "full":
        raise HTTPException(422, "Replay requires one complete snapshot")
    if part == "analytics":
        return await wall.analytics()
    return await wall.snapshot(db, replay, bool(current.get("security_operator")), local_only=part == "local")


async def _findings(conn, since: datetime, before: Optional[tuple], limit: int):
    """The window's counts and one page of it, with each finding's e-mail, in one statement. The index on the time's
    whole second finds the window and orders the page (#1444); the exact time decides both."""
    table, at = db[threat.EVENTS]._tbl, instant_sql("(doc->'at'->>'$date')")
    args, older = [since.isoformat(), since, limit], ""
    if before:
        args += [before[0].isoformat(), *before]
        older = f"""AND {DATE_SECOND} <= left($4, 19) AND ({at}, (doc->>'id') COLLATE "C") < ($5::timestamptz, $6::text)"""
    window = f"{DATE_SECOND} >= left($1, 19) AND {at} >= $2::timestamptz"
    return await conn.fetchrow(f"""
        WITH page AS MATERIALIZED (
            SELECT row_number() OVER () AS place, raw, doc->>'user_id' AS uid FROM (
                SELECT raw, doc FROM {table} WHERE {window} {older}
                 ORDER BY {DATE_SECOND} DESC NULLS LAST, {at} DESC, (doc->>'id') COLLATE "C" DESC NULLS LAST, seq LIMIT $3) newest)
        SELECT counts.*, ARRAY(SELECT raw FROM page ORDER BY place) AS page,
               ARRAY(SELECT (SELECT u.doc->>'email' FROM {db.users._tbl} u WHERE (u.doc->>'id') COLLATE "C" = uid LIMIT 1)
                       FROM page ORDER BY place) AS emails
          FROM (SELECT count(*) AS events, count(*) FILTER (WHERE doc->>'status' = 'open') AS open
                  FROM {table} WHERE {window}) counts""", *args)


async def _restricted(conn, now: datetime):
    """How many people are locked or on hold, and the first LIST_CAP of them, in one pass over the accounts (#1444)."""
    args = [now.isoformat()]
    person = docstore._read_col(RESTRICTED, None, None, args, db.users._flags_tbl)
    return await conn.fetchrow(f"""
        WITH restricted AS MATERIALIZED (
            SELECT seq, (doc->>'id') COLLATE "C" AS id, coalesce(doc->>'security_locked_at', '') <> '' AS locked, {person}
              FROM {db.users._tbl}
             WHERE coalesce(doc->>'security_locked_at', '') <> ''
                OR (jsonb_typeof(doc->'security_hold_until') = 'string' AND (doc->>'security_hold_until') COLLATE "C" > $1))
        SELECT count(*) AS total, count(*) FILTER (WHERE locked) AS locked,
               ARRAY(SELECT raw FROM restricted ORDER BY id NULLS FIRST, seq LIMIT {LIST_CAP}) AS page
          FROM restricted""", *args)


@router.get("/api/operations/security")
async def security_overview(hours: int = Query(24, ge=1, le=24 * threat.RETENTION_DAYS),
                            cursor: Optional[str] = None, limit: int = Query(100, ge=1, le=LIST_CAP),
                            current: dict = Depends(require_admin)):
    """Counts are exact. `events` is one page, newest first, ordered by (at, id) so findings with the same time are
    neither skipped nor repeated: pass `next_cursor` back as `cursor` for the next page. The restricted users and
    blocked addresses lists show up to 200; `truncated` says when there are more (the summary has the totals)."""
    now = datetime.now(timezone.utc)
    since = now - timedelta(hours=hours)
    before = None
    if cursor:
        try:
            at_s, eid = cursor.rsplit("|", 1)
            at = datetime.fromisoformat(at_s)
            before = (at.replace(tzinfo=at.tzinfo or timezone.utc).astimezone(timezone.utc), eid)
        except (ValueError, OverflowError):
            raise HTTPException(422, "Invalid cursor")
        if "\x00" in eid:
            raise HTTPException(422, "Invalid cursor")
    async with docstore.read_connection(db, (threat.EVENTS, "users")) as conn:
        found = await _findings(conn, since, before, limit)
        restricted = await _restricted(conn, now)
    events = []
    for raw, email in zip(found["page"], found["emails"]):  # e-mails are looked up, not kept on events
        event = docstore._load(raw)
        event.pop("_id", None)
        events.append({**event, "email": email})
    addresses = sorted(await threat.blocked_addresses(db, time.time()), key=lambda a: -a[1])
    return {
        "since": since.isoformat(),
        "summary": {"events": found["events"], "open": found["open"],
                    "locked_users": restricted["locked"], "held_users": restricted["total"] - restricted["locked"],
                    "blocked_addresses": len(addresses)},
        "mode": threat.mode(),
        "request_budgets": read_budget.work_budgets.summary(),
        "events": events,
        "next_cursor": _cursor(events[-1]) if len(events) == limit else None,
        "restricted_users": [docstore._project(docstore._load(raw), RESTRICTED) for raw in restricted["page"]],
        "blocked_addresses": [{"ip": ip, "until": datetime.fromtimestamp(t, timezone.utc).isoformat()}
                              for ip, t in addresses[:LIST_CAP]],
        "truncated": {"restricted_users": restricted["total"] > len(restricted["page"]),
                      "blocked_addresses": len(addresses) > LIST_CAP},
    }


@router.post("/api/operations/security/users/{user_id}/{action}")
async def security_user_action(user_id: str, action: UserAction, body: ActionBody, request: Request,
                               current: dict = Depends(require_admin)):
    """lock: block the account until unlocked. unlock: clear a lock and any hold. release: clear a hold.
    sign-out: end every session now (the user signs in again, with their second factor where required).
    reset-factors: remove their passkeys and authenticator app too; they set one up after their next password sign-in."""
    if user_id == current["id"] and action in ("lock", "reset-factors"):
        raise HTTPException(400, "You can't lock your own account." if action == "lock"
                            else "Another security operator has to reset your own two-factor.")
    if (ask := step_up(request)) is not None:
        return ask
    now = datetime.now(timezone.utc).isoformat()
    update = {  # end_sessions() wraps a whole update: it adds the session generation and time cut-off (#83)
        "lock": end_sessions({"$set": {"security_locked_at": now}}),
        "unlock": {"$unset": {"security_locked_at": "", "security_hold_until": ""}},
        "release": {"$unset": {"security_hold_until": ""}},
        "sign-out": end_sessions(),
    }.get(action)
    if action == "reset-factors":
        await docstore.prepare(db, mfa.COLLECTIONS)
    async with operator_transaction(request, current):
        user = (await db.users.find_locked({"id": user_id}) or [None])[0]
        if not user:
            raise HTTPException(404, "User not found")
        approval = None
        if user.get("role") == "admin" and user_id != current["id"]:
            approval = await use_approval(current["id"], body.second_approver_id, user_id, action)
        if action == "reset-factors":
            await mfa.clear_factors(user)
        else:
            await db.users.update_one({"id": user_id}, update)
        await governance.record(f"security.{action}", f"Security: {action} {user.get('email')}", entity_type="users",
                                entity_id=user_id, details={"reason": body.reason, "approval_id": approval,
                                                            "second_approver_id": approval and body.second_approver_id})
    if action in ("unlock", "release"):
        await threat.release(user_id)  # the throttle too, on every server
    return {"ok": True, "user_id": user_id, "action": action}


@router.post("/api/operations/security/events/{event_id}/close")
async def close_security_event(event_id: str, body: ReasonBody, request: Request, current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    async with operator_transaction(request, current):
        if not await db[threat.EVENTS].find_locked({"id": event_id, "status": "open"}):
            raise HTTPException(404, "No open finding with that id")
        await db[threat.EVENTS].update_one({"id": event_id}, {"$set": {
            "status": "closed", "closed_by": current["id"], "closed_reason": body.reason,
            "closed_at": datetime.now(timezone.utc).isoformat()}})
        await governance.record("security.event_closed", "Security finding closed", entity_type=threat.EVENTS,
                                entity_id=event_id, details={"reason": body.reason})
    return {"ok": True}


@router.post("/api/operations/security/addresses/{ip}/release")
async def release_address(ip: str, body: ReasonBody, request: Request, current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    key = governance.limit_ip(ip)
    await docstore.prepare(db, ["operations_settings"])
    async with operator_transaction(request, current):
        await threat.keep_block(db, key, None, time.time())
        await governance.record("security.address_released", f"Security: released {ip}", entity_type="addresses",
                                details={"reason": body.reason})
    await threat.release(f"ip:{key}")  # after the audit record commits
    return {"ok": True}


class BlockBody(ReasonBody):
    hours: int = Field(1, ge=1, le=24)  # short: an address can be shared, and a block can't be told apart from an outage


@router.post("/api/operations/security/addresses/{ip}/block")
async def block_address(ip: str, body: BlockBody, request: Request, current: dict = Depends(require_admin)):
    """Refuse requests from an address that is not signed in, for 1 to 24 hours (#96). Signed-in people are never
    refused by address (lock the account instead). Private, loopback and your own address are refused: behind a
    misconfigured proxy every visitor arrives from one private address, and blocking it would shut everyone out.
    An IPv6 address blocks its whole /64 network, as every limit counts it (governance.limit_ip)."""
    try:
        addr = ipaddress.ip_address(ip.strip())
    except ValueError:
        raise HTTPException(422, "Not an IP address")
    ctx = governance._request.get() or {}
    if not addr.is_global:
        raise HTTPException(422, "Private, loopback and reserved addresses can't be blocked: check the proxy settings "
                                 "(TRUSTED_PROXY_HOPS) instead.")
    key = governance.limit_ip(str(addr))
    shown = f"{key}/64" if ":" in key else key
    if key == governance.limit_ip(ctx.get("ip") or ""):
        raise HTTPException(400, "That is the address you are using now.")
    if (ask := step_up(request)) is not None:
        return ask
    now, seconds = time.time(), body.hours * 3600
    await docstore.prepare(db, ["operations_settings"])
    async with operator_transaction(request, current):
        await threat.keep_block(db, key, now + seconds, now)  # a restart loads it again
        await governance.record("security.address_blocked", f"Security: blocked {shown} for {body.hours} h",
                                entity_type="addresses", details={"reason": body.reason, "hours": body.hours})
    await threat.refuse(f"ip:{key}", seconds, now)  # after the audit record commits
    return {"ok": True, "ip": key, "hours": body.hours}
