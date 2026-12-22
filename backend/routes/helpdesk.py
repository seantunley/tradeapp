"""Private dealer conversations and a separate, unverified access-request queue."""
from __future__ import annotations

import base64
import hashlib
import secrets
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, EmailStr, Field

import docstore
import governance
from core import helpdesk as desk, turnstile
from core.auth import get_current_user
from core.db import db
from core.helpdesk_access import HELPDESK_ROLES


def private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


class SupportRoute(APIRoute):
    """Bound support JSON before parsing. The outer body guard also checks request framing."""

    def get_route_handler(self):
        handler = super().get_route_handler()
        limit = 3 * 1024 * 1024 if self.name in ("submit", "change") else 16 * 1024

        async def dispatch(request: Request):
            size = request.headers.get("content-length", "0")
            if not size.isdigit() or int(size) > limit:
                raise HTTPException(413, "This support request is too large.")
            return await handler(request)

        return dispatch


router = APIRouter(prefix="/helpdesk", dependencies=[Depends(private)], route_class=SupportRoute)
Category = Literal["account", "password", "mfa", "technical", "vehicle", "billing", "bug", "feature", "general"]
PAGE = 30


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)


class Access(Input):
    email: EmailStr
    category: Literal["account", "password", "mfa"]
    message: str = Field(min_length=3, max_length=1000)


class New(Input):
    category: Category
    subject: str = Field(min_length=3, max_length=120, pattern=r"^[^\r\n\x00]+$")
    message: str = Field(min_length=3, max_length=3000)
    screenshot: str | None = Field(None, max_length=2796204)


class Version(Input):
    version: int = Field(ge=1)


class Change(Version):
    message: str = Field("", max_length=3000)
    screenshot: str | None = Field(None, max_length=2796204)
    internal: bool = False
    priority: Literal["low", "normal", "high", "urgent"] | None = None
    status: Literal["open", "waiting", "resolved", "closed"] | None = None
    assignee_id: str | None = Field(None, max_length=80)
    reopen: bool = False


def create(category, info, user=None):
    t = {"id": "HD-" + secrets.token_hex(8).upper(), "category": category, "created_at": desk.now().isoformat(),
         "priority": "normal", "status": "new", "assignee_id": None, "assignee": None, "version": 0,
         "visible_version": 0, "public": user is None, "requester_id": user and user["id"],
         "dealership_id": user and user["dealership_id"]}
    return desk.protect("helpdesk_tickets", t, info)


@router.post("/public")
async def public_access(body: Access, request: Request):
    # Never look up a user by the supplied address or attach this conversation to their account.
    if turnstile.IS_PRODUCTION and not turnstile.TURNSTILE_SECRET:
        raise HTTPException(503, "The access form is temporarily unavailable.")
    await turnstile.require_for_web(request, "support_request")
    email = body.email.lower()
    t = create(body.category, {"email": email, "subject": "Sign-in assistance",
                              "requester": "Unverified requester", "dealer": "Not verified"})
    async with desk.writing(None):
        await docstore.lock("helpdesk:public")
        filters = {"public": True, "created_at": {"$gte": (desk.now() - timedelta(days=1)).isoformat()}}
        for key, raw, limit in (("source_digest", governance.request_limit_ip(request), 5),
                                ("address_digest", email, 2)):
            t[key] = hashlib.sha256(raw.encode()).hexdigest()
            if await db.helpdesk_tickets.count_documents({**filters, key: t[key]}) >= limit:
                raise HTTPException(429, "Please try again tomorrow.")
        if await db.helpdesk_tickets.count_documents(filters) >= 200:
            raise HTTPException(429, "Please try again tomorrow.")
        await desk.event(t, None, "Access requested", body.message, notify_staff=True)
    return {"ok": True}


