"""Request dealer access (sign-in screens, #211; owner's decision): a request is stored and emailed to TradeAPP's support
address, and an admin still creates the account as today.

The endpoint is public, so every field is one short line of plain text, the email is escaped, and requests are limited
per caller address and per email address each day.
"""
from __future__ import annotations

import html
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from core.config import SUPPORT_EMAIL
from core.db import db
from models.registration import PROVINCES

router = APIRouter()
logger = logging.getLogger(__name__)
ROLES = ("Dealer principal", "Used car manager", "Sales executive")
PER_ADDRESS_PER_DAY, PER_EMAIL_PER_DAY = 5, 2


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
    ip = governance.request_ip(request) or "unknown"
    email = body.email.lower()
    since = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    if await db.access_requests.count_documents({"ip": ip, "created_at": {"$gte": since}}) >= PER_ADDRESS_PER_DAY \
            or await db.access_requests.count_documents({"email": email, "created_at": {"$gte": since}}) >= PER_EMAIL_PER_DAY:
        raise HTTPException(429, "We already have your request. We'll be in touch within one working day.")
    doc = {**body.model_dump(), "email": email, "referral_code": (body.referral_code or "").upper() or None,
           "id": str(uuid.uuid4()), "ip": ip, "created_at": datetime.now(timezone.utc).isoformat(), "status": "new"}
    await db.access_requests.insert_one(doc)
    rows = [("Name", f"{body.first_name} {body.surname}"), ("Dealership", body.dealership), ("Email", email),
            ("Mobile", body.mobile), ("Province", body.province), ("Role", body.role), ("Referral code", doc["referral_code"] or "—")]
    table = "".join(f"<tr><td><b>{html.escape(k)}</b></td><td>{html.escape(str(v))}</td></tr>" for k, v in rows)
    try:
        from core.util import send_email
        await send_email(to=SUPPORT_EMAIL, subject=f"Dealer access request: {body.dealership}",
                         html=f"<p>A dealership asked for access to TradeAPP.</p><table>{table}</table>"
                              "<p>Create the account in the admin dashboard once the dealership is verified.</p>")
    except Exception:  # the request is stored; the team can still see it
        logger.warning("access request email failed for %s", doc["id"], exc_info=True)
    return {"ok": True}
