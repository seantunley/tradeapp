"""Public capability-bound draft commands and admin-only application review, acceptance and decline."""
import asyncio
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pymongo.errors import DuplicateKeyError

import docstore
import governance
import notifications
from core import business_events, notify_outbox, save_runs, turnstile
from core import onboarding_documents as documents
from core.auth import hash_password, require_admin
from core.config import SUPPORT_EMAIL
from core.db import db
from core import onboarding
from core.onboarding import (DRAFT_DAYS, email_fp, find_draft, open_data, open_text, reference, seal_data, seal_text,
                             token_hash, verification_required)
from core.tenancy import live, recheck_admin
from core.util import now_utc
from models.onboarding import (AcceptApplication, DeclineApplication, DocumentRemoval, DraftCommand, DraftFields,
                               InfoReply, InfoRequest)
from models.registration import PROVINCES
from routes.admin_dealers import canonical_dealership_name, claim_dealership_name
from routes.auth import credential_fp, setup_origin
from routes.security_operators import step_up
from services.referral import allocate_unique_code

router = APIRouter()

STARTS_PER_DAY = 250
VERIFIED_RESERVE = 50


@router.post("/access-requests/draft")
async def onboarding_draft(body: DraftCommand, request: Request, response: Response,
                           save: Optional[str] = Header(None, alias=save_runs.HEADER, max_length=100)):
    """Start, resume, save or discard a short-lived encrypted application draft with its capability. With the
    capability the applicant can also have a link emailed to continue on another device (`send_link`), use one
    (`resume`, with the link's secret instead of a capability), and confirm their email address with a code
    (`send_code`, `verify_email`) (#727). The Idempotency-Key header numbers a save or discard (core/save_runs), so a
    save whose answer was lost doesn't block the next one (#1499)."""
    response.headers["Cache-Control"] = "no-store"
    if body.action == "start":
        if body.grant:
            await docstore.prepare(db, ("outside_sales", "outside_contacts", "submissions", "dealerships", "outside_blocks"))
        if body.token is not None:
            raise HTTPException(400, "Start a new application without a previous token.")
        # Network verification must never hold the shared database lock.
        await turnstile.require_for_web(request, turnstile.ACTION_ACCESS_REQUEST)
    if body.action in ("send_link", "send_code"):
        if not await notifications.ready("email"):
            raise HTTPException(503, "We can't send email right now. Please try again later.")
        await docstore.prepare(db, ("access_requests", *notifications.TABLES))  # tables before the transaction
    now = datetime.now(timezone.utc)
    ip = governance.request_limit_ip(request)
    problem = None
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
            if body.grant:
                from core import outside_sales
                details = await outside_sales.prefill(body.grant, row_id)
                if not details:
                    raise HTTPException(410, "These details expired. Start again to enter them manually.")
                data = DraftFields(**{**data.model_dump(), **details})
            await db.access_requests.insert_one({
                "id": row_id, "status": "draft", "draft_token_hash": token_hash(token),
                "draft_ip": ip, "draft_created_at": now.isoformat(),
                "created_at": now.isoformat(), "purge_at": (now + timedelta(days=DRAFT_DAYS)).isoformat(),
                "draft_revision": 0, "draft_step": 0,
                "draft_payload_enc": seal_data(data.model_dump(), row_id, "draft"),
            })
            return {"token": token, "revision": 0, "step": 0, "data": data.model_dump(),
                    "documents": [], "documents_available": documents.available(),
                    "email_verification": verification_required(), "verified_email": ""}
        if body.action == "resume":
            if body.token is not None or not body.grant:
                raise HTTPException(400, "Open the link from your email to continue.")
            return await _resume(body.grant)
        if not body.token:
            raise HTTPException(404, "This application draft is no longer available.")
        row = await find_draft(body.token)
        if row["status"] != "draft":
            return {"submitted": True, "reference": reference(row["id"])}
        if body.action == "read":
            return _draft_view(row)
        if body.action in ("send_link", "send_code"):
            return await _send(row, body.action, ip, now)
        if body.action == "verify_email":
            # A wrong code is counted, so the count must commit: the refusal is raised after the transaction.
            problem = await _verify(row, body.code or "", now)
            if problem is None:
                return _draft_view(await db.access_requests.find_one({"id": row["id"]}, {"_id": 0}))
        elif body.revision != row["draft_revision"] and not save_runs.continues(row.get("draft_save_mark"), save):
            raise HTTPException(409, "This draft changed in another window. Reload it before continuing.")
        elif body.action == "save":
            if body.data is None:
                raise HTTPException(400, "Draft information is missing.")
            revision = row["draft_revision"] + 1
            update = {"$set": {
                "draft_revision": revision, "draft_step": body.step, "draft_save_mark": save_runs.mark(save),
                "draft_payload_enc": seal_data(body.data.model_dump(), row["id"], "draft"),
            }}
            # A changed address ends, in the same write, every link and code sent to the old one, the saved contact and
            # its confirmation, so changing it back never brings them back (#1264 review). The send log stays.
            if (body.data.email or "").strip().lower() != onboarding.draft_email(row):
                update["$unset"] = {**_ONE_TIME, "email_verified_fp": ""}
            await db.access_requests.update_one({"id": row["id"]}, update)
            return {"revision": revision}
        else:
            # Discard: retain only the quota markers until the daily cleanup; remove the encrypted payload, the saved
            # address, any open link or code, and the files now.
            await db.access_requests.update_one({"id": row["id"]}, {
                "$set": {"status": "discarded", "purge_at": (now + timedelta(days=1)).isoformat()},
                "$unset": {"draft_payload_enc": "", "draft_token_hash": "", "documents": "", **_ONE_TIME},
            })
    if problem:
        raise HTTPException(400, problem)
    # The files go once the discard has committed (R2 is not part of the transaction); the daily sweep retries.
    await documents.delete_objects(row["id"], [d["id"] for d in row.get("documents") or []])
    return {"discarded": True}


