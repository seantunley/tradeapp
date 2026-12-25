"""Ticket storage. Short queue rows, append-only events, separate protected screenshots."""
from __future__ import annotations

import hashlib
import io
import json
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from PIL import Image, ImageOps

import docstore
import governance
from core import auth, field_crypto, media_refs, mfa, notify_outbox, photo_store, storage, tenancy
from core.config import SUPPORT_EMAIL
from core.db import db
from core.helpdesk_access import HELPDESK_ROLES

MANAGER = "helpdesk_manager"
TABLES = ("helpdesk_tickets", "helpdesk_events", "helpdesk_images", "users", "session_families",
          "dealerships", "dealer_groups", "notify_outbox", "alerts", governance.AUDIT_COLLECTION)
STAFF_FIELDS = {**dict.fromkeys(("id", "dealer_info", "email", "active", "archived_at", "deleted_at",
                                 "security_hold_until", "security_locked_at", "role"), 1), "_id": 0}
STAFF_ONLY = ("priority", "assignee_id", "assignee", "issue_number", "issue_state", "public")
ACTIVE = ("new", "open")
# What a notification to staff says, by what happened (#1562): fixed labels (push_direct.SAFE_TITLES), nothing typed.
STAFF_PUSH = {"Ticket created": "New support ticket", "Access requested": "New sign-in help request",
              "Dealer replied": "A dealer replied", "Reopened": "Ticket reopened", "Assigned": "Ticket assigned to you"}


def now():
    return datetime.now(timezone.utc)


def name(user):
    info = user.get("dealer_info") or {}
    return " ".join(filter(None, (info.get("first_name"), info.get("last_name")))) or "Support"


def active(user):
    return (user.get("active") is not False and not any(user.get(k) for k in
            ("archived_at", "deleted_at", "security_locked_at"))
            and (user.get("security_hold_until") or "") <= now().isoformat())


async def agents():
    rows = await db.users.find({"role": {"$in": sorted(HELPDESK_ROLES)}}, STAFF_FIELDS).to_list(None)
    return [u for u in rows if active(u)]


def scope(user):
    if user["role"] in HELPDESK_ROLES:
        return {}
    if user["role"] != "dealer" or not user.get("dealership_id") or user.get("view_all"):
        raise HTTPException(403, "Choose your dealership to open support.")
    return {"requester_id": user["id"], "dealership_id": user["dealership_id"], "public": False}


@asynccontextmanager
async def writing(user):
    await docstore.prepare(db, TABLES)
    async with docstore.transaction(db):
        if user:
            if scope(user):
                await tenancy.recheck_reach(user, user["dealership_id"])
            claims = user["_session"]
            auth.check_continuation(claims)
            # Keep sign-out, role changes and a family revocation serialised with the ticket.
            # This is an ordinary session action, not a credential change requiring recent step-up.
            locked = await mfa.hold(user["id"], {k: claims[k] for k in ("sv", "pwv", "fid", "amr") if k in claims},
                                    omit_pictures=True)
            ended = locked.get("sessions_valid_from") or 0
            if locked["role"] != user["role"] or (ended and claims["iat"] <= ended):
                raise HTTPException(403, "Sign in again.")
        yield


def binding(table, row):
    return [table, row["id"], row.get("ticket_id"), row.get("dealership_id"), row.get("requester_id"),
            row.get("internal"), row.get("public")]


def protect(table, row, value):
    text = json.dumps([binding(table, row), value], ensure_ascii=False)
    row["content_enc"] = field_crypto.seal_record(text, table, row, "content")
    # The sealed audit trail can identify altered versions without retaining private text.
    row["fingerprint"] = hashlib.sha256(row["content_enc"].encode()).hexdigest()
    return row


def content(table, row):
    context, value = json.loads(field_crypto.reveal_record(row["content_enc"], table, row, "content"))
    if context != binding(table, row):
        raise HTTPException(503, "Cannot verify support data.")
    return value


