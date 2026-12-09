"""
docstore — the MongoDB driver API that TradeAPP's code was written against, stored in PostgreSQL.

Why this exists: the backend (157 endpoints, ~34k lines) talks to its database through Motor's
`db.<collection>.find/update_one/...` API. Porting it to Postgres by rewriting every query would
risk changing behaviour; instead this module implements the same API on top of Postgres, so the
application code is unchanged and every byte of data lives in Postgres.

Storage: one schema per database name, one table per collection:
    seq   bigserial  -- insertion order (Mongo "natural order")
    _id   text PK    -- the document's _id, type-tagged (o:<objectid> / s:<string> / i:<int> / j:<json>)
    raw   text       -- the document as MongoDB Extended JSON, key order preserved exactly
    doc   jsonb      -- the same document, indexed (GIN) so filters are pushed down to SQL

Semantics follow MongoDB for the subset used by this codebase: query operators ($eq $ne $gt $gte
$lt $lte $in $nin $exists $regex $type $size $all $elemMatch $not $or $and $nor), update operators
($set $unset $inc $mul $min $max $push $addToSet $pull $pop $rename $setOnInsert $currentDate),
upserts, projections, sort/skip/limit, distinct, count_documents, find_one_and_update, unique /
partial / sparse / TTL indexes, and aggregation ($match $group $sort $limit $skip $project $unwind
$count). Anything else raises NotImplementedError loudly instead of silently misbehaving.

Every filter is evaluated in Python with Mongo semantics; SQL push-down only narrows the candidate
rows (it is always a superset), so correctness never depends on the SQL translation.
"""
from __future__ import annotations

import asyncio
import contextvars
import contextlib
import hashlib
import inspect
import json
import logging
import os
import re
import time
import weakref
import ssl
import zlib
from typing import Optional
from collections import deque

import asyncpg
from bson import ObjectId
from bson.decimal128 import Decimal128
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.results import DeleteResult, InsertManyResult, InsertOneResult, UpdateResult

from .aggregation import _aggregate
from .query import NUL_ROWS, _match, _pushable_scalar, _Where, not_string, plain_field, string_key
from .updates import _apply_update, _norm_sort, _proj_tree, _project, _sorted, _upsert_seed
from .values import _dump, _eq, _is_num, _jsonb_text, _key, _load, _Unsupported, _values
from .values import _LOAD, _MISSING, _STORE  # noqa: F401  (part of the module's API)


# ----------------------------------------------------------------------------- connection


def _tls_options(url: str = "") -> dict:
    """In production the connection itself verifies the server's certificate and host name (SEC-10), whatever the
    connection string says. A database on this same machine (loopback) never crosses a network, so it is exempt."""
    from urllib.parse import urlsplit
    if os.environ.get("APP_ENV", "production").strip().lower() != "production":
        return {}
    if (urlsplit(url).hostname or "") in ("localhost", "127.0.0.1", "::1"):
        return {}
    context = ssl.create_default_context()  # CERT_REQUIRED and check_hostname
    return {"ssl": context}

def _limits() -> dict:
    """Server-side limits on every pooled connection (#105), so no statement, lock wait or forgotten transaction holds
    a connection without bound. Milliseconds; 0 turns one off (the importer does); empty sends nothing (a pooler that
    refuses start-up settings: set them on the database role instead). Long DDL lifts them for itself (UNBOUNDED)."""
    settings = {"statement_timeout": os.environ.get("DB_STATEMENT_TIMEOUT_MS", "30000"),
                "lock_timeout": os.environ.get("DB_LOCK_TIMEOUT_MS", "10000"),
                "idle_in_transaction_session_timeout": os.environ.get("DB_IDLE_TX_TIMEOUT_MS", "120000")}
    return {"server_settings": {k: str(int(v)) for k, v in settings.items() if v.strip()}}


# Index builds and the start-up lock may legitimately take longer than a request's limits (#105).
UNBOUNDED = "SET LOCAL statement_timeout = 0; SET LOCAL lock_timeout = 0"
# Seconds a request waits for a pooled connection before it is told the database is busy (#105).
ACQUIRE_TIMEOUT = float(os.environ.get("DB_ACQUIRE_TIMEOUT_S", "10"))


class PoolTimeout(Exception):
    """No database connection came free within ACQUIRE_TIMEOUT: the API answers 503, never hangs (#105)."""


_ALL_POOLS: "weakref.WeakSet[_Pool]" = weakref.WeakSet()


async def close_loop_pools() -> None:
    """Close every client's pool for the running loop. A server has one loop for its life; tests and scripts that run
    several loops call this before each loop ends, or the pools the app's shared clients opened in it keep their
    connections until the database refuses new ones ("too many clients")."""
    loop = asyncio.get_running_loop()
    for owner in list(_ALL_POOLS):
        pool = owner._pools.pop(loop, None)
        if pool is not None and not pool.is_closing():
            await pool.close()


class _Pool:
    """One asyncpg pool per event loop (tests and scripts each run their own loop)."""

    def __init__(self, url: str):
        _ALL_POOLS.add(self)
        self.url = url
        # Keyed by the loop object itself (weakly): id(loop) can be reused by a later loop after the
        # first is garbage-collected, which would hand out a pool bound to a dead loop.
        self._pools: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncpg.Pool]" = weakref.WeakKeyDictionary()
        self._locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()

    async def get(self) -> asyncpg.Pool:
        loop = asyncio.get_running_loop()
        pool = self._pools.get(loop)
        if pool is not None and not pool.is_closing():
            return pool
        lock = self._locks.setdefault(loop, asyncio.Lock())
        async with lock:
            pool = self._pools.get(loop)
            if pool is None or pool.is_closing():
                from core.economy import pool_options
                pool = await asyncpg.create_pool(self.url, max_size=int(os.environ.get("DB_POOL_SIZE", "10")),
                                                 **pool_options(), **_tls_options(self.url), **_limits())
                self._pools[loop] = pool
        return pool

    async def close(self):
        current = asyncio.get_running_loop()
        for loop, p in list(self._pools.items()):
            if loop is current:
                await p.close()
            else:
                try:  # a pool from a finished loop can't be awaited from this one; drop its sockets
                    p.terminate()
                except Exception:  # silent-ok: closing a connection that is already gone
                    pass
        self._pools.clear()


def _ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _table_name(collection: str) -> str:
    if re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", collection):
        return collection
    return "c_" + re.sub(r"[^a-z0-9_]", "_", collection.lower())[:40] + f"_{zlib.crc32(collection.encode()):08x}"


def _to_raise(e: Exception) -> Exception:
    if isinstance(e, asyncpg.exceptions.UniqueViolationError):
        return DuplicateKeyError(f"E11000 duplicate key error: {e.detail or e}", 11000)
    return e


# ----------------------------------------------------------------------------- transactions

# The connection of the transaction this task is inside, if any (see transaction()).
_TX_CONN: "contextvars.ContextVar[Optional[asyncpg.Connection]]" = contextvars.ContextVar("docstore_tx", default=None)
_AFTER_COMMIT: "contextvars.ContextVar[Optional[list]]" = contextvars.ContextVar("docstore_after_commit", default=None)


_AFTER_TASKS: set = set()  # after-commit steps started outside a transaction, kept until they finish


def _finished(task) -> None:
    _AFTER_TASKS.discard(task)
    if not task.cancelled() and task.exception() is not None:
        logging.getLogger(__name__).error("An after-commit step failed; the transaction itself is committed",
                                          exc_info=(type(task.exception()), task.exception(), task.exception().__traceback__))


def after_commit(fn) -> None:
    """Call `fn()` once the current transaction has committed, or now outside one; never after a rollback.

    Registered inside a savepoint, it runs only if that savepoint is kept and the outer transaction commits. `fn`
    may be a plain function (a wake-up) or return an awaitable (a write that must follow the change but cannot be
    part of it): after a commit the awaitable is awaited before transaction() returns; called outside a transaction
    it is started as a task. An exception from either kind is logged, never raised: the change is already committed."""
    pending = _AFTER_COMMIT.get()
    if pending is not None:
        pending.append(fn)
        return
    try:
        result = fn()
        if inspect.isawaitable(result):
            task = asyncio.ensure_future(result)
            _AFTER_TASKS.add(task)
            task.add_done_callback(_finished)
    except Exception:
        logging.getLogger(__name__).exception("An after-commit step failed; nothing was waiting on it")


async def _run_committed(callbacks: list) -> None:
    """The transaction has committed and its connection is back in the pool: run what was waiting on it, in order."""
    for fn in callbacks:
        try:
            result = fn()
            if inspect.isawaitable(result):
                await result
        except Exception:
            logging.getLogger(__name__).exception("An after-commit step failed; the transaction itself is committed")


@contextlib.asynccontextmanager
async def _acquire(pool):
    """A connection for one operation: the surrounding transaction's, or a fresh one from the pool."""
    conn = _TX_CONN.get()
    if conn is not None:
        yield conn
    else:
        async with _pooled(pool) as c:
            yield c


@contextlib.asynccontextmanager
async def _pooled(pool):
    """A pooled connection within ACQUIRE_TIMEOUT, else PoolTimeout (a 503), never an endless wait."""
    try:
        conn = await pool.acquire(timeout=ACQUIRE_TIMEOUT)
    except asyncio.TimeoutError:
        raise PoolTimeout(f"no database connection free within {ACQUIRE_TIMEOUT:g} s") from None
    try:
        yield conn
    finally:
        await pool.release(conn)


TABLE_WAIT = 30  # seconds a table created inside a transaction waits for a connection before failing loudly


@contextlib.asynccontextmanager
async def _released(pool, conn):
    """`conn`, acquired from `pool` already, released back to it however the block ends."""
    try:
        yield conn
    finally:
        await pool.release(conn)


async def lock(key: str) -> None:
    """Inside transaction(): take a lock on `key`, held until the transaction ends (two runs of the same job
    queue instead of interleaving)."""
    conn = _TX_CONN.get()
    if conn is None:
        raise RuntimeError("docstore.lock() must be called inside docstore.transaction()")
    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", key)


@contextlib.asynccontextmanager
async def transaction(db: "Database", isolation: Optional[str] = None, lock: Optional[str] = None):
    """Run several writes, across any collections, as one PostgreSQL transaction: all of them (and their audit
    entries) commit together or none do. Nested use becomes a savepoint (and keeps its parent's isolation).

        async with docstore.transaction(db):
            await db.invoices.update_one(...)
            await db.payments.insert_one(...)

    isolation="repeatable_read": every read sees one snapshot, and a write to a row another transaction changed
    after it raises asyncpg's SerializationError (the caller retries). Default: READ COMMITTED.
    lock: lock(key) held for the whole transaction, taken by its FIRST statement, so its snapshot never predates the
    lock: when the key is busy, that attempt is rolled back, the transaction waits (at most LOCK_WAIT seconds) for the
    holder to finish, and starts again. Transaction-scoped only: nothing outlives the transaction, so it is safe
    behind a transaction-mode pooler (Neon's pooled endpoint, PgBouncer).
    Don't start concurrent tasks inside the block: they would share its one connection."""
    outer = _TX_CONN.get()
    if outer is not None:
        # A savepoint keeps its own after_commit callbacks and hands them to its parent only once it is released:
        # rolled back (even if the caller catches the error and commits the rest), they never run.
        parent, mine = _AFTER_COMMIT.get(), []
        hooks = _AFTER_COMMIT.set(mine)
        try:
            async with outer.transaction():
                if lock is not None:
                    await outer.execute("SELECT pg_advisory_xact_lock(hashtext($1))", lock)
                yield
        finally:
            _AFTER_COMMIT.reset(hooks)
        if parent is not None:
            parent.extend(mine)
        else:  # a connection set by hand (scripts/import_mongo_export.py), not by transaction(): nothing to wait for
            for fn in mine:
                after_commit(fn)
        return
    pool = await db.client._pool.get()
    await db._ensure_schema(pool)
    committed: list = []  # after_commit callbacks, run only once the transaction has committed
    async with _pooled(pool) as conn:
        tx = await _start_locked(conn, isolation, lock)
        token, hooks = _TX_CONN.set(conn), _AFTER_COMMIT.set(committed)
        try:
            yield
        except BaseException:
            try:
                await tx.rollback()
            except Exception:  # a broken connection: the pool discards it, and the transaction with it
                logging.getLogger(__name__).warning("Transaction rollback failed", exc_info=True)
            raise
        else:
            await tx.commit()
        finally:
            _TX_CONN.reset(token)
            _AFTER_COMMIT.reset(hooks)
    await _run_committed(committed)


