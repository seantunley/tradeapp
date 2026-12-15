"""Public capability-bound draft commands and admin-only application review."""
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response

import docstore
import governance
from core import turnstile
from core.auth import require_admin
from core.db import db
from core.onboarding import DRAFT_DAYS, find_draft, open_data, seal_data, token_hash
from models.onboarding import DraftCommand, DraftFields

router = APIRouter()

STARTS_PER_DAY = 250
VERIFIED_RESERVE = 50


@router.post("/access-requests/draft")
async def onboarding_draft(body: DraftCommand, request: Request, response: Response):
    """Start, resume, save or discard a short-lived encrypted application draft with its capability."""
    response.headers["Cache-Control"] = "no-store"
    if body.action == "start":
        if body.token is not None:
            raise HTTPException(400, "Start a new application without a previous token.")
        # Network verification must never hold the shared database lock.
        await turnstile.require_for_web(request, turnstile.ACTION_ACCESS_REQUEST)
    now = datetime.now(timezone.utc)
    ip = governance.request_ip(request) or "unknown"
    async with docstore.transaction(db):
        # Shared ordering with final submission and all other draft mutations.
        await docstore.lock("access-requests:all")
        if body.action == "start":
            # Native clients have no widget. Preserve capacity for verified browsers
            # even if the unverified pool fills. Keep the same total daily ceiling.
            limit = STARTS_PER_DAY
            if turnstile.TURNSTILE_SECRET and not turnstile.is_web_request(request):
                limit -= VERIFIED_RESERVE
            since = (now - timedelta(days=1)).isoformat()
            recent = {"draft_created_at": {"$gte": since}}
            if await db.access_requests.count_documents({**recent, "draft_ip": ip}) >= 8 or \
                    await db.access_requests.count_documents(recent) >= limit:
                raise HTTPException(429, "Too many applications started. Please try again tomorrow.")
            token = secrets.token_hex(32)
            row_id = str(uuid.uuid4())
            data = body.data or DraftFields()
            await db.access_requests.insert_one({
                "id": row_id, "status": "draft", "draft_token_hash": token_hash(token),
                "draft_ip": ip, "draft_created_at": now.isoformat(),
                "created_at": now.isoformat(), "purge_at": (now + timedelta(days=DRAFT_DAYS)).isoformat(),
                "draft_revision": 0, "draft_step": 0,
                "draft_payload_enc": seal_data(data.model_dump(), row_id, "draft"),
            })
            return {"token": token, "revision": 0, "step": 0, "data": data.model_dump()}
        if not body.token:
            raise HTTPException(404, "This application draft is no longer available.")
        row = await find_draft(body.token)
        if row["status"] != "draft":
            return {"submitted": True, "reference": row["id"]}
        if body.action == "read":
            return {"revision": row["draft_revision"], "step": row["draft_step"],
                    "data": open_data(row["draft_payload_enc"], row["id"], "draft")}
        if body.revision != row["draft_revision"]:
            raise HTTPException(409, "This draft changed in another window. Reload it before continuing.")
        if body.action == "discard":
            # Retain only the quota marker until the daily cleanup; remove current encrypted payload now.
            await db.access_requests.update_one({"id": row["id"]}, {
                "$set": {"status": "discarded", "purge_at": (now + timedelta(days=1)).isoformat()},
                "$unset": {"draft_payload_enc": "", "draft_token_hash": ""},
            })
            return {"discarded": True}
        if body.data is None:
            raise HTTPException(400, "Draft information is missing.")
        revision = row["draft_revision"] + 1
        await db.access_requests.update_one({"id": row["id"]}, {"$set": {
            "draft_revision": revision, "draft_step": body.step,
            "draft_payload_enc": seal_data(body.data.model_dump(), row["id"], "draft"),
        }})
        return {"revision": revision}


@router.get("/admin/onboarding")
async def onboarding_list(response: Response, current: dict = Depends(require_admin)):
    """List submitted dealer applications awaiting review; never expose unfinished drafts."""
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(timezone.utc).isoformat()
    rows = await db.access_requests.find({
        "status": "new", "onboarding_details_enc": {"$exists": True}, "purge_at": {"$gt": now},
    }, {"_id": 0, "id": 1, "dealership": 1, "first_name": 1, "surname": 1,
        "province": 1, "created_at": 1}).sort("created_at", -1).limit(200).to_list(200)
    return {"applications": rows}


@router.get("/admin/onboarding/{application_id}")
async def onboarding_detail(application_id: uuid.UUID, response: Response, current: dict = Depends(require_admin)):
    """Read a submitted dealer application after authorisation and record the access."""
    response.headers["Cache-Control"] = "no-store"
    row = await db.access_requests.find_one({
        "id": str(application_id), "status": "new", "onboarding_details_enc": {"$exists": True},
        "purge_at": {"$gt": datetime.now(timezone.utc).isoformat()},
    }, {"_id": 0})
    if not row:
        raise HTTPException(404, "Application not found.")
    await governance.record("onboarding.viewed", "Opened dealer application", entity_id=row["id"])
    fields = ("id", "first_name", "surname", "dealership", "email", "mobile", "province", "role",
              "referral_code", "created_at", "consent_version", "consent_at")
    return {"application": {**{key: row.get(key) for key in fields},
                            **open_data(row["onboarding_details_enc"], row["id"], "submitted")}}
