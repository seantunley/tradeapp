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


# A draft's links and codes, all bound to the address they went to: a new address revokes them (#1264 review).
ADDRESS_BOUND = ("resume_grant_hash", "resume_grant_expires_at", "resume_grant_fp", "resume_request", "resume_claim",
                 "email_code_hash", "email_code_for", "email_code_tries", "email_code_expires_at", "code_request",
                 "code_claim")
# A row the purge keeps only to count recent emails (routes/access_requests._keep_send_counts): never an application.
SEND_LOG = "send_log"
# Rows that are not submitted applications, for the submission limits.
NOT_APPLICATIONS = ("draft", "discarded", SEND_LOG)
# Removed when a draft is discarded or sent. The send log (`email_send_log`) stays: it is what the daily limits count.
DRAFT_ONE_TIME = {"contact_email_enc": "", "contact_fp": "", **{k: "" for k in ADDRESS_BOUND}}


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
    """This application's send log for the last day, oldest first; older entries are dropped as new ones are added,
    so the log stays at most SENDS_PER_DRAFT long."""
    since = (now - timedelta(days=1)).isoformat()
    return [e for e in row.get("email_send_log") or [] if isinstance(e, dict) and e.get("at", "") >= since]


def draft_email(row: dict) -> str:
    """The address saved in a draft's own contact details now."""
    return (open_data(row["draft_payload_enc"], row["id"], "draft").get("email") or "").strip().lower() \
        if row.get("draft_payload_enc") else ""


def new_request() -> str:
    """A request's id: it names which emailed link or code is the current one, and is no secret (#1264 review)."""
    return secrets.token_hex(8)


async def _locked(application_id: str, status: str) -> Optional[dict]:
    """The application, under the same locks as every other change to it (the shared one first, then the row)."""
    import docstore
    await docstore.lock("access-requests:all")
    rows = await db.access_requests.find_locked({"id": application_id}, {"_id": 0})
    row = rows[0] if rows else None
    if not row or row.get("status") != status or row.get("purge_at", "") <= datetime.now(timezone.utc).isoformat():
        return None
    return row


def _claimable(row: dict, kind: str, request: str, delivery: str) -> bool:
    """Only the newest request may be minted, and only by one email: the delivery that first claimed it (whose own
    retries, never submitted, may mint again). An older email still in the queue, a duplicate, or one for a request
    the applicant or an admin has since replaced gets nothing (#1264 review)."""
    if not request or not delivery or row.get(f"{kind}_request") != request:
        return False
    claim = row.get(f"{kind}_claim") or {}
    return not claim or claim == {"request": request, "delivery": delivery}


async def issue_link(application_id: str, dest: str, kind: str, request: str = "", delivery: str = "") -> Optional[str]:
    """A one-time link's secret for this application, made as its email goes out. None when the application no longer
    qualifies (sent, decided, discarded, its address changed, or the email is not for the current request): the email
    is then not sent. A resume link is bound to the address it went to; a reply link to the question it answers."""
    import docstore
    status, ttl = {"resume": ("draft", RESUME_LINK_S), "reply": ("needs_info", REPLY_LINK_S)}[kind]
    grant = secrets.token_hex(32)
    async with docstore.transaction(db):
        row = await _locked(application_id, status)
        if not row or not _claimable(row, kind, request, delivery):
            return None
        if kind == "resume":
            to = contact(row)
            if not to or email_fp(to) != email_fp(draft_email(row) or "-"):
                return None  # the draft's address changed after this was asked for
            bound = {"resume_grant_fp": email_fp(to)}
        else:
            to = row.get("email") or ""
            last = (row.get("info_requests") or [{}])[-1]
            if last.get("id") != request or last.get("replied_at"):
                return None
            bound = {"reply_grant_for": request}
        if not to or email_fp(to) != email_fp(dest):
            return None
        await db.access_requests.update_one({"id": application_id}, {"$set": {
            f"{kind}_grant_hash": token_hash(grant), **bound,
            f"{kind}_claim": {"request": request, "delivery": delivery},
            f"{kind}_grant_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()}})
    return grant


async def issue_code(application_id: str, dest: str, request: str = "", delivery: str = "") -> Optional[str]:
    """A six-digit code for the draft's address, made as its email goes out, for the current request only."""
    import docstore
    code = f"{secrets.randbelow(1_000_000):06d}"
    async with docstore.transaction(db):
        row = await _locked(application_id, "draft")
        if not row or not _claimable(row, "code", request, delivery):
            return None
        to = contact(row)
        if not to or email_fp(to) != email_fp(dest) or email_fp(to) != email_fp(draft_email(row) or "-"):
            return None
        await db.access_requests.update_one({"id": application_id}, {"$set": {
            "email_code_hash": _code_hash(application_id, code), "email_code_for": email_fp(dest), "email_code_tries": 0,
            "code_claim": {"request": request, "delivery": delivery},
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
    if kind == "reply":
        last = (row.get("info_requests") or [{}])[-1]
        if row.get("reply_grant_for") != last.get("id") or last.get("replied_at"):
            raise HTTPException(404, "This link has run out or was already used.")
    if kind == "resume":
        # Bound to the address it went to: if the draft's address changed since, the link proves nothing about it.
        email = draft_email(row)
        if not email or row.get("resume_grant_fp") != email_fp(email) \
                or row.get("resume_grant_fp") != email_fp(contact(row) or "-"):
            raise HTTPException(404, "This link was sent to an earlier email address. Ask for a new one.")
    return row


async def sends_today(fp: str, ip: str, now: datetime) -> tuple[int, int]:
    """Emails sent today to this address and from this caller, across every application (this one included). Each
    send is kept as its own entry on its application (`email_send_log`: time, address fingerprint, caller), so
    changing the saved address or the caller's IP never hides an earlier send (#1264 review). Read under the shared
    lock that every send takes, so two requests can't both pass the limit."""
    import docstore
    since = (now - timedelta(days=1)).isoformat()
    sql = f"""
        SELECT coalesce(sum((SELECT count(*) FROM jsonb_array_elements(doc->'email_send_log') e
                             WHERE (e->>'at') COLLATE "C" >= $1 AND e->>'fp' = $2)), 0)::int AS by_address,
               coalesce(sum((SELECT count(*) FROM jsonb_array_elements(doc->'email_send_log') e
                             WHERE (e->>'at') COLLATE "C" >= $1 AND e->>'ip' = $3)), 0)::int AS by_ip
        FROM {db.access_requests._tbl}
        WHERE jsonb_typeof(doc->'email_send_log') = 'array' AND (doc->>'last_send_at') COLLATE "C" >= $1
    """
    async with docstore._acquire(await db.access_requests._conn_pool()) as conn:
        got = await conn.fetchrow(sql, since, fp, ip)
    return int(got["by_address"]), int(got["by_ip"])