@router.post("/tickets")
async def submit(body: New, user: dict = Depends(get_current_user)):
    if not desk.scope(user):
        raise HTTPException(403, "Only dealers can open tickets.")
    image = await desk.screenshot(body.screenshot)
    async with desk.writing(user):
        since = (desk.now() - timedelta(days=1)).isoformat()
        if await db.helpdesk_tickets.count_documents({"requester_id": user["id"], "created_at": {"$gte": since}}) >= 10:
            raise HTTPException(429, "Please continue an existing ticket or try again tomorrow.")
        branch = await db.dealerships.find_one({"id": user["dealership_id"]}, {"name": 1})
        t = create(body.category, {"subject": body.subject, "email": user["email"],
                                   "dealer": branch.get("name") or "Dealer",
                                   "requester": desk.name(user) if user.get("dealer_info") else user["email"]}, user)
        await desk.event(t, user, "Ticket created", body.message, image, notify_staff=True)
        return await desk.detail(t, user)


@router.get("/agents")
async def agents(user: dict = Depends(get_current_user)):
    if user["role"] not in HELPDESK_ROLES:
        raise HTTPException(403, "Helpdesk access required.")
    return {"agents": [{"id": u["id"], "name": desk.name(u)} for u in await desk.agents()]}


@router.get("/updates")
async def updates(user: dict = Depends(get_current_user)):
    if user["role"] not in HELPDESK_ROLES:
        raise HTTPException(403, "Helpdesk access required.")
    rows = await db.helpdesk_tickets.find({}, {"_id": 0, "updated_at": 1}).sort("updated_at", -1).limit(1).to_text_page()
    return {"latest": rows[0]["updated_at"] if rows else None}


@router.get("/tickets")
async def tickets(view: str = "all", offset: int = Query(0, ge=0, le=100000), user: dict = Depends(get_current_user)):
    scope = desk.scope(user)
    staff = not scope
    views = {"all": {}, **{s: {"status": s} for s in ("new", "open", "waiting", "resolved", "closed")},
             "overdue": {"status": {"$in": list(desk.ACTIVE)}, "due_at": {"$lt": desk.now().isoformat()}},
             "bug": {"category": "bug"}, "feature": {"category": "feature"}}
    if staff:
        views.update(mine={"assignee_id": user["id"]}, unassigned={"assignee_id": None})
    if view not in views:
        raise HTTPException(400, "Unknown queue.")
    watermark = await updates(user) if staff else {}
    order = "updated_at" if staff else "visible_at"
    rows = await db.helpdesk_tickets.find({**scope, **views[view]}).sort(
        [(order, -1), ("id", -1)]).skip(offset).limit(PAGE + 1).to_text_page()
    groups = await db.helpdesk_tickets.distinct_rows(["status", "category", "assignee_id"], scope)
    counts = dict.fromkeys(views, 0)
    for group, n in groups:
        counts["all"] += n
        counts[group["status"]] += n
        if group["category"] in ("bug", "feature"):
            counts[group["category"]] += n
        if staff and not group.get("assignee_id"):
            counts["unassigned"] += n
        if staff and group.get("assignee_id") == user["id"]:
            counts["mine"] += n
    counts["overdue"] = await db.helpdesk_tickets.count_documents({**scope, **views["overdue"]})
    return {"tickets": [desk.summary(t, staff, listing=True) for t in rows[:PAGE]], "more": len(rows) > PAGE,
            "counts": counts, **watermark}


@router.get("/tickets/{tid}")
async def read(tid: str, user: dict = Depends(get_current_user)):
    if user["role"] in HELPDESK_ROLES:
        async with desk.writing(user):
            t = await desk.ticket(user, tid)
            await governance.record("helpdesk.viewed", "Support opened a ticket", entity_type="helpdesk_tickets",
                                    entity_id=tid, dealership_id=t.get("dealership_id"),
                                    db=db, must_commit_with_change=True)
            return await desk.detail(t, user)
    t = await desk.ticket(user, tid)
    return await desk.detail(t, user)


