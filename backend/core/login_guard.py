"""Sign-in limits (SEC-01). Every attempt is a row in `login_failures` (key, address, time, state), held in the
database so every server sees the same counts. An attempt is admitted *before* the password is checked: inside one
transaction, holding a lock on its key and on its address, both caps are checked before inserting the reservation.
Simultaneous attempts on any server queue behind each other and can't slip under the limit. The row is
"pending" while its password is checked and "failed" once it is wrong; both count. A correct password removes the
key's failures and its own pending row only, never another attempt still in flight. A key (an e-mail address, or
"reset:<address>" for password resets) is locked for a while after repeated failures whether or not it has an
account, so a lock reveals nothing about who is registered. An address is capped too, so guessing spread across many
e-mails is limited. Before any of that, each process admits at most MAX_ADMISSIONS attempts a minute, so a flood is
refused without touching the database. Password hashing is deliberately slow, so only a few run at once; the rest
wait at most HASHING_WAIT seconds for a turn, then are told to try again, rather than queueing without end.

Indexes: the look-ups here are equality filters on email, ip, id and state, which the GIN index every docstore table
has on `doc` already serves; the time-to-live index keeps the table to two windows of rows."""
from __future__ import annotations

import asyncio
import contextlib
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

import docstore
from core import scale_store, shared_limits
from core.config import logger
from core.db import db

WINDOW = timedelta(minutes=15)
MAX_PER_EMAIL = 5  # attempts per key within WINDOW; the next is refused until the oldest ages out
MAX_PER_IP = 20  # attempts per address within WINDOW
MAX_HASHING = 8  # bcrypt checks running at once (each is ~0.25 s of CPU at cost 12)
HASHING_WAIT = 5  # seconds an attempt waits for a hashing turn before it is refused
MAX_ADMISSIONS = 200  # attempts admitted per process per minute, all keys together
MAX_NOTICES = 50  # lock e-mails waiting to be sent; beyond that they are logged and dropped
LOCKED = "Too many sign-in attempts. Try again in 15 minutes, or reset your password."
BUSY = "TradeApp is busy checking sign-ins. Try again in a few seconds."

_indexed_for = None  # the database the indexes were created in (once per process and database)
_per_loop: dict = {}  # the event loop's semaphore, admissions and index lock (one loop per process in production)
_notices: set = set()


def _loop_state() -> dict:
    loop = asyncio.get_running_loop()
    if loop not in _per_loop:
        _per_loop.clear()
        _per_loop[loop] = {"sem": asyncio.Semaphore(MAX_HASHING), "admitted": deque(), "ready": asyncio.Lock()}
    return _per_loop[loop]


async def _ready() -> None:
    """The time-to-live and unique indexes, created once (not on every attempt). One request creates them while any
    others arriving at the same moment wait: Postgres can refuse simultaneous CREATE INDEX IF NOT EXISTS."""
    global _indexed_for
    if _indexed_for is db:
        return
    async with _loop_state()["ready"]:
        if _indexed_for is not db:
            # Tables first, outside any transaction: created inside reserve()'s transaction they would need a second
            # pooled connection, and a burst holding the pool while queued on one lock would wait forever (#74).
            await docstore.prepare(db, ("login_failures", "login_lock_notices"))
            await db.login_failures.create_index("at", expireAfterSeconds=int(WINDOW.total_seconds()) * 2)
            await db.login_lock_notices.create_index("id", unique=True)
            await db.login_lock_notices.create_index("at", expireAfterSeconds=int(WINDOW.total_seconds()) * 2)
            _indexed_for = db


@contextlib.asynccontextmanager
async def hashing():
    """A turn at password hashing: at most MAX_HASHING at once, and at most HASHING_WAIT seconds' wait (429)."""
    sem = _loop_state()["sem"]
    try:
        await asyncio.wait_for(sem.acquire(), HASHING_WAIT)
    except asyncio.TimeoutError:
        raise HTTPException(429, BUSY)
    try:
        yield
    finally:
        sem.release()


def _admit() -> None:
    """This process's cap on attempts a minute, checked before the database is touched."""
    admitted, now = _loop_state()["admitted"], time.monotonic()
    while admitted and now - admitted[0] >= 60:
        admitted.popleft()
    if len(admitted) >= MAX_ADMISSIONS:
        raise HTTPException(429, BUSY)
    admitted.append(now)


async def _count(**match) -> int:
    since = datetime.now(timezone.utc) - WINDOW
    return await db.login_failures.count_documents({**match, "at": {"$gte": since}})


async def reserve(key: str, ip: str) -> str:
    async with reservation(key, ip) as attempt:
        return attempt


