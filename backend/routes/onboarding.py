"""Public capability-bound draft commands and admin-only application review, acceptance and decline."""
import asyncio
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pymongo.errors import DuplicateKeyError

import docstore
import governance
import notifications
from core import business_events, turnstile
from core import onboarding_documents as documents
from core.auth import hash_password, require_admin
from core.db import db
from core.onboarding import DRAFT_DAYS, find_draft, open_data, seal_data, token_hash
from core.tenancy import live, recheck_admin
from core.util import now_utc
from models.onboarding import AcceptApplication, DeclineApplication, DocumentRemoval, DraftCommand, DraftFields
from models.registration import PROVINCES
from routes.admin_dealers import canonical_dealership_name, claim_dealership_name
from routes.auth import credential_fp, setup_origin
from services.referral import allocate_unique_code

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
            return {"token": token, "revision": 0, "step": 0, "data": data.model_dump(),
                    "documents": [], "documents_available": documents.available()}
        if not body.token:
            raise HTTPException(404, "This application draft is no longer available.")
        row = await find_draft(body.token)
        if row["status"] != "draft":
            return {"submitted": True, "reference": row["id"]}
        if body.action == "read":
            return {"revision": row["draft_revision"], "step": row["draft_step"],
                    "data": open_data(row["draft_payload_enc"], row["id"], "draft"),
                    "documents": documents.public(row.get("documents")), "documents_available": documents.available()}
        if body.revision != row["draft_revision"]:
            raise HTTPException(409, "This draft changed in another window. Reload it before continuing.")
        if body.action == "save":
            if body.data is None:
                raise HTTPException(400, "Draft information is missing.")
            revision = row["draft_revision"] + 1
            await db.access_requests.update_one({"id": row["id"]}, {"$set": {
                "draft_revision": revision, "draft_step": body.step,
                "draft_payload_enc": seal_data(body.data.model_dump(), row["id"], "draft"),
            }})
            return {"revision": revision}
        # Discard: retain only the quota marker until the daily cleanup; remove the encrypted payload and files now.
        await db.access_requests.update_one({"id": row["id"]}, {
            "$set": {"status": "discarded", "purge_at": (now + timedelta(days=1)).isoformat()},
            "$unset": {"draft_payload_enc": "", "draft_token_hash": "", "documents": ""},
        })
    # The files go once the discard has committed (R2 is not part of the transaction); the daily sweep retries.
    await documents.delete_objects(row["id"], [d["id"] for d in row.get("documents") or []])
    return {"discarded": True}


def _draft_token(request: Request) -> str:
    """The draft's capability, from its header only: never in a URL, where proxies and logs keep it."""
    token = request.headers.get("x-draft-token") or ""
    if not documents.TOKEN.fullmatch(token):
        raise HTTPException(404, "This application draft is no longer available.")
    return token


async def _upload_body(request: Request) -> bytes:
    """The file as the request body, refused (413) as soon as it passes the limit, declared or not."""
    too_large = HTTPException(413, f"That file is larger than {documents.MAX_BYTES // (1024 * 1024)} MB. Upload a smaller copy.")
    try:
        if int(request.headers.get("content-length") or 0) > documents.MAX_BYTES:
            raise too_large
    except ValueError:
        raise HTTPException(400, "Invalid Content-Length") from None
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > documents.MAX_BYTES:
            raise too_large
    return bytes(body)


async def _open_draft_locked(token: str) -> dict:
    """The draft, read under the lock that submission, discard, saves and the purge all take, so a file is recorded
    only on a draft that is still open at that moment."""
    await docstore.lock("access-requests:all")
    row = await find_draft(token)
    if row["status"] != "draft":
        raise HTTPException(409, "This application was already sent, so its documents can't change.")
    return row