def picture(data):
    try:
        if len(data) > 2 * 1024 * 1024:
            raise ValueError()
        with Image.open(io.BytesIO(data), formats=("JPEG", "PNG")) as img:
            if img.width * img.height > 12_000_000 or getattr(img, "n_frames", 1) != 1:
                raise ValueError()
            img.thumbnail((2000, 2000))
            clean = ImageOps.exif_transpose(img).convert("RGB")
            out = io.BytesIO()
            clean.save(out, "JPEG", quality=82)
            if out.tell() > 2 * 1024 * 1024:
                raise ValueError()
            return out.getvalue()
    except (ValueError, OSError, Image.DecompressionBombError, SyntaxError, OverflowError):
        raise HTTPException(422, "Choose a single JPG or PNG up to 2 MB and 12 megapixels.") from None


def require_screenshot_store():
    # Never fall back to the database when the private object store is unavailable.
    if storage.MEDIA_STORE != "r2" or storage.configuration_problem():
        raise HTTPException(503, "Screenshots are unavailable. Remove the screenshot to send your message.")


async def screenshot(row):
    ref = content("helpdesk_images", row)
    if ref != row.get("image_ref"):
        raise HTTPException(503, "Cannot verify support data.")
    key = ref["original"]["key"]
    got = await photo_store.BLOBS.get(key)
    if not got or got[1] != "image/jpeg" or media_refs.blob_key("original", got[0]) != key:
        raise HTTPException(503, "Screenshot unavailable.")
    return got[0]


def summary(t, staff, *, listing=False):
    info = content("helpdesk_tickets", t)
    row = {k: t[k] for k in ("id", "category", "created_at", "status", "updated_at", "version")}
    row.update(subject=info["subject"], overdue=t["status"] in ACTIVE and t["due_at"] < now().isoformat())
    if staff:
        row.update({k: t.get(k) for k in STAFF_ONLY})
        row.update(info)
        if listing:
            row.pop("email", None)
    else:
        row.update(updated_at=t["visible_at"], version=t["visible_version"])
    return row


async def ticket(user, tid, version=None):
    if version is not None:
        await docstore.lock("helpdesk:" + tid)
    row = await db.helpdesk_tickets.find_one({"id": tid, **scope(user)})
    if not row:
        raise HTTPException(404, "Ticket not found.")
    field = "version" if user["role"] in HELPDESK_ROLES else "visible_version"
    if version is not None and version != row[field]:
        raise HTTPException(409, "This ticket changed. Refresh before saving.")
    return row


async def detail(t, user):
    staff = user["role"] in HELPDESK_ROLES
    query = {"ticket_id": t["id"], "version": {"$lte": t["version"]}}
    if not staff:
        query["internal"] = False
    events = await db.helpdesk_events.find(query).sort("version", 1).to_list(None)
    return {**summary(t, staff), "events": [
        {**{k: e[k] for k in ("id", "action", "at", "internal", "attachment")},
         **content("helpdesk_events", e)} for e in events]}


