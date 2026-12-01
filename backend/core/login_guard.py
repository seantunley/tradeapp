"""Sign-in limits (SEC-01). Every attempt is a row in `login_failures` (key, address, time), held in the database so
every server sees the same counts. An attempt is recorded *before* the password is checked and only then counted, so
a burst of simultaneous attempts sees itself and can't slip under the limit; a correct password removes the key's
rows. A key (an e-mail address, or "reset:<address>" for password resets) is locked for a while after repeated
failures whether or not it has an account, so a lock reveals nothing about who is registered. An address is capped
too, so guessing spread across many e-mails is limited. Password hashing is deliberately slow, so only a few run at
once; the rest wait their turn instead of starving the server."""
from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

from core.config import logger
from core.db import db

WINDOW = timedelta(minutes=15)
MAX_PER_EMAIL = 5  # attempts per key within WINDOW; the next is refused until the oldest ages out
MAX_PER_IP = 20  # attempts per address within WINDOW
MAX_HASHING = 8  # bcrypt checks running at once (each is ~0.25 s of CPU at cost 12)
MAX_NOTICES = 50  # lock e-mails waiting to be sent; beyond that they are logged and dropped
LOCKED = "Too many sign-in attempts. Try again in 15 minutes, or reset your password."

_indexed_for = None  # the database the indexes were created in (once per process and database)
_hashing: dict = {}
_notices: set = set()


_ready_lock: dict = {}


async def _ready() -> None:
    """The time-to-live and unique indexes, created once (not on every attempt). One request creates them while any
    others arriving at the same moment wait: Postgres can refuse simultaneous CREATE INDEX IF NOT EXISTS."""
    global _indexed_for
    if _indexed_for is db:
        return
    loop = asyncio.get_running_loop()
    if loop not in _ready_lock:
        _ready_lock.clear()
        _ready_lock[loop] = asyncio.Lock()
    async with _ready_lock[loop]:
        if _indexed_for is not db:
            await db.login_failures.create_index("at", expireAfterSeconds=int(WINDOW.total_seconds()) * 2)
            await db.login_lock_notices.create_index("id", unique=True)
            await db.login_lock_notices.create_index("at", expireAfterSeconds=int(WINDOW.total_seconds()) * 2)
            _indexed_for = db


def hashing() -> asyncio.Semaphore:
    """Bounds concurrent password hashing (one semaphore per event loop)."""
    loop = asyncio.get_running_loop()
    if loop not in _hashing:
        _hashing.clear()
        _hashing[loop] = asyncio.Semaphore(MAX_HASHING)
    return _hashing[loop]


async def _count(**match) -> int:
    since = datetime.now(timezone.utc) - WINDOW
    return await db.login_failures.count_documents({**match, "at": {"$gte": since}})


async def reserve(key: str, ip: str) -> str:
    """Record this attempt, then count. Over the limit, the attempt is withdrawn and refused (429)."""
    await _ready()
    attempt = uuid.uuid4().hex
    await db.login_failures.insert_one({"id": attempt, "email": key, "ip": ip, "at": datetime.now(timezone.utc)})
    if await _count(email=key) > MAX_PER_EMAIL or await _count(ip=ip) > MAX_PER_IP:
        await db.login_failures.delete_one({"id": attempt})
        raise HTTPException(429, LOCKED)
    return attempt


async def failed(key: str, ip: str, user: dict | None) -> None:
    """The reserved attempt stays as a failure. On reaching the limit, the owner is told once per window."""
    if not user or await _count(email=key) < MAX_PER_EMAIL:
        return
    email = user.get("email") or key  # the key may be "mfa:<user id>"; the notice goes to the account's address
    bucket = int(datetime.now(timezone.utc).timestamp() // WINDOW.total_seconds())
    try:  # the unique notice id makes "once per window" hold however many requests race here
        await db.login_lock_notices.insert_one({"id": f"{key}:{bucket}", "at": datetime.now(timezone.utc)})
    except Exception:
        return
    import governance
    await governance.record("auth.locked", "Sign-in locked after repeated failures", entity_type="users",
                            entity_id=user.get("id"), details={"email": email, "ip": ip})
    if len(_notices) >= MAX_NOTICES:
        logger.warning("login_guard: lock notice for %s not sent (queue full)", email)
        return
    task = asyncio.ensure_future(_tell_owner(email))  # never makes the sign-in response wait on e-mail
    _notices.add(task)
    task.add_done_callback(_notices.discard)


async def clear(key: str) -> None:
    await db.login_failures.delete_many({"email": key})


async def _tell_owner(email: str) -> None:
    from email_direct import resend_configured, send_via_resend
    if not resend_configured():
        return
    html = ("<p>Someone tried to sign in to your TradeAPP account with the wrong password several times, so sign-in "
            "is paused for 15 minutes.</p><p>If this was you, wait and try again, or reset your password. If it "
            "wasn't, reset your password now and tell TradeAPP.</p>")
    try:
        await send_via_resend(to=email, subject="TradeAPP sign-in paused", html=html,
                              from_name=(os.environ.get("EMAIL_FROM_NAME") or "TradeAPP").strip())
    except Exception:
        logger.warning("login_guard: lock notice e-mail failed", exc_info=True)
