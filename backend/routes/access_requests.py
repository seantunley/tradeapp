"""Request dealer access (sign-in screens, #211; owner's decision): a request is stored and emailed to TradeAPP's support
address, and an admin still creates the account as today.

The endpoint is public, so every field is one short line of plain text, the email is escaped, and requests are limited
per caller address, per email address and in total each day. The limits are checked and the request stored in one
transaction, under a lock on the address and on the email, so requests sent at the same moment can't pass them (#241).

The support email is queued in notify_outbox in that same transaction ("access-request:<id>", also kept on the request
as `email_outbox_id`): it is sent and retried by the outbox worker, and one that never goes stays there as a dead
letter. A request and its email are deleted RETENTION_DAYS after it was made (purge_at; purge_loop below).
"""
from __future__ import annotations

import asyncio
import html
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

import docstore
from core.config import SUPPORT_EMAIL
from core.db import db
from models.registration import PROVINCES

router = APIRouter()
logger = logging.getLogger(__name__)
ROLES = ("Dealer principal", "Used car manager", "Sales executive")
PER_ADDRESS_PER_DAY, PER_EMAIL_PER_DAY, ALL_PER_DAY = 5, 2, 200
RETENTION_DAYS = 180  # proposed; the owner to confirm (#241)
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

    @field_validator("first_name", "surname", "dealership")
    @classmethod
    def _one_line(cls, v: str) -> str:
        if any(c in v for c in "\r\n<>"):
            raise ValueError("one line of plain text")
        return v


@router.post("/access-requests", status_code=201)
async def request_access(body: AccessRequestIn, request: Request):
    import governance
    from core import notify_outbox
    ip = governance.request_ip(request) or "unknown"
    email = body.email.lower()
    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=1)).isoformat()
    doc = {**body.model_dump(), "email": email, "referral_code": (body.referral_code or "").upper() or None,
           "id": str(uuid.uuid4()), "ip": ip, "created_at": now.isoformat(), "status": "new",
           "purge_at": (now + timedelta(days=RETENTION_DAYS)).isoformat()}
    doc["email_outbox_id"] = OUTBOX_PREFIX + doc["id"]
    rows = [("Name", f"{body.first_name} {body.surname}"), ("Dealership", body.dealership), ("Email", email),
            ("Mobile", body.mobile), ("Province", body.province), ("Role", body.role), ("Referral code", doc["referral_code"] or "—")]
    table = "".join(f"<tr><td><b>{html.escape(k)}</b></td><td>{html.escape(str(v))}</td></tr>" for k, v in rows)
    async with docstore.transaction(db):
        # Address lock before email lock, always, so two requests can't wait on each other.
        # ponytail: the total is counted under these two locks only, so requests from different addresses and emails at
        # the same moment can pass ALL_PER_DAY by at most the number running at once; a global lock makes it exact.
        await docstore.lock("access-request-ip:" + ip)
        await docstore.lock("access-request-email:" + email)
        if await db.access_requests.count_documents({"ip": ip, "created_at": {"$gte": since}}) >= PER_ADDRESS_PER_DAY \
                or await db.access_requests.count_documents({"email": email, "created_at": {"$gte": since}}) >= PER_EMAIL_PER_DAY:
            raise HTTPException(429, "We already have your request. We'll be in touch within one working day.")
        if await db.access_requests.count_documents({"created_at": {"$gte": since}}) >= ALL_PER_DAY:
            logger.warning("access requests: the daily limit of %d is reached", ALL_PER_DAY)
            raise HTTPException(429, "We can't take more requests today. Please try again tomorrow.")
        await db.access_requests.insert_one(doc)
        await notify_outbox.enqueue(doc["email_outbox_id"], "email", SUPPORT_EMAIL, {
            "subject": f"Dealer access request: {body.dealership}",
            "html": f"<p>A dealership asked for access to TradeAPP.</p><table>{table}</table>"
                    "<p>Create the account in the admin dashboard once the dealership is verified.</p>"})
    notify_outbox.kick()
    return {"ok": True}


async def purge_expired() -> None:
    """Delete requests past their purge date, and their support emails (which carry the same details)."""
    import governance
    now = datetime.now(timezone.utc)
    with governance.system_actor("access-request-retention"):
        await db.access_requests.delete_many({"purge_at": {"$lt": now.isoformat()}})
        await db.notify_outbox.delete_many({"id": {"$regex": "^" + OUTBOX_PREFIX},
                                            "created_at": {"$lt": (now - timedelta(days=RETENTION_DAYS)).isoformat()}})


async def purge_loop() -> None:
    """Daily, started at server start (server.py)."""
    while True:
        try:
            await purge_expired()
        except Exception:  # noqa: BLE001 - keep the job alive; tomorrow's run retries
            logger.exception("access request retention sweep failed")
        await asyncio.sleep(24 * 3600)
