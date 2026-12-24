"""The alert centre (#449): every notification a dealer is sent by push is also kept here for 90 days, whatever their
switches say (owner, 17 Dec 2026: a switch stops the push and the email, never the alert). The app lists them in the
Alerts panel, with an unread count.

One row per dealer per notice. Its key is the notice's own key where it has one (the outbox key, or the car for a
saved-search match), so a retry or a second copy never adds a second alert.

Each row names the dealership its news is about (`dealership_id`: the car's dealership for news to its owner, the
covering dealer's dealership for news about their cover). A dealer sees only the rows about dealerships they reach now,
so one who loses a branch loses its alerts too, as with notifications.recipients.reaches (review of #1288).

Reads are done by Postgres (review of #1288): `k` is the row's UTC time (fixed-width ISO text) then its id, one string
that is the 90-day cutoff, the newest-first order and the page cursor together, so the count is a SQL count and a page
is a sorted, limited read with only the shown fields. Ties at one instant still page in a fixed order."""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Iterable, Optional

from pymongo.errors import DuplicateKeyError

from core.db import db

COLL = "alerts"
KEEP_DAYS = 90
PAGE = 30
Scope = Optional[frozenset]  # tenancy.dealership_scope: None is every dealership, otherwise the ones reached


def _stamp(at: datetime) -> str:
    return at.astimezone(timezone.utc).isoformat(timespec="microseconds")  # fixed width: text order is time order


async def _coll():
    """The table, with its 90-day expiry registered first (in-process; no DB work), so a reader that starts before any
    write still purges expired rows (review of #1288)."""
    await db[COLL].create_index("created_at", expireAfterSeconds=KEEP_DAYS * 86400)
    return db[COLL]


def _mine(user_id: str, scope: Scope, before: Optional[str] = None) -> Optional[dict]:
    """The caller's alerts inside the 90 days, about dealerships they reach now. None when they reach none. Every read
    and the read-marking use it, so the count and the list agree even before the purge has run."""
    if scope is not None and not scope:
        return None
    k = {"$gte": _stamp(datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS))}
    if before:
        k["$lt"] = before
    query = {"user_id": user_id, "k": k}
    if scope is not None:
        query["dealership_id"] = {"$in": sorted(scope)}
    return query


async def record(user_ids: Iterable[str], data: dict, key: Optional[str] = None, *, joined: bool = False) -> None:
    """Keep one alert per dealer. Inside a caller's transaction it is a savepoint: it commits with the change.
    `joined`: the caller already holds a savepoint for this notice alone and drops it on DuplicateKeyError (the outbox).
    `data["dealership_id"]` names the dealership trading news is about. A personal alert (a reward) is marked
    `personal: True` by its sender and filed under each dealer's home dealership. Anything else without a dealership
    (an old cover without its agent's dealership, a payload from before the field existed) is not kept: it can't be
    checked against what the dealer reaches, so it fails closed, as the trading email does (review of #1288). The
    marker, never a missing field, is what makes a message personal."""
    title = data.get("title")
    ids = sorted({u for u in user_ids if u})
    scoped, about = data.get("personal") is not True, data.get("dealership_id")
    if not title or not ids or (scoped and not about):
        return
    key = key or secrets.token_urlsafe(12)  # a direct send has no key of its own, and is never retried
    now = datetime.now(timezone.utc)  # a datetime: the 90-day expiry reads it
    homes = {} if scoped else {u["id"]: u.get("dealership_id") for u in await db.users.find(
        {"id": {"$in": ids}}, {"_id": 0, "id": 1, "dealership_id": 1}).to_list(len(ids))}
    coll = await _coll()
    for uid in ids:
        aid = f"{uid}:{key}"
        try:  # one write: a savepoint of its own inside a transaction, and no transaction to open outside one
            await coll.insert_one({
                "_id": aid, "id": aid, "user_id": uid, "dealership_id": about or homes.get(uid),
                "kind": data.get("kind") or "update", "title": title,
                "message": data.get("message") or data.get("body") or "", "action_url": data.get("action_url"),
                "created_at": now, "k": _stamp(now) + "|" + aid, "read": False}, join_transaction=joined)
        except DuplicateKeyError:
            if joined:
                raise  # the savepoint is spent; the outbox answers that the notice was already queued


async def moved(user_id: str, key: str, action_url: str) -> bool:
    """The dealer has this alert already, for something that is at another address now: it opens that one, and it stays
    the one alert (never unread again). False when they have none, or it opens it already."""
    res = await (await _coll()).update_one({"id": f"{user_id}:{key}", "action_url": {"$ne": action_url}},
                                           {"$set": {"action_url": action_url}})
    return res.modified_count > 0


async def unread(user_id: str, scope: Scope) -> int:
    query = _mine(user_id, scope)
    return await (await _coll()).count_documents({**query, "read": False}) if query else 0


_FIELDS = {"_id": 0, "id": 1, "kind": 1, "title": 1, "message": 1, "action_url": 1, "created_at": 1, "read": 1, "k": 1}


async def page(user_id: str, scope: Scope, before: Optional[str] = None) -> tuple[list[dict], Optional[str]]:
    """The newest alerts first, PAGE at a time, and the cursor for the next page (None when this is the last).
    `before` is the previous page's cursor."""
    query = _mine(user_id, scope, before)
    if not query:
        return [], None
    items = await (await _coll()).find(query, _FIELDS).sort("k", -1).limit(PAGE + 1).to_text_page()
    items, nxt = items[:PAGE], (items[PAGE - 1]["k"] if len(items) > PAGE else None)
    for i in items:  # stored in UTC; said so, so the app shows SAST
        i.pop("k", None)
        at = i.get("created_at")
        if isinstance(at, datetime):
            i["created_at"] = (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).isoformat()
    return items, nxt


async def mark_read(user_id: str, scope: Scope, ids: Optional[list[str]] = None) -> None:
    """The ones given, or every unread one. Only the caller's own, about dealerships they reach now."""
    query = _mine(user_id, scope)
    if not query:
        return
    query["read"] = False
    if ids is not None:
        query["id"] = {"$in": ids}
    await (await _coll()).update_many(query, {"$set": {"read": True}})
