"""Request dealer access (sign-in screens, #211; owner's decision): a request is stored and emailed to TradeAPP's support
address, and an admin still creates the account as today.

The endpoint is public, so every field is one short line of plain text, the email is escaped, and requests are limited
per caller address, per email address and in total each day. The limits are checked and the request stored in one
transaction, under a lock on all requests, then the address, then the email (always in that order), so requests sent at
the same moment can't pass any of them (#241).

The support email is queued in notify_outbox in that same transaction ("access-request:<id>", also kept on the request
as `email_outbox_id`): it is sent and retried by the outbox worker; one that never goes is kept there as a dead letter
and support is emailed that it failed (core.notify_outbox). RETENTION_DAYS after a request was made (purge_at) the daily
purge_loop deletes it, its email, and the audit trail's copies of both, so no copy of the contact details or address
outlives it.
"""
from __future__ import annotations

import html
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

import docstore
import notifications
from core.config import SUPPORT_EMAIL
from core.db import db
from models.registration import PROVINCES
from models.onboarding import OnboardingDetails
from core.onboarding import CONSENT_VERSION, DRAFT_ONE_TIME, NOT_APPLICATIONS, SEND_LOG, email_fp, find_draft, reference, seal_data, verification_required

router = APIRouter()
logger = logging.getLogger(__name__)
ROLES = ("Dealer principal", "Used car manager", "Sales executive")
PER_ADDRESS_PER_DAY, PER_EMAIL_PER_DAY, ALL_PER_DAY = 5, 2, 200
RETENTION_DAYS = 180  # the owner confirmed 180 days (#226)
OUTBOX_PREFIX = "access-request:"


class AccessRequestIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    first_name: str = Field(min_length=1, max_length=60)
    surname: str = Field(min_length=1, max_length=60)
    dealership: str = Field(min_length=2, max_length=120)
    email: EmailStr
    mobile: str = Field(min_length=7, max_length=20, pattern=r"^[0-9 +()-]+$")
    province: Literal[PROVINCES]  # type: ignore[valid-type]
    role: Literal[ROLES]  # type: ignore[valid-type]
    referral_code: Optional[str] = Field(default=None, max_length=20, pattern=r"^[A-Za-z0-9-]*$")

    onboarding: Optional[OnboardingDetails] = None
    draft_token: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    draft_revision: Optional[int] = Field(default=None, ge=0, le=10000)
    # The supporting documents the applicant reviewed (#728): a file added or removed in another window since then means
    # they would send something they did not see, so it is refused (409) and they reload. Left out or
    # null counts as no files, so an older client can still send a draft that holds none, and only that.
    document_ids: Optional[list[Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]]] = Field(default=None, max_length=8)

    @field_validator("first_name", "surname", "dealership")
    @classmethod
    def _one_line(cls, v: str) -> str:
        if any(c in v for c in "\r\n<>"):
            raise ValueError("one line of plain text")
        return v


