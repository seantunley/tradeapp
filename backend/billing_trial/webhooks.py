"""Lago's signed webhooks (checked against lago-api v1.57.0, app/models/webhook.rb).

In HMAC mode Lago sends X-Lago-Signature = base64(HMAC-SHA256(the organisation's HMAC key, the JSON body)) with
X-Lago-Signature-Algorithm "hmac", and X-Lago-Unique-Key (the webhook's id, the same on every retry). The body is
signed as sent, so the raw bytes are checked. Only the type, the object type, the Lago object id, the unique key and
the time received are kept."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json

from pymongo.errors import DuplicateKeyError

import governance
from core.db import db

from billing_trial import config

COLL = "billing_trial_webhooks"
MAX_BYTES = 256 * 1024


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
    return {"_id": unique_key, "id": unique_key, "webhook_type": _text(payload.get("webhook_type")),
            "object_type": object_type, "lago_id": _text(obj.get("lago_id")) if isinstance(obj, dict) else None,
            "received_at": governance.now_iso()}


async def store(doc: dict) -> bool:
    """Keep a webhook once. False if its unique key was already received (Lago retries, or a replay)."""
    try:
        await db[COLL].insert_one(doc)
        return True
    except DuplicateKeyError:
        return False
