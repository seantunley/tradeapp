"""Admins' wording for notification templates (#1130 part D): a draft, the published wording, and earlier versions.

Each edited template is one row in `notification_settings` (id "template:<event>:<channel>"), beside the settings row,
so no table is added. Nothing is stored for a template nobody has edited: the code's wording (catalogue.EVENTS) is used.

    draft      {parts, saved_at, saved_by}     what the admin is working on; never sent, except as their own test
    published  {parts, version, published_at, published_by}   what every message of the event uses, from now on
    versions   the last VERSIONS_KEPT published wordings, newest first, to restore from
    revision   compared on every change, so a change made from an old copy is refused (409)

Sending reads only `published.parts` of one row (a trimmed read), kept in this process for CACHE_S: the API runs one
worker, which clears its copy when it publishes, so a publish shows on the next message. A message already queued
takes the wording published when it is sent.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone
from typing import Optional

from core.db import db
from notifications import catalogue, settings

PREFIX = "template:"
VERSIONS_KEPT = 10
CACHE_S = 60.0
_cache: dict = {}


def row_id(event: str, channel: str) -> str:
    return f"{PREFIX}{event}:{channel}"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def clean(event: str, channel: str, parts: dict) -> dict:
    """Only the parts an admin may edit for this event and channel, as strings, line endings made plain."""
    return {p: str(parts.get(p) or "").replace("\r\n", "\n").replace("\r", "\n")
            for p in catalogue.parts_for(event, channel) if p in parts}


def standard(event: str, channel: str) -> dict:
    """The code's wording, in editable parts."""
    spec = catalogue.EVENTS[event][channel]
    return {p: spec.get(p, "") for p in catalogue.parts_for(event, channel)}


async def published(event: str, channel: str) -> Optional[dict]:
    """The published parts for sending, or None to use the code's wording."""
    key = row_id(event, channel)
    hit = _cache.get(key)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    row = await db[settings.COLL].find_one({"id": key}, {"_id": 0, "published.parts": 1})
    parts = ((row or {}).get("published") or {}).get("parts") or None
    _cache[key] = (time.monotonic() + CACHE_S, parts)
    return parts


def forget(event: str, channel: str) -> None:
    _cache.pop(row_id(event, channel), None)


async def get(event: str, channel: str) -> dict:
    row = await db[settings.COLL].find_one({"id": row_id(event, channel)}, {"_id": 0}) or {}
    return {"revision": int(row.get("revision") or 0), "draft": row.get("draft"), "published": row.get("published"),
            "versions": row.get("versions") or []}


async def summaries() -> dict:
    """Every edited template's state for the list, without drafts' or versions' text."""
    rows = await db[settings.COLL].find(
        {"id": {"$in": [row_id(e, c) for e in catalogue.META for c in catalogue.EVENTS[e]["channels"]]}},
        {"_id": 0, "id": 1, "revision": 1, "draft.saved_at": 1, "published.version": 1,
         "published.published_at": 1}).to_list(None)
    return {r["id"]: r for r in rows}


async def write(event: str, channel: str, revision: int, changes: dict) -> bool:
    """Apply `changes` ($set) when the row is still at `revision`; creates the row at revision 0. False when another
    admin changed it first. Inside the caller's transaction (its audit entry commits with it)."""
    key = row_id(event, channel)
    stamp = {**changes, "revision": revision + 1, "updated_at": _now()}
    if revision == 0 and not await db[settings.COLL].find_one({"id": key}, {"_id": 0, "id": 1}):
        from pymongo.errors import DuplicateKeyError
        try:
            await db[settings.COLL].insert_one({"_id": key, "id": key, "kind": "template", "event": event,
                                                "channel": channel, "draft": None, "published": None, "versions": [],
                                                **stamp})
            return True
        except DuplicateKeyError:
            return False
    res = await db[settings.COLL].update_one({"id": key, "revision": revision}, {"$set": stamp})
    return bool(res.modified_count)