async def event(t, user, action, message="", image=None, *, internal=False, notify_staff=False):
    at = now()
    t["version"] += 1
    t["updated_at"] = at.isoformat()
    if not internal:
        t["visible_version"] += 1
        t["visible_at"] = t["updated_at"]
        t["due_at"] = (at + timedelta(hours=24)).isoformat()
    tid = t["id"]
    eid = secrets.token_hex(16)
    by = "Unverified requester" if not user else name(user) if user["role"] in HELPDESK_ROLES else "Dealer"
    e = {"id": eid, "_id": eid, "ticket_id": tid, "dealership_id": t.get("dealership_id"),
         "actor_id": user["id"] if user else None, "version": t["version"], "at": t["updated_at"],
         "action": action, "attachment": bool(image), "internal": internal}
    if t["version"] == 1:
        await db.helpdesk_tickets.insert_one(dict(t, _id=tid))
    else:
        changes = {k: v for k, v in t.items() if k not in ("_id", "content_enc", "fingerprint")}
        await db.helpdesk_tickets.update_one({"id": tid}, {"$set": changes})
    await db.helpdesk_events.insert_one(protect("helpdesk_events", e, {"message": message, "author": by}))
    if image:
        pic = {"id": eid, "_id": eid, "ticket_id": tid, "dealership_id": t["dealership_id"], "internal": internal}
        key = media_refs.blob_key("original", image)
        pic["image_ref"] = {"original": {"key": key}}
        await db.helpdesk_images.insert_one(protect("helpdesk_images", pic, pic["image_ref"]))
        await photo_store.store_blobs({key: (image, "image/jpeg")})
    await governance.record("helpdesk.changed", action, entity_type="helpdesk_tickets", entity_id=tid,
                            dealership_id=t.get("dealership_id"), db=db, must_commit_with_change=True,
                            details={"event_id": eid, "version": t["version"], "internal": internal,
                                     "status": t["status"], "priority": t["priority"]})
    notice = f"Ticket {tid} · {action}" if not t["public"] else f"Ticket {tid} · {t['status'].title()}"
    key = f"helpdesk:{eid}"
    if notify_staff:
        recipients = await agents()
        if t["assignee_id"] and t["version"] > 1:
            recipients = [u for u in recipients if u["id"] == t["assignee_id"] or u["role"] == MANAGER]
        if not recipients:
            await notify_outbox.enqueue(key + ":support", "email", SUPPORT_EMAIL,
                                        {"subject": "Support request", "html": f"<p>Check ticket {tid}.</p>"})
        for u in recipients:
            await queue_mail(key, t, u["id"], "staff", f"Check ticket {tid} in the helpdesk.")
        # The same people on their devices (#1562). An assignment is news only to its new owner, never to whoever made it.
        title = STAFF_PUSH.get(action.split(" · ")[0])
        told = [u["id"] for u in recipients if not internal or u["id"] == t["assignee_id"] != user["id"]]
        if title and told:
            await notify_outbox.enqueue(key + ":staff_push", "helpdesk_push", told, {
                "title": title, "message": f"Ticket {tid}", "action_url": "/helpdesk?ticket=" + tid, "app": "helpdesk",
                "personal": True, "kind": "helpdesk", "pref": "helpdesk_tickets"})
    if internal:
        return
    if t.get("requester_id") and user and user["id"] != t["requester_id"]:
        await notify_outbox.enqueue(key + ":push", "push", [t["requester_id"]], {
            "title": "Support", "message": notice, "type": "helpdesk", "kind": "helpdesk",
            "ticket_id": tid, "action_url": "/support?ticket=" + tid, "dealership_id": t["dealership_id"]})
    if t["version"] == 1 or not user or user["role"] != "dealer":
        await queue_mail(key, t, t.get("requester_id") or "public", "public" if t["public"] else "dealer", notice)


async def queue_mail(key, t, uid, audience, notice):
    await notify_outbox.enqueue(f"{key}:{audience}:{uid}", "helpdesk_email", uid,
                                {"ticket_id": t["id"], "audience": audience, "notice": notice})


async def send_notice(uid, payload):
    """Queue only a reference. Recheck the address and permission at delivery, never send free text."""
    from core.util import send_email
    import html
    t = await db.helpdesk_tickets.find_one({"id": payload["ticket_id"]})
    if not t:
        return True
    who = payload["audience"]
    if who == "public" and t["public"]:
        email = content("helpdesk_tickets", t)["email"]
    else:
        u = await db.users.find_one({"id": uid}, {**STAFF_FIELDS, "dealership_id": 1, "dealer_group_id": 1})
        if not u or not active(u):
            return True
        if who == "staff":
            if u["role"] not in HELPDESK_ROLES:
                return True
        elif who != "dealer" or not await still_reaches(u, t):
            return True
        email = u["email"]
    return await send_email(to=email, subject="Support ticket update",
                            html="<p>" + html.escape(payload["notice"]) + "</p>", queued=True)


async def still_staff(uids):
    """Who of these may still hear about tickets, asked when a notification is sent."""
    return [u["id"] for u in await agents() if u["id"] in uids]


async def still_reaches(u, t):
    if not u or not t or u["role"] != "dealer" or u["id"] != t["requester_id"] or not active(u):
        return False
    home = await db.dealerships.find_one({"id": u.get("dealership_id")},
                                         {"active": 1, "archived_at": 1, "deleted_at": 1, "id": 1})
    if not tenancy.live(home):
        return False
    if u.get("dealer_group_id"):
        await tenancy.attach_group(u, None)
    return t["dealership_id"] in (await tenancy.dealership_scope(u) or ())


async def push_allowed(users, tid):
    if len(users) != 1:
        return False
    t = await db.helpdesk_tickets.find_one({"id": tid}, {"requester_id": 1, "dealership_id": 1})
    u = await db.users.find_one({"id": users[0]}, {**STAFF_FIELDS, "dealership_id": 1, "dealer_group_id": 1})
    return await still_reaches(u, t)