LOCK_WAIT = 60  # seconds transaction(lock=...) waits for a busy lock before giving up with TimeoutError


async def _start_locked(conn, isolation: Optional[str], key: Optional[str]):
    """A started transaction on `conn`; with `key`, one whose first statement took lock(key). A try that finds the key
    busy is rolled back (its snapshot would predate the holder's commit), then a short transaction waits for the
    holder (bounded by lock_timeout) and releases the key again at once, and the next try starts afresh."""
    deadline = time.monotonic() + LOCK_WAIT
    while True:
        tx = conn.transaction(isolation=isolation)
        await tx.start()
        try:
            if key is None or await conn.fetchval("SELECT pg_try_advisory_xact_lock(hashtext($1))", key):
                return tx
        except BaseException:
            await tx.rollback()
            raise
        await tx.rollback()
        left_ms = int((deadline - time.monotonic()) * 1000)
        busy = TimeoutError(f"docstore: lock {key!r} still busy after {LOCK_WAIT} s")
        if left_ms <= 0:
            raise busy
        try:
            async with conn.transaction():
                await conn.execute(f"SET LOCAL lock_timeout = {left_ms}")  # an int: safe to format
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", key)
        except asyncpg.exceptions.LockNotAvailableError:
            raise busy from None


async def prepare(db: "Database", names) -> None:
    """Create these collections' tables now, before a transaction: a collection's first use in a process otherwise
    takes a second pooled connection for it, which a transaction holding the last one would wait on forever."""
    for name in names:
        await db[name]._conn_pool()


async def read_together(db: "Database", reads: list[tuple[str, dict]]) -> list[list[dict]]:
    """The documents matching each (collection, filter), all read in ONE SQL statement, so every list reflects the
    same committed state: PostgreSQL gives a statement one snapshot, even at READ COMMITTED. It runs on the caller's
    transaction connection when there is one, so it never needs a second connection (#37 RR-22). As everywhere,
    SQL only narrows the rows; every document is re-checked with Mongo semantics in Python."""
    colls = [db[name] for name, _ in reads]
    for c in colls:
        pool = await c._conn_pool()
    w = _Where()  # one builder for every part, so the $n placeholders stay distinct
    parts = []
    for i, (c, (_, flt)) in enumerate(zip(colls, reads)):
        where = w.filter(flt)
        parts.append(f"SELECT {i} AS part, seq, raw FROM {c._tbl}" + (f" WHERE {where}" if where else ""))
    async with _acquire(pool) as conn:
        rows = await conn.fetch(" UNION ALL ".join(parts) + " ORDER BY part, seq", *w.args)
    out: list[list[dict]] = [[] for _ in reads]
    for r in rows:
        d = _load(r["raw"])
        if _match(d, reads[r["part"]][1]):
            out[r["part"]].append(d)
    return out


# ----------------------------------------------------------------------------- projection push-down

# Rows read whole even under a projection: a NUL (jsonb dropped it) or a number in exponent form (jsonb would print
# 1e+20 as an integer). Both are rare; for every other row `doc` holds exactly the values `raw` does. A JSON number
# always follows ':', ',' or '[' (json_util writes a space after the first two), and base64 never holds any of them,
# so photo text can't match: "<digit>e<digit>" alone matched hundreds of times in one photo (#177 review). Text in
# another string that happens to look like ": 1e5" only costs a whole-row read, never a wrong value.
def _raw_only_sql(raw: str) -> str:
    """The check on `raw` (the column, or NEW.raw in the trigger)."""
    return rf"position(chr(92) || 'u0000' in {raw}) > 0 OR {raw} ~ '[,:[][[:space:]]*-?[0-9]+(\.[0-9]+)?[eE][-+]?[0-9]'"


_RAW_ONLY = _raw_only_sql("raw")
# #549: a trigger works the check out on every insert and update, whoever writes (this code, an older release still
# running during a deploy or after a rollback, the importer, plain SQL), and stores it in `raw_only`, so a read no
# longer scans every row's whole text. A row written before the trigger existed has NULL there and reads fall back to
# _RAW_ONLY until backfill_raw_only() sets it. The function lives in its own schema, so dropping or moving a
# database's schema (tests, the importer) never takes it from another table; a new rule gets a new name, never a
# replace under running triggers.
_RAW_ONLY_FN = "docstore_internal.raw_only_v1"
# #596: the flags count only while that trigger has set every one of them; a write made while it was disabled, or
# while it or its function was replaced, can leave a stale one. The trigger counts when it is there, enabled ALWAYS
# ('A': it fires in replica sessions too, session_replication_role = replica) and calls _RAW_ONLY_FN. Disabling,
# re-enabling or replacing the trigger writes a new version of its pg_trigger row, and CREATE OR REPLACE FUNCTION one
# of its pg_proc row (same OID), each with a new xmin. backfill_raw_only() marks the column with both xmins it
# recomputed the flags under ('backfilled <trigger xmin> <function xmin>'), and every projected read checks, in its own
# statement and snapshot (_trusted_sql), that the trigger counts and the mark still matches; otherwise it works the
# check out from `raw`, and the next backfill recomputes every flag and marks the table again. The trigger and the
# function must also be exactly docstore's (shape, language, settings, and the body's md5): one replaced in place by
# something else never counts, so a backfill never marks flags a wrong rule set.
_RAW_ONLY_SRC = f" BEGIN NEW.raw_only := {_raw_only_sql('NEW.raw')}; RETURN NEW; END "
_TRIGGER_OK = (
    "t.tgname = 'docstore_raw_only' AND t.tgenabled = 'A' "
    "AND t.tgtype = 23 AND t.tgqual IS NULL AND t.tgnargs = 0 AND cardinality(t.tgattr::int2[]) = 0 "  # BEFORE INSERT
    f"AND t.tgfoid = to_regprocedure('{_RAW_ONLY_FN}()')::oid AND p.oid = t.tgfoid "  # OR UPDATE, FOR EACH ROW, plain
    "AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND p.proconfig IS NULL "
    f"AND md5(p.prosrc) = '{hashlib.md5(_RAW_ONLY_SRC.encode(), usedforsecurity=False).hexdigest()}'")
RAW_ONLY_WAIT_S = 30  # how long a backfill waits for writes already in flight before leaving the tables to next start


def _trusted_sql(rel: str) -> str:
    """SQL: may the raw_only flags of table `rel` (an oid or regclass expression) be used now (#596)? Uncorrelated, so
    in a read Postgres works it out once per statement (an InitPlan), from the catalogue as that statement sees it."""
    return ("EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_trigger t ON t.tgrelid = a.attrelid "
            f"JOIN pg_proc p ON p.oid = t.tgfoid WHERE a.attrelid = {rel} AND a.attname = 'raw_only' "
            f"AND NOT a.attisdropped AND {_TRIGGER_OK} "
            "AND col_description(a.attrelid, a.attnum) = 'backfilled ' || t.xmin::text || ' ' || p.xmin::text)")


async def _add_raw_only(conn, tbl: str) -> None:
    """Inside a transaction: give `tbl` its `raw_only` column (nullable, no default: Postgres only changes the
    catalogue, no table rewrite) and its trigger, enabled ALWAYS, in one commit. Each is looked up first, because ALTER
    TABLE and CREATE TRIGGER lock the table even when there is nothing to do. A trigger someone disabled ('D') or set
    to replica-only ('R') is left as it is: reads don't use the flags until it is enabled ALWAYS again."""
    if not await conn.fetchval("SELECT to_regprocedure($1::text)", _RAW_ONLY_FN + "()"):
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext('docstore_internal'))")
        await conn.execute("CREATE SCHEMA IF NOT EXISTS docstore_internal")
        await conn.execute(f"CREATE OR REPLACE FUNCTION {_RAW_ONLY_FN}() RETURNS trigger LANGUAGE plpgsql "
                           f"AS $f${_RAW_ONLY_SRC}$f$")
    if not await conn.fetchval("SELECT 1 FROM pg_attribute WHERE attrelid = $1::text::regclass AND attname = 'raw_only' "
                               "AND NOT attisdropped", tbl):
        await conn.execute(f"ALTER TABLE {tbl} ADD COLUMN IF NOT EXISTS raw_only boolean")
    enabled = await conn.fetchval("SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = $1::text::regclass "
                                  "AND tgname = 'docstore_raw_only'", tbl)
    if enabled is None:
        await conn.execute(f"CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON {tbl} "
                           f"FOR EACH ROW EXECUTE FUNCTION {_RAW_ONLY_FN}()")
    if enabled in (None, "O"):  # 'O', as made before #596, skips writes in replica sessions
        await conn.execute(f"ALTER TABLE {tbl} ENABLE ALWAYS TRIGGER docstore_raw_only")


async def _raw_only_mark(conn, tbl: str) -> tuple[Optional[str], bool]:
    """One catalogue lookup (#596): the mark a backfill under `tbl`'s trigger and function as they are now would give
    the column (None when the trigger doesn't count, _TRIGGER_OK), and whether the column is there at all (when it
    isn't, no SQL may name it)."""
    row = await conn.fetchrow(
        "SELECT (SELECT ARRAY[t.xmin::text, p.xmin::text] FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid "
        f"WHERE t.tgrelid = a.attrelid AND {_TRIGGER_OK}) AS xmins FROM pg_attribute a "
        "WHERE a.attrelid = $1::text::regclass AND a.attname = 'raw_only' AND NOT a.attisdropped", tbl)
    if row is None:
        return None, False
    xmins = row["xmins"]
    return (None if xmins is None else f"backfilled {int(xmins[0])} {int(xmins[1])}"), True


async def backfill_raw_only(db: "Database", batch: int = 50) -> int:
    """Recompute `raw_only` on every table whose flags reads can't use now (#549, #596, _trusted_sql): rows from before
    the trigger existed, or written while it or its function was disabled or replaced. `batch` rows per statement so
    no lock or statement runs long; returns the rows changed. Every flag is checked against _RAW_ONLY worked out here
    in SQL, not by the trigger, and the table is marked (reads use the flags, later start-ups skip it) only when all
    of them agree. Speed only: until then reads work the check out from `raw`. Anything that stops a table being
    marked is logged and tried again at the next start."""
    log = logging.getLogger(__name__)
    pool = await db.client._pool.get()
    await db._ensure_schema(pool)
    done = 0
    async with _pooled(pool) as conn:
        tables = [r["relname"] for r in await conn.fetch(
            "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'raw' AND NOT a.attisdropped "
            f"WHERE n.nspname = $1 AND c.relkind = 'r' AND NOT {_trusted_sql('c.oid')} ORDER BY 1",
            db._schema)]
        marks = {}
        for name in tables:
            tbl = f"{_ident(db._schema)}.{_ident(name)}"
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", tbl)  # as _conn_pool
                await _add_raw_only(conn, tbl)
                # Taken before the pass: if the trigger or function changes during it, the mark no longer matches.
                mark, _ = await _raw_only_mark(conn, tbl)
            for coll in list(db._collections.values()):
                if coll._tbl == tbl:
                    coll._has_raw_only = True  # the column is there now, so reads may name it
            if mark is None:
                log.warning("docstore: the raw_only trigger on %s or its function is not docstore's as it should be "
                            "(enabled ALWAYS, unchanged); reads work the check out from each row's text until it is", tbl)
            else:
                marks[tbl] = mark
        if not marks:
            return 0
        # Writes already in flight finish first: one made under a function since replaced (no table lock stops it,
        # unlike a trigger change) could otherwise commit after the pass had gone by. Only transactions that write
        # count; reads never delay this. It holds no lock, only this connection, and for RAW_ONLY_WAIT_S at most.
        # The horizon is a transaction ID this connection takes and commits at once: every write that began before
        # has a lower one, and with this one committed, a snapshot lists each still open (a snapshot's own xmax would
        # miss one newer than the last commit).
        horizon = await conn.fetchval("SELECT pg_current_xact_id()::text")
        deadline = time.monotonic() + RAW_ONLY_WAIT_S
        while await conn.fetchval("SELECT pg_snapshot_xmin(pg_current_snapshot()) < $1::text::xid8", horizon):
            if time.monotonic() > deadline:
                log.warning("docstore: writes begun before the raw_only backfill were still open after %s s; %d "
                            "table(s) not marked this start (reads work the check out from each row's text), tried "
                            "again next start", RAW_ONLY_WAIT_S, len(marks))
                return 0
            await asyncio.sleep(0.2)
        for tbl, mark in marks.items():
            last, wrong = 0, 0
            while True:  # every row checked, a window of `batch` at a time; only stale flags are written
                row = await conn.fetchrow(
                    f"WITH w AS (SELECT seq FROM {tbl} WHERE seq > $1 ORDER BY seq LIMIT $2), "
                    f"u AS (UPDATE {tbl} SET raw_only = ({_RAW_ONLY}) WHERE seq IN (SELECT seq FROM w) "
                    f"AND raw_only IS DISTINCT FROM ({_RAW_ONLY}) "
                    f"RETURNING raw_only IS DISTINCT FROM ({_RAW_ONLY}) AS wrong) "  # as stored, after the trigger
                    "SELECT (SELECT count(*) FROM w) AS n, (SELECT max(seq) FROM w) AS last, "
                    "(SELECT count(*) FROM u) AS set, (SELECT count(*) FROM u WHERE wrong) AS wrong",
                    last, batch)
                done += row["set"]
                wrong += row["wrong"]
                if row["n"] < batch:
                    break
                last = row["last"]
            if wrong:
                log.warning("docstore: %d raw_only flag(s) on %s came out different from the check after the "
                            "backfill set them; the table is not marked and reads work the check out from each row's "
                            "text", wrong, tbl)
                continue
            await conn.execute(f"COMMENT ON COLUMN {tbl}.raw_only IS '{mark}'")
    return done


