"""Single encrypted owner book. Short transactions fence duplicate daily passes across replicas."""
import hashlib
import json
import logging
import os
from datetime import datetime, timezone

import docstore
from core import field_crypto, job_loop
from core.db import db
from core.running_costs import sources
from core.running_costs.model import record_month


def owner_id():
    return os.getenv("COST_OWNER_USER_ID", "").strip()


def permitted(user):
    return bool(owner_id() and user.get("role") == "admin" and user.get("id") == owner_id()
                and user.get("security_operator") and user.get("active") is not False)


def identity():
    return "costs-" + hashlib.sha256(owner_id().encode()).hexdigest()


async def read(suffix=""):
    key = identity() + suffix
    row = await db.operations_settings.find_one({"id": key}, {"payload": 1, "_id": 0})
    if row is None:
        return {}
    plain = field_crypto.reveal(row.get("payload"), key)
    if not plain:
        raise ValueError("Cost record unavailable")
    return json.loads(plain)


async def write(book, suffix=""):
    key = identity() + suffix
    sealed = field_crypto.seal(json.dumps(book, allow_nan=False, separators=(",", ":")), key)
    await db.operations_settings.update_one({"id": key}, {"$set": {"id": key, "payload": sealed}}, upsert=True)


async def refresh():
    if not owner_id():
        return
    now = datetime.now(timezone.utc)
    day = now.date().isoformat()
    async with docstore.transaction(db, lock=identity()):
        book = await read()
        if book.get("claimed") == day:
            return
        book["claimed"] = day
        await write(book)
    # A crash after claiming skips this date rather than duplicating any paid reads.
    result = await sources.collect(now.date())
    async with docstore.transaction(db, lock=identity()):
        book = await read()
        if book.get("claimed") != day:
            return
        book["readings"] = {k: {**value, "at": now.isoformat()} for k, value in result.items()}
        book["checked"] = now.isoformat()
        record_month(book, now, await read("-tokens"))
        await write(book)


async def next_wait():
    now = datetime.now(timezone.utc)
    return 86400 + 600 - (now.hour * 3600 + now.minute * 60 + now.second)


def start(background):
    if owner_id():
        job_loop.start("running_costs", 86400, refresh, background, logging.getLogger(__name__),
                       schedule="always", next_wait=next_wait)