# A draft's saved address and its one-time secrets: removed when the draft is discarded or sent.
_ADDRESS_BOUND = onboarding.ADDRESS_BOUND
_ONE_TIME = onboarding.DRAFT_ONE_TIME
# A reply link and what it is bound to: the question it answers (#1264 review).
_REPLY_GRANT = {"reply_grant_hash": "", "reply_grant_expires_at": "", "reply_grant_for": ""}


def _draft_view(row: dict) -> dict:
    """The draft as its applicant reads it. `verified_email` is the saved address when its code was confirmed (or a
    resume link to it was used); a changed address must be confirmed again."""
    data = open_data(row["draft_payload_enc"], row["id"], "draft")
    email = (data.get("email") or "").strip()
    verified = bool(email) and bool(row.get("email_verified_fp")) and row["email_verified_fp"] == email_fp(email)
    return {"revision": row["draft_revision"], "step": row["draft_step"], "data": data,
            "documents": documents.public(row.get("documents")), "documents_available": documents.available(),
            "email_verification": verification_required(), "verified_email": email if verified else ""}


def _saved_email(row: dict) -> str:
    from pydantic import EmailStr, TypeAdapter, ValidationError
    email = (open_data(row["draft_payload_enc"], row["id"], "draft").get("email") or "").strip().lower()
    try:
        TypeAdapter(EmailStr).validate_python(email)
    except ValidationError:
        raise HTTPException(422, "Save a valid email address in your contact details first.") from None
    return email