def _filter_paths(flt) -> set:
    """The fields a filter reads, as paths (rows are re-checked with _match in Python, so these must be kept)."""
    out: set = set()
    if isinstance(flt, dict):
        for k, v in flt.items():
            if k == "$derived":  # the field and the fields it is checked against (#556)
                out |= {v["field"], *v["depends"]}
            elif k.startswith("$"):
                for sub in v if isinstance(v, list) else [v]:
                    out |= _filter_paths(sub)
            else:
                out.add(k)
    return out


def _trim_sql(val: str, tree: dict, args: list, depth: int = 0) -> str:
    """`val`, a jsonb object, with only the keys in `tree` (_proj_tree). A key with a subtree is trimmed the same way
    when its value is an object; an array or anything else is kept whole and _project finishes it (#550)."""
    e = f"e{depth}"
    args.append(sorted(tree))
    keys = f"${len(args)}::text[]"
    value = f"{e}.value"
    whens = []
    for k, sub in sorted((k, t) for k, t in tree.items() if t is not True):
        args.append(k)
        whens.append(f"WHEN ${len(args)}::text THEN CASE WHEN jsonb_typeof({e}.value) = 'object' THEN "
                     f"{_trim_sql(f'{e}.value', sub, args, depth + 1)} ELSE {e}.value END")
    if whens:
        value = f"CASE {e}.key {' '.join(whens)} ELSE {e}.value END"
    return (f"(SELECT coalesce(jsonb_object_agg({e}.key, {value}), '{{}}'::jsonb) FROM jsonb_each({val}) {e} "
            f"WHERE {e}.key = ANY({keys}))")


def _read_col(proj, flt, sort, args: list, tbl: Optional[str] = None) -> str:
    """The SQL column a find() reads (#160): `raw`, or under a projection the document already trimmed in Postgres,
    so excluded fields (photos, stored PDFs, nested ones such as reports.kredo_cartrust.pdf_b64, #549) never leave
    the database; an inclusion of a nested path ("reports.x.y") keeps only that path (#550). Paths the filter or sort
    read are always kept, and _project still runs on the result, so callers get the same values (key order follows
    jsonb). Rows flagged raw_only (or not yet flagged and matching _RAW_ONLY) are read whole when table `tbl`'s flags
    can be used, which the statement checks itself (_trusted_sql, #596); otherwise, or with no `tbl` (its raw_only
    column couldn't be added yet, #594), the check is worked out from `raw` alone, as before #549."""
    if not isinstance(proj, dict) or any(isinstance(v, dict) for v in proj.values()):
        return "raw"
    fields = {k: bool(v) for k, v in proj.items() if k != "_id"}
    read = _filter_paths(flt) | {p for p, _ in sort or ()} | {"_id"}
    if any(fields.values()):
        trimmed = _trim_sql("doc", _proj_tree(sorted({k for k, v in fields.items() if v} | read)), args)
    else:
        # an excluded path stays when a path the filter or sort reads is it, inside it or above it
        drop = sorted(k for k in fields if not any(r == k or r.startswith(k + ".") or k.startswith(r + ".")
                                                   for r in read))
        # A nested path is deleted with #- only when every part is a plain name (#- reads a number as an array index,
        # Mongo a field name) and, row by row, only where every step above it is an object: through an array #-
        # fails, so that row keeps the field and _project removes it in Python.
        paths = [k.split(".") for k in drop if "." in k and all(plain_field(p) for p in k.split("."))]
        drop = [k for k in drop if "." not in k]
        if not drop and not paths:
            return "raw"
        trimmed = "doc"
        if drop:
            args.append(drop)
            trimmed = f"({trimmed} - ${len(args)}::text[])"
        for p in paths:
            args.append(p)
            n = f"${len(args)}::text[]"
            objects = " AND ".join(f"jsonb_typeof(doc #> ({n})[1:{i}]) = 'object'" for i in range(1, len(p)))
            trimmed = f"({trimmed} #- CASE WHEN {objects} THEN {n} ELSE '{{}}'::text[] END)"  # {}: deletes nothing
    return f"CASE WHEN {_read_whole_sql(tbl, args)} THEN raw ELSE {trimmed}::text END AS raw"


def _read_whole_sql(tbl: Optional[str], args: list) -> str:
    """SQL: is this row one whose `doc` may differ from `raw` (a NUL, a number in exponent form), so it must be read
    whole? Table `tbl`'s raw_only flags are used only when the statement itself finds them trustworthy (_trusted_sql,
    #596); otherwise, or with no `tbl`, the check is worked out from `raw`. Projections (_read_col) and `$derived`
    filters (#556) decide it the same way."""
    whole = f"({_RAW_ONLY})"
    if tbl is not None:
        args.append(tbl)
        trusted = _trusted_sql(f"${len(args)}::text::regclass")
        whole = f"CASE WHEN (SELECT {trusted}) THEN coalesce(raw_only, {_RAW_ONLY}) ELSE {whole} END"
    return whole


# ----------------------------------------------------------------------------- cursors

class Cursor:
    def __init__(self, coll: "Collection", flt, projection, sort=None, skip=0, limit=0):
        self._c, self._flt, self._proj = coll, flt, projection
        self._sort = _norm_sort(sort)
        self._skip, self._limit = skip or 0, limit or 0
        self._buf: list | None = None

    def sort(self, key_or_list, direction=None):
        self._sort = _norm_sort(key_or_list, direction)
        return self

    def skip(self, n: int):
        self._skip = n
        return self

    def limit(self, n: int):
        self._limit = abs(n)
        return self

    def batch_size(self, _n):
        return self

    async def _docs(self) -> list:
        if self._limit and not self._sort:
            # Only the first skip+limit matches are needed: read in insertion-order batches and stop early.
            docs = (await self._c._first_matches(self._flt, self._skip + self._limit, self._proj))[self._skip:]
            return [_project(d, self._proj) for d in docs]
        if self._limit:
            docs = await self._c._sorted_matches(self._flt, self._sort, self._skip + self._limit, self._proj)
            if docs is not None:
                return [_project(d, self._proj) for d in docs[self._skip:]]
        docs = [d for _, d in await self._c._select(self._flt, proj=self._proj, sort=self._sort)]
        if self._sort:
            docs = _sorted(docs, self._sort)
        docs = docs[self._skip:]
        if self._limit:
            docs = docs[: self._limit]
        return [_project(d, self._proj) for d in docs]

    async def _run(self) -> deque:
        if self._buf is None:
            self._buf = deque(await self._docs())
        return self._buf

    async def to_list(self, length=None):
        buf = await self._run()
        n = len(buf) if length is None else min(length, len(buf))
        return [buf.popleft() for _ in range(n)]

    def __aiter__(self):
        return self

    async def __anext__(self):
        buf = await self._run()
        if not buf:
            raise StopAsyncIteration
        return buf.popleft()


class AggCursor(Cursor):
    def __init__(self, coll: "Collection", pipeline: list):
        self._c, self._pipeline = coll, pipeline
        self._buf = None

    async def _docs(self) -> list:
        first = self._pipeline[0] if self._pipeline else {}
        flt = first.get("$match") if "$match" in first else None
        docs = [d for _, d in await self._c._select(flt)]
        return _aggregate(docs, self._pipeline[1:] if flt is not None else self._pipeline)


# ----------------------------------------------------------------------------- audit hook

# Set by governance.start(): fn(collection_name, op, [(before, after), ...]) -> list of audit documents.
# Every insert, update and delete calls it and stores what it returns in AUDIT_COLLECTION on the same
# connection, inside the same transaction as the change: a change can't commit without its audit entry.
AUDIT_HOOK = None
AUDIT_COLLECTION = "audit_events"
# A field a collection works out from other fields of its document (#556), registered by the app with derive():
# {collection name: fn(document) -> {field: value}}. This layer sets it on every insert, update and replace. Other
# writers may not (an older release during a deploy or after a rollback, plain SQL, a replica session), so a stored
# value is never trusted alone: the app stamps it with a digest of the fields it was worked out from (query.derived_
# digest), and the `$derived` query operator checks, row by row and in the reading statement itself, that the digest
# still matches those fields as they are stored now. A value left behind by any other writer simply stops matching.
# No trigger, nothing the database rewrites: `raw` stays exactly as it was written.
DERIVED: dict = {}


def derive(name: str, fn) -> None:
    DERIVED[name] = fn


def _derived(name: str, doc: dict) -> dict:
    fn = DERIVED.get(name)
    return {**doc, **fn(doc)} if fn else doc


# Collections Collection.drop refuses while the audit hook is installed: the trail, the system log and the trash.
NOT_COLLECTIONS = frozenset(("tradeapp_audit_bypass",))
PROTECTED_FROM_DROP = frozenset((AUDIT_COLLECTION, "audit_seals", "audit_seal_checkpoint", "system_logs", "trash"))

# ----------------------------------------------------------------------------- collection

# Collections whose rows record the transaction that inserted them (column `txid`, set by the database itself), so a
# reader can take rows in the order their transactions finished, not the order their times say (core/log_scans.py).
COMMIT_ORDERED = frozenset((AUDIT_COLLECTION, "system_logs"))
TXID_TRIGGER = "tradeapp_set_txid"  # stamps every inserted row with its transaction, whatever the writer sends


async def _txid_stamped(conn, tbl: str) -> bool:
    """Is every new row of this table stamped with its transaction: the trigger in place and enabled."""
    return bool(await conn.fetchval(
        "SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass($1) AND tgname = $2 AND tgenabled IN ('O', 'A'))",
        tbl, TXID_TRIGGER))


COMMIT_ORDER_LOCK_TIMEOUT_MS = 5000  # how long adding the txid column may wait for its lock before trying next start
INDEX_BUILD_LOCK_TIMEOUT_MS = 60000  # how long the background index build may wait for open transactions
_INDEX_BUILDS: set = set()  # background index builds in progress, kept until they finish


async def index_builds_done() -> None:
    """Wait for background index builds started by this process (tests, and a clean shutdown)."""
    while _INDEX_BUILDS:
        await asyncio.gather(*list(_INDEX_BUILDS), return_exceptions=True)


