"""Durable notices to dealers (#231, review of #213): a notice is written to `notify_outbox` in the same transaction as
the change it reports, then delivered by a worker, so a crash between the two can neither lose it nor send it twice.

- **Once per event:** the row id is the event's own key ("cover-accepted:<cover>:<deal version>"). Enqueueing the same
  key again is a no-op, through a savepoint, so the caller's transaction carries on.
- **At least once, never lost:** the worker claims a due row with a lease (compare-and-set on its token), sends it with
  no transaction open, and marks it sent under the same token. A failure backs off (30 s doubling, at most an hour);
  after MAX_ATTEMPTS the row is marked dead and kept for the operations console, never dropped. A worker that dies
  mid-send leaves the lease to run out, and the row is sent again.
- **Channels** are registered by name (push here; email; WhatsApp in core.saved_searches), each `async (to, payload) ->
  bool`. A sender returns False or raises to retry.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable

from pymongo.errors import DuplicateKeyError

import docstore
from core.db import db

logger = logging.getLogger(__name__)
COLL = "notify_outbox"
BATCH, LEASE_S, MAX_ATTEMPTS, EVERY_S = 20, 60, 10, 15
Sender = Callable[[object, dict], Awaitable[bool]]
SENDERS: dict[str, Sender] = {}
_BACKGROUND: set = set()


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def enqueue(key: str, channel: str, to, payload: dict) -> bool:
    """Queue one notice. Call inside the transaction that makes the change. False if `key` was already queued."""
    doc = {"id": key, "channel": channel, "to": to, "payload": payload, "status": "pending", "attempts": 0,
           "next_at": _now().isoformat(), "lease_token": None, "lease_until": None, "created_at": _now().isoformat()}
    try:
        async with docstore.transaction(db):  # a savepoint inside the caller's transaction
            await db[COLL].insert_one(doc)
        return True
    except DuplicateKeyError:
        return False


async def _push(to, payload: dict) -> bool:
    import push_direct
    from core.notifications import filter_recipients_by_pref
    users = list(to or [])
    if payload.get("pref"):
        users = await filter_recipients_by_pref(users, payload["pref"])
    if users:
        await push_direct.send(db, users, {k: v for k, v in payload.items() if k != "pref"})
    return True


async def _email(to, payload: dict) -> bool:
    from core.util import send_email
    return await send_email(to=str(to), subject=payload["subject"], html=payload["html"])


SENDERS.update(push=_push, email=_email)


async def drain(limit: int = BATCH) -> int:
    """Send what is due; returns how many were sent."""
    now = _now()
    due = await db[COLL].find(
        {"status": "pending", "next_at": {"$lte": now.isoformat()},
         "$or": [{"lease_until": None}, {"lease_until": {"$lt": now.isoformat()}}]}, {"_id": 0},
    ).sort("next_at", 1).to_list(limit)
    sent = 0
    for row in due:
        token = uuid.uuid4().hex
        claim = await db[COLL].update_one(
            {"id": row["id"], "status": "pending", "lease_token": row.get("lease_token")},
            {"$set": {"lease_token": token, "lease_until": (now + timedelta(seconds=LEASE_S)).isoformat()},
             "$inc": {"attempts": 1}})
        if not claim.modified_count:
            continue  # another worker has it
        ok, error = False, None
        try:
            sender = SENDERS.get(row["channel"])
            if sender is None:
                raise RuntimeError(f"no sender for channel {row['channel']!r}")
            ok = bool(await sender(row["to"], row["payload"]))
        except Exception as e:  # noqa: BLE001 - any failure is retried
            error = f"{type(e).__name__}: {e}"[:300]
        attempts = int(row.get("attempts") or 0) + 1
        if ok:
            update = {"status": "sent", "sent_at": _now().isoformat(), "lease_until": None}
            sent += 1
        elif attempts >= MAX_ATTEMPTS:
            update = {"status": "dead", "dead_at": _now().isoformat(), "lease_until": None, "last_error": error or "sender said no"}
            logger.error("notify_outbox: %s dead after %d attempts: %s", row["id"], attempts, error)
        else:
            wait = min(30 * 2 ** (attempts - 1), 3600)
            update = {"next_at": (_now() + timedelta(seconds=wait)).isoformat(), "lease_until": None,
                      "last_error": error or "sender said no"}
        await db[COLL].update_one({"id": row["id"], "lease_token": token}, {"$set": update})
    return sent


def kick() -> None:
    """Deliver soon after a commit, without waiting for the next sweep (best effort; the sweep is the guarantee)."""
    try:
        task = asyncio.get_running_loop().create_task(drain())
    except RuntimeError:
        return
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


async def run_forever() -> None:
    """The worker, started once at server start (server.py)."""
    while True:
        try:
            await drain()
        except Exception:  # noqa: BLE001 - keep the worker alive
            logger.warning("notify_outbox drain failed", exc_info=True)
        await asyncio.sleep(EVERY_S)