@router.post("/access-requests", status_code=201)
async def request_access(body: AccessRequestIn, request: Request):
    import governance
    from core import notify_outbox, turnstile
    await turnstile.require_for_web(request, turnstile.ACTION_ACCESS_REQUEST)
    ip = governance.request_limit_ip(request)
    email = body.email.lower()
    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=1)).isoformat()
    if (body.onboarding is None) != (body.draft_token is None):
        raise HTTPException(400, "An onboarding draft and its details are required together.")
    if body.onboarding:
        if problem := body.onboarding.submission_problem():
            raise HTTPException(422, problem)
        if len([c for c in body.mobile if c.isdigit()]) < 9:
            raise HTTPException(422, "Enter a valid mobile number.")
    doc = {**body.model_dump(exclude={"onboarding", "draft_token", "draft_revision", "document_ids"}), "email": email, "referral_code": (body.referral_code or "").upper() or None,
           "id": str(uuid.uuid4()), "ip": ip, "created_at": now.isoformat(), "status": "new",
           "purge_at": (now + timedelta(days=RETENTION_DAYS)).isoformat()}
    doc["email_outbox_id"] = OUTBOX_PREFIX + doc["id"]
    rows = [("Name", f"{body.first_name} {body.surname}"), ("Dealership", body.dealership), ("Email", email),
            ("Mobile", body.mobile), ("Province", body.province), ("Role", body.role), ("Referral code", doc["referral_code"] or "—")]
    table = "".join(f"<tr><td><b>{html.escape(k)}</b></td><td>{html.escape(str(v))}</td></tr>" for k, v in rows)
    # The applicant's receipt (#727) is queued with the request when notification email can go out; tables first.
    receipt = await notifications.ready("email")
    await docstore.prepare(db, ("access_requests", *(notifications.TABLES if receipt else ())))
    async with docstore.transaction(db):
        # All requests, then address, then email, always in this order, so two requests can't wait on each other. The
        # first lock serialises every request (a short transaction on a low-volume form), which makes the total exact.
        await docstore.lock("access-requests:all")
        await docstore.lock("access-request-ip:" + ip)
        await docstore.lock("access-request-email:" + email)
        draft = await find_draft(body.draft_token) if body.draft_token else None
        if draft and draft["status"] != "draft":
            return {"ok": True, "reference": reference(draft["id"])}
        if draft and body.draft_revision != draft["draft_revision"]:
            raise HTTPException(409, "This draft changed in another window. Reload it before submitting.")
        # Email ownership (#727, ONBOARDING_EMAIL_VERIFICATION, off unless set): the address sent must be the one the
        # applicant confirmed with the emailed code (or a resume link that went to it).
        if draft and verification_required() and draft.get("email_verified_fp") != email_fp(email):
            raise HTTPException(422, "Confirm your email address with the code we email you before you submit.")
        if draft and sorted(body.document_ids or []) != sorted(d["id"] for d in draft.get("documents") or []):
            raise HTTPException(409, "Your documents changed in another window. Reload the draft before submitting.")
        # Applications only: drafts and the purge's email-count rows (#1264 review) are not submissions.
        submitted = {"status": {"$nin": list(NOT_APPLICATIONS)}, "created_at": {"$gte": since}}
        if await db.access_requests.count_documents({**submitted, "ip": ip}) >= PER_ADDRESS_PER_DAY \
                or await db.access_requests.count_documents({**submitted, "email": email}) >= PER_EMAIL_PER_DAY:
            raise HTTPException(429, "We already have your request. We'll be in touch within one working day.")
        if await db.access_requests.count_documents(submitted) >= ALL_PER_DAY:
            logger.warning("access requests: the daily limit of %d is reached", ALL_PER_DAY)
            raise HTTPException(429, "We can't take more requests today. Please try again tomorrow.")
        if draft:
            doc["id"] = draft["id"]
            doc["email_outbox_id"] = OUTBOX_PREFIX + doc["id"]
            doc["onboarding_details_enc"] = seal_data(body.onboarding.normalized(), doc["id"], "submitted")
            doc["consent_version"] = CONSENT_VERSION
            doc["consent_at"] = now.isoformat()
            await db.access_requests.update_one({"id": doc["id"]}, {
                "$set": {k: v for k, v in doc.items() if k != "id"},
                "$unset": {"draft_payload_enc": "", "draft_revision": "", "draft_step": "", "draft_save_mark": "",
                           # the draft's saved address and any open link or code: the request keeps its own email
                           **DRAFT_ONE_TIME},
            })
        else:
            await db.access_requests.insert_one(doc)
        ref = reference(doc["id"])
        await notify_outbox.enqueue(doc["email_outbox_id"], "email", SUPPORT_EMAIL, {
            "subject": f"Dealer access request: {body.dealership}",
            "html": f"<p>A dealership asked for access to TradeApp.</p><table>{table}</table>"
                    + (f"<p>Full application reference: {ref}. Review it in the admin cockpit under Accounts, Applications.</p>" if draft else "")
                    + "<p>Create the account in the admin dashboard once the dealership is verified.</p>"})
        if receipt:  # one receipt per request: its key is the request's, so a repeat never queues a second
            try:
                receipt = bool(await notifications.notify(
                    "application_received", application_id=doc["id"], channel="email", key=f"received:{doc['id']}",
                    data={"name": body.first_name, "dealership": body.dealership, "reference": ref}))
            except notifications.NotSendable:
                receipt = False
    notify_outbox.kick()
    return {"ok": True, "reference": ref, "receipt": receipt} if body.onboarding else {"ok": True}


