"""The access request collection also holds short-lived encrypted drafts."""
import hashlib
import json
from datetime import datetime, timezone

from fastapi import HTTPException

from core import field_crypto
from core.db import db

DRAFT_DAYS = 7
CONSENT_VERSION = "dealer-application-v1"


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
