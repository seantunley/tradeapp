"""Private dealer conversations and a separate, unverified access-request queue."""
from __future__ import annotations

import asyncio
import hashlib
import secrets
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.routing import APIRoute
from starlette.datastructures import UploadFile
from pydantic import BaseModel, ConfigDict, EmailStr, Field

import docstore
import governance
from core import helpdesk as desk, turnstile
from core.auth import get_current_user
from core.db import db
from core.read_pair import read_pair
from core.helpdesk_access import HELPDESK_ROLES


def private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


class SupportRoute(APIRoute):
    """Bound support requests before parsing. The outer body guard also checks request framing."""

    def get_route_handler(self):
        handler = super().get_route_handler()
        accepts_image = self.name in ("submit", "change")

        async def dispatch(request: Request):
            binary = accepts_image and request.headers.get("content-type", "").split(";")[0].lower() == "multipart/form-data"
            limit = 3 * 1024 * 1024 if binary else 32 * 1024 if accepts_image else 16 * 1024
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


class Version(Input):
    version: int = Field(ge=1)


class Change(Version):
    message: str = Field("", max_length=3000)
    internal: bool = False
    category: Category | None = None
    priority: Literal["low", "normal", "high", "urgent"] | None = None
    status: Literal["open", "waiting", "resolved", "closed"] | None = None
    assignee_id: str | None = Field(None, max_length=80)
    reopen: bool = False


async def message_input(request, model):
    # Text-only clients still send JSON. An attachment travels in a separate file part.
    try:
        if request.headers.get("content-type", "").split(";")[0].lower() == "multipart/form-data":
            async with request.form(max_files=1, max_fields=1, max_part_size=32768) as parts:
                file, fields = parts.get("screenshot"), parts.get("fields")
                if not isinstance(file, UploadFile) or not isinstance(fields, str):
                    raise ValueError()
                body = model.model_validate_json(fields)
                if not body.message:
                    raise HTTPException(422, "Describe your screenshot.")
                desk.require_screenshot_store()
                data = await file.read(2 * 1024 * 1024 + 1)
                return body, await asyncio.to_thread(desk.picture, data)
        if request.headers.get("content-type", "").split(";")[0].lower() != "application/json":
            raise HTTPException(415, "Send JSON or a multipart message.")
        return model.model_validate_json(await request.body()), None
    except ValueError:
        raise HTTPException(422, "Check the support request fields.") from None


def create(category, info, user=None, tid=None):
    t = {"id": tid or "HD-" + secrets.token_hex(8).upper(), "category": category, "created_at": desk.now().isoformat(),
         "priority": "normal", "status": "new", "assignee_id": None, "assignee": None, "version": 0,
         "visible_version": 0, "public": user is None, "requester_id": user and user["id"],
         "dealership_id": user and user["dealership_id"]}
    return desk.protect("helpdesk_tickets", t, info)


@router.post("/public")
async def public_access(body: Access, request: Request):
    # Never look up a user by the supplied address or attach this conversation to their account.
    if turnstile.IS_PRODUCTION and not turnstile.TURNSTILE_SECRET:
        turnstile.record(turnstile.ACTION_SUPPORT_REQUEST, "unavailable")
        raise HTTPException(503, "The access form is temporarily unavailable.")
    await turnstile.require_for_web(request, turnstile.ACTION_SUPPORT_REQUEST)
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
async def submit(request: Request, user: dict = Depends(get_current_user),
                 idempotency_key: str | None = Header(None, alias="Idempotency-Key", max_length=100)):
    if not desk.scope(user):
        raise HTTPException(403, "Only dealers can open tickets.")
    body, image = await message_input(request, New)
    # The same message sent again after a lost answer (the same Idempotency-Key) has the same id: the first ticket is
    # returned and no second one is opened. desk.writing holds the dealer's row, so two at once queue here.
    tid = None
    if idempotency_key:
        seed = "|".join((user["id"], idempotency_key, body.model_dump_json()))
        tid = "HD-" + hashlib.sha256(seed.encode()).hexdigest()[:16].upper()
    async with desk.writing(user):
        if tid and await db.helpdesk_tickets.count_documents({"id": tid}):
            return await desk.detail(await desk.ticket(user, tid), user)
        since = (desk.now() - timedelta(days=1)).isoformat()
        if await db.helpdesk_tickets.count_documents({"requester_id": user["id"], "created_at": {"$gte": since}}) >= 10:
            raise HTTPException(429, "Please continue an existing ticket or try again tomorrow.")
        branch = await db.dealerships.find_one({"id": user["dealership_id"]}, {"name": 1})
        t = create(body.category, {"subject": body.subject, "email": user["email"],
                                   "dealer": branch.get("name") or "Dealer",
                                   "requester": desk.name(user) if user.get("dealer_info") else user["email"]}, user, tid)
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
    watermark = await updates(user) if staff else {}  # first: a ticket changed after it is newer, so the app asks again
    order = "updated_at" if staff else "visible_at"
    listed = db.helpdesk_tickets.find({**scope, **views[view]}).sort(
        [(order, -1), ("id", -1)]).skip(offset).limit(PAGE + 1).to_text_page

    async def counted():
        return (await db.helpdesk_tickets.distinct_rows(["status", "category", "assignee_id"], scope),
                await db.helpdesk_tickets.count_documents({**scope, **views["overdue"]}))
    rows, (groups, overdue) = await read_pair(db, listed, counted)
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
    counts["overdue"] = overdue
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
    data = await desk.screenshot(row)
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store",
                                                            "X-Content-Type-Options": "nosniff"})


async def staff_change(t, user, body):
    manager = user["role"] == desk.MANAGER
    if not manager and t["assignee_id"] not in (user["id"], None):
        raise HTTPException(403, "This ticket belongs to another agent.")
    if body.reopen:
        raise HTTPException(422, "Use the Open status.")
    if body.internal:
        if not body.message or body.model_fields_set & {"status", "priority", "category", "assignee_id"}:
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
    if body.category and body.category != t["category"]:
        # Only a bug or a feature request can hold an engineering issue, so the link would be stuck on anything else.
        if (t.get("issue_number") or t.get("issue_claim")) and body.category not in ("bug", "feature"):
            raise HTTPException(409, "An engineering issue is attached. Ask a helpdesk manager to remove the link first.")
        actions.append(f"Category changed from {t['category']} to {body.category}")
        t["category"] = body.category
    if actions:
        # Housekeeping has its own staff-only event, even if a reply accompanies it.
        if t["status"] == "new" and body.assignee_id and not body.status and not body.message:
            t["status"] = "open"
        await desk.event(t, user, " · ".join(actions), internal=True, notify_staff=bool(body.assignee_id))
        if not body.message and (not body.status or body.status == t["status"]):
            return None
        actions = []
    status = body.status or ("waiting" if body.message else None)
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
async def change(tid: str, request: Request, user: dict = Depends(get_current_user)):
    dealer = bool(desk.scope(user))
    body, image = await message_input(request, Change)
    if dealer and body.model_fields_set - {"version", "message", "reopen"}:
        raise HTTPException(403, "Only support staff can change those fields.")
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
        if action:
            await desk.event(t, user, action, body.message, image, internal=body.internal, notify_staff=dealer)
        return await desk.detail(t, user)