@router.post("/access-requests/draft/documents", status_code=201)
async def onboarding_document_upload(request: Request, response: Response, kind: str):
    """Add one supporting document to an open draft: the file's own bytes as the body (not base64 in JSON), the
    draft's capability in X-Draft-Token. Checked and cleaned off the event loop, sealed into private R2, then listed
    on the draft. The applicant never reads a file back."""
    response.headers["Cache-Control"] = "no-store"
    if kind not in documents.KINDS:
        raise HTTPException(400, "Choose which document this is.")
    token = _draft_token(request)
    s = documents.store()
    if s is None:
        raise HTTPException(503, "Document upload isn't available yet. You can continue without it.")
    # Cheap checks first, so a closed draft or a full application costs no file processing or storage call.
    row = await find_draft(token)
    if row["status"] != "draft":
        raise HTTPException(409, "This application was already sent, so its documents can't change.")
    if problem := documents.limit_problem(row.get("documents"), 0, row.get("documents_uploaded", 0)):
        raise HTTPException(409, problem)
    data, content_type = await documents.checked(await _upload_body(request))
    document_id = documents.new_id()
    await s.put(documents.object_key(row["id"], document_id), data, content_type)
    item = documents.entry(document_id, kind, data, content_type)
    try:
        await docstore.prepare(db, ("access_requests",))
        async with docstore.transaction(db):
            row = await _open_draft_locked(token)
            if problem := documents.limit_problem(row.get("documents"), item["size"], row.get("documents_uploaded", 0)):
                raise HTTPException(409, problem)
            kept = [*(row.get("documents") or []), item]
            await db.access_requests.update_one({"id": row["id"]}, {
                "$set": {"documents": kept, "documents_uploaded": row.get("documents_uploaded", 0) + 1}})
    except BaseException:
        await documents.delete_objects(row["id"], [document_id])  # not recorded: never left behind
        raise
    # The whole list as it is now, so a window shows what another one added meanwhile (#728 review).
    return {"document": documents.public([item])[0], "documents": documents.public(kept)}


@router.post("/access-requests/draft/documents/delete")
async def onboarding_document_delete(body: DocumentRemoval, response: Response):
    """Remove one supporting document from an open draft (capability in the body, as for every draft command)."""
    response.headers["Cache-Control"] = "no-store"
    await docstore.prepare(db, ("access_requests",))
    async with docstore.transaction(db):
        row = await _open_draft_locked(body.token)
        kept = [d for d in row.get("documents") or [] if d.get("id") != body.id]
        if len(kept) == len(row.get("documents") or []):
            raise HTTPException(404, "That document was already removed.")
        await db.access_requests.update_one({"id": row["id"]}, {"$set": {"documents": kept}})
    await documents.delete_objects(row["id"], [body.id])
    return {"documents": documents.public(kept)}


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
                            **open_data(row["onboarding_details_enc"], row["id"], "submitted")},
            "documents": documents.public(row.get("documents"))}


@router.get("/admin/onboarding/{application_id}/documents/{document_id}")
async def onboarding_document(application_id: uuid.UUID, document_id: str, current: dict = Depends(require_admin)):
    """One supporting document of an application under review, for an admin only: read from private R2, opened
    (unsealed) here and sent as an attachment that the browser stores rather than runs. Every read is audited. The
    application's other details are not read, only its list of files."""
    if not documents.DOCUMENT_ID.fullmatch(document_id):
        raise HTTPException(404, "Document not found.")
    row = await db.access_requests.find_one({
        "id": str(application_id), "status": "new", "onboarding_details_enc": {"$exists": True},
        "purge_at": {"$gt": datetime.now(timezone.utc).isoformat()},
    }, {"_id": 0, "id": 1, "documents": 1})
    item = documents.find((row or {}).get("documents"), document_id)
    if not item:
        raise HTTPException(404, "Document not found.")
    return await _send_document(row["id"], item, "access_requests", row["id"])


async def _send_document(application_id: str, item: dict, entity_type: str, entity_id: str) -> Response:
    """The file, unsealed, as an attachment the browser stores rather than runs. The read is recorded in its own short
    transaction after the file is fetched and before any byte is sent: if the record can't be written, nothing is
    sent (#728 review), rather than the in-memory retry a plain record falls back to."""
    s = documents.store()
    got = s and await s.get(documents.object_key(application_id, item["id"]))
    if not got:
        raise HTTPException(404, "This document is no longer available.")
    async with business_events.change():
        await governance.record("onboarding.document_viewed", "Opened a dealer verification document",
                                entity_type=entity_type, entity_id=entity_id, db=db, must_commit_with_change=True,
                                details={"document_id": item["id"], "kind": item["kind"]})
    name = f"{item['kind']}-{item['id'][:8]}.{documents.EXTENSIONS.get(item['type'], 'bin')}"
    return Response(got[0], media_type=item["type"], headers={
        "Cache-Control": "no-store", "Content-Disposition": f'attachment; filename="{name}"',
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'"})


# An accepted application's documents on its dealership's file (owner, 15 Dec 2026, #728): kept until an admin
# removes one. Listed separately from the dealership's details, so the busy dealership reads never carry them.

async def _filed(dealership_id: str) -> list:
    row = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "id": 1, "verification_documents": 1})
    if not row:
        raise HTTPException(404, "Dealership not found")
    return row.get("verification_documents") or []


