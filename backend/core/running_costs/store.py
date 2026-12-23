"""Single encrypted owner book. Short transactions fence duplicate daily passes across replicas."""
import hashlib
import json
import logging
import os
from datetime import datetime, timedelta, timezone

import docstore
from core import field_crypto, job_loop
from core.db import db
from core.running_costs import sources
from core.running_costs.model import merge, record_month

RETRIES = 2  # after the day's pass, an hour apart
RETRY_S = 3600
PAID = {"aws"}  # Cost Explorer charges for every request, so one a day whatever the answer
_retry: dict = {"at": None}  # this process's own copy, so choosing the next run never needs the database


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


def _claim(book, now):
    """The services this pass may read, marked as taken. Everything once a day. After that only free reads that failed,
    each hour, at most RETRIES times. Nothing when another server holds the pass or no retry is due yet."""
    day = now.date().isoformat()
    if book.get("claimed") != day:
        book.update(claimed=day, retries=0, retry=None)
        return list(sources.SOURCES)
    retry = book.get("retry")
    if not retry or datetime.fromisoformat(retry["at"]) > now:
        return []
    book.update(retries=book.get("retries", 0) + 1, retry=None)
    return retry["keys"]


async def refresh():
    if not owner_id():
        return
    now = datetime.now(timezone.utc)
    _retry["at"] = None
    async with docstore.transaction(db, lock=identity()):
        book = await read()
        keys = _claim(book, now)
        if not keys:
            _retry["at"] = (book.get("retry") or {}).get("at")
            return
        attempt = book["claimed"], book["retries"]
        await write(book)
    # A crash after claiming skips this pass rather than duplicating any paid reads.
    result = await sources.collect(now.date(), keys)
    async with docstore.transaction(db, lock=identity()):
        book = await read()
        if (book.get("claimed"), book.get("retries")) != attempt:
            return
        book["readings"] = merge(book.get("readings", {}), result, now)
        book["checked"] = now.isoformat()
        failed = [k for k, value in result.items() if value["state"] == "failed" and k not in PAID]
        if failed and book["retries"] < RETRIES:
            book["retry"] = {"at": (now + timedelta(seconds=RETRY_S)).isoformat(), "keys": failed}
        record_month(book, now, await read("-tokens"))
        await write(book)
    _retry["at"] = (book.get("retry") or {}).get("at")


async def next_wait():
    now = datetime.now(timezone.utc)
    daily = 86400 + 600 - (now.hour * 3600 + now.minute * 60 + now.second)
    if not _retry["at"]:
        return daily
    return min(daily, max(1., (datetime.fromisoformat(_retry["at"]) - now).total_seconds()))


def start(background):
    if owner_id():
        job_loop.start("running_costs", 86400, refresh, background, logging.getLogger(__name__),
                       schedule="always", next_wait=next_wait)