class Collection:
    def __init__(self, database: "Database", name: str):
        self.database, self.name = database, name
        self._pool = database.client._pool
        self._tbl = f"{_ident(database._schema)}.{_ident(_table_name(name))}"
        self._ready = False
        self._has_raw_only = False  # until first use finds the raw_only column (#594); reads check the flags (#596)
        self._ttl: list[tuple[str, int]] = database._ttl.setdefault(name, [])
        self._last_purge = float("-inf")  # monotonic() counts from boot: 0 would skip purges on a fresh machine

    @property
    def _flags_tbl(self) -> Optional[str]:
        """The table, for _read_col, once it has its raw_only column; None while it hasn't (#594)."""
        return self._tbl if self._has_raw_only else None

    @property
    def full_name(self) -> str:
        return f"{self.database.name}.{self.name}"

    def __getattr__(self, item):
        # Deliberately no Mongo-style sub-collections: a driver method this module doesn't
        # implement must fail loudly, not turn into a collection called "users.bulk_write".
        raise _Unsupported(f"docstore: Collection.{item} is not supported")

    def _where(self) -> _Where:
        """A filter builder that knows this table, for `$derived` (#556): which rows' `doc` may differ from `raw` is
        decided exactly as _read_col decides it (_read_whole_sql), in the same statement."""
        return _Where(self._flags_tbl)

    async def _conn_pool(self):
        pool = await self._pool.get()
        if not self._ready:
            await self.database._ensure_schema(pool)
            # Inside a transaction this needs a second connection; if the pool is held (by transactions queued behind
            # this one), say so after a bounded wait instead of waiting forever. The fix is docstore.prepare().
            in_tx = _TX_CONN.get() is not None
            try:
                acquired = await pool.acquire(timeout=TABLE_WAIT if in_tx else None)
            except asyncio.TimeoutError:
                raise RuntimeError(f"docstore: '{self.name}' was first used inside a transaction and no connection was "
                                   f"free within {TABLE_WAIT} s to create its table; call docstore.prepare(db, "
                                   f"['{self.name}']) before the transaction") from None
            async with _released(pool, acquired) as conn:
                async with conn.transaction():
                    await conn.execute(UNBOUNDED)
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", self._tbl)
                    existed = await conn.fetchval("SELECT to_regclass($1)", self._tbl) is not None
                    await conn.execute(
                        f"CREATE TABLE IF NOT EXISTS {self._tbl} ("
                        "seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, doc jsonb NOT NULL, raw_only boolean)"
                    )
                    await self._add_raw_only_bounded(conn)
                    mark, self._has_raw_only = await _raw_only_mark(conn, self._tbl)
                    if mark is not None and not existed:  # a new, empty table: every flag will come from its trigger
                        await conn.execute(f"COMMENT ON COLUMN {self._tbl}.raw_only IS '{mark}'")
                    base = _table_name(self.name)[:40]
                    await conn.execute(f"CREATE INDEX IF NOT EXISTS {_ident(base + '__doc')} ON {self._tbl} USING gin (doc jsonb_path_ops)")
                    await conn.execute(f"CREATE INDEX IF NOT EXISTS {_ident(base + '__seq')} ON {self._tbl} (seq)")
                    if self.name in COMMIT_ORDERED:
                        await self._add_commit_order(conn, base)
                        if not existed:  # a new, empty table: its index costs nothing to build here
                            await conn.execute(f"CREATE INDEX IF NOT EXISTS {_ident(base + '__commit')} ON {self._tbl} "
                                               "((coalesce(txid, 0)), seq)")
            if self.name in COMMIT_ORDERED and existed:
                # An existing table, possibly large and busy: built without blocking writes, in the background, so
                # first use never waits on it (a concurrent build waits for open transactions; one of those could be
                # waiting for this table to be ready).
                task = asyncio.ensure_future(self._add_commit_index(pool))
                _INDEX_BUILDS.add(task)
                task.add_done_callback(_INDEX_BUILDS.discard)
            self._ready = True
        if AUDIT_HOOK is not None and self.name != AUDIT_COLLECTION:
            audit = self.database[AUDIT_COLLECTION]
            if not audit._ready:  # create the audit table before a write needs it inside a transaction
                await audit._conn_pool()
        # Not inside a transaction: the purge takes its own connection, which a transaction holding the pool's last
        # one would wait on forever (#37 RR-22). The next use outside one purges.
        if self._ttl and _TX_CONN.get() is None and time.monotonic() - self._last_purge > 60:
            self._last_purge = time.monotonic()
            async with _pooled(pool) as conn:
                for field, secs in self._ttl:
                    path = "{" + ",".join(field.split(".")) + ",$date}"
                    # CASE guards the cast: only ISO strings (how dates are stored) are compared.
                    await conn.execute(
                        f"DELETE FROM {self._tbl} WHERE CASE WHEN jsonb_typeof(doc #> '{path}') = 'string' "
                        f"THEN (doc #>> '{path}')::timestamptz < now() - make_interval(secs => $1) ELSE false END",
                        float(secs),
                    )
        return pool

    async def _select(self, flt, conn=None, for_update=False, ordered=True, proj=None, sort=None) -> list[tuple[str, dict]]:
        w = self._where()
        where = w.filter(flt)
        col = _read_col(proj, flt, sort, w.args, self._flags_tbl)
        sql = f"SELECT _id, {col} FROM {self._tbl}" + (f" WHERE {where}" if where else "") + (" ORDER BY seq" if ordered else "")
        if for_update:
            sql += " FOR UPDATE"
        if conn is None:
            pool = await self._conn_pool()
            async with _acquire(pool) as c:
                rows = await c.fetch(sql, *w.args)
        else:
            rows = await conn.fetch(sql, *w.args)
        out = []
        for r in rows:
            d = _load(r["raw"])
            if _match(d, flt):
                out.append((r["_id"], d))
        return out

    async def _first_matches(self, flt, need: int, proj=None) -> list[dict]:
        """The first `need` documents matching `flt` in insertion order, fetched in batches."""
        w = self._where()
        where = w.filter(flt)
        col = _read_col(proj, flt, None, w.args, self._flags_tbl)
        n = len(w.args)
        batch = max(need * 2, 200)
        sql = (f"SELECT seq, {col} FROM {self._tbl} WHERE seq > ${n + 1}" + (f" AND ({where})" if where else "")
               + f" ORDER BY seq LIMIT {batch}")
        out: list[dict] = []
        last = 0
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            while len(out) < need:
                rows = await c.fetch(sql, *w.args, last)
                for r in rows:
                    d = _load(r["raw"])
                    if _match(d, flt):
                        out.append(d)
                if len(rows) < batch:
                    break
                last = rows[-1]["seq"]
        return out[:need]

    async def _sorted_matches(self, flt, spec, need: int, proj=None) -> list[dict] | None:
        """The first `need` matches in `spec` order, sorted by Postgres. Mongo's order is reproduced for sort
        values that are missing, null, numbers or strings (byte order, ties in insertion order, as _sorted);
        if any candidate row has anything else (array, object, bool, date, a path through an array, or a NUL
        that jsonb drops), returns None and the caller sorts in Python."""
        if any(p.isdigit() or p.startswith("$") for path, _ in spec for p in path.split(".")):
            return None
        w = self._where()
        where = w.filter(flt)
        base = f"FROM {self._tbl} WHERE " + (f"({where})" if where else "true")
        n_filter = len(w.args)
        fast = None
        if len(spec) == 1 and plain_field(spec[0][0]):
            # Usual case: a date or name that is a string (or missing) on every candidate. Then Mongo's order is
            # one plain key, which a query_indexes.py index serves directly (missing/null first when ascending).
            f, direction = spec[0]
            fast = (f"({not_string(f)} OR {NUL_ROWS})",
                    f"{string_key(f)} " + ("DESC NULLS LAST" if direction < 0 else "ASC NULLS FIRST"))
        odd, order = [NUL_ROWS], []
        for path, direction in spec:
            parts = path.split(".")
            p = f"{w.arg(parts)}::text[]"  # field names are parameters, never SQL text
            typ = f"jsonb_typeof(doc #> {p})"
            odd.append(f"{typ} NOT IN ('string', 'number', 'null')")
            odd += [f"jsonb_typeof(doc #> ({p})[1:{i}]) = 'array'" for i in range(1, len(parts))]
            d = "DESC" if direction < 0 else "ASC"
            order += [f"CASE {typ} WHEN 'number' THEN 2 WHEN 'string' THEN 3 ELSE 1 END {d}",
                      f"CASE WHEN {typ} = 'number' THEN (doc #>> {p})::numeric END {d}",
                      f"(CASE WHEN {typ} = 'string' THEN doc #>> {p} END) COLLATE \"C\" {d}"]
        pool = await self._conn_pool()
        async with _acquire(pool) as c, (c.transaction() if _TX_CONN.get() is not None
                                                  else c.transaction(isolation="repeatable_read", readonly=True)):
            if fast and not await c.fetchval(f"SELECT 1 {base} AND {fast[0]} LIMIT 1", *w.args[:n_filter]):
                return await self._read_sorted(c, flt, base, w.args[:n_filter], fast[1], need, proj, spec,
                                             self._flags_tbl)
            if await c.fetchval(f"SELECT 1 {base} AND ({' OR '.join(odd)}) LIMIT 1", *w.args):
                return None
            return await self._read_sorted(c, flt, base, w.args, ", ".join(order), need, proj, spec, self._flags_tbl)

    @staticmethod
    async def _read_sorted(c, flt, base: str, args: list, order: str, need: int, proj=None, spec=None,
                           tbl: Optional[str] = None) -> list[dict]:
        """The first `need` matches in `order` (ties in insertion order), read in batches and re-checked."""
        batch = max(need * 2, 200)
        args = list(args)
        col = _read_col(proj, flt, spec, args, tbl)
        sql = f"SELECT {col} {base} ORDER BY {order}, seq LIMIT {batch} OFFSET ${len(args) + 1}"
        out: list[dict] = []
        offset = 0
        while len(out) < need:
            rows = await c.fetch(sql, *args, offset)
            out += [d for d in (_load(r["raw"]) for r in rows) if _match(d, flt)]
            if len(rows) < batch:
                break
            offset += batch
        return out[:need]

    # ---- reads

    def find(self, filter=None, projection=None, *, sort=None, skip=0, limit=0, **_ignored):
        return Cursor(self, filter, projection, sort=sort, skip=skip, limit=limit)

    async def _add_raw_only_bounded(self, conn) -> None:
        """The raw_only column and trigger (#549) added at first use, as _add_commit_order adds txid (#594): in a
        savepoint, under COMMIT_ORDER_LOCK_TIMEOUT_MS, so a long transaction on an existing table never holds first
        use (and every query queued behind the ALTER TABLE) up. If it can't, the failure is logged, the table is used
        without them and reads work the check out from `raw` (_read_col); the next start, or backfill_raw_only, adds
        them. Whether reads may use the flags each read checks itself (_trusted_sql, #596)."""
        try:
            async with conn.transaction():  # a savepoint
                await conn.execute(f"SET LOCAL lock_timeout = {int(COMMIT_ORDER_LOCK_TIMEOUT_MS)}")
                await _add_raw_only(conn, self._tbl)
            await conn.execute(UNBOUNDED)  # the rest of first use as before
        except Exception:
            logging.getLogger(__name__).exception(
                "docstore: could not add the raw_only column to %s (it needs a moment with no long transaction on the "
                "table). Reads work it out from each row's text until it is added; the next start tries again.",
                self.name)

    async def _add_commit_order(self, conn, base: str) -> None:
        """Give the table a `txid` column the database fills on every insert (txid_current(): the inserting
        transaction). Rows from before have none; they sort as 0.

        Safe on a large, busy table, and never fatal:
        - checked first, so a process that finds it in place takes no lock at all;
        - added with no default and the default set after, so the table is not rewritten (both are catalogue changes);
        - under a lock timeout (COMMIT_ORDER_LOCK_TIMEOUT_MS): ALTER TABLE needs an exclusive lock for a moment, and
          while it waits behind a long transaction every other query on the table waits behind it. If it can't get
          the lock in time it gives up and the next start tries again;
        - in a savepoint: if it fails (the lock timeout, or a role that does not own the table, as under #325) the
          table is still created and used, the failure is logged as an ERROR, and the log scans report that they
          can't read the table in commit order (committed_after says why).
        The index is built separately, without blocking writes (_add_commit_index)."""
        has = await conn.fetchval(
            "SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a LEFT JOIN pg_attrdef d "
            "ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = $1::regclass AND a.attname = 'txid' "
            "AND NOT a.attisdropped", self._tbl)
        if has is not None and "txid_current" in has and await _txid_stamped(conn, self._tbl):
            return
        schema = _ident(self.database._schema)
        try:
            async with conn.transaction():  # a savepoint
                await conn.execute(f"SET LOCAL lock_timeout = {int(COMMIT_ORDER_LOCK_TIMEOUT_MS)}")
                await conn.execute(f"ALTER TABLE {self._tbl} ADD COLUMN IF NOT EXISTS txid bigint")
                await conn.execute(f"ALTER TABLE {self._tbl} ALTER COLUMN txid SET DEFAULT txid_current()")
                # The default can be dropped or overridden by a writer; this cannot be, short of dropping it, and the
                # reader refuses to read while it is missing (committed_after).
                await conn.execute(f"CREATE OR REPLACE FUNCTION {schema}.{TXID_TRIGGER}() RETURNS trigger LANGUAGE plpgsql "
                                   "AS $f$ BEGIN NEW.txid := txid_current(); RETURN NEW; END $f$")
                await conn.execute(f"DROP TRIGGER IF EXISTS {TXID_TRIGGER} ON {self._tbl}")
                await conn.execute(f"CREATE TRIGGER {TXID_TRIGGER} BEFORE INSERT ON {self._tbl} FOR EACH ROW "
                                   f"EXECUTE FUNCTION {schema}.{TXID_TRIGGER}()")
        except Exception:
            logging.getLogger(__name__).exception(
                "docstore: could not add the txid column to %s (it needs the table's owner, and a moment with no long "
                "transaction on the table). The log scans can't read this table in commit order until it is added; the "
                "next start tries again.", self.name)

    async def _add_commit_index(self, pool) -> None:
        """The index the commit-order reader uses, on a table that already existed, built CONCURRENTLY in the
        background: writes carry on while it is built, and nothing waits for it. A build that failed
        part-way leaves an invalid index, which is dropped and built again; any failure is logged and retried at the
        next start (the reader works without the index, more slowly)."""
        name = _ident(_table_name(self.name)[:40] + "__commit")
        try:
            async with _pooled(pool) as conn:
                state = await conn.fetchval(
                    "SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n "
                    "ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2",
                    self.database._schema, name.strip('"'))
                if state is True:
                    return
                if state is False:
                    await conn.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_ident(self.database._schema)}.{name}")
                if await conn.fetchval("SELECT count(*) FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'txid' "
                                       "AND NOT attisdropped", self._tbl):
                    # bounded: the build waits for transactions older than it, and gives up rather than wait forever
                    await conn.execute(f"SET lock_timeout = {int(INDEX_BUILD_LOCK_TIMEOUT_MS)}")
                    try:
                        await conn.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {self._tbl} ((coalesce(txid, 0)), seq)")
                    finally:
                        await conn.execute("RESET lock_timeout")
        except Exception:
            logging.getLogger(__name__).exception("docstore: the commit-order index on %s could not be built; it is "
                                                  "tried again at the next start", self.name)

    async def committed_after(self, flt: dict, after: tuple, before: int, limit: int, since: Optional[str] = None,
                              time_field: str = "at", unstamped_after: Optional[int] = None):
        """Rows matching `flt` in the order their transactions finished. Returns (rows, seq_high): rows are
        ((txid, seq), document) pairs, at most `limit`; seq_high is the highest row number when the read began.

        Stamped rows (with a txid): after the position `after`, from transactions with an id below `before`. `before`
        should be the oldest transaction still running when the reader took its snapshot (see log_scans), so every
        row returned is committed and no row returned later can sort before it.

        Unstamped rows (txid empty, sorted first as 0): rows from before the column existed, and any written while
        stamping was broken. Those with a row number above `unstamped_after` and up to seq_high are returned, so none
        is left behind a position that has moved on. `unstamped_after=None` skips the ones already there. `since`
        limits the first read by time.

        Refuses (RuntimeError) while new rows are not being stamped, so a reader can't move past rows it can't place.
        Only for collections in COMMIT_ORDERED."""
        if self.name not in COMMIT_ORDERED:
            raise ValueError(f"{self.name} does not record its transactions")
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            if not await _txid_stamped(c, self._tbl):
                raise RuntimeError(f"{self.name}: new rows are not being stamped with their transaction (the txid column or "
                                   f"its trigger, {TXID_TRIGGER}, is missing or disabled), so it can't be read in commit "
                                   "order; see the ERROR logged when the table was prepared. Nothing is passed over: "
                                   "rows written meanwhile are read once it is back.")
            seq_high = int(await c.fetchval(f"SELECT coalesce(max(seq), 0) FROM {self._tbl}"))
            w = self._where()
            where = w.filter(flt or {})
            low = seq_high if unstamped_after is None else int(unstamped_after)
            conds = [f"({where})" if where else "true",
                     f"((coalesce(txid, 0) = 0 AND seq > {w.arg(low)}::bigint AND seq <= {w.arg(seq_high)}::bigint) OR "
                     f"(coalesce(txid, 0) > 0 AND (coalesce(txid, 0), seq) > ({w.arg(int(after[0]))}::bigint, "
                     f"{w.arg(int(after[1]))}::bigint) AND coalesce(txid, 0) < {w.arg(int(before))}::bigint))"]
            if since is not None:
                conds.append(f"(doc ->> {w.arg(time_field)}) COLLATE \"C\" >= {w.arg(since)}")
            sql = (f"SELECT coalesce(txid, 0) AS t, seq, raw FROM {self._tbl} WHERE {' AND '.join(conds)} "
                   f"ORDER BY coalesce(txid, 0), seq LIMIT {int(limit)}")
            rows = await c.fetch(sql, *w.args)
        out = []
        for r in rows:  # the SQL is a superset of the filter: every row is checked again here
            doc = _load(r["raw"])
            out.append(((int(r["t"]), int(r["seq"])), doc if _match(doc, flt or {}) else None))
        return out, seq_high

    async def find_one(self, filter=None, projection=None, *args, sort=None, skip=0, **_ignored):
        if filter is not None and not isinstance(filter, dict):
            filter = {"_id": filter}
        docs = await Cursor(self, filter, projection, sort=sort, skip=skip, limit=1).to_list(1)
        return docs[0] if docs else None

    async def count_documents(self, filter=None, *, skip=0, limit=0, **_ignored):
        w = self._where()
        where = w.filter(filter or {})
        if w.exact:  # the SQL is the exact filter: let Postgres count instead of loading every row
            pool = await self._conn_pool()
            base = f"FROM {self._tbl} WHERE " + (f"({where})" if where else "true")
            async with _acquire(pool) as c, (c.transaction() if _TX_CONN.get() is not None
                                                      else c.transaction(isolation="repeatable_read", readonly=True)):
                if not w.odd:
                    n = await c.fetchval(f"SELECT count(*) {base}", *w.args)
                else:  # Postgres counts the rows it can judge; the rare odd ones (arrays, NUL strings) are checked here
                    odd = "COALESCE(" + " OR ".join(f"({o})" for o in w.odd) + ", false)"
                    n = await c.fetchval(f"SELECT count(*) {base} AND NOT {odd}", *w.args)
                    n += sum(1 for r in await c.fetch(f"SELECT raw {base} AND {odd}", *w.args)
                             if _match(_load(r["raw"]), filter or {}))
        else:
            n = len(await self._select(filter or {}, ordered=False))  # a count needs no order
        n = max(0, n - (skip or 0))
        return min(n, limit) if limit else n


    async def home_cover_history(self, agent_id: str, start, end, as_of) -> dict:
        """Aggregate an agent's own cover history in PostgreSQL, excluding hard-deleted cars.
        Only canonical ISO timestamps are used; unknown legacy representations request the
        existing paged fallback instead of asserting an incorrect complete count.
        No media, vendor payload or other agent's rows leave the database.
        """
        if self.name != "cover_offers":
            raise ValueError("home_cover_history requires cover_offers")
        cars = self.database["submissions"]
        pool = await self._conn_pool()
        await cars._conn_pool()
        # Parameterized values; table identifiers come only from the docstore's schema machinery.
        # DISTINCT ON mirrors the client deduplication by cover ID (legacy: submission ID).
        common = f"""
            WITH eligible AS (
              SELECT DISTINCT ON (coalesce(nullif(c.doc->>'id', ''), c.doc->>'submission_id'))
                c.doc AS offer, s.doc AS car
              FROM {self._tbl} c
              JOIN LATERAL (
                SELECT doc FROM {cars._tbl}
                WHERE doc->>'id' = c.doc->>'submission_id'
                ORDER BY seq DESC LIMIT 1
              ) s ON true
              WHERE c.doc @> jsonb_build_object('agent_user_id', $1::text)
              ORDER BY coalesce(nullif(c.doc->>'id', ''), c.doc->>'submission_id'),
                       c.doc->>'created_at' DESC NULLS LAST, c.doc->>'id' DESC NULLS LAST, c.seq DESC
            ), timed AS (
              SELECT offer, car,
                CASE WHEN jsonb_typeof(offer->'created_at') = 'string'
                  AND (offer->>'created_at') ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}T[0-9]{{2}}:[0-9]{{2}}:[0-9]{{2}}([.][0-9]{{1,6}})?(Z|[+-][0-9]{{2}}:[0-9]{{2}})self, filter=None, drop=()) -> tuple[int, str]:
        """(count, md5) of the documents matching `filter`, top-level `drop` fields left out, independent of row
        order. Computed inside Postgres, so only a few bytes leave the database whatever the collection's size.
        Only for filters SQL judges exactly (no Python re-check runs). It reads `doc` (jsonb), which keeps every value
        but a NUL character or a number's exponent form, so a change to only those isn't seen."""
        w = _Where()
        where = w.filter(filter or {})
        if not w.exact or w.odd:
            raise _Unsupported(f"docstore: content_checksum can't judge {filter!r} exactly in SQL")
        drop_arg = w.arg(list(drop))
        sql = (f"SELECT count(*) AS n, md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS checksum FROM "
               f"(SELECT md5((doc - {drop_arg}::text[])::text) AS h FROM {self._tbl}"
               + (f" WHERE {where}" if where else "") + ") s")
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            r = await c.fetchrow(sql, *w.args)
        return r["n"], r["checksum"]

    async def content_diff(self, filter, side: str, new: str, key, drop=(), watch=()) -> dict:
        """Among the documents matching `filter`, compare those whose top-level `side` field is the string `new`
        against the rest, matched on the top-level `key` fields: {"added", "removed", "changed", "watch_changed"}
        (content compared with the `drop` fields left out; watch_changed counts the matched pairs whose top-level
        `watch` fields differ; a key repeated on one side counts once). Computed inside Postgres, so only four
        numbers leave the database. Same filter rule and `doc` caveat as content_checksum."""
        w = _Where()
        where = w.filter(filter or {})
        if not w.exact or w.odd:
            raise _Unsupported(f"docstore: content_diff can't judge {filter!r} exactly in SQL")
        s, n, k, d, p = w.arg(side), w.arg(new), w.arg(list(key)), w.arg(list(drop)), w.arg(list(watch))
        fields = lambda arg: (f"(SELECT coalesce(jsonb_object_agg(e.key, e.value), '{{}}'::jsonb) FROM jsonb_each(doc) e "
                              f"WHERE e.key = ANY({arg}::text[]))")
        part = "SELECT DISTINCT ON (k) k, h, p FROM s WHERE {} ORDER BY k, h"
        sql = (f"WITH s AS (SELECT (doc ->> {s}::text) IS NOT DISTINCT FROM {n}::text AS is_new, {fields(k)} AS k, "
               f"md5((doc - {d}::text[])::text) AS h, {fields(p)} AS p FROM {self._tbl}"
               + (f" WHERE {where}" if where else "") + "), "
               f"o AS ({part.format('NOT is_new')}), n AS ({part.format('is_new')}) "
               "SELECT count(*) FILTER (WHERE o.k IS NULL) AS added, count(*) FILTER (WHERE n.k IS NULL) AS removed, "
               "count(*) FILTER (WHERE o.h <> n.h) AS changed, count(*) FILTER (WHERE o.p <> n.p) AS watch_changed "
               "FROM o FULL JOIN n ON o.k = n.k")
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            r = await c.fetchrow(sql, *w.args)
        return {f: r[f] for f in ("added", "removed", "changed", "watch_changed")}

    async def estimated_document_count(self, **_ignored):
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            return await c.fetchval(f"SELECT count(*) FROM {self._tbl}")

    async def distinct(self, key, filter=None, **_ignored):
        seen, out = set(), []
        for _, d in await self._select(filter):
            for v in _values(d, key.split(".")):
                for x in (v if isinstance(v, list) else [v]):
                    k = _key(float(x) if _is_num(x) and not isinstance(x, Decimal128) else x)
                    if k not in seen:
                        seen.add(k)
                        out.append(x)
        return out

    def aggregate(self, pipeline, **_ignored):
        return AggCursor(self, list(pipeline))

    # ---- writes

    async def _insert(self, conn, doc: dict):
        raw = _dump(doc)
        try:
            await conn.execute(
                f"INSERT INTO {self._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                _key(doc["_id"]), raw, _jsonb_text(raw),
            )
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None

    async def _record(self, conn, op: str, pairs: list) -> None:
        """Store the audit entries for a write, on the write's own connection and transaction."""
        if AUDIT_HOOK is None or not pairs or self.name == AUDIT_COLLECTION:
            return
        audit = self.database[AUDIT_COLLECTION]
        for entry in AUDIT_HOOK(self.name, op, pairs):
            entry.setdefault("_id", ObjectId())
            await audit._insert(conn, entry)

    async def insert_one(self, document, **_ignored):
        if "_id" not in document:
            document["_id"] = ObjectId()
        pool = await self._conn_pool()
        stored = _derived(self.name, document)
        async with _acquire(pool) as conn:
            async with conn.transaction():
                await self._insert(conn, stored)
                await self._record(conn, "insert", [(None, stored)])
        return InsertOneResult(document["_id"], True)

    async def insert_many(self, documents, ordered=True, **_ignored):
        given = list(documents)
        for d in given:
            if "_id" not in d:
                d["_id"] = ObjectId()
        pool = await self._conn_pool()
        documents = [_derived(self.name, d) for d in given]  # as stored
        first_err = None
        async with _acquire(pool) as conn:
            rows = []
            for d in documents:
                raw = _dump(d)
                rows.append((_key(d["_id"]), raw, _jsonb_text(raw)))
            async with conn.transaction():
                try:
                    async with conn.transaction():  # savepoint: a duplicate falls back to one-by-one
                        await conn.executemany(f"INSERT INTO {self._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)", rows)
                    inserted = documents
                except asyncpg.exceptions.UniqueViolationError:
                    # Mongo semantics: ordered keeps the docs before the first duplicate and stops;
                    # unordered inserts every other doc and then reports the first duplicate.
                    inserted = []
                    for d in documents:
                        try:
                            async with conn.transaction():
                                await self._insert(conn, d)
                            inserted.append(d)
                        except DuplicateKeyError as e:
                            first_err = first_err or e
                            if ordered:
                                break
                await self._record(conn, "insert", [(None, d) for d in inserted])
        if first_err:
            raise first_err
        return InsertManyResult([d["_id"] for d in documents], True)

    async def _write(self, conn, key: str, doc: dict):
        raw = _dump(doc)
        try:
            await conn.execute(f"UPDATE {self._tbl} SET raw = $2, doc = $3::jsonb WHERE _id = $1", key, raw, _jsonb_text(raw))
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None

    async def _lock_targets(self, conn, filter, many: bool, sort=None) -> list[tuple[str, dict]]:
        """Find the rows a write will touch WITHOUT locking, then lock only those rows and re-check them.

        Locking every candidate row (SELECT ... FOR UPDATE over whatever the SQL push-down can't exclude)
        would lock whole tables for filters that aren't pushed down. Re-checking under the lock keeps
        the write correct if a row changed between the read and the lock.
        """
        for _ in range(5):
            rows = await self._select(filter, conn=conn)
            if sort and rows:
                order = _sorted([d for _, d in rows], _norm_sort(sort))
                by_id = {id(d): (k, d) for k, d in rows}
                rows = [by_id[id(d)] for d in order]
            targets = rows if many else rows[:1]
            if not targets:
                return []
            keys = [k for k, _ in targets]
            locked = await conn.fetch(f"SELECT _id, raw FROM {self._tbl} WHERE _id = ANY($1::text[]) ORDER BY seq FOR UPDATE", keys)
            fresh = {r["_id"]: _load(r["raw"]) for r in locked}
            still = [(k, fresh[k]) for k in keys if k in fresh and _match(fresh[k], filter)]
            if many or still:
                return still
            # The single target changed or vanished between read and lock: look again.
        return []

    async def _update(self, filter, update, *, many: bool, upsert: bool, sort=None, return_doc=None, projection=None):
        """Shared engine for update_one / update_many / find_one_and_update. Locks only the target rows."""
        pool = await self._conn_pool()
        async with _acquire(pool) as conn:
            async with conn.transaction():
                rows = await self._lock_targets(conn, filter, many, sort)
                if not rows and upsert:
                    # Serialise concurrent upserts on this collection, then re-check.
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", self._tbl + ":upsert")
                    rows = await self._lock_targets(conn, filter, many, sort)
                if not rows:
                    if not upsert:
                        return UpdateResult({"n": 0, "nModified": 0}, True), None, None
                    new = _derived(self.name, _apply_update(_upsert_seed(filter), update, is_insert=True))
                    if "_id" not in new:
                        new = {"_id": ObjectId(), **new}
                    await self._insert(conn, new)
                    await self._record(conn, "insert", [(None, new)])
                    return UpdateResult({"n": 1, "nModified": 0, "upserted": new["_id"]}, True), None, new
                modified = 0
                before = after = None
                changed = []
                for key, doc in (rows if many else rows[:1]):
                    new = _derived(self.name, _apply_update(doc, update, is_insert=False))
                    if "_id" in doc and not _eq(new.get("_id"), doc["_id"]):
                        raise OperationFailure("Performing an update on the path '_id' would modify the immutable field '_id'", 66)
                    if _dump(new) != _dump(doc):
                        await self._write(conn, key, new)
                        modified += 1
                        changed.append((doc, new))
                    before, after = doc, new
                await self._record(conn, "update", changed)
                return UpdateResult({"n": len(rows) if many else 1, "nModified": modified}, True), before, after

    async def update_one(self, filter, update, upsert=False, **_ignored):
        return (await self._update(filter, update, many=False, upsert=upsert))[0]

    async def update_many(self, filter, update, upsert=False, **_ignored):
        return (await self._update(filter, update, many=True, upsert=upsert))[0]

    async def replace_one(self, filter, replacement, upsert=False, **_ignored):
        if any(k.startswith("$") for k in replacement):
            raise ValueError("replacement can not include $ operators")
        return (await self._update(filter, replacement, many=False, upsert=upsert))[0]

    async def find_one_and_update(self, filter, update, projection=None, sort=None, upsert=False, return_document=False, **_ignored):
        _, before, after = await self._update(filter, update, many=False, upsert=upsert, sort=sort)
        doc = after if return_document else before
        return _project(doc, projection) if doc is not None else None

    async def find_one_and_replace(self, filter, replacement, projection=None, sort=None, upsert=False, return_document=False, **_ignored):
        return await self.find_one_and_update(filter, replacement, projection, sort, upsert, return_document)

    async def _delete(self, filter, many: bool, sort=None):
        pool = await self._conn_pool()
        async with _acquire(pool) as conn:
            async with conn.transaction():
                rows = await self._lock_targets(conn, filter, many, sort)
                if rows:
                    await conn.execute(f"DELETE FROM {self._tbl} WHERE _id = ANY($1::text[])", [k for k, _ in rows])
                    await self._record(conn, "delete", [(d, None) for _, d in rows])
                return rows

    async def delete_one(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, False))}, True)

    async def delete_many(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, True))}, True)

    async def find_one_and_delete(self, filter, projection=None, sort=None, **_ignored):
        rows = await self._delete(filter, False, sort=sort)
        return _project(rows[0][1], projection) if rows else None

    # ---- indexes & admin

    async def find_locked(self, filter=None) -> list[dict]:
        """Inside docstore.transaction(): the matching documents, locked (SELECT ... FOR UPDATE) until the
        transaction ends, so nobody can change them between this read and the transaction's writes."""
        conn = _TX_CONN.get()
        if conn is None:
            raise RuntimeError("find_locked() must be called inside docstore.transaction()")
        await self._conn_pool()  # make sure the table exists
        return [d for _, d in await self._select(filter, conn=conn, for_update=True)]

    async def create_index(self, keys, **kwargs):
        spec = _norm_sort(keys)
        name = kwargs.get("name") or "_".join(f"{k}_{d}" for k, d in spec)
        ttl = kwargs.get("expireAfterSeconds")
        if ttl is not None:
            entry = (spec[0][0], int(ttl))
            if entry not in self._ttl:
                self._ttl.append(entry)
        if not kwargs.get("unique"):
            return name  # the GIN index already serves equality look-ups on any field
        pool = await self._conn_pool()
        exprs = ", ".join("(doc #>> '{" + ",".join(k.split(".")) + "}')" for k, _ in spec)
        preds = []
        if kwargs.get("sparse"):
            preds += [f"doc #> '{{{','.join(k.split('.'))}}}' IS NOT NULL" for k, _ in spec]
        for k, v in (kwargs.get("partialFilterExpression") or {}).items():
            path = "{" + ",".join(k.split(".")) + "}"
            if isinstance(v, dict) and set(v) == {"$type"}:
                t = {"string": "string", "number": "number", "bool": "boolean", "object": "object", "array": "array"}[v["$type"]]
                preds.append(f"jsonb_typeof(doc #> '{path}') = '{t}'")
            elif isinstance(v, dict) and set(v) == {"$exists"} and v["$exists"]:
                preds.append(f"doc #> '{path}' IS NOT NULL")
            elif _pushable_scalar(v):
                preds.append(f"doc #> '{path}' = '{json.dumps(v)}'::jsonb")
            else:
                raise NotImplementedError(f"docstore: partialFilterExpression {k}={v!r} is not supported")
        idx = _ident((_table_name(self.name)[:30] + "__" + re.sub(r"\W", "_", name))[:63])
        sql = f"CREATE UNIQUE INDEX IF NOT EXISTS {idx} ON {self._tbl} ({exprs})" + (f" WHERE {' AND '.join(preds)}" if preds else "")
        async with _acquire(pool) as conn:
            try:
                # Two processes creating the same index at once (replicas starting together) can make Postgres
                # refuse one with a duplicate pg_class row, IF NOT EXISTS or not: one at a time, across processes.
                async with conn.transaction():
                    await conn.execute(UNBOUNDED)  # a unique index on a large table may take minutes to build
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "index:" + idx)
                    await conn.execute(sql)
            except asyncpg.PostgresError as e:
                raise OperationFailure(f"index build failed: {e}") from None
        return name

    async def drop_index(self, name: str):
        pool = await self._conn_pool()
        idx = _ident((_table_name(self.name)[:30] + "__" + re.sub(r"\W", "_", name))[:63])
        async with _acquire(pool) as conn:
            await conn.execute(f"DROP INDEX IF EXISTS {_ident(self.database._schema)}.{idx}")

    async def create_indexes(self, indexes, **_ignored):
        return [await self.create_index(i.document["key"].items(), **{k: v for k, v in i.document.items() if k != "key"}) for i in indexes]

    async def drop(self, **_ignored):
        """Remove the whole collection. With the audit hook installed the drop is recorded, with how many documents
        went, in the same transaction (#296); the governance stores themselves can't be dropped."""
        audited = AUDIT_HOOK is not None
        if audited and self.name in PROTECTED_FROM_DROP:
            raise RuntimeError(f"{self.name} is a governance store and can't be dropped")
        if audited:
            await self.database[AUDIT_COLLECTION]._conn_pool()  # the audit table exists before the transaction
        pool = await self._pool.get()
        async with _acquire(pool) as conn:
            async with conn.transaction():
                count = None
                if audited and await conn.fetchval("SELECT to_regclass($1)", self._tbl) is not None:
                    # The lock DROP needs, taken before counting: writers finish or wait, so the count on the
                    # trail is the number of documents that actually went (not a count a concurrent insert outran).
                    await conn.execute(f"LOCK TABLE {self._tbl} IN ACCESS EXCLUSIVE MODE")
                    count = await conn.fetchval(f"SELECT count(*) FROM {self._tbl}")
                await conn.execute(f"DROP TABLE IF EXISTS {self._tbl}")
                if count is not None:
                    await self._record(conn, "drop", [({"count": count}, None)])
        self._ready = False
        self.database._collections.pop(self.name, None)