async def _send(row: dict, action: str, ip: str, now: datetime) -> dict:
    """Email the draft's saved address a code or a link to continue elsewhere. Asked for with the capability only, so
    nobody can learn whether an address has a draft, and limited per draft, per address and per caller each day. The
    code or link is made when the email goes out (notifications/dispatch), never stored in the queue."""
    email = _saved_email(row)
    sends = onboarding.sent_recently(row, now)
    if len(sends) >= onboarding.SENDS_PER_DRAFT:
        raise HTTPException(429, "We've sent several emails for this application today. Please try again tomorrow.")
    if sends and sends[-1]["at"] > (now - timedelta(seconds=onboarding.SEND_GAP_S)).isoformat():
        raise HTTPException(429, "We've just sent you an email. Wait a minute before asking again.")
    fp = email_fp(email)
    by_address, by_ip = await onboarding.sends_today(fp, ip, now)
    if by_address >= onboarding.SENDS_PER_ADDRESS or by_ip >= onboarding.SENDS_PER_IP:
        raise HTTPException(429, "We can't send more emails from here today. Please try again tomorrow.")
    kind = "resume" if action == "send_link" else "code"
    request = onboarding.new_request()
    # A new address revokes every link and code sent to the old one, so whoever reads that inbox can't use them.
    revoke = {k: "" for k in _ADDRESS_BOUND} if row.get("contact_fp") and row["contact_fp"] != fp else {}
    revoke.pop(f"{kind}_request", None)
    revoke[f"{kind}_claim"] = ""  # the new request is claimed by its own email; an older one still queued gets nothing
    update = {"$set": {
        "contact_email_enc": onboarding.seal_text(email, row["id"], "contact"), "contact_fp": fp,
        f"{kind}_request": request, "last_send_at": now.isoformat(),
        "email_send_log": [*sends, {"at": now.isoformat(), "fp": fp, "ip": ip}]}}
    if revoke:
        update["$unset"] = revoke
    await db.access_requests.update_one({"id": row["id"]}, update)
    event = "application_resume" if action == "send_link" else "application_email_code"
    name = open_data(row["draft_payload_enc"], row["id"], "draft").get("first_name") or ""
    try:
        queued = await notifications.notify(event, application_id=row["id"], channel="email",
                                            key=f"{event}:{row['id']}:{request}", data={"name": name, "request": request})
    except notifications.NotSendable:
        queued = None
    if not queued:
        raise HTTPException(503, "We can't send email right now. Please try again later.")
    return {"sent": True}


async def _verify(row: dict, code: str, now: datetime):
    """Check the emailed code (inside the caller's transaction). Returns None when confirmed, else the refusal; a
    wrong code is counted and the code stops working after CODE_TRIES."""
    email = (open_data(row["draft_payload_enc"], row["id"], "draft").get("email") or "").strip()
    if not row.get("email_code_hash") or row.get("email_code_expires_at", "") <= now.isoformat() \
            or int(row.get("email_code_tries") or 0) >= onboarding.CODE_TRIES:
        return "This code has run out. Ask for a new one."
    if not email or row.get("email_code_for") != email_fp(email):
        return "Your email address changed since the code was sent. Ask for a new code."
    if not onboarding.code_matches(row, code):
        await db.access_requests.update_one({"id": row["id"]}, {"$inc": {"email_code_tries": 1}})
        return "That code isn't right. Check the email and try again."
    await db.access_requests.update_one({"id": row["id"]}, {
        "$set": {"email_verified_fp": row["email_code_for"]},
        "$unset": {"email_code_hash": "", "email_code_for": "", "email_code_tries": "", "email_code_expires_at": "",
                   "code_request": "", "code_claim": ""}})  # used: that request can never be minted again
    return None


async def _resume(grant: str) -> dict:
    """Use a resume link (inside the caller's transaction): once only. The draft gets a new capability, returned
    here, so the device it was started on can no longer change it. Opening the link also proves the applicant reads
    that address, so a draft whose saved address is still the one it went to counts as confirmed."""
    # find_grant refuses a link whose address is no longer the draft's (and the one it was sent to), so opening it
    # proves exactly the address it went to (#1264 review).
    row = await onboarding.find_grant("resume", grant, "draft")
    token = secrets.token_hex(32)
    proven = {"email_verified_fp": row["resume_grant_fp"]}
    used = await db.access_requests.update_one({"id": row["id"], "status": "draft", "resume_grant_hash": token_hash(grant)}, {
        "$set": {"draft_token_hash": token_hash(token), **proven},
        "$unset": {"resume_grant_hash": "", "resume_grant_expires_at": "", "resume_grant_fp": "",
                   "resume_request": "", "resume_claim": ""}})  # used: that request can never be minted again
    if not used.matched_count:
        raise HTTPException(404, "This link has run out or was already used.")
    await governance.record("onboarding.resumed", "Dealer application continued on another device", entity_id=row["id"])
    return {"token": token, **_draft_view({**row, **proven})}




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


