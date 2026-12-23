"""The delivery log (#866): one `notification_deliveries` row per message, written in the same transaction as its
outbox row, so neither exists without the other.

Status (design section 9): queued, deferred, sending, accepted, failed, uncertain (held), expired, skipped, dead.
Every change is a compare-and-set on the current status (and, from `sending`, on the attempt number), so a stale
worker or an abandoned send thread can never overwrite a newer outcome. Email ends at `accepted`: the mail server
reports nothing after it takes a message.

Rows keep a masked destination only, a fixed reason code and at most 20 history entries, and are purged after
RETENTION_DAYS.
"""
from __future__ import annotations

import base64
import hashlib
import json
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.db import db

COLL = "notification_deliveries"
RETENTION_DAYS = 180
PAGE = 50
HISTORY = 20
STATES = ("queued", "deferred", "sending", "accepted", "failed", "uncertain", "expired", "skipped", "dead")
OPEN = ("queued", "deferred")
FINAL = ("accepted", "failed", "uncertain", "expired", "skipped", "dead")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _fp_key(key: Optional[bytes] = None) -> bytes:
    """Derived from one record key: the first listed, which every new fingerprint uses, unless another is given."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from core import field_crypto
    return HKDF(hashes.SHA256(), 32, salt=None, info=b"tradeapp notification destination v1").derive(
        key or field_crypto.KEYS[0])


def normalise(channel: str, to: str) -> str:
    to = (to or "").strip()
    if channel == "email":
        return to.lower()
    digits = "".join(c for c in to if c.isdigit())
    return "27" + digits[1:] if digits.startswith("0") and len(digits) == 10 else digits


def fingerprint(channel: str, to: str, key: Optional[bytes] = None) -> str:
    """A keyed fingerprint of the whole destination: compared at send time, so any change to the address or number
    (not only one the mask would show) stops a queued message. Never reversible without the key."""
    import hmac
    return hmac.new(_fp_key(key), f"{channel}:{normalise(channel, to)}".encode(), hashlib.sha256).hexdigest()


def same_destination(row: dict, to: str) -> bool:
    """Whether `to` is the whole address the message was queued for. Its fingerprint may be from any listed record
    key, so a message queued before a key change still goes, and only to that address (#1499)."""
    from core import field_crypto
    return row.get("destination_fp") in [fingerprint(row["channel"], to, key) for key in field_crypto.KEYS]


async def on_earlier_key(store=db) -> int:
    """How many messages still to be sent need a record key other than the first: `same_destination` can't recognise
    their address without it. One queued before its key was noted counts too, until it has gone or expired. Read only
    when someone wants to remove a key (core.key_rotation, #1499)."""
    from core import field_crypto
    return await store[COLL].count_documents({
        "status": {"$in": [*OPEN, "sending"]}, "expires_at": {"$gt": _now().isoformat()},
        "destination_kid": {"$ne": field_crypto._kid(field_crypto.KEYS[0])}})


def mask(channel: str, to: str) -> str:
    to = to or ""
    if channel == "email" and "@" in to:
        local, dom = to.rsplit("@", 1)
        return f"{local[:1]}•••@{dom}"
    digits = "".join(c for c in to if c.isdigit())
    return f"{digits[:3]} ••• {digits[-4:]}" if len(digits) >= 7 else "•••"


async def create(*, delivery_id: str, event: str, channel: str, provider: str, recipient_ref: str, to: str,
                 expires_at: str, actor_id: Optional[str] = None, pinned: Optional[str] = None) -> None:
    """Call inside the transaction that queued the outbox row."""
    from core import field_crypto
    now = _now()
    key = field_crypto.KEYS[0]
    await db[COLL].insert_one({
        "_id": delivery_id, "id": delivery_id, "event": event, "channel": channel, "provider": provider,
        "recipient_ref": recipient_ref, "destination": mask(channel, to), "destination_fp": fingerprint(channel, to, key),
        "destination_kid": field_crypto._kid(key),  # which key that was, never the key (on_earlier_key)
        "status": "queued", "reason": None, "pinned": pinned,
        "attempts": 0, "created_at": now.isoformat(), "updated_at": now.isoformat(), "expires_at": expires_at,
        "purge_at": (now + timedelta(days=RETENTION_DAYS)).isoformat(), "requested_by": actor_id,
        "history": [{"at": now.isoformat(), "status": "queued"}]})


async def get(delivery_id: str) -> Optional[dict]:
    return await db[COLL].find_one({"id": delivery_id}, {"_id": 0})


async def move(row: dict, to: str, *, reason: Optional[str] = None, attempt: Optional[int] = None,
               **extra) -> Optional[dict]:
    """Compare-and-set from the row as read. Returns the new row, or None if it changed meanwhile.

    `attempt` is the outbox's attempt number for this try (notify_outbox.attempt()), recorded as it is: the outbox
    keeps the only count, so the log and the outbox always agree (#1038). Left out, the count is unchanged."""
    now = _now().isoformat()
    attempts = int(attempt) if attempt else int(row.get("attempts") or 0)
    entry = {"at": now, "status": to, **({"reason": reason} if reason else {})}
    update = {"status": to, "reason": reason, "updated_at": now, "attempts": attempts,
              "history": (list(row.get("history") or []) + [entry])[-HISTORY:], **extra}
    res = await db[COLL].update_one(
        {"id": row["id"], "status": row["status"], "attempts": int(row.get("attempts") or 0)}, {"$set": update})
    return {**row, **update} if res.modified_count else None


def _cursor(created_at: str, rid: str, key: str) -> str:
    return base64.urlsafe_b64encode(json.dumps([created_at, rid, key]).encode()).decode()


def _filters_key(filters: dict) -> str:
    return hashlib.sha256(json.dumps(filters, sort_keys=True).encode()).hexdigest()[:12]


async def page(filters: dict, cursor: Optional[str] = None) -> dict:
    """Newest first, PAGE rows, keyset on (created_at, id); the cursor is bound to the filters it was made with."""
    query = {k: v for k, v in filters.items() if v}
    key = _filters_key(query)
    if cursor:
        try:
            created_at, rid, bound = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        except (ValueError, TypeError):
            raise ValueError("cursor_invalid") from None
        if bound != key or not isinstance(created_at, str) or not isinstance(rid, str):
            raise ValueError("cursor_invalid")
        query["$or"] = [{"created_at": {"$lt": created_at}}, {"created_at": created_at, "id": {"$lt": rid}}]
    rows = await db[COLL].find(query, {"_id": 0, "history": 0, "requested_by": 0, "destination_fp": 0,
                                           "destination_kid": 0}).sort(
        [("created_at", -1), ("id", -1)]).to_list(PAGE + 1)
    more = len(rows) > PAGE
    rows = rows[:PAGE]
    return {"deliveries": rows, "next_cursor": _cursor(rows[-1]["created_at"], rows[-1]["id"], key) if more else None}


async def purge() -> int:
    return (await db[COLL].delete_many({"purge_at": {"$lt": _now().isoformat()}})).deleted_count


PURGE_EVERY_S = 86400


def start(background: set) -> None:
    """At start-up (core/startup.py): delivery rows past their keeping time are deleted daily (a single indexed range
    delete), and the layer's own scheduled emails start (feed_ending, hourly, #1130)."""
    import logging
    from core import job_loop
    from notifications import feed_ending
    feed_ending.start(background)
    log = logging.getLogger(__name__)

    async def once():
        gone = await purge()
        if gone:
            log.info("Notification deliveries purged: %d", gone)
    job_loop.start("notification_delivery_purge", PURGE_EVERY_S, once, background, log)
