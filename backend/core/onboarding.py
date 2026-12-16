"""The access request collection also holds short-lived encrypted drafts.

It also keeps the applicant's one-time links and codes (#724, #727). None is ever stored: only a hash, made when the
email goes out (notifications/dispatch), so the queue never holds a live link or code.
- Resume link: moves a draft to another device. Single use, RESUME_LINK_S; using it gives the draft a new capability,
  so the old device's copy stops working. It is asked for with the draft's capability and goes only to the email
  saved in that draft, so it never recovers a draft for someone who doesn't already hold it.
- Email code: proves the applicant reads the address they typed (ONBOARDING_EMAIL_VERIFICATION, off by default).
- Reply link: an application an admin marked "Needs information" lets the applicant read the question and reply once.
"""
import hashlib
import hmac
import json
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException

from core import field_crypto
from core.db import db

DRAFT_DAYS = 7
CONSENT_VERSION = "dealer-application-v1"
RESUME_LINK_S = 24 * 3600
REPLY_LINK_S = 14 * 24 * 3600
CODE_S = 15 * 60
CODE_TRIES = 5
# Emails an applicant can ask for (codes and resume links together): per draft, per address and per caller, per day.
SENDS_PER_DRAFT, SENDS_PER_ADDRESS, SENDS_PER_IP, SEND_GAP_S = 5, 5, 10, 60


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


async def find_draft(token: str) -> dict:
    row = await db.access_requests.find_one({"draft_token_hash": token_hash(token)}, {"_id": 0})
    if not row or row["purge_at"] <= datetime.now(timezone.utc).isoformat() or row["status"] == "discarded":
        raise HTTPException(404, "This application draft is no longer available.")
    return row


def seal_data(data: dict, row_id: str, kind: str) -> str:
    return field_crypto.seal(json.dumps(data, ensure_ascii=False), f"onboarding:{kind}:{row_id}")


def open_data(value: str, row_id: str, kind: str) -> dict:
    plain = field_crypto.reveal(value, f"onboarding:{kind}:{row_id}")
    if plain is None:
        raise HTTPException(503, "Application information is temporarily unavailable.")
    return json.loads(plain)


def seal_text(text: str, row_id: str, kind: str) -> str:
    return field_crypto.seal(text, f"onboarding:{kind}:{row_id}")


def open_text(value: Optional[str], row_id: str, kind: str) -> str:
    return (field_crypto.reveal(value, f"onboarding:{kind}:{row_id}") or "") if value else ""


def reference(row_id: str) -> str:
    """The short reference an applicant is given: no personal detail, and enough to find the application."""
    return "AP-" + row_id[:8].upper()  # AP: never confused with a car's TA- number


def verification_required() -> bool:
    """Whether a full application must prove its email address before it is sent (owner, 16 Dec 2026: configurable,
    off for now). Read on every call, so the setting takes effect without a code change."""
    return os.environ.get("ONBOARDING_EMAIL_VERIFICATION", "").strip().lower() in ("1", "true", "yes")


def email_fp(email: str) -> str:
    """A keyed fingerprint of an address (the notification layer's), never reversible without the key."""
    from notifications.deliveries import fingerprint
    return fingerprint("email", email)


def _code_hash(row_id: str, code: str) -> str:
    from notifications.deliveries import _fp_key
    return hmac.new(_fp_key(), f"onboarding-code:{row_id}:{code}".encode(), hashlib.sha256).hexdigest()


def contact(row: dict) -> str:
    """Where a draft's emails go: the address saved when the applicant last asked for one (sealed on the row)."""
    return open_text(row.get("contact_email_enc"), row["id"], "contact")


def sent_recently(row: dict, now: datetime) -> list:
    since = (now - timedelta(days=1)).isoformat()
    return [t for t in row.get("email_sends") or [] if t >= since]


async def _locked(application_id: str, status: str) -> Optional[dict]:
    rows = await db.access_requests.find_locked({"id": application_id}, {"_id": 0})
    row = rows[0] if rows else None
    if not row or row.get("status") != status or row.get("purge_at", "") <= datetime.now(timezone.utc).isoformat():
        return None
    return row


async def issue_link(application_id: str, dest: str, kind: str) -> Optional[str]:
    """A one-time link's secret for this application, made as its email goes out. Only the newest works. None when the
    application no longer qualifies (sent, decided, discarded, or its address changed): the email is then not sent."""
    import docstore
    status, ttl = {"resume": ("draft", RESUME_LINK_S), "reply": ("needs_info", REPLY_LINK_S)}[kind]
    grant = secrets.token_hex(32)
    async with docstore.transaction(db):
        row = await _locked(application_id, status)
        if not row:
            return None
        to = contact(row) if kind == "resume" else (row.get("email") or "")
        if not to or email_fp(to) != email_fp(dest):
            return None
        await db.access_requests.update_one({"id": application_id}, {"$set": {
            f"{kind}_grant_hash": token_hash(grant),
            f"{kind}_grant_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()}})
    return grant


async def issue_code(application_id: str, dest: str) -> Optional[str]:
    """A six-digit code for the draft's address, made as its email goes out; it replaces any earlier one."""
    import docstore
    code = f"{secrets.randbelow(1_000_000):06d}"
    async with docstore.transaction(db):
        row = await _locked(application_id, "draft")
        if not row or not contact(row) or email_fp(contact(row)) != email_fp(dest):
            return None
        await db.access_requests.update_one({"id": application_id}, {"$set": {
            "email_code_hash": _code_hash(application_id, code), "email_code_for": email_fp(dest), "email_code_tries": 0,
            "email_code_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=CODE_S)).isoformat()}})
    return code


def code_matches(row: dict, code: str) -> bool:
    return bool(row.get("email_code_hash")) and hmac.compare_digest(row["email_code_hash"], _code_hash(row["id"], code))


async def find_grant(kind: str, grant: str, status: str) -> dict:
    """The application a link's secret belongs to, still open for it, or 404."""
    row = await db.access_requests.find_one({f"{kind}_grant_hash": token_hash(grant)}, {"_id": 0})
    now = datetime.now(timezone.utc).isoformat()
    if not row or row.get("status") != status or row.get("purge_at", "") <= now \
            or row.get(f"{kind}_grant_expires_at", "") <= now:
        raise HTTPException(404, "This link has run out or was already used.")
    return row