async def _find_open(where: str, token: str) -> dict:
    """The application a document change is for: an open draft (its capability), or one waiting for the applicant's
    answer (its reply link's secret, #724)."""
    if where == "reply":
        return await onboarding.find_grant("reply", token, "needs_info")
    row = await find_draft(token)
    if row["status"] != "draft":
        raise HTTPException(409, "This application was already sent, so its documents can't change.")
    return row


async def _open_locked(where: str, token: str) -> dict:
    """The same, read under the lock that submission, discard, saves, replies, decisions and the purge all take, so a
    file is recorded only on an application that is still open for it at that moment."""
    await docstore.lock("access-requests:all")
    return await _find_open(where, token)


# Where each kind of change keeps its files: a draft's own list, or the answer being written (shown to admins once
# it is sent). An application's limits count both.
_FIELD = {"draft": "documents", "reply": "reply_documents"}


def _all_files(row: dict) -> list:
    return [*(row.get("documents") or []), *(row.get("reply_documents") or [])]


async def _add_document(request: Request, kind: str, where: str, token: str) -> dict:
    """Add one supporting document: the file's own bytes as the body (not base64 in JSON). Checked and cleaned off
    the event loop, sealed into private R2, then listed on the application. The applicant never reads a file back."""
    if kind not in documents.KINDS:
        raise HTTPException(400, "Choose which document this is.")
    s = documents.store()
    if s is None:
        raise HTTPException(503, "Document upload isn't available yet. You can continue without it.")
    field = _FIELD[where]
    # Cheap checks first, so a closed application or a full one costs no file processing or storage call.
    row = await _find_open(where, token)
    if problem := documents.limit_problem(_all_files(row), 0, row.get("documents_uploaded", 0)):
        raise HTTPException(409, problem)
    data, content_type = await documents.checked(await _upload_body(request))
    document_id = documents.new_id()
    await s.put(documents.object_key(row["id"], document_id), data, content_type)
    item = documents.entry(document_id, kind, data, content_type)
    try:
        await docstore.prepare(db, ("access_requests",))
        async with docstore.transaction(db):
            row = await _open_locked(where, token)
            if problem := documents.limit_problem(_all_files(row), item["size"], row.get("documents_uploaded", 0)):
                raise HTTPException(409, problem)
            kept = [*(row.get(field) or []), item]
            await db.access_requests.update_one({"id": row["id"]}, {
                "$set": {field: kept, "documents_uploaded": row.get("documents_uploaded", 0) + 1}})
    except BaseException:
        await documents.delete_objects(row["id"], [document_id])  # not recorded: never left behind
        raise
    # The whole list as it is now, so a window shows what another one added meanwhile (#728 review).
    return {"document": documents.public([item])[0], "documents": documents.public(kept)}


async def _remove_document(where: str, token: str, document_id: str) -> dict:
    field = _FIELD[where]
    await docstore.prepare(db, ("access_requests",))
    async with docstore.transaction(db):
        row = await _open_locked(where, token)
        kept = [d for d in row.get(field) or [] if d.get("id") != document_id]
        if len(kept) == len(row.get(field) or []):
            raise HTTPException(404, "That document was already removed.")
        await db.access_requests.update_one({"id": row["id"]}, {"$set": {field: kept}})
    await documents.delete_objects(row["id"], [document_id])
    return {"documents": documents.public(kept)}


@router.post("/access-requests/draft/documents", status_code=201)
async def onboarding_document_upload(request: Request, response: Response, kind: str):
    """Add one supporting document to an open draft, the draft's capability in X-Draft-Token."""
    response.headers["Cache-Control"] = "no-store"
    return await _add_document(request, kind, "draft", _draft_token(request))


