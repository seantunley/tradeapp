"""The alert centre (#449): every notification a dealer is sent by push is also kept here for 90 days, whatever their
switches say (owner, 17 Dec 2026: a switch stops the push and the email, never the alert). The app lists them in the
Alerts panel, with an unread count.

One row per dealer per notice. Its key is the notice's own key where it has one (the outbox key, or the car for a
saved-search match), so a retry or a second copy never adds a second alert."""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Iterable, Optional

import docstore
from pymongo.errors import DuplicateKeyError

from core.db import db

COLL = "alerts"
KEEP_DAYS = 90
PAGE = 30


async def _coll():
    """The table, with its 90-day expiry registered first (in-process; no DB work), so a reader that starts before any
    write still purges expired rows (review of #1288)."""
    await db[COLL].create_index("created_at", expireAfterSeconds=KEEP_DAYS * 86400)
    return db[COLL]


def _mine(user_id: str) -> dict:
    """The caller's alerts inside the 90 days. Every read and the read-marking use it, so the count and the list agree
    even before the purge has run."""
    return {"user_id": user_id, "created_at": {"$gte": datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS)}}


async def record(user_ids: Iterable[str], data: dict, key: Optional[str] = None) -> None:
    """Keep one alert per dealer. Inside a caller's transaction it is a savepoint: it commits with the change."""
    title = data.get("title")
    if not title:
        return
    key = key or secrets.token_urlsafe(12)  # a direct send has no key of its own, and is never retried
    now = datetime.now(timezone.utc)  # a datetime: the 90-day expiry reads it
    coll = await _coll()
    for uid in sorted({u for u in user_ids if u}):
        aid = f"{uid}:{key}"
        try:
            async with docstore.transaction(db):
                await coll.insert_one({
                    "_id": aid, "id": aid, "user_id": uid, "kind": data.get("kind") or "update", "title": title,
                    "message": data.get("message") or data.get("body") or "", "action_url": data.get("action_url"),
                    "created_at": now, "read": False})
        except DuplicateKeyError:
            pass


async def unread(user_id: str) -> int:
    return await (await _coll()).count_documents({**_mine(user_id), "read": False})


_FIELDS = {"_id": 0, "id": 1, "kind": 1, "title": 1, "message": 1, "action_url": 1, "created_at": 1, "read": 1}


async def page(user_id: str, before: Optional[datetime] = None) -> list[dict]:
    """The newest alerts first, PAGE at a time; `before` is the last one's `created_at` from the previous page."""
    query = _mine(user_id)
    if before:
        query["created_at"]["$lt"] = before
    items = await (await _coll()).find(query, _FIELDS).sort("created_at", -1).limit(PAGE).to_list(PAGE)
    for i in items:  # stored in UTC; said so, so the app shows SAST
        at = i.get("created_at")
        if isinstance(at, datetime):
            i["created_at"] = (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).isoformat()
    return items


async def mark_read(user_id: str, ids: Optional[list[str]] = None) -> None:
    """The ones given, or every unread one. Only the caller's own: the user is part of the filter."""
    query = {**_mine(user_id), "read": False}
    if ids is not None:
        query["id"] = {"$in": ids}
    await (await _coll()).update_many(query, {"$set": {"read": True}})
