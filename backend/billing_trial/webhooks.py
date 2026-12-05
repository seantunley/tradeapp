"""Lago's signed webhooks (checked against lago-api v1.57.0, app/models/webhook.rb).

In HMAC mode Lago sends X-Lago-Signature = base64(HMAC-SHA256(the organisation's HMAC key, the JSON body)) with
X-Lago-Signature-Algorithm "hmac", and X-Lago-Unique-Key (the webhook's id, the same on every retry). The body is
signed as sent, so the raw bytes are checked.

Only the body is signed, not the unique key: a captured body and signature could be sent again under a new key. So a
webhook is kept once per SHA-256 of its signed body (a Lago retry sends the same body; a replay is the same body), and
the unique key is only recorded. Only the type, the object type, the Lago object id, the key, the digest and the time
received are kept, for RETAIN_DAYS. The collection is not on the audit trail (__init__.py), so nothing outlives that.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

import governance
from core.db import db

from billing_trial import config

COLL = "billing_trial_webhooks"
MAX_BYTES = 256 * 1024
RETAIN_DAYS = 30


def signature_ok(body: bytes, signature: str, algorithm: str) -> bool:
    key = config.webhook_key()
    if not key or not signature or algorithm != "hmac":
        return False
    expected = base64.b64encode(hmac.new(key, body, hashlib.sha256).digest())
    return hmac.compare_digest(signature.strip().encode("latin-1", "replace"), expected)


def _text(value, limit: int = 100):
    return str(value)[:limit] if isinstance(value, (str, int)) else None


def summary(body: bytes, unique_key: str) -> dict:
    """What is kept of a webhook. Raises ValueError when the body isn't a JSON object."""
    payload = json.loads(body)
    if not isinstance(payload, dict):
        raise ValueError("not an object")
    object_type = _text(payload.get("object_type"))
    obj = payload.get(object_type) if object_type else None
    digest = hashlib.sha256(body).hexdigest()
    return {"_id": digest, "id": digest, "unique_key": unique_key[:100],
            "webhook_type": _text(payload.get("webhook_type")), "object_type": object_type,
            "lago_id": _text(obj.get("lago_id")) if isinstance(obj, dict) else None,
            "received_at": governance.now_iso()}


async def store(doc: dict) -> bool:
    """Keep a webhook once. False if the same signed body was already received (a Lago retry, or a replay)."""
    try:
        await db[COLL].insert_one(doc)
        return True
    except DuplicateKeyError:
        return False


async def prune() -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(days=RETAIN_DAYS)).isoformat()
    await db[COLL].delete_many({"received_at": {"$lt": cutoff}})