@router.post("/access-requests/draft/documents/delete")
async def onboarding_document_delete(body: DocumentRemoval, response: Response):
    """Remove one supporting document from an open draft (capability in the body, as for every draft command)."""
    response.headers["Cache-Control"] = "no-store"
    return await _remove_document("draft", body.token, body.id)


def _reply_token(request: Request) -> str:
    """A reply link's secret, from its header only: never in a URL."""
    token = request.headers.get("x-reply-token") or ""
    if not documents.TOKEN.fullmatch(token):
        raise HTTPException(404, "This link has run out or was already used.")
    return token


@router.post("/access-requests/reply/documents", status_code=201)
async def onboarding_reply_document_upload(request: Request, response: Response, kind: str):
    """Add one supporting document to the answer an applicant is writing (#724), the link's secret in X-Reply-Token.
    Admins see it once the answer is sent."""
    response.headers["Cache-Control"] = "no-store"
    return await _add_document(request, kind, "reply", _reply_token(request))


@router.post("/access-requests/reply/documents/delete")
async def onboarding_reply_document_delete(body: DocumentRemoval, response: Response):
    """Remove one supporting document from an answer not yet sent (the link's secret in the body)."""
    response.headers["Cache-Control"] = "no-store"
    return await _remove_document("reply", body.token, body.id)


@router.post("/access-requests/reply")
async def onboarding_reply(body: InfoReply, response: Response):
    """An applicant asked for more information (#724) reads the question (`read`) and answers once (`send`), with the
    secret from the emailed link. The answer and any files go on the application, which returns to the admins' list
    as "New" with its history; support gets a short email without personal details. The link then stops working."""
    response.headers["Cache-Control"] = "no-store"
    if body.action == "read":
        row = await onboarding.find_grant("reply", body.token, "needs_info")
        asked = (row.get("info_requests") or [{}])[-1]
        return {"first_name": row.get("first_name") or "", "dealership": row.get("dealership") or "",
                "reference": reference(row["id"]),
                "question": open_text(asked.get("message_enc"), row["id"], "info:" + str(asked.get("id"))),
                "documents": documents.public(row.get("reply_documents")), "documents_available": documents.available()}
    if not body.message:
        raise HTTPException(422, "Write your answer before sending it.")
    await docstore.prepare(db, ("access_requests", notify_outbox.COLL))
    async with business_events.change():
        await docstore.lock("access-requests:all")
        row = await onboarding.find_grant("reply", body.token, "needs_info")
        await docstore.lock("onboarding-decision:" + row["id"])
        files = row.get("reply_documents") or []
        if sorted(body.document_ids) != sorted(d["id"] for d in files):
            raise HTTPException(409, "Your documents changed in another window. Reload the page before sending.")
        asked = list(row.get("info_requests") or [])
        if not asked:
            raise HTTPException(404, "This link has run out or was already used.")
        last = asked[-1]
        now = now_utc()
        asked[-1] = {**last, "replied_at": now, "document_count": len(files),
                     "reply_enc": seal_text(body.message, row["id"], "reply:" + last["id"])}
        used = await db.access_requests.update_one(
            {"id": row["id"], "status": "needs_info", "reply_grant_hash": token_hash(body.token)}, {
                "$set": {"status": "new", "info_requests": asked, "last_reply_at": now,
                         "documents": [*(row.get("documents") or []), *files]},
                "$unset": {**_REPLY_GRANT, "reply_request": "", "reply_claim": "", "reply_documents": ""}})
        if not used.matched_count:
            raise HTTPException(404, "This link has run out or was already used.")
        await business_events.emit("application.info_received", "Dealer applicant answered a question",
                                   "access_requests", row["id"], documents=len(files))
        ref = reference(row["id"])
        await notify_outbox.enqueue(f"access-request-reply:{row['id']}:{last['id']}", "email", SUPPORT_EMAIL, {
            "subject": f"Dealer application answered: {ref}",
            "html": f"<p>The applicant answered your question about application {ref}. Review it in the admin "
                    "cockpit under Accounts, Applications.</p>"})
    notify_outbox.kick()
    return {"ok": True, "reference": ref}