# ----------------------------------------------------------------------------- database / client

class Database:
    def __init__(self, client: "AsyncIOMotorClient", name: str):
        self.client, self.name = client, name
        self._schema = re.sub(r"[^a-z0-9_]", "_", name.lower())[:63] or "public"
        self._collections: dict[str, Collection] = {}
        self._ttl: dict[str, list] = {}
        self._schema_ready = False

    async def _ensure_schema(self, pool):
        if not self._schema_ready:
            async with _acquire(pool) as conn:
                async with conn.transaction():
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "schema:" + self._schema)
                    await conn.execute(f"CREATE SCHEMA IF NOT EXISTS {_ident(self._schema)}")
            self._schema_ready = True

    def __getitem__(self, name: str) -> Collection:
        coll = self._collections.get(name)
        if coll is None:
            coll = self._collections[name] = Collection(self, name)
        return coll

    def __getattr__(self, name: str) -> Collection:
        if name.startswith("_"):
            raise AttributeError(name)
        return self[name]

    def get_collection(self, name: str, **_ignored) -> Collection:
        return self[name]

    async def list_collection_names(self, **_ignored) -> list[str]:
        pool = await self.client._pool.get()
        async with _acquire(pool) as conn:
            rows = await conn.fetch(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name", self._schema
            )
        # plain SQL tables kept beside the collections (the audit trigger's own record) are not collections
        return [r["table_name"] for r in rows if r["table_name"] not in NOT_COLLECTIONS]

    async def drop_collection(self, name: str, **_ignored):
        await self[name].drop()

    async def command(self, cmd, *args, **kwargs):
        name = cmd if isinstance(cmd, str) else next(iter(cmd))
        if name == "ping":
            pool = await self.client._pool.get()
            async with _acquire(pool) as conn:
                await conn.fetchval("SELECT 1")
            return {"ok": 1.0}
        raise NotImplementedError(f"docstore: command {name} is not supported")