@router.get("/admin/dealerships/{dealership_id}/verification-documents")
async def dealership_documents(dealership_id: str, response: Response, current: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "no-store"
    return {"documents": documents.public(await _filed(dealership_id)), "available": documents.available()}


@router.get("/admin/dealerships/{dealership_id}/verification-documents/{document_id}")
async def dealership_document(dealership_id: str, document_id: str, current: dict = Depends(require_admin)):
    item = documents.find(await _filed(dealership_id), document_id) if documents.DOCUMENT_ID.fullmatch(document_id) else None
    if not item:
        raise HTTPException(404, "Document not found.")
    return await _send_document(item["application_id"], item, "dealerships", dealership_id)


@router.post("/admin/dealerships/{dealership_id}/verification-documents/{document_id}/delete")
async def dealership_document_delete(dealership_id: str, document_id: str, response: Response,
                                     current: dict = Depends(require_admin)):
    """An admin removes one document from a dealership's file: the record now, the file once that has committed."""
    response.headers["Cache-Control"] = "no-store"
    await docstore.prepare(db, ("dealerships",))
    async with business_events.change():
        await docstore.lock("dealership-write:" + dealership_id)
        await recheck_admin(current)
        filed = await _filed(dealership_id)
        item = documents.find(filed, document_id)
        if not item:
            raise HTTPException(404, "That document was already removed.")
        kept = [d for d in filed if d.get("id") != document_id]
        await db.dealerships.update_one({"id": dealership_id}, {"$set": {"verification_documents": kept}})
        await business_events.emit("dealership.document_removed", "Verification document removed from a dealership",
                                   "dealerships", dealership_id, dealership_id=dealership_id, kind=item["kind"])
    await documents.delete_objects(item["application_id"], [document_id])
    return {"documents": documents.public(kept)}


# The statuses the Applications list shows (regional_managers.dealer_applications): only these can be decided.
OPEN_STATUSES = ["new", "pending", "under_review"]
_DECISION_FIELDS = {"_id": 0, "id": 1, "status": 1, "email": 1, "first_name": 1, "surname": 1, "mobile": 1,
                    "role": 1, "dealership": 1, "province": 1, "referral_code": 1, "onboarding_details_enc": 1,
                    "documents": 1}


def open_filter(now: str) -> dict:
    """Undecided and not past its purge date (a row without one, from before retention, counts as open)."""
    return {"status": {"$in": OPEN_STATUSES}, "$or": [{"purge_at": {"$exists": False}}, {"purge_at": {"$gt": now}}]}


async def _open_application(application_id: uuid.UUID) -> dict:
    """The undecided, unexpired application, read locked. The shared access-requests lock (the one submission and the
    daily purge take) comes first, so the purge can't delete the row mid-decision; then the decision lock, so a second
    Accept or Decline waits and then sees it decided. Two admins (or two tabs) can't both create the dealership."""
    await docstore.lock("access-requests:all")
    await docstore.lock("onboarding-decision:" + str(application_id))
    rows = await db.access_requests.find_locked(
        {"id": str(application_id), **open_filter(datetime.now(timezone.utc).isoformat())}, _DECISION_FIELDS)
    if not rows:
        raise HTTPException(404, "This application was already accepted or declined, or is no longer available.")
    return rows[0]


async def _mark_decided(row: dict, changes: dict) -> None:
    """Record the decision only on the row still open; anything else rolls the whole decision back."""
    done = await db.access_requests.update_one(
        {"id": row["id"], **open_filter(datetime.now(timezone.utc).isoformat())},
        {"$set": {"decided_at": now_utc(), **changes}})
    if not done.matched_count:
        raise HTTPException(409, "This application changed while it was being decided. Reload and try again.")


@router.post("/admin/onboarding/{application_id}/accept")
async def onboarding_accept(application_id: uuid.UUID, body: AcceptApplication, response: Response,
                            current: dict = Depends(require_admin)):
    """Accept an application: create its dealership (or use an existing one the admin picked) and the applicant's
    dealer account from what they entered, then mark it accepted, all in one transaction.

    When notification email can go out (notifications.ready) and the app has an https address for the link, the
    applicant gets a welcome email whose single-use set-up link lets them choose their own password (#1130), queued
    in the same transaction, and no password is returned: nobody else ever knows it. `welcome_email` then means
    queued, not delivered: the delivery log shows what happened, and Reset password on the person's page is the
    admin's recovery. Otherwise, as before, a generated password is returned once for the admin to give the
    applicant privately."""
    response.headers["Cache-Control"] = "no-store"
    welcome = await notifications.ready("email") and setup_origin().startswith("https://")
    password = secrets.token_urlsafe(12)  # 16 characters, 96 random bits, as an admin password reset makes
    hashed = await asyncio.to_thread(hash_password, password)  # before the transaction: slow on purpose
    await docstore.prepare(db, ("access_requests", "users", "dealerships", *notifications.TABLES))
    async with business_events.change():  # every record and its named event commit together, or none do (#282)
        row = await _open_application(application_id)
        if body.dealership_id:
            # The dealership's write lock, then the admin row: the order admin_update_dealership and write_guard take.
            # A suspension or archive either committed before (seen below) or waits for this acceptance (#724 review).
            await docstore.lock("dealership-write:" + body.dealership_id)
        await recheck_admin(current)
        email = (row.get("email") or "").strip().lower()
        if not email:
            raise HTTPException(400, "This application has no email address, so no account can be made from it.")
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, "That email already has an account. Decline this application instead.")
        details = open_data(row["onboarding_details_enc"], row["id"], "submitted") if row.get("onboarding_details_enc") else {}
        # Its supporting documents go on the dealership's file and stay there until an admin removes them (owner,
        # 15 Dec 2026, #728); the files themselves stay where they are in R2.
        filed = [{**d, "application_id": row["id"]} for d in row.get("documents") or []]
        name = canonical_dealership_name(row.get("dealership") or "")
        if body.dealership_id:
            found = await db.dealerships.find_locked({"id": body.dealership_id}, {
                "_id": 0, "id": 1, "name": 1, "address": 1, "company_reg_no": 1, "vat_no": 1, "active": 1,
                "archived_at": 1, "deleted_at": 1})
            site = found[0] if found else None
            if not live(site):
                raise HTTPException(409, "That dealership is switched off, archived or gone. Choose another.")
            if filed:
                kept = (await db.dealerships.find_one({"id": site["id"]}, {"_id": 0, "verification_documents": 1}) or {})
                await db.dealerships.update_one({"id": site["id"]}, {"$set": {
                    "verification_documents": [*(kept.get("verification_documents") or []), *filed]}})
        else:
            if not name:
                raise HTTPException(400, "This application has no dealership name.")
            # The same name lock every create and rename takes (admin_dealers.claim_dealership_name).
            if dup := await claim_dealership_name(name):
                # Offer the existing dealership only when people can work in it; otherwise the name must change first.
                offer = {"dealership_id": dup["id"], "dealership_name": dup["name"]} if live(dup) else {}
                return JSONResponse({"detail": f"A dealership named {dup['name']} already exists.", **offer}, status_code=409,
                                    headers={"Cache-Control": "no-store"})
            province = row.get("province") if row.get("province") in PROVINCES else None
            site = {
                "id": str(uuid.uuid4()), "name": name, "address": details.get("address") or "",
                **({"province": province} if province else {}),
                "company_reg_no": details.get("company_reg_no") or None, "vat_no": details.get("vat_no") or None,
                **({"website": details["website"]} if details.get("website") else {}),
                "active": True,
                "accounts_contact": {
                    "name": details.get("accounts_contact_name") or None,
                    "phone": details.get("accounts_contact_phone") or None,
                    "email": details.get("accounts_contact_email") or None,
                },
                "onboarding_application_id": row["id"],
                **({"verification_documents": filed} if filed else {}),
                "created_at": now_utc(), "created_by_admin_id": current["id"],
            }
            await db.dealerships.insert_one(dict(site))
            await business_events.emit("dealership.created", f"Dealership {name} created from an application",
                                       "dealerships", site["id"], dealership_id=site["id"])
        referrer = None
        code = (row.get("referral_code") or "").strip().upper()
        if code:  # a code that matches no dealer is left off, as it was only typed by the applicant
            referrer = await db.users.find_one({"referral_code": code, "role": "dealer"}, {"_id": 0, "id": 1})

        async def taken(candidate: str) -> bool:
            return (await db.users.count_documents({"referral_code": candidate})) > 0

        user_id = str(uuid.uuid4())
        manager, cover = body.manager, body.cover_agent
        user = {
            "id": user_id, "email": email, "password_hash": hashed, "role": "dealer", "active": True, "archived_at": None,
            "dealer_info": {"first_name": row.get("first_name") or "", "last_name": row.get("surname") or "",
                            "phone": row.get("mobile") or "", "job_title": row.get("role") or None},
            "referral_code": await allocate_unique_code(taken),
            "referred_by_user_id": referrer["id"] if referrer else None,
            "referred_by_code": code if referrer else None,
            "company_info": {"company_name": site.get("name") or "", "company_address": site.get("address") or "",
                             "company_reg_no": site.get("company_reg_no"), "vat_no": site.get("vat_no")},
            "dealership_id": site["id"],
            "is_manager": manager, "is_cover_agent": cover, "is_pricing_agent": manager or cover,  # older app builds
            "onboarding_application_id": row["id"],
            "created_at": now_utc(), "created_by_admin_id": current["id"],
            # Waiting for the dealer to choose a password with the welcome email's link. The link works only while
            # the account still has this unknown password (routes/auth.issue_setup_link, #1130).
            **({"password_setup": {"pending": True, "credential_fp": credential_fp(hashed), "since": now_utc()}}
               if welcome else {}),
        }
        try:
            await db.users.insert_one(user)
        except DuplicateKeyError:  # the same email made at this moment by another request (unique email index)
            raise HTTPException(409, "That email already has an account. Decline this application instead.")
        await business_events.emit("user.created", f"User created in dealership {site['id']} as dealer from an application",
                                   "users", user_id, dealership_id=site["id"], role="dealer")
        if filed:  # the dealership is now the only owner of these files: removing one there is final (#728 review)
            await db.access_requests.update_one({"id": row["id"]}, {"$unset": {"documents": ""}})
        await _mark_decided(row, {"status": "accepted", "decided_by_admin_id": current["id"],
                                  "dealership_id": site["id"], "user_id": user_id})
        await business_events.emit("application.accepted", "Dealer application accepted", "access_requests", row["id"],
                                   dealership_id=site["id"], user_id=user_id, new_dealership=not body.dealership_id)
        if welcome:  # commits with the account, or not at all
            welcome = bool(await notifications.notify(
                "dealer_welcome", user_id=user_id, channel="email", key=f"welcome:{user_id}", actor_id=current["id"],
                data={"name": row.get("first_name") or "", "dealership": site.get("name") or ""}))
            if not welcome:  # switched off in between: the admin gets the password instead
                await db.users.update_one({"id": user_id}, {"$unset": {"password_setup": ""}})
    full_name = " ".join(filter(None, (row.get("first_name"), row.get("surname"))))
    return {"dealership": {"id": site["id"], "name": site.get("name") or ""},
            "user": {"id": user_id, "email": email, "name": full_name},
            "welcome_email": welcome, "password": None if welcome else password}


@router.post("/admin/onboarding/{application_id}/decline")
async def onboarding_decline(application_id: uuid.UUID, body: DeclineApplication, response: Response,
                             current: dict = Depends(require_admin)):
    """Decline an application with the admin's reason. Nothing is created. When notification email can go out, the
    applicant gets a short, polite email in the same transaction (#1130); the admin's reason stays internal (owner,
    15 Dec 2026). The record is kept until its normal 180-day purge."""
    response.headers["Cache-Control"] = "no-store"
    tell = await notifications.ready("email")
    await docstore.prepare(db, ("access_requests", *notifications.TABLES))
    async with business_events.change():
        row = await _open_application(application_id)
        await recheck_admin(current)
        await _mark_decided(row, {"status": "declined", "decided_by_admin_id": current["id"], "decline_reason": body.reason})
        await business_events.emit("application.declined", "Dealer application declined", "access_requests", row["id"])
        tell = tell and bool((row.get("email") or "").strip()) and bool(await notifications.notify(
            "application_declined", application_id=row["id"], channel="email", key=f"declined:{row['id']}",
            actor_id=current["id"],
            data={"name": row.get("first_name") or "", "dealership": row.get("dealership") or "your dealership"}))
    return {"status": "declined", "applicant_emailed": tell}