@router.post("/admin/onboarding/{application_id}/request-info")
async def onboarding_request_info(application_id: uuid.UUID, body: InfoRequest, response: Response,
                                  current: dict = Depends(require_admin)):
    """Mark a full application "Needs information" and ask the applicant a question (#724). When notification email
    can go out, the applicant gets an email in the same transaction whose link (made when it is sent) opens the
    question and lets them answer once; otherwise the admin is told to contact them. The application can still be
    accepted or declined meanwhile. Every question and answer is kept, in order, on the application."""
    response.headers["Cache-Control"] = "no-store"
    tell = await notifications.ready("email")
    await docstore.prepare(db, ("access_requests", *notifications.TABLES))
    async with business_events.change():
        row = await _open_application(application_id)
        await recheck_admin(current)
        if not row.get("onboarding_details_enc"):
            raise HTTPException(400, "Only a full application can be asked for more information.")
        item_id = uuid.uuid4().hex[:16]
        asked = [*(row.get("info_requests") or []), {
            "id": item_id, "asked_at": now_utc(), "asked_by": current["id"],
            "message_enc": seal_text(body.message, row["id"], "info:" + item_id)}]
        done = await db.access_requests.update_one(
            {"id": row["id"], **open_filter(datetime.now(timezone.utc).isoformat())},
            {"$set": {"status": "needs_info", "info_requests": asked, "reply_request": item_id},
             "$unset": {**_REPLY_GRANT, "reply_claim": ""}})
        if not done.matched_count:
            raise HTTPException(409, "This application changed meanwhile. Reload and try again.")
        await business_events.emit("application.info_requested", "Dealer applicant asked for more information",
                                   "access_requests", row["id"])
        if tell:
            try:
                tell = bool(await notifications.notify(
                    "application_needs_info", application_id=row["id"], channel="email", key=f"info:{row['id']}:{item_id}",
                    actor_id=current["id"],
                    data={"name": row.get("first_name") or "", "request": item_id,
                          "dealership": row.get("dealership") or "your dealership"}))
            except notifications.NotSendable:
                tell = False
    return {"status": "needs_info", "applicant_emailed": tell}




@router.get("/admin/onboarding")
async def onboarding_list(response: Response, current: dict = Depends(require_admin)):
    """List submitted dealer applications awaiting review; never expose unfinished drafts."""
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(timezone.utc).isoformat()
    rows = await db.access_requests.find({
        "status": {"$in": OPEN_STATUSES}, "onboarding_details_enc": {"$exists": True}, "purge_at": {"$gt": now},
    }, {"_id": 0, "id": 1, "dealership": 1, "first_name": 1, "surname": 1,
        "province": 1, "created_at": 1}).sort("created_at", -1).limit(200).to_list(200)
    return {"applications": rows}


@router.get("/admin/onboarding/{application_id}")
async def onboarding_detail(application_id: uuid.UUID, response: Response, current: dict = Depends(require_admin)):
    """Read a submitted dealer application after authorisation and record the access."""
    response.headers["Cache-Control"] = "no-store"
    row = await db.access_requests.find_one({
        "id": str(application_id), "status": {"$in": OPEN_STATUSES}, "onboarding_details_enc": {"$exists": True},
        "purge_at": {"$gt": datetime.now(timezone.utc).isoformat()},
    }, {"_id": 0})
    if not row:
        raise HTTPException(404, "Application not found.")
    await governance.record("onboarding.viewed", "Opened dealer application", entity_id=row["id"])
    fields = ("id", "first_name", "surname", "dealership", "email", "mobile", "province", "role",
              "referral_code", "created_at", "consent_version", "consent_at")
    return {"application": {**{key: row.get(key) for key in fields},
                            **open_data(row["onboarding_details_enc"], row["id"], "submitted")},
            "documents": documents.public(row.get("documents")),
            "status": row["status"], "reference": reference(row["id"]), "history": _history(row),
            # the applicant proved they read this address (#727): a code, or a resume link sent to it
            "email_confirmed": bool(row.get("email_verified_fp")) and row["email_verified_fp"] == email_fp(row.get("email") or "")}