class AsyncIOMotorClient:
    """Drop-in for motor.motor_asyncio.AsyncIOMotorClient, taking a postgresql:// URL."""

    def __init__(self, url: str, *args, **kwargs):
        if not str(url).startswith(("postgres://", "postgresql://")):
            raise ValueError("docstore expects a postgresql:// URL (DATABASE_URL), not a MongoDB URL")
        self._pool = _Pool(url)
        self._dbs: dict[str, Database] = {}

    def __getitem__(self, name: str) -> Database:
        db = self._dbs.get(name)
        if db is None:
            db = self._dbs[name] = Database(self, name)
        return db

    def __getattr__(self, name: str) -> Database:
        if name.startswith("_"):
            raise AttributeError(name)
        return self[name]

    def get_database(self, name: str, **_ignored) -> Database:
        return self[name]

    def close(self):
        # Motor's close() is synchronous; schedule pool shutdown if a loop is running.
        try:
            asyncio.get_running_loop().create_task(self._pool.close())
        except RuntimeError:
            pass


AsyncIOMotorDatabase = Database
AsyncIOMotorCollection = Collection

                  AND pg_input_is_valid(offer->>'created_at', 'timestamp with time zone')
                THEN (offer->>'created_at')::timestamptz END AS at
              FROM eligible
            )
        """
        async with _acquire(pool) as conn, (conn.transaction() if _TX_CONN.get() is not None
                                           else conn.transaction(isolation="repeatable_read", readonly=True)):
            count = await conn.fetchrow(common + """
                SELECT count(*) FILTER (WHERE at >= $2 AND at < $3) AS n,
                       count(*) FILTER (WHERE at IS NULL) AS unknown
                FROM timed
            """, agent_id, start, end)
            # A legacy noncanonical date may be valid under the existing client parser.
            if count["unknown"]:
                return {"count": None, "complete": False, "recent": []}
            recent = await conn.fetch(common + """
                SELECT car->>'id' AS id, car->>'make_name' AS make_name,
                       car->>'model_name' AS model_name,
                       offer->>'id' AS cover_id, offer->>'price_zar' AS price,
                       offer->>'created_at' AS created_at
                FROM timed WHERE at <= $2
                ORDER BY at DESC, offer->>'id' DESC LIMIT 6
            """, agent_id, as_of)
        return {"count": count["n"], "complete": True, "recent": [
            {"id": row["id"], "make_name": row["make_name"], "model_name": row["model_name"],
             "my_cover": {"id": row["cover_id"], "price_zar": float(row["price"]) if row["price"] is not None and row["price"].replace(".", "", 1).isdigit() else None,
                          "created_at": row["created_at"]}} for row in recent
        ]}

    async def content_checksum(self, filter=None, drop=()) -> tuple[int, str]:
        """(count, md5) of the documents matching `filter`, top-level `drop` fields left out, independent of row
        order. Computed inside Postgres, so only a few bytes leave the database whatever the collection's size.
        Only for filters SQL judges exactly (no Python re-check runs). It reads `doc` (jsonb), which keeps every value
        but a NUL character or a number's exponent form, so a change to only those isn't seen."""
        w = _Where()
        where = w.filter(filter or {})
        if not w.exact or w.odd:
            raise _Unsupported(f"docstore: content_checksum can't judge {filter!r} exactly in SQL")
        drop_arg = w.arg(list(drop))
        sql = (f"SELECT count(*) AS n, md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS checksum FROM "
               f"(SELECT md5((doc - {drop_arg}::text[])::text) AS h FROM {self._tbl}"
               + (f" WHERE {where}" if where else "") + ") s")
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            r = await c.fetchrow(sql, *w.args)
        return r["n"], r["checksum"]

    async def content_diff(self, filter, side: str, new: str, key, drop=(), watch=()) -> dict:
        """Among the documents matching `filter`, compare those whose top-level `side` field is the string `new`
        against the rest, matched on the top-level `key` fields: {"added", "removed", "changed", "watch_changed"}
        (content compared with the `drop` fields left out; watch_changed counts the matched pairs whose top-level
        `watch` fields differ; a key repeated on one side counts once). Computed inside Postgres, so only four
        numbers leave the database. Same filter rule and `doc` caveat as content_checksum."""
        w = _Where()
        where = w.filter(filter or {})
        if not w.exact or w.odd:
            raise _Unsupported(f"docstore: content_diff can't judge {filter!r} exactly in SQL")
        s, n, k, d, p = w.arg(side), w.arg(new), w.arg(list(key)), w.arg(list(drop)), w.arg(list(watch))
        fields = lambda arg: (f"(SELECT coalesce(jsonb_object_agg(e.key, e.value), '{{}}'::jsonb) FROM jsonb_each(doc) e "
                              f"WHERE e.key = ANY({arg}::text[]))")
        part = "SELECT DISTINCT ON (k) k, h, p FROM s WHERE {} ORDER BY k, h"
        sql = (f"WITH s AS (SELECT (doc ->> {s}::text) IS NOT DISTINCT FROM {n}::text AS is_new, {fields(k)} AS k, "
               f"md5((doc - {d}::text[])::text) AS h, {fields(p)} AS p FROM {self._tbl}"
               + (f" WHERE {where}" if where else "") + "), "
               f"o AS ({part.format('NOT is_new')}), n AS ({part.format('is_new')}) "
               "SELECT count(*) FILTER (WHERE o.k IS NULL) AS added, count(*) FILTER (WHERE n.k IS NULL) AS removed, "
               "count(*) FILTER (WHERE o.h <> n.h) AS changed, count(*) FILTER (WHERE o.p <> n.p) AS watch_changed "
               "FROM o FULL JOIN n ON o.k = n.k")
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            r = await c.fetchrow(sql, *w.args)
        return {f: r[f] for f in ("added", "removed", "changed", "watch_changed")}

    async def estimated_document_count(self, **_ignored):
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            return await c.fetchval(f"SELECT count(*) FROM {self._tbl}")

    async def distinct(self, key, filter=None, **_ignored):
        seen, out = set(), []
        for _, d in await self._select(filter):
            for v in _values(d, key.split(".")):
                for x in (v if isinstance(v, list) else [v]):
                    k = _key(float(x) if _is_num(x) and not isinstance(x, Decimal128) else x)
                    if k not in seen:
                        seen.add(k)
                        out.append(x)
        return out

    def aggregate(self, pipeline, **_ignored):
        return AggCursor(self, list(pipeline))

    # ---- writes

    async def _insert(self, conn, doc: dict):
        raw = _dump(doc)
        try:
            await conn.execute(
                f"INSERT INTO {self._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                _key(doc["_id"]), raw, _jsonb_text(raw),
            )
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None

    async def _record(self, conn, op: str, pairs: list) -> None:
        """Store the audit entries for a write, on the write's own connection and transaction."""
        if AUDIT_HOOK is None or not pairs or self.name == AUDIT_COLLECTION:
            return
        audit = self.database[AUDIT_COLLECTION]
        for entry in AUDIT_HOOK(self.name, op, pairs):
            entry.setdefault("_id", ObjectId())
            await audit._insert(conn, entry)

    async def insert_one(self, document, **_ignored):
        if "_id" not in document:
            document["_id"] = ObjectId()
        pool = await self._conn_pool()
        stored = _derived(self.name, document)
        async with _acquire(pool) as conn:
            async with conn.transaction():
                await self._insert(conn, stored)
                await self._record(conn, "insert", [(None, stored)])
        return InsertOneResult(document["_id"], True)

    async def insert_many(self, documents, ordered=True, **_ignored):
        given = list(documents)
        for d in given:
            if "_id" not in d:
                d["_id"] = ObjectId()
        pool = await self._conn_pool()
        documents = [_derived(self.name, d) for d in given]  # as stored
        first_err = None
        async with _acquire(pool) as conn:
            rows = []
            for d in documents:
                raw = _dump(d)
                rows.append((_key(d["_id"]), raw, _jsonb_text(raw)))
            async with conn.transaction():
                try:
                    async with conn.transaction():  # savepoint: a duplicate falls back to one-by-one
                        await conn.executemany(f"INSERT INTO {self._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)", rows)
                    inserted = documents
                except asyncpg.exceptions.UniqueViolationError:
                    # Mongo semantics: ordered keeps the docs before the first duplicate and stops;
                    # unordered inserts every other doc and then reports the first duplicate.
                    inserted = []
                    for d in documents:
                        try:
                            async with conn.transaction():
                                await self._insert(conn, d)
                            inserted.append(d)
                        except DuplicateKeyError as e:
                            first_err = first_err or e
                            if ordered:
                                break
                await self._record(conn, "insert", [(None, d) for d in inserted])
        if first_err:
            raise first_err
        return InsertManyResult([d["_id"] for d in documents], True)

    async def _write(self, conn, key: str, doc: dict):
        raw = _dump(doc)
        try:
            await conn.execute(f"UPDATE {self._tbl} SET raw = $2, doc = $3::jsonb WHERE _id = $1", key, raw, _jsonb_text(raw))
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None

    async def _lock_targets(self, conn, filter, many: bool, sort=None) -> list[tuple[str, dict]]:
        """Find the rows a write will touch WITHOUT locking, then lock only those rows and re-check them.

        Locking every candidate row (SELECT ... FOR UPDATE over whatever the SQL push-down can't exclude)
        would lock whole tables for filters that aren't pushed down. Re-checking under the lock keeps
        the write correct if a row changed between the read and the lock.
        """
        for _ in range(5):
            rows = await self._select(filter, conn=conn)
            if sort and rows:
                order = _sorted([d for _, d in rows], _norm_sort(sort))
                by_id = {id(d): (k, d) for k, d in rows}
                rows = [by_id[id(d)] for d in order]
            targets = rows if many else rows[:1]
            if not targets:
                return []
            keys = [k for k, _ in targets]
            locked = await conn.fetch(f"SELECT _id, raw FROM {self._tbl} WHERE _id = ANY($1::text[]) ORDER BY seq FOR UPDATE", keys)
            fresh = {r["_id"]: _load(r["raw"]) for r in locked}
            still = [(k, fresh[k]) for k in keys if k in fresh and _match(fresh[k], filter)]
            if many or still:
                return still
            # The single target changed or vanished between read and lock: look again.
        return []

    async def _update(self, filter, update, *, many: bool, upsert: bool, sort=None, return_doc=None, projection=None):
        """Shared engine for update_one / update_many / find_one_and_update. Locks only the target rows."""
        pool = await self._conn_pool()
        async with _acquire(pool) as conn:
            async with conn.transaction():
                rows = await self._lock_targets(conn, filter, many, sort)
                if not rows and upsert:
                    # Serialise concurrent upserts on this collection, then re-check.
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", self._tbl + ":upsert")
                    rows = await self._lock_targets(conn, filter, many, sort)
                if not rows:
                    if not upsert:
                        return UpdateResult({"n": 0, "nModified": 0}, True), None, None
                    new = _derived(self.name, _apply_update(_upsert_seed(filter), update, is_insert=True))
                    if "_id" not in new:
                        new = {"_id": ObjectId(), **new}
                    await self._insert(conn, new)
                    await self._record(conn, "insert", [(None, new)])
                    return UpdateResult({"n": 1, "nModified": 0, "upserted": new["_id"]}, True), None, new
                modified = 0
                before = after = None
                changed = []
                for key, doc in (rows if many else rows[:1]):
                    new = _derived(self.name, _apply_update(doc, update, is_insert=False))
                    if "_id" in doc and not _eq(new.get("_id"), doc["_id"]):
                        raise OperationFailure("Performing an update on the path '_id' would modify the immutable field '_id'", 66)
                    if _dump(new) != _dump(doc):
                        await self._write(conn, key, new)
                        modified += 1
                        changed.append((doc, new))
                    before, after = doc, new
                await self._record(conn, "update", changed)
                return UpdateResult({"n": len(rows) if many else 1, "nModified": modified}, True), before, after

    async def update_one(self, filter, update, upsert=False, **_ignored):
        return (await self._update(filter, update, many=False, upsert=upsert))[0]

    async def update_many(self, filter, update, upsert=False, **_ignored):
        return (await self._update(filter, update, many=True, upsert=upsert))[0]

    async def replace_one(self, filter, replacement, upsert=False, **_ignored):
        if any(k.startswith("$") for k in replacement):
            raise ValueError("replacement can not include $ operators")
        return (await self._update(filter, replacement, many=False, upsert=upsert))[0]

    async def find_one_and_update(self, filter, update, projection=None, sort=None, upsert=False, return_document=False, **_ignored):
        _, before, after = await self._update(filter, update, many=False, upsert=upsert, sort=sort)
        doc = after if return_document else before
        return _project(doc, projection) if doc is not None else None

    async def find_one_and_replace(self, filter, replacement, projection=None, sort=None, upsert=False, return_document=False, **_ignored):
        return await self.find_one_and_update(filter, replacement, projection, sort, upsert, return_document)

    async def _delete(self, filter, many: bool, sort=None):
        pool = await self._conn_pool()
        async with _acquire(pool) as conn:
            async with conn.transaction():
                rows = await self._lock_targets(conn, filter, many, sort)
                if rows:
                    await conn.execute(f"DELETE FROM {self._tbl} WHERE _id = ANY($1::text[])", [k for k, _ in rows])
                    await self._record(conn, "delete", [(d, None) for _, d in rows])
                return rows

    async def delete_one(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, False))}, True)

    async def delete_many(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, True))}, True)

    async def find_one_and_delete(self, filter, projection=None, sort=None, **_ignored):
        rows = await self._delete(filter, False, sort=sort)
        return _project(rows[0][1], projection) if rows else None

    # ---- indexes & admin

    async def find_locked(self, filter=None) -> list[dict]:
        """Inside docstore.transaction(): the matching documents, locked (SELECT ... FOR UPDATE) until the
        transaction ends, so nobody can change them between this read and the transaction's writes."""
        conn = _TX_CONN.get()
        if conn is None:
            raise RuntimeError("find_locked() must be called inside docstore.transaction()")
        await self._conn_pool()  # make sure the table exists
        return [d for _, d in await self._select(filter, conn=conn, for_update=True)]

    async def create_index(self, keys, **kwargs):
        spec = _norm_sort(keys)
        name = kwargs.get("name") or "_".join(f"{k}_{d}" for k, d in spec)
        ttl = kwargs.get("expireAfterSeconds")
        if ttl is not None:
            entry = (spec[0][0], int(ttl))
            if entry not in self._ttl:
                self._ttl.append(entry)
        if not kwargs.get("unique"):
            return name  # the GIN index already serves equality look-ups on any field
        pool = await self._conn_pool()
        exprs = ", ".join("(doc #>> '{" + ",".join(k.split(".")) + "}')" for k, _ in spec)
        preds = []
        if kwargs.get("sparse"):
            preds += [f"doc #> '{{{','.join(k.split('.'))}}}' IS NOT NULL" for k, _ in spec]
        for k, v in (kwargs.get("partialFilterExpression") or {}).items():
            path = "{" + ",".join(k.split(".")) + "}"
            if isinstance(v, dict) and set(v) == {"$type"}:
                t = {"string": "string", "number": "number", "bool": "boolean", "object": "object", "array": "array"}[v["$type"]]
                preds.append(f"jsonb_typeof(doc #> '{path}') = '{t}'")
            elif isinstance(v, dict) and set(v) == {"$exists"} and v["$exists"]:
                preds.append(f"doc #> '{path}' IS NOT NULL")
            elif _pushable_scalar(v):
                preds.append(f"doc #> '{path}' = '{json.dumps(v)}'::jsonb")
            else:
                raise NotImplementedError(f"docstore: partialFilterExpression {k}={v!r} is not supported")
        idx = _ident((_table_name(self.name)[:30] + "__" + re.sub(r"\W", "_", name))[:63])
        sql = f"CREATE UNIQUE INDEX IF NOT EXISTS {idx} ON {self._tbl} ({exprs})" + (f" WHERE {' AND '.join(preds)}" if preds else "")
        async with _acquire(pool) as conn:
            try:
                # Two processes creating the same index at once (replicas starting together) can make Postgres
                # refuse one with a duplicate pg_class row, IF NOT EXISTS or not: one at a time, across processes.
                async with conn.transaction():
                    await conn.execute(UNBOUNDED)  # a unique index on a large table may take minutes to build
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "index:" + idx)
                    await conn.execute(sql)
            except asyncpg.PostgresError as e:
                raise OperationFailure(f"index build failed: {e}") from None
        return name

    async def drop_index(self, name: str):
        pool = await self._conn_pool()
        idx = _ident((_table_name(self.name)[:30] + "__" + re.sub(r"\W", "_", name))[:63])
        async with _acquire(pool) as conn:
            await conn.execute(f"DROP INDEX IF EXISTS {_ident(self.database._schema)}.{idx}")

    async def create_indexes(self, indexes, **_ignored):
        return [await self.create_index(i.document["key"].items(), **{k: v for k, v in i.document.items() if k != "key"}) for i in indexes]

    async def drop(self, **_ignored):
        """Remove the whole collection. With the audit hook installed the drop is recorded, with how many documents
        went, in the same transaction (#296); the governance stores themselves can't be dropped."""
        audited = AUDIT_HOOK is not None
        if audited and self.name in PROTECTED_FROM_DROP:
            raise RuntimeError(f"{self.name} is a governance store and can't be dropped")
        if audited:
            await self.database[AUDIT_COLLECTION]._conn_pool()  # the audit table exists before the transaction
        pool = await self._pool.get()
        async with _acquire(pool) as conn:
            async with conn.transaction():
                count = None
                if audited and await conn.fetchval("SELECT to_regclass($1)", self._tbl) is not None:
                    # The lock DROP needs, taken before counting: writers finish or wait, so the count on the
                    # trail is the number of documents that actually went (not a count a concurrent insert outran).
                    await conn.execute(f"LOCK TABLE {self._tbl} IN ACCESS EXCLUSIVE MODE")
                    count = await conn.fetchval(f"SELECT count(*) FROM {self._tbl}")
                await conn.execute(f"DROP TABLE IF EXISTS {self._tbl}")
                if count is not None:
                    await self._record(conn, "drop", [({"count": count}, None)])
        self._ready = False
        self.database._collections.pop(self.name, None)