@contextlib.asynccontextmanager
async def reservation(key: str, ip: str, *, passkey: bool = False):
    """Admit this attempt as a pending row and return its id; over a limit, refused (429) and nothing is kept.
    Key lock before address lock, always, so two attempts can't wait on each other. An IPv6 address counts as its
    network (governance.limit_ip), whoever calls."""
    from governance import limit_ip
    ip = limit_ip(ip)
    if scale_store.enabled():
        if not await shared_limits.login(MAX_ADMISSIONS):
            raise HTTPException(429, BUSY)
    else:
        _admit()
    if passkey:
        from core import mfa
        # Never initialise a collection inside the admission transaction.
        await mfa._ready()
    await _ready()
    attempt = uuid.uuid4().hex
    async with docstore.transaction(db):
        conn = docstore._TX_CONN.get()
        # Acquire in the same order as before, in one trip. The next statement MUST
        # get a fresh READ COMMITTED snapshot after both locks have been granted.
        await conn.execute("""WITH first_lock AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtext($1)))
            SELECT pg_advisory_xact_lock(hashtext($2)) FROM first_lock""", "login:" + key, "login-ip:" + ip)
        now = datetime.now(timezone.utc)
        # One snapshot for both caps, including other pending attempts. Test before
        # inserting our row so a refusal needs no write. Dates are BSON $date strings.
        # Passkey prompts count as unfinished failures immediately. Publish the
        # reservation and one-shot challenge together or roll back both.
        doc = {"_id": docstore.ObjectId(), "id": attempt, "email": key, "ip": ip,
               "state": "failed" if passkey else "pending", "at": now}
        raw = docstore._dump(doc)
        # Preserve the fresh post-lock snapshot. The caps and conditional write
        # now share it, and a refusal leaves no reservation or audit event.
        inserted = await conn.fetchval(f"""
            INSERT INTO {db.login_failures._tbl} (_id, raw, doc)
            SELECT $4::text, $5::text, $6::jsonb
            FROM {db.login_failures._tbl}
            WHERE (doc @> jsonb_build_object('email', $1::text) OR doc @> jsonb_build_object('ip', $2::text))
              AND (doc #>> '{{at,$date}}')::timestamptz >= $3
            HAVING count(*) FILTER (WHERE doc->>'email' = $1) < $7
               AND count(*) FILTER (WHERE doc->>'ip' = $2) < $8
            RETURNING 1""", key, ip, now - WINDOW, docstore._key(doc["_id"]), raw, docstore._jsonb_text(raw),
                                       MAX_PER_EMAIL, MAX_PER_IP)
        if not inserted:
            raise HTTPException(429, LOCKED)
        await db.login_failures._record(conn, "insert", [(None, doc)])
        yield attempt


async def failed(key: str, ip: str, user: dict | None, attempt: str | None = None,
                 notify_email: str | None = None) -> None:
    """The reserved attempt becomes a failure. On reaching the limit, the owner is told once per window, at
    `notify_email` (the account's address) when the key isn't one, such as "mfa:<user id>"."""
    if attempt:
        await db.login_failures.update_one({"id": attempt}, {"$set": {"state": "failed"}})
    if not user or await _count(email=key) < MAX_PER_EMAIL:
        return
    email = notify_email or key
    bucket = int(datetime.now(timezone.utc).timestamp() // WINDOW.total_seconds())
    try:  # the unique notice id makes "once per window" hold however many requests race here
        await db.login_lock_notices.insert_one({"id": f"{key}:{bucket}", "at": datetime.now(timezone.utc)})
    except DuplicateKeyError:
        return  # another request in this window has already recorded the lock and told the owner
    except Exception:
        # The notice row couldn't be stored (a timeout, the database down). The lock is still real: record and
        # tell the owner anyway (#287). At worst the owner is told twice in one window.
        logger.exception("login_guard: lock notice row not stored; recording the lock anyway")
    import governance
    await governance.record("auth.locked", "Sign-in locked after repeated failures", entity_type="users",
                            entity_id=user.get("id"), details={"email": email, "ip": ip})
    if len(_notices) >= MAX_NOTICES:
        logger.warning("login_guard: lock notice for user %s not sent (queue full)", user.get("id"))
        return
    task = asyncio.ensure_future(_tell_owner(email))  # never makes the sign-in response wait on e-mail
    _notices.add(task)
    task.add_done_callback(_notices.discard)


async def done(attempt: str) -> None:
    """Withdraw one reserved attempt (it succeeded, or never got to check a password)."""
    # The random reservation id identifies one unaudited, temporary row.
    async with docstore._acquire(await db.login_failures._conn_pool()) as conn:
        await conn.execute(f"""DELETE FROM {db.login_failures._tbl}
            WHERE doc @> jsonb_build_object('id', $1::text)""", attempt)


async def clear_sign_in(email: str, user_id: str, attempt: str | None = None, *, connection=None,
                        passkey_ip: str | None = None) -> None:
    """After successful issuance clear both failure buckets in one write, preserving concurrent attempts."""
    checkout = (contextlib.nullcontext(connection) if connection is not None
                else docstore._acquire(await db.login_failures._conn_pool()))
    async with checkout as conn:
        await conn.execute(
            f"""DELETE FROM {db.login_failures._tbl}
            WHERE ((doc @> jsonb_build_object('email', $1::text) OR doc @> jsonb_build_object('email', $2::text)
                    OR ($4::text IS NOT NULL AND doc @> jsonb_build_object('email', $4::text)))
                   AND doc->>'state' IS DISTINCT FROM 'pending')
               OR ($3::text IS NOT NULL AND doc @> jsonb_build_object('id', $3::text))""",
            email, f"mfa:{user_id}", attempt, f"passkey:{passkey_ip}" if passkey_ip else None)


async def clear(key: str, attempt: str | None = None) -> None:
    """The key's failures, and the caller's own attempt. Other attempts still in flight keep counting."""
    await db.login_failures.delete_many({"email": key, "state": {"$ne": "pending"}})
    if attempt:
        await done(attempt)


async def _tell_owner(email: str) -> None:
    from core.util import send_email
    html = ("<p>Someone tried to sign in to your TradeApp account with the wrong password several times, so sign-in "
            "is paused for 15 minutes.</p><p>If this was you, wait and try again, or reset your password. If it "
            "wasn't, reset your password now and tell TradeApp.</p>")
    if not await send_email(to=email, subject="TradeApp sign-in paused", html=html):
        logger.warning("login_guard: lock notice e-mail not sent")