def _history(row: dict) -> list:
    """The application's questions and answers (#724), oldest first, as the admin reads them. Each entry is kept as it
    was written: a later question never changes an earlier one."""
    out = []
    for item in row.get("info_requests") or []:
        out.append({"id": item["id"], "asked_at": item["asked_at"], "asked_by": item.get("asked_by"),
                    "message": open_text(item.get("message_enc"), row["id"], "info:" + item["id"]),
                    "replied_at": item.get("replied_at"),
                    "reply": open_text(item.get("reply_enc"), row["id"], "reply:" + item["id"]) if item.get("reply_enc") else None,
                    "documents": item.get("document_count", 0)})
    return out


@router.get("/admin/onboarding/{application_id}/documents/{document_id}")
async def onboarding_document(application_id: uuid.UUID, document_id: str, current: dict = Depends(require_admin)):
    """One supporting document of an application under review, for an admin only: read from private R2, opened
    (unsealed) here and sent as an attachment that the browser stores rather than runs. Every read is audited. The
    application's other details are not read, only its list of files."""
    if not documents.DOCUMENT_ID.fullmatch(document_id):
        raise HTTPException(404, "Document not found.")
    row = await db.access_requests.find_one({
        "id": str(application_id), "status": {"$in": OPEN_STATUSES}, "onboarding_details_enc": {"$exists": True},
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


# The statuses the Applications list shows (regional_managers.dealer_applications): only these can be decided. An
# application waiting for the applicant's answer ("needs_info", #724) can still be accepted or declined.
OPEN_STATUSES = ["new", "pending", "under_review", "needs_info"]
_DECISION_FIELDS = {"_id": 0, "id": 1, "status": 1, "email": 1, "first_name": 1, "surname": 1, "mobile": 1,
                    "role": 1, "dealership": 1, "province": 1, "referral_code": 1, "onboarding_details_enc": 1,
                    "documents": 1, "info_requests": 1, "reopened_at": 1}


_HAS_ACCOUNT = "That email already has an account. Check the address, or decline this application instead."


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
    """Record the decision only on the row still open; anything else rolls the whole decision back. An open reply
    link stops working: the applicant's reply page then says the link has run out."""
    done = await db.access_requests.update_one(
        {"id": row["id"], **open_filter(datetime.now(timezone.utc).isoformat())},
        {"$set": {"decided_at": now_utc(), **changes},
         "$unset": {**_REPLY_GRANT, "reply_request": "", "reply_claim": ""}})
    if not done.matched_count:
        raise HTTPException(409, "This application changed while it was being decided. Reload and try again.")


@router.post("/admin/onboarding/{application_id}/accept")
async def onboarding_accept(application_id: uuid.UUID, body: AcceptApplication, request: Request, response: Response,
                            current: dict = Depends(require_admin)):
    """Accept an application: create its dealership (or use an existing one the admin picked) and the applicant's
    dealer account from what they entered, then mark it accepted, all in one transaction.

    When notification email can go out (notifications.ready) and the app has an https address for the link, the
    applicant gets a welcome email whose single-use set-up link lets them choose their own password (#1130), queued
    in the same transaction, and no password is returned: nobody else ever knows it. `welcome_email` then means
    queued, not delivered: the delivery log shows what happened, and Reset password on the person's page is the
    admin's recovery. A mistyped email or dealership name can be corrected in the same step (#1612). Otherwise, a generated password is returned once for the admin to give the
    applicant privately. Making an account needs a fresh second factor (#1459)."""
    if (ask := step_up(request)) is not None:
        return ask
    response.headers["Cache-Control"] = "no-store"
    welcome = await notifications.ready("email") and setup_origin().startswith("https://")
    password = secrets.token_urlsafe(12)  # 16 characters, 96 random bits, as an admin password reset makes
    hashed = await asyncio.to_thread(hash_password, password)  # before the transaction: slow on purpose
    await docstore.prepare(db, ("access_requests", "users", "dealerships", "outside_sales", *notifications.TABLES))
    async with business_events.change():  # every record and its named event commit together, or none do (#282)
        row = await _open_application(application_id)
        if body.dealership_id:
            # The dealership's write lock, then the admin row: the order admin_update_dealership and write_guard take.
            # A suspension or archive either committed before (seen below) or waits for this acceptance (#724 review).
            await docstore.lock("dealership-write:" + body.dealership_id)
        await recheck_admin(current)
        # What the admin put right (#1612), before every check below: the account, its link and the kept application
        # all use it. The event names the fields, never their values.
        email, typed = (row.get("email") or "").strip().lower(), (row.get("dealership") or "").strip()
        corrected = {**({"email": body.email.lower()} if body.email and body.email.lower() != email else {}),
                     **({"dealership": body.dealership} if body.dealership and body.dealership != typed else {})}
        row.update(corrected)
        email = corrected.get("email", email)
        if not email:
            raise HTTPException(400, "This application has no email address, so no account can be made from it.")
        if await db.users.find_one({"email": email}, {"_id": 0, "id": 1}):
            raise HTTPException(409, _HAS_ACCOUNT)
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
            raise HTTPException(409, _HAS_ACCOUNT)
        await business_events.emit("user.created", f"User created in dealership {site['id']} as dealer from an application",
                                   "users", user_id, dealership_id=site["id"], role="dealer")
        if filed:  # the dealership is now the only owner of these files: removing one there is final (#728 review)
            await db.access_requests.update_one({"id": row["id"]}, {"$unset": {"documents": ""}})
        await _mark_decided(row, {**corrected, "status": "accepted", "decided_by_admin_id": current["id"],
                                  "dealership_id": site["id"], "user_id": user_id})
        from core import outside_sales
        await outside_sales.record_conversion(row)
        await business_events.emit("application.accepted", "Dealer application accepted", "access_requests", row["id"],
                                   dealership_id=site["id"], user_id=user_id, new_dealership=not body.dealership_id,
                                   **({"corrected": sorted(corrected)} if corrected else {}))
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
            "application_declined", application_id=row["id"], channel="email",
            # Its own key after a reopening, or the second decline would count as the first one's email (#1612).
            key=f"declined:{row['id']}" + (f":{row['reopened_at']}" if row.get("reopened_at") else ""), actor_id=current["id"],
            data={"name": row.get("first_name") or "", "dealership": row.get("dealership") or "your dealership"}))
    return {"status": "declined", "applicant_emailed": tell}


@router.post("/admin/onboarding/{application_id}/reopen")
async def onboarding_reopen(application_id: uuid.UUID, response: Response, current: dict = Depends(require_admin)):
    """Put a declined application back with the new ones, to be decided again (#1612). A decline erases none of the
    applicant's details, only an open question's reply link, so it comes back whole. Its purge date stays, and once
    that has passed it can't be reopened. The applicant is sent nothing."""
    response.headers["Cache-Control"] = "no-store"
    await docstore.prepare(db, ("access_requests",))
    async with business_events.change():
        await docstore.lock("access-requests:all")  # the order _open_application takes: the purge waits
        await docstore.lock("onboarding-decision:" + str(application_id))
        await recheck_admin(current)
        done = await db.access_requests.update_one(
            {"id": str(application_id), **open_filter(datetime.now(timezone.utc).isoformat()), "status": "declined"},
            {"$set": {"status": "new", "reopened_at": now_utc()},
             "$unset": {"decided_at": "", "decided_by_admin_id": "", "decline_reason": ""}})
        if not done.matched_count:
            raise HTTPException(404, "This application was already reopened, or is no longer available.")
        await business_events.emit("application.reopened", "Declined dealer application reopened", "access_requests",
                                   str(application_id))
    return {"status": "new"}