# ----------------------------------------------------------------------------- database / client

class Database:
    def __init__(self, client: "AsyncIOMotorClient", name: str):
        self.client, self.name = client, name
        self._schema = re.sub(r"[^a-z0-9_]", "_", name.lower())[:63] or "public"
        self._collections: dict[str, Collection] = {}
        self._ttl: dict[str, list] = {}
        self._schema_ready = False

    async def _ensure_schema(self, pool):
        if not self._schema_ready:
            async with _acquire(pool) as conn:
                async with conn.transaction():
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "schema:" + self._schema)
                    await conn.execute(f"CREATE SCHEMA IF NOT EXISTS {_ident(self._schema)}")
            self._schema_ready = True

    def __getitem__(self, name: str) -> Collection:
        coll = self._collections.get(name)
        if coll is None:
            coll = self._collections[name] = Collection(self, name)
        return coll

    def __getattr__(self, name: str) -> Collection:
        if name.startswith("_"):
            raise AttributeError(name)
        return self[name]

    def get_collection(self, name: str, **_ignored) -> Collection:
        return self[name]

    async def list_collection_names(self, **_ignored) -> list[str]:
        pool = await self.client._pool.get()
        async with _acquire(pool) as conn:
            rows = await conn.fetch(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name", self._schema
            )
        # plain SQL tables kept beside the collections (the audit trigger's own record) are not collections
        return [r["table_name"] for r in rows if r["table_name"] not in NOT_COLLECTIONS]

    async def drop_collection(self, name: str, **_ignored):
        await self[name].drop()

    async def command(self, cmd, *args, **kwargs):
        name = cmd if isinstance(cmd, str) else next(iter(cmd))
        if name == "ping":
            pool = await self.client._pool.get()
            async with _acquire(pool) as conn:
                await conn.fetchval("SELECT 1")
            return {"ok": 1.0}
        raise NotImplementedError(f"docstore: command {name} is not supported")


class AsyncIOMotorClient:
    """Drop-in for motor.motor_asyncio.AsyncIOMotorClient, taking a postgresql:// URL."""

    def __init__(self, url: str, *args, **kwargs):
        if not str(url).startswith(("postgres://", "postgresql://")):
            raise ValueError("docstore expects a postgresql:// URL (DATABASE_URL), not a MongoDB URL")
        self._pool = _Pool(url)
        self._dbs: dict[str, Database] = {}

    def __getitem__(self, name: str) -> Database:
        db = self._dbs.get(name)
        if db is None:
            db = self._dbs[name] = Database(self, name)
        return db

    def __getattr__(self, name: str) -> Database:
        if name.startswith("_"):
            raise AttributeError(name)
        return self[name]

    def get_database(self, name: str, **_ignored) -> Database:
        return self[name]

    def close(self):
        # Motor's close() is synchronous; schedule pool shutdown if a loop is running.
        try:
            asyncio.get_running_loop().create_task(self._pool.close())
        except RuntimeError:
            pass


AsyncIOMotorDatabase = Database
AsyncIOMotorCollection = Collection