@router.get("/tickets/{tid}/attachments/{eid}")
async def attachment(tid: str, eid: str, user: dict = Depends(get_current_user)):
    async with desk.writing(user):
        t = await desk.ticket(user, tid)
        q = {"id": eid, "ticket_id": t["id"]}
        if desk.scope(user):
            q["internal"] = False
        row = await db.helpdesk_images.find_one(q)
        if not row:
            raise HTTPException(404, "Screenshot not found.")
        await governance.record("helpdesk.screenshot", "Screenshot viewed", entity_type="helpdesk_tickets",
                                entity_id=tid, details={"event_id": eid}, dealership_id=t["dealership_id"],
                                db=db, must_commit_with_change=True)
        data = base64.b64decode(desk.content("helpdesk_images", row), validate=True)
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store",
                                                            "X-Content-Type-Options": "nosniff"})


async def staff_change(t, user, body):
    manager = user["role"] == desk.MANAGER
    if not manager and t["assignee_id"] not in (user["id"], None):
        raise HTTPException(403, "This ticket belongs to another agent.")
    if body.reopen:
        raise HTTPException(422, "Use the Open status.")
    if body.internal:
        if not body.message or body.model_fields_set & {"status", "priority", "assignee_id"}:
            raise HTTPException(422, "Save the internal note separately.")
        return "Internal note"
    actions = []
    if "assignee_id" in body.model_fields_set and (body.assignee_id or None) != t["assignee_id"]:
        if not manager and (body.assignee_id != user["id"] or t["assignee_id"]):
            raise HTTPException(403, "A manager must reassign this ticket.")
        other = None
        if body.assignee_id:
            other = next((a for a in await desk.agents() if a["id"] == body.assignee_id), None)
            if not other:
                raise HTTPException(409, "Choose an active support user.")
        t.update(assignee_id=body.assignee_id or None, assignee=desk.name(other) if other else None)
        actions.append("Assigned" if other else "Unassigned")
    if body.priority and body.priority != t["priority"]:
        t["priority"] = body.priority
        actions.append("Priority changed to " + body.priority)
    status = body.status or ("waiting" if body.message else "open" if t["status"] == "new" and actions else None)
    if status and status != t["status"]:
        if status in ("resolved", "closed") and not body.message:
            raise HTTPException(422, "Describe the resolution.")
        actions.append(status.title())
        t["status"] = status
    if body.message:
        actions.append("Reply sent" if not t["public"] else "Update recorded")
    if not actions:
        raise HTTPException(422, "Enter a reply or change the ticket.")
    return " · ".join(actions)


@router.post("/tickets/{tid}")
async def change(tid: str, body: Change, user: dict = Depends(get_current_user)):
    dealer = bool(desk.scope(user))
    if dealer and body.model_fields_set - {"version", "message", "screenshot", "reopen"}:
        raise HTTPException(403, "Only support staff can change those fields.")
    if body.screenshot and not body.message:
        raise HTTPException(422, "Describe your screenshot.")
    image = await desk.screenshot(body.screenshot)
    async with desk.writing(user):
        t = await desk.ticket(user, tid, body.version)
        if dealer:
            since = (desk.now() - timedelta(days=1)).isoformat()
            if await db.helpdesk_events.count_documents({"actor_id": user["id"], "at": {"$gte": since}}) >= 60:
                raise HTTPException(429, "Daily support message limit reached. Please contact support by phone.")
            if (t["status"] in ("resolved", "closed")) != body.reopen or not (body.message or body.reopen):
                raise HTTPException(422, "Reopen a resolved or closed ticket, or reply to an active one.")
            t["status"] = "open"
            action = "Reopened" if body.reopen else "Dealer replied"
        else:
            action = await staff_change(t, user, body)
        await desk.event(t, user, action, body.message, image, internal=body.internal,
                         notify_staff=dealer or bool(body.assignee_id))
        return await desk.detail(t, user)