async def _keep_send_counts(gone: list, now: datetime) -> None:
    """A purged application's emails from the last 24 hours still count towards the daily limits (#1264 review): they
    move to a row holding only those entries (time, keyed address fingerprint, caller; no details, no secrets), which
    the purge deletes once the last of them is a day old."""
    from core import onboarding
    for r in gone:
        recent = onboarding.sent_recently(r, now)
        if recent:
            last = max(e["at"] for e in recent)
            await db.access_requests.insert_one({
                "id": str(uuid.uuid4()), "status": SEND_LOG, "created_at": now.isoformat(),
                "email_send_log": recent, "last_send_at": last,
                "purge_at": (datetime.fromisoformat(last) + timedelta(days=1)).isoformat()})


async def purge_expired() -> int:
    """Delete requests past their purge date and every copy of their details: the support email (notify_outbox), the
    audit trail's entries for both (insert, status changes, and the deletes just made, which hold whole documents),
    and the audit trail's request entries for this endpoint (which hold the caller's address). Returns how many."""
    import governance
    now = datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=RETENTION_DAYS)).isoformat()
    with governance.system_actor("access-request-retention"):
        # Do not race promotion of a draft to a submitted request at its expiry boundary.
        async with docstore.transaction(db):
            await docstore.lock("access-requests:all")
            gone = await db.access_requests.find({"purge_at": {"$lt": now.isoformat()}},
                                                 {"_id": 0, "id": 1, "status": 1, "documents": 1, "reply_documents": 1,
                                                  "email_send_log": 1}).to_list(None)
            ids = [r["id"] for r in gone]
            keys = [OUTBOX_PREFIX + i for i in ids]
            if ids:
                await db.access_requests.delete_many({"id": {"$in": ids}})
                await db.notify_outbox.delete_many({"id": {"$in": keys}})
                await _keep_send_counts(gone, now)
            # Kept applications drop send-log entries once all are a day old: the limits no longer need them.
            await db.access_requests.update_many(
                {"email_send_log": {"$exists": True}, "last_send_at": {"$lt": (now - timedelta(days=1)).isoformat()}},
                {"$unset": {"email_send_log": "", "last_send_at": ""}})
        # Supporting documents (#728) go with their application, once its row is gone, except an accepted one's: those
        # are on its dealership's file until an admin removes them (owner, 15 Dec 2026). Then any file that nothing
        # names any more (a delete that failed earlier, an upload whose record didn't commit).
        from core import onboarding_documents
        for r in gone:
            if r.get("status") != "accepted":
                await onboarding_documents.delete_objects(r["id"], [d["id"] for d in r.get("documents") or []])
            if r.get("reply_documents"):  # files added to an answer never sent (#724)
                await onboarding_documents.delete_objects(r["id"], [d["id"] for d in r["reply_documents"]])
        try:
            if swept := await onboarding_documents.sweep(db):
                logger.info("access requests: %d unnamed application document(s) deleted", swept)
        except Exception as e:  # tomorrow's run tries again; the rows' own deletion above has committed
            logger.warning("access requests: the application document sweep failed (%s)", type(e).__name__)
        from core import audit_integrity
        await audit_integrity.remove_entries(db, {"$or": [  # the trail is append-only: retention goes through its door (#284)
            {"entity_id": {"$in": ids + keys}},
            {"path": "/api/access-requests", "at": {"$lt": cutoff}},
            {"path": {"$in": ["/api/access-requests/draft", "/api/access-requests/draft/documents",
                              "/api/access-requests/draft/documents/delete"]},
             "at": {"$lt": (now - timedelta(days=7)).isoformat()}}]},
            f"access requests: personal details deleted after {RETENTION_DAYS} days (#241)")
        if ids:
            await governance.record("access_requests.purged", f"{len(ids)} access requests deleted after {RETENTION_DAYS} days")
        # The same daily wake-up also expires idle outside-sale quotas, even if sending is off.
        from core import outside_sales
        await outside_sales.purge_limits()
    return len(ids)


async def purge_loop() -> None:
    """Daily, started at server start (server.py)."""
    from core import job_loop
    # tomorrow's run retries a failed one; in economy mode it runs at the shared wake-up
    await job_loop.run_tracked("access_request_retention", 24 * 3600, purge_expired, logger)
