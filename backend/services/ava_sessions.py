"""Shared, bounded live reservations. No database connection is held for the conversation."""
import hashlib
import os
import re
import time
import uuid

import docstore
from fastapi import HTTPException

from core import ava_settings, config
from core.db import db
from services import ava_metrics


def limit(key, default, maximum):
    try:
        return min(maximum, max(1, int(os.getenv(key, str(default)))))
    except ValueError:
        return default


SLOTS = tuple(f"ava-live-{n:02x}" for n in range(128))
TOTAL = limit("AVA_MAX_SESSIONS", 10, len(SLOTS))
PER_SITE = min(TOTAL, limit("AVA_MAX_SITE_SESSIONS", 4, TOTAL))
SECONDS = max(60, limit("AVA_SESSION_SECONDS", 600, 600))
LEASE = 60
EXPIRED = "The voice connection has expired."
DUPLICATE = "You already have an inspection open. Finish it before starting another."
RESTARTING = "Your last inspection is closing. Try again shortly."


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


async def active():
    # Primary-key lookups only. Include higher slots after a limit reduction until their owners exit.
    rows = await db.ai_usage.find({"_id": {"$in": list(SLOTS)}}).to_list(len(SLOTS))
    now = time.time()
    return [row for row in rows if row["until"] > now]


async def capacity():
    return {"active": len(await active()), "total": TOTAL, "per_site": PER_SITE, "seconds": SECONDS}


async def acquire(identity, video, *, greet=False):
    user, dealer, family = map(digest, identity)
    await docstore.prepare(db, ["ai_usage"])
    async with docstore.transaction(db):
        await docstore.lock("ava.admission")
        rows = await active()
        if any(row["inspector_hash"] == user for row in rows):
            raise HTTPException(429, DUPLICATE)
        full = len(rows) >= TOTAL
        if full or sum(row["site_hash"] == dealer for row in rows) >= PER_SITE:
            ava_metrics.note(**{"platform_full" if full else "site_full": 1})
            raise HTTPException(429, "Ava is busy. Continue manually or try again shortly.")
        used = {row["_id"] for row in rows}
        index = next(i for i, slot in enumerate(SLOTS) if slot not in used)
        ticket = f"{index:02x}" + uuid.uuid4().hex
        # Renew only while a supervisor still owns the connection.
        await db.ai_usage.update_one({"_id": SLOTS[index]}, {"$set": {
            "inspector_hash": user, "site_hash": dealer, "family_hash": family,
            "ticket_hash": digest(ticket), "until": time.time() + LEASE, "greet": greet, "closing": False,
            "ready": False, "video": video, "sharing": None, "shared": 0}}, upsert=True, join_transaction=True)
    ava_metrics.note(peak_slots=len(rows) + 1)
    return ticket


async def request_restart(identity):
    """Only the same sign-in may ask a ready call to drain. Never overwrite a live ticket."""
    user, dealer, family = map(digest, identity)
    return await db.ai_usage.find_one_and_update({
        "_id": {"$in": list(SLOTS)}, "inspector_hash": user, "site_hash": dealer,
        "family_hash": family, "ready": True, "until": {"$gt": time.time()}},
        {"$set": {"closing": True}}, projection={"ticket_hash": 1})


async def renew(identity, ticket):
    now = time.time()
    result = await db.ai_usage.update_one(
        {**match(identity, ticket), "ready": True, "closing": False, "until": {"$gt": now}},
        {"$set": {"until": now + LEASE}})
    return result.matched_count == 1


def match(identity, ticket):
    if not isinstance(ticket, str) or not re.fullmatch("[0-7][a-f0-9]{33}", ticket):
        raise HTTPException(409, EXPIRED)
    return {"_id": SLOTS[int(ticket[:2], 16)], "ticket_hash": digest(ticket),
            "inspector_hash": digest(identity[0]), "site_hash": digest(identity[1]), "family_hash": digest(identity[2])}


async def confirmed(identity, ticket):
    return bool(await db.ai_usage.find_one({**match(identity, ticket), "ready": True, "until": {"$gt": time.time()}}))


def elapsed(row, now):
    return row["shared"] + (max(0, now - row["sharing"]) if row["sharing"] is not None else 0)


async def update(identity, ticket, sharing=None):
    key = match(identity, ticket)
    await docstore.prepare(db, ["ai_usage", "operations_settings"])
    async with docstore.transaction(db):
        rows = await db.ai_usage.find_locked(key)
        now = time.time()
        if not rows or rows[0]["until"] <= now or rows[0].get("closing"):
            raise HTTPException(409, EXPIRED)
        row = rows[0]
        if sharing is None:
            if row["ready"]:
                raise HTTPException(409, EXPIRED)
            change = {"ready": True, "until": now + LEASE}
        else:
            if not row["ready"] or not row["video"] or (sharing and not await ava_settings.is_enabled("live_video")):
                raise HTTPException(403, "Live camera sharing is unavailable.")
            if (row["sharing"] is not None) == sharing:
                return
            change = {"sharing": now if sharing else None, "shared": elapsed(row, now)}
        await db.ai_usage.update_one(key, {"$set": change}, join_transaction=True)
        return row.get("greet") is True and sharing is None


async def release(identity, ticket):
    # A stale close can never release a replacement reservation or mix its metering.
    try:
        row = await db.ai_usage.find_one_and_delete(match(identity, ticket))
        if row:
            return elapsed(row, time.time())
    except Exception:
        config.logger.error("Ava live slot release failed. Reservation will expire.")
    return None
