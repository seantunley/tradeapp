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
    light jsonb      -- only on wide tables (LIGHT): `doc` without its large fields, kept by Postgres itself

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
from functools import partial, wraps

import asyncpg
from bson import ObjectId
from bson.decimal128 import Decimal128
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.results import DeleteResult, InsertManyResult, InsertOneResult, UpdateResult
from core import ops_telemetry

from .aggregation import _aggregate
from .query import NUL_ROWS, Via, _for_recheck, _match, _pushable_scalar, _Where, not_string, plain_field, string_key
from .updates import _apply_update, _project_many, _norm_sort, _proj_tree, _project, _sorted, _upsert_seed
from .values import _dump, _eq, _is_num, _jsonb_text, _key, _load, _Unsupported, _values
from . import values as _codec

# Keep the existing module exports for callers that use the BSON options and sentinel.
_LOAD, _MISSING, _STORE = _codec._LOAD, _codec._MISSING, _codec._STORE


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
    sent = {k: str(int(v)) for k, v in settings.items() if v.strip()}
    if sent:
        # After five calls Postgres may keep one plan for every caller of a kept statement. That plan can't know whose
        # rows are asked for, and read every car to find one dealer's (#1444). Planning each call costs a few ms at most.
        sent["plan_cache_mode"] = "force_custom_plan"
        # The default, 4, is for spinning disks. It made Postgres read every car for a dealership with a tenth of them.
        sent["random_page_cost"] = "1.1"
    return {"server_settings": sent}


# Index builds and the start-up lock may legitimately take longer than a request's limits (#105).
UNBOUNDED = "SET LOCAL statement_timeout = 0; SET LOCAL lock_timeout = 0"
# Seconds a request waits for a pooled connection before it is told the database is busy (#105).
ACQUIRE_TIMEOUT = float(os.environ.get("DB_ACQUIRE_TIMEOUT_S", "10"))


class PoolTimeout(Exception):
    """No database connection came free within ACQUIRE_TIMEOUT: the API answers 503, never hangs (#105)."""


_ALL_POOLS: "weakref.WeakSet[_Pool]" = weakref.WeakSet()


def _timed_query(method):
    name = method.__name__

    @wraps(method)
    async def measured(*args, **kwargs):
        # Resolve at call time so the local query benchmarks can still instrument the driver.
        try:
            return await ops_telemetry.database.wait("query", getattr(asyncpg.Connection, name)(*args, **kwargs))
        except asyncpg.PostgresError:
            raise  # the server answered, so the statement is over
        except BaseException:
            # Cut off, perhaps after the statement was prepared and before it ran. The server then waits for the rest with
            # its locks held, and the driver sees no transaction to roll back: only a query ends it (#1499).
            args[0]._plain = False
            raise
    return measured


class _MeasuredConnection(asyncpg.Connection):
    """Time public driver calls inline, without creating a query log or scheduling callbacks with SQL and values."""
    __slots__ = ("_plain",)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._plain = False

    def keep_session(self) -> None:
        """This checkout promises to leave the session as it found it, so its release needs no clean-up query (#1459)."""
        self._plain = True

    execute = _timed_query(asyncpg.Connection.execute)
    executemany = _timed_query(asyncpg.Connection.executemany)
    fetch = _timed_query(asyncpg.Connection.fetch)
    fetchmany = _timed_query(asyncpg.Connection.fetchmany)
    fetchrow = _timed_query(asyncpg.Connection.fetchrow)
    fetchval = _timed_query(asyncpg.Connection.fetchval)


async def _connect(*args, **kwargs):
    return await ops_telemetry.database.wait("connect", asyncpg.connect(*args, **kwargs))


async def _clean_session(conn: _MeasuredConnection) -> None:
    """Run by the pool on every release, after the driver has rolled back any open transaction. The driver's clean-up
    query (settings, session locks, listeners, open cursors) is a database trip of its own, on every request (#1459).
    A checkout through _checkout changes none of those, so it skips the query: it uses SET LOCAL and transaction locks
    only, which end with the transaction (test_session_reset.py checks the source for it). A checkout whose statement was
    cut off is cleaned too. Code that needs a session setting or a session lock takes its connection with pool.acquire(),
    which is always cleaned."""
    if conn._plain:
        conn._plain = False
    elif query := conn.get_reset_query():
        await conn.execute(query)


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
                                                 connect=_connect, connection_class=_MeasuredConnection,
                                                 reset=_clean_session,
                                                 # The driver never keeps a statement over 15 KB by default, and the
                                                 # long lists are: prepared again, one more trip, on every call (#1444).
                                                 max_cacheable_statement_size=0,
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
async def _write_connection(pool):
    """A standalone write has its own transaction even without transaction(db).
    Keep audit-hook callbacks behind commit and pool release. Inside an outer
    transaction, pass successful callbacks up and discard failed savepoints."""
    parent, pending = _AFTER_COMMIT.get(), []
    token = _AFTER_COMMIT.set(pending)
    try:
        async with _acquire(pool) as conn:
            yield conn
    finally:
        _AFTER_COMMIT.reset(token)
    if parent is not None:
        parent.extend(pending)
    elif pending:
        await _run_committed(pending)


@contextlib.asynccontextmanager
async def _acquire(pool):
    """A connection for one operation: the surrounding transaction's, or a fresh one from the pool."""
    conn = _TX_CONN.get()
    if conn is not None:
        yield conn
    else:
        async with _pooled(pool) as c:
            yield c


async def _checkout(pool, *, table=False, in_tx=False):
    """A connection for reads and transactions. Never change a session setting or take a session lock on it: its release
    doesn't clean those up (_clean_session). Take such a connection with pool.acquire()."""
    timeout = TABLE_WAIT if in_tx else ACQUIRE_TIMEOUT
    try:
        conn = await ops_telemetry.database.wait("table_acquire" if table else "acquire", pool.acquire(timeout=timeout))
    except asyncio.TimeoutError:
        if in_tx:
            raise  # a first-use table needs its own connection here, with a specific diagnostic below
        raise PoolTimeout(f"no database connection free within {ACQUIRE_TIMEOUT:g} s") from None
    if keep := getattr(conn, "keep_session", None):  # a pool made elsewhere keeps its own clean-up
        keep()
    return conn


@contextlib.asynccontextmanager
async def _pooled(pool):
    """A pooled connection within ACQUIRE_TIMEOUT, else PoolTimeout (a 503), never an endless wait."""
    conn = await _checkout(pool)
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


_read_releases = set()


def _released_read(task):
    _read_releases.discard(task)
    if not task.cancelled() and task.exception() is not None:
        # asyncpg terminates the connection on reset failure. Never log arguments or SQL.
        logging.getLogger(__name__).error("Read connection reset failed (%s)", type(task.exception()).__name__)


@contextlib.asynccontextmanager
async def read_connection(db: "Database", names, *, overlap_reset=False):
    """Reuse a checkout for consecutive find_one calls, without caching results or opening a transaction.
    Prepare both tables before borrowing the connection, including on a cold single-slot pool.
    """
    await prepare(db, names)
    pool = await db.client._pool.get()
    if not overlap_reset or _TX_CONN.get() is not None or pool.get_max_size() < 2:
        async with _acquire(pool) as conn:
            yield conn
        return
    # Explicitly opted-in SELECTs only. A single outstanding reset per event
    # loop may overlap response work. asyncpg still owns the checkout until its
    # full reset completes. Pool.close() waits for checked-out connections.
    conn = await _checkout(pool)
    success = False
    try:
        yield conn
        success = not conn.is_closed() and not conn.is_in_transaction()
    finally:
        loop = asyncio.get_running_loop()
        if (success and not pool.is_closing() and (pool.get_idle_size() or pool.get_size() < pool.get_max_size())
                and not any(t.get_loop() is loop and not t.done() for t in _read_releases)):
            task = loop.create_task(pool.release(conn))
            _read_releases.add(task)
            task.add_done_callback(_released_read)
            # Start the shielded release before this request can finish.
            await asyncio.sleep(0)
        else:
            await pool.release(conn)


async def read_together(db: "Database", reads: list[tuple[str, dict]], *,
                        projections: list[dict | None] | None = None,
                        pages: dict[int, tuple] | None = None) -> list[list[dict]]:
    """The documents matching each (collection, filter), all read in ONE SQL statement, so every list reflects the
    same committed state: PostgreSQL gives a statement one snapshot, even at READ COMMITTED. It runs on the caller's
    transaction connection when there is one, so it never needs a second connection (#37 RR-22). As everywhere,
    SQL only narrows the rows; every document is re-checked with Mongo semantics in Python.
    Optional projections follow the same order as reads. Keep filter inputs until after the recheck.
    A filter's value may be Via(part, field): what an earlier read found. `pages`: {part: (sort, limit)} for a read
    that wants only its first documents (sort None: in insertion order)."""
    if projections is None:
        projections = [None] * len(reads)
    if len(projections) != len(reads):
        raise ValueError("Provide one projection per read")
    if not reads:
        return []
    pages = {i: (_norm_sort(sort), limit) for i, (sort, limit) in (pages or {}).items()}
    links: dict[int, set] = {}
    for i, (_, flt) in enumerate(reads):
        for via in (v for v in (flt or {}).values() if isinstance(v, Via)):
            if not (via.part < i and plain_field(via.field)):
                raise ValueError("Via names a field of an earlier read")
            links.setdefault(via.part, set()).add(via.field)
    colls = [db[name] for name, _ in reads]
    for c in colls:
        pool = await c._conn_pool()
    w = _Where()  # one builder for every part, so the $n placeholders stay distinct
    shared, parts = [], []
    for i, (c, (_, flt)) in enumerate(zip(colls, reads)):
        sort, limit = pages.get(i, ([], 0))
        where = c._filter_sql(w, flt)
        read = [*sort, *((f, 1) for f in links.get(i, ()))]  # kept until after the recheck, as the filter's fields are
        source, left_out = c._source(flt, read)  # a later read takes the linked fields from here too
        col = (_read_col(projections[i], flt, read, w.args, c._flags_tbl, left_out=left_out)
               if projections[i] is not None else "raw")
        rows = f"{source}" + (f" WHERE ({where})" if where else "")
        if limit:
            odd, order = _text_order(sort, c._nul) if all(plain_field(f) for f, _ in sort) else (["true"], [])
            if sort:  # a row this order can't place sends every read down the ordinary path
                parts.append(f"SELECT -1 AS part, {i} AS seq, NULL AS raw WHERE "
                             + _any_sql(f"FROM {source} WHERE ({where or 'true'}) AND ({' OR '.join(odd)})"))
            rows += f" ORDER BY {', '.join([*order, 'seq'])} LIMIT {int(limit)}"
        if limit or i in links:
            shared.append(f"r{i} AS MATERIALIZED (SELECT * FROM {rows})")
            rows = f"r{i}"
        parts.append(f"SELECT {i} AS part, seq, {col} FROM {rows}")
    sql = (f"WITH {', '.join(shared)} " if shared else "") + " UNION ALL ".join(parts) + " ORDER BY part, seq"
    async with _acquire(pool) as conn:
        rows = await conn.fetch(sql, *w.args)
    found: list[list[dict]] = [[] for _ in reads]
    if rows and rows[0]["part"] == -1:
        return await _read_in_turn(db, reads, projections, pages)
    for r in rows:
        found[r["part"]].append(_load(r["raw"]))
    for i, (_, flt) in enumerate(reads):
        sort, limit = pages.get(i, ([], 0))
        check = _for_recheck(_resolved(flt, found))
        read = len(found[i])
        found[i] = [d for d in found[i] if _match(d, check)]
        if limit and len(found[i]) < read == limit:  # the recheck left the page short: rows beyond it may belong
            return await _read_in_turn(db, reads, projections, pages)
        if sort:
            found[i] = _sorted(found[i], sort)
    return [_project_many(docs, projection) for docs, projection in zip(found, projections)]


def _locks_at_once(conn, flt) -> bool:
    """A write inside a transaction that names its one record locks it as it reads it. Trying without the lock first
    would, if another writer had the record, leave the transaction waiting with the table's write lock in hand (_swap)."""
    return conn.is_in_transaction() and len(_required_ids(flt) or ()) == 1


def _resolved(flt, found):
    """The filter with each Via as the list of what its read found."""
    return {k: {"$in": v.strings(found[v.part])} if isinstance(v, Via) else v for k, v in (flt or {}).items()}


async def _read_in_turn(db, reads, projections, pages) -> list[list[dict]]:
    """read_together's answer for the rare rows SQL alone can't order or page: each read by itself, in one snapshot."""
    found: list[list[dict]] = []
    linked = [v for _, flt in reads for v in (flt or {}).values() if isinstance(v, Via)]
    async with contextlib.nullcontext() if _TX_CONN.get() else transaction(db, isolation="repeatable_read"):
        for i, ((name, flt), fields) in enumerate(zip(reads, projections)):
            sort, limit = pages.get(i, ([], 0))
            if any(v for k, v in (fields or {}).items() if k != "_id"):  # keep what later reads take from this one
                fields = {**fields, **{v.field: 1 for v in linked if v.part == i}}
            else:
                fields = None
            found.append(await Cursor(db[name], _resolved(flt, found), fields, sort=sort, limit=limit).to_list(None))
    return [_project_many(docs, projection) for docs, projection in zip(found, projections)]


def _any_sql(rest: str) -> str:
    """SQL: does `rest` ("FROM ... WHERE ...") find a row? For rows that are almost never there. Under EXISTS Postgres
    plans for the first row, expects one at once and reads the whole table to learn there is none; a count is planned
    for the whole answer, so it uses the filter's index (#1444)."""
    return f"(SELECT count(*) {rest}) > 0"


def _text_order(spec, nul: str) -> tuple[list[str], list[str]]:
    """Mongo's order when every value sorted by is a string or missing: one plain key each, which a query_indexes.py
    index serves directly (missing/null first when ascending). (the rows it can't place, the ORDER BY)."""
    return ([*(not_string(f) for f, _ in spec), nul],
            [f"{string_key(f)} " + ("DESC NULLS LAST" if direction < 0 else "ASC NULLS FIRST") for f, direction in spec])


# ----------------------------------------------------------------------------- light copies (#1459)

# Postgres unpacks the whole of `doc` to read one field of it, and a car's list photo and supplier reports are nine
# tenths of its record. So a wide table has a second copy, `light`: `doc` without the top-level fields named here. It is
# a generated column: Postgres works it out from `doc` in every insert and update, whoever writes (this code, an older
# release during a deploy or after a rollback, plain SQL), so it can't be stale, and an older release simply ignores
# it. A read that needs none of these fields uses it (Collection._source); any other read uses `doc`, as before.
# A new list needs a new column name: the owner job never rewrites an existing one (as for an index, #1103).
LIGHT = {"submissions": (
    "ad_blurb", "bimmer_spec", "landrover_osh", "license_disk_photo", "market_analysis", "mb_spec", "outvin_spec", "photos",
    "reconditioning_items", "reports", "submitter_cover_photo", "submitter_profile_pic", "thumbnail", "tu_values_raw",
    "tyre_estimate", "vehicle_insights")}


def light_sql(name: str) -> str:
    """The light copy's definition, written as Postgres prints it back (_light_ready compares the two)."""
    return "(doc - '{" + ",".join(LIGHT[name]) + "}'::text[])"


async def _light_ready(conn, name: str, tbl: str) -> bool:
    """Does this table have its light copy, worked out by Postgres exactly as this code expects?"""
    return name in LIGHT and light_sql(name) == await conn.fetchval(
        "SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid "
        "AND d.adnum = a.attnum WHERE a.attrelid = to_regclass($1) AND a.attname = 'light' AND a.attgenerated = 's' "
        "AND NOT a.attisdropped", tbl)


# ----------------------------------------------------------------------------- projection push-down

# Rows read whole even under a projection: a NUL (jsonb dropped it) or a number in exponent form (jsonb would print
# 1e+20 as an integer). Both are rare; for every other row `doc` holds exactly the values `raw` does. #858: only
# numbers count, so every JSON string (keys included, escapes such as \" kept inside) is removed first; what is left
# is punctuation, true/false/null and numbers, where "<digit>e<digit>" can only be an exponent. Before this, text
# inside strings matched: a sealed value "fe1:<key id>:<base64>" whose part after a ':' began like "3e5", or a note
# such as "range [3e5]", made the whole row (PDF, photos) be read on every projected read.
def _raw_only_sql(raw: str) -> str:
    """The check on `raw` (the column, or NEW.raw in the trigger)."""
    return (rf"position(chr(92) || 'u0000' in {raw}) > 0 OR "
            rf"""regexp_replace({raw}, '"([^"\\]|\\.)*"', '', 'g') ~ '[0-9][eE][-+]?[0-9]'""")


_RAW_ONLY = _raw_only_sql("raw")
# #549: a trigger works the check out on every insert and update, whoever writes (this code, an older release still
# running during a deploy or after a rollback, the importer, plain SQL), and stores it in `raw_only`, so a read no
# longer scans every row's whole text. A row written before the trigger existed has NULL there and reads fall back to
# _RAW_ONLY until backfill_raw_only() sets it. The function lives in its own schema, so dropping or moving a
# database's schema (tests, the importer) never takes it from another table; a new rule gets a new name, never a
# replace under running triggers.
# v3 (#858): exponents counted only outside JSON strings. (v2 was the PR's first try, never merged, but run in review.)
_RAW_ONLY_FN = "docstore_internal.raw_only_v3"
_RAW_ONLY_OLD = "docstore_internal.raw_only_v"  # an earlier rule's function: its trigger is moved to this one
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
    # The function by schema and name, never as regprocedure text: that drops the schema when it is on search_path.
    row = await conn.fetchrow("SELECT t.tgenabled::text AS enabled, n.nspname || '.' || p.proname AS fn "
                              "FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid "
                              "JOIN pg_namespace n ON n.oid = p.pronamespace "
                              "WHERE t.tgrelid = $1::text::regclass AND t.tgname = 'docstore_raw_only'", tbl)
    enabled = row and row["enabled"]
    if enabled is None:
        await conn.execute(f"CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON {tbl} "
                           f"FOR EACH ROW EXECUTE FUNCTION {_RAW_ONLY_FN}()")
    elif enabled in ("A", "O") and row["fn"] != _RAW_ONLY_FN and row["fn"].startswith(_RAW_ONLY_OLD):
        # #858: still on an earlier rule. The new trigger row has a new xmin, so reads stop using the old flags until
        # backfill_raw_only() has recomputed them under this rule and marked the table.
        await conn.execute(f"CREATE OR REPLACE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON {tbl} "
                           f"FOR EACH ROW EXECUTE FUNCTION {_RAW_ONLY_FN}()")
        enabled = "O"  # a replaced trigger is enabled 'O' again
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
    if db._runtime_only:
        return 0  # the owner job maintains the column comments and triggers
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
                try:
                    row = await conn.fetchrow(
                        f"WITH w AS (SELECT seq FROM {tbl} WHERE seq > $1 ORDER BY seq LIMIT $2), "
                        f"u AS (UPDATE {tbl} SET raw_only = ({_RAW_ONLY}) WHERE seq IN (SELECT seq FROM w) "
                        f"AND raw_only IS DISTINCT FROM ({_RAW_ONLY}) "
                        f"RETURNING raw_only IS DISTINCT FROM ({_RAW_ONLY}) AS wrong) "  # as stored, after the trigger
                        "SELECT (SELECT count(*) FROM w) AS n, (SELECT max(seq) FROM w) AS last, "
                        "(SELECT count(*) FROM u) AS set, (SELECT count(*) FROM u WHERE wrong) AS wrong",
                        last, batch)
                except asyncpg.PostgresError as e:  # #937: the audit tables refuse every update; the rest still finish
                    log.warning("docstore: raw_only not backfilled on %s (%s); reads work the check out from each "
                                "row's text", tbl, e)
                    mark = None
                    break
                done += row["set"]
                wrong += row["wrong"]
                if row["n"] < batch:
                    break
                last = row["last"]
            if wrong:
                log.warning("docstore: %d raw_only flag(s) on %s came out different from the check after the "
                            "backfill set them; the table is not marked and reads work the check out from each row's "
                            "text", wrong, tbl)
            elif mark:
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


def _reads(paths, fields) -> bool:
    """Is one of these top-level `fields` read by any of these paths?"""
    return bool(fields) and not {p.split(".", 1)[0] for p in paths}.isdisjoint(fields)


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


def _read_col(proj, flt, sort, args: list, tbl: Optional[str] = None, *, keep_id: bool = True,
              left_out: tuple = ()) -> str:
    """The SQL column a find() reads (#160): `raw`, or under a projection the document already trimmed in Postgres,
    so excluded fields (photos, stored PDFs, nested ones such as reports.kredo_cartrust.pdf_b64, #549) never leave
    the database; an inclusion of a nested path ("reports.x.y") keeps only that path (#550). Paths the filter or sort
    read are always kept, and _project still runs on the result, so callers get the same values (key order follows
    jsonb). Rows flagged raw_only (or not yet flagged and matching _RAW_ONLY) are read whole when table `tbl`'s flags
    can be used, which the statement checks itself (_trusted_sql, #596); otherwise, or with no `tbl` (its raw_only
    column couldn't be added yet, #594), the check is worked out from `raw` alone, as before #549.
    `left_out`: the fields missing from `doc` when the read is from a light copy (Collection._source). A projection
    that keeps one of them is trimmed from `whole`, the full document, instead (#1459)."""
    if not isinstance(proj, dict) or any(isinstance(v, dict) for v in proj.values()):
        return "raw"
    fields = {k: bool(v) for k, v in proj.items() if k != "_id"}
    read = _filter_paths(flt) | {p for p, _ in sort or ()}
    # Cursors may need _id for continuation. A bounded inclusion read that
    # explicitly excludes it can skip decoding the BSON ID unless filtered on.
    if keep_id or proj.get("_id", 1):
        read.add("_id")
    if any(fields.values()):
        kept = {k for k, v in fields.items() if v} | read
        source = "whole" if _reads(kept, left_out) else "doc"
        trimmed = _trim_sql(source, _proj_tree(sorted(kept)), args)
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
        source = trimmed = "whole" if set(left_out) - set(drop) else "doc"
        if drop:
            args.append(drop)
            trimmed = f"({trimmed} - ${len(args)}::text[])"
        for p in paths:
            args.append(p)
            n = f"${len(args)}::text[]"
            objects = " AND ".join(f"jsonb_typeof({source} #> ({n})[1:{i}]) = 'object'" for i in range(1, len(p)))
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

    async def to_text_page(self) -> list:
        """Consume a bounded first page ordered by plain string fields in one statement.

        An exceptional key anywhere or a page shortened by the lossless recheck
        sends the entire read through the ordinary cursor.
        """
        if (self._buf is None and self._limit and not self._skip and self._sort
                and all(plain_field(key) for key, _ in self._sort)
                and not self._auto_text_page()):
            docs = await self._text_rows()
            if docs is not None:
                self._buf = deque()
                return _project_many(docs, self._proj)
        return await self.to_list(None)

    def _auto_text_page(self):
        return not self._skip and 0 < self._limit <= 500 and self._indexed_sort()

    def _indexed_sort(self):
        fields = self._c._indexed_fields(self._flt, self._sort)
        return all(key in fields and plain_field(key) for key, _ in self._sort)

    async def _text_rows(self):
        pool = await self._c._conn_pool()
        w = self._c._where()
        where = self._c._filter_sql(w, self._flt) or "true"
        source, left_out = self._c._source(self._flt, self._sort)
        col = _read_col(self._proj, self._flt, self._sort, w.args, self._c._flags_tbl, left_out=left_out)
        odd = " OR ".join([self._c._nul, *(not_string(key) for key, _ in self._sort)])
        order = ", ".join(string_key(key) + (" DESC NULLS LAST" if direction < 0 else " ASC NULLS FIRST")
                          for key, direction in self._sort)
        if self._indexed_sort() and not _required_ids(self._flt):
            # The partial indexes can prove the absence of legacy values independently.
            # Keep this check in the same snapshot without sorting the entire table by it.
            check = _any_sql(f"FROM {source} WHERE ({where}) AND ({odd})")
        else:
            check = f"({odd}) IS TRUE"
            order = "unusual DESC, " + order
        sql = (f"SELECT {check} AS unusual, {col} FROM {source} "
               f"WHERE {where} ORDER BY {order}, seq LIMIT {w.arg(self._limit)}")
        async with _acquire(pool) as conn:
            rows = await conn.fetch(sql, *w.args)
        if rows and rows[0]["unusual"]:
            return None
        flt = _for_recheck(self._flt)
        docs = [d for d in (_load(r["raw"]) for r in rows) if _match(d, flt)]
        return None if len(rows) == self._limit and len(docs) < len(rows) else docs

    async def _docs(self) -> list:
        if self._limit and not self._sort:
            # Only the first skip+limit matches are needed: read in insertion-order batches and stop early.
            docs = (await self._c._first_matches(self._flt, self._skip + self._limit, self._proj))[self._skip:]
            return _project_many(docs, self._proj)
        if self._limit:
            if self._auto_text_page():
                docs = await self._text_rows()
                if docs is not None:
                    return _project_many(docs, self._proj)
            docs = await self._c._sorted_matches(self._flt, self._sort, self._skip + self._limit, self._proj)
            if docs is not None:
                return _project_many(docs[self._skip:], self._proj)
        docs = [d for _, d in await self._c._select(self._flt, proj=self._proj, sort=self._sort)]
        if self._sort:
            docs = _sorted(docs, self._sort)
        docs = docs[self._skip:]
        if self._limit:
            docs = docs[: self._limit]
        return _project_many(docs, self._proj)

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
# With no hook installed, a write is refused (#324): a script that opens the database and forgets
# governance.run_script must fail, not change data with no audit entry. The only way past is to say so by name, with
# allow_unaudited(reason) for a whole process (the test suites) or `with unaudited(reason):` for one step (the owner
# job's schema record). Nothing in the server calls either.
_UNAUDITED_PROCESS: Optional[str] = None
_UNAUDITED: "contextvars.ContextVar[Optional[str]]" = contextvars.ContextVar("docstore_unaudited", default=None)


class UnauditedWrite(RuntimeError):
    """A write with no audit hook installed and no named reason to write unaudited (#324)."""


def allow_unaudited(reason: str) -> None:
    """Let this whole process write with no audit hook. For test suites only; `reason` says why."""
    global _UNAUDITED_PROCESS
    if not (reason or "").strip():
        raise ValueError("allow_unaudited needs a reason")
    _UNAUDITED_PROCESS = reason


@contextlib.contextmanager
def unaudited(reason: str):
    """Writes in this block may go unaudited when no hook is installed. Name the reason; keep the block small."""
    if not (reason or "").strip():
        raise ValueError("unaudited needs a reason")
    token = _UNAUDITED.set(reason)
    try:
        yield
    finally:
        _UNAUDITED.reset(token)


def _refuse_unaudited(name: str, op: str) -> None:
    # The one write the trail can't audit is its own entry: an insert into the audit table. An update, delete or drop
    # of it is a change to the trail like any other, refused without a hook (#324 review).
    if name == AUDIT_COLLECTION and op == "insert":
        return
    if AUDIT_HOOK is None and _UNAUDITED.get() is None and _UNAUDITED_PROCESS is None:
        raise UnauditedWrite(
            f"docstore: {op} on {name} refused: no audit hook is installed. Run the script through "
            "governance.run_script (or start governance) so the change is on the audit trail (#324).")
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


def _required_ids(flt):
    """Only positive ID constraints required by every matching row. Never descend into OR or NOR."""
    if isinstance(flt, dict):
        spec = flt.get("id")
        values = spec["$in"] if isinstance(spec, dict) and set(spec) == {"$in"} else [spec]
        if (isinstance(values, (tuple, list)) and 0 < len(values) <= 64
                and all(isinstance(v, str) and "\x00" not in v for v in values)):
            return values
        for child in flt.get("$and") or ():
            ids = _required_ids(child)
            if ids:
                return ids
    return None


SWAP_ROWS = 50  # records one statement updates (_swap): a car's is about 84 KB, twice over


class Collection:
    def __init__(self, database: "Database", name: str):
        self.database, self.name = database, name
        self._pool = database.client._pool
        self._tbl = f"{_ident(database._schema)}.{_ident(_table_name(name))}"
        self._ready = False
        self._has_raw_only = False  # until first use finds the raw_only column (#594); reads check the flags (#596)
        self._light: tuple = ()  # the fields its light copy leaves out, once first use finds the copy (#1459)
        self._ttl: list[tuple[str, int]] = database._ttl.setdefault(name, [])
        self._last_purge = float("-inf")  # monotonic() counts from boot: 0 would skip purges on a fresh machine

    @property
    def _flags_tbl(self) -> Optional[str]:
        """The table, for _read_col, once it has its raw_only column; None while it hasn't (#594)."""
        return self._tbl if self._has_raw_only else None

    @property
    def _nul(self) -> str:
        """NUL_ROWS on this table. `raw` holds a car's photos and reports, and Postgres unpacked all of it for every row
        a list left out (#1444): each archived car made its dealership's lists slower. The row's flag, trusted as
        everywhere (#596), rules a NUL out first. NUL_ROWS stays a term of its own, so its partial index still serves."""
        if not (self._light and self._has_raw_only):
            return NUL_ROWS  # a narrow row's text costs less than asking whether its flag counts
        trusted = _trusted_sql("'" + self._tbl.replace("'", "''") + "'::regclass")
        return f"((raw_only IS NOT FALSE OR NOT (SELECT {trusted})) AND {NUL_ROWS})"

    @property
    def _light_tbl(self) -> str:
        """What a handwritten query over many cars reads FROM (#1459): the light copy, under the name `doc`, with the
        full document as `whole`; the table itself while there is no copy. Postgres reads through it as if it were the
        table, so the copy's own indexes (query_indexes.py) apply. `doc` lacks the fields of LIGHT: a query that needs
        one of them reads the table."""
        if not self._light:
            return self._tbl
        return f"(SELECT seq, _id, raw, raw_only, xmin, light AS doc, doc AS whole FROM {self._tbl})"

    def _source(self, flt=None, sort=None) -> tuple[str, tuple]:
        """(what to read FROM, the fields its `doc` leaves out) for a read with this filter and sort: the light copy
        unless they read a field it lacks. The projection doesn't decide it (_read_col takes that from `whole`)."""
        if not self._light or _reads(_filter_paths(flt) | {p for p, _ in sort or ()}, self._light):
            return self._tbl, ()
        return self._light_tbl, self._light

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
        w = _Where(self._flags_tbl)
        w.nul = self._nul
        return w

    def _indexed_fields(self, flt=None, sort=None) -> frozenset:
        """The fields with an index of their own (query_indexes.py) on what a read with this filter and sort reads."""
        from query_indexes import LIGHT_INDEXES, QUERY_INDEXES
        extra = LIGHT_INDEXES.get(self.name, ()) if self._source(flt, sort)[1] else ()
        return frozenset((*QUERY_INDEXES.get(self.name, ()), *extra))

    def _filter_sql(self, w: _Where, flt) -> str | None:
        """`flt` as SQL for this table; `w` may be another table's builder. PostgreSQL unpacks the whole document, photos
        included, for every containment test, and plans as if that were free: on a small table one look-up by id read
        every row four times. So a field with an index of its own (query_indexes.py) is compared as text, which is one
        look-up in that index, or one test per row. A list of car ids is one test too: cars are the widest rows (#1459)."""
        before = w.indexed, w.one_pass, w.tbl, w.nul
        w.indexed, w.tbl, w.nul = self._indexed_fields(flt), self._flags_tbl, self._nul
        w.one_pass = w.indexed | {"id"} if self.name == "submissions" else w.indexed
        try:
            return w.filter(flt)
        finally:
            w.indexed, w.one_pass, w.tbl, w.nul = before

    async def _conn_pool(self):
        pool = await self._pool.get()
        if not self._ready and self.database._runtime_only:
            from .runtime import COLLECTIONS
            await self.database._ensure_schema(pool)
            if self.name not in COLLECTIONS:
                raise RuntimeError("Unknown runtime collection. Update the owner migration first.")
            self._has_raw_only = self._ready = True
            self._light = LIGHT.get(self.name, ())  # checked with the rest of the schema (runtime.inspect_schema)
        if not self._ready:
            await self.database._ensure_schema(pool)
            # Inside a transaction this needs a second connection; if the pool is held (by transactions queued behind
            # this one), say so after a bounded wait instead of waiting forever. The fix is docstore.prepare().
            in_tx = _TX_CONN.get() is not None
            try:
                acquired = await _checkout(pool, table=True, in_tx=in_tx)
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
                        "seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, doc jsonb NOT NULL, raw_only boolean"
                        + (f", light jsonb GENERATED ALWAYS AS {light_sql(self.name)} STORED" if self.name in LIGHT else "") + ")"
                    )
                    await self._add_raw_only_bounded(conn)
                    if self.name in LIGHT:
                        await self._add_light_bounded(conn)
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

    async def _select(self, flt, conn=None, for_update=False, ordered=True, proj=None, sort=None, *, versions=False) -> list[tuple]:
        """(key, document) of every match; with `versions`, (key, document, the version read) for _swap."""
        w = self._where()
        where = self._filter_sql(w, flt)
        source, left_out = self._source(flt, sort)
        if for_update and left_out:  # found through the light copy, locked and read in the table
            where = where and f"seq IN (SELECT seq FROM {source} WHERE {where})"
            source, left_out = self._tbl, ()
        col = _read_col(proj, flt, sort, w.args, self._flags_tbl, left_out=left_out)
        sql = (f"SELECT _id, {col}{', xmin::text AS version' if versions else ''} FROM {source}"
               + (f" WHERE {where}" if where else "") + (" ORDER BY seq" if ordered else ""))
        if for_update:
            sql += " FOR UPDATE"
        if conn is None:
            pool = await self._conn_pool()
            async with _acquire(pool) as c:
                rows = await c.fetch(sql, *w.args)
        else:
            rows = await conn.fetch(sql, *w.args)
        flt = _for_recheck(flt)
        out = []
        for r in rows:
            d = _load(r["raw"])
            if _match(d, flt):
                out.append((r["_id"], d, r["version"]) if versions else (r["_id"], d))
        return out

    async def _first_matches(self, flt, need: int, proj=None, *, conn=None) -> list[dict]:
        """The first `need` documents matching `flt` in insertion order, fetched in batches."""
        w = self._where()
        where = self._filter_sql(w, flt)
        source, left_out = self._source(flt)
        col = _read_col(proj, flt, None, w.args, self._flags_tbl, left_out=left_out)
        ids = _required_ids(flt)
        # For point lookups, prefer sorting the matching rows over walking the insertion
        # index from the oldest row until LIMIT is reached (often the entire table).
        order = "seq + 0" if ids else "seq"
        flt = _for_recheck(flt)
        n = len(w.args)
        # Most pages pass the recheck. Only widen the read after a rejected
        # candidate, or immediately if SQL could not narrow a nonempty filter.
        refill = max(need * 2, 200)
        batch = refill if flt and not where else need
        sql = (f"SELECT seq, {col} FROM {source} WHERE seq > ${n + 1}" + (f" AND ({where})" if where else "")
               + f" ORDER BY {order} LIMIT ${n + 2}")
        out: list[dict] = []
        last = 0
        pool = await self._conn_pool()
        async with (contextlib.nullcontext(conn) if conn is not None else _acquire(pool)) as c:
            while len(out) < need:
                rows = await c.fetch(sql, *w.args, last, batch)
                for r in rows:
                    d = _load(r["raw"])
                    if _match(d, flt):
                        out.append(d)
                        if len(out) == need:
                            return out
                if len(rows) < batch:
                    break
                last = rows[-1]["seq"]
                batch = refill
        return out

    async def _sorted_matches(self, flt, spec, need: int, proj=None) -> list[dict] | None:
        """The first `need` matches in `spec` order, sorted by Postgres. Mongo's order is reproduced for sort
        values that are missing, null, numbers or strings (byte order, ties in insertion order, as _sorted);
        if any candidate row has anything else (array, object, bool, date, a path through an array, or a NUL
        that jsonb drops), returns None and the caller sorts in Python."""
        if any(p.isdigit() or p.startswith("$") for path, _ in spec for p in path.split(".")):
            return None
        w = self._where()
        where = self._filter_sql(w, flt)
        source, left_out = self._source(flt, spec)
        base = f"FROM {source} WHERE " + (f"({where})" if where else "true")
        n_filter = len(w.args)
        odd, order = [self._nul], []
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
        ways = [(odd, order, w.args)]
        if all(plain_field(f) for f, _ in spec):
            # Usual case: dates or names that are strings (or missing) on every candidate.
            ways.insert(0, (*_text_order(spec, self._nul), w.args[:n_filter]))
        pool, nested = await self._conn_pool(), _TX_CONN.get() is not None
        async with _acquire(pool) as c:
            for odd, order, args in ways:
                read = partial(self._read_sorted, c, flt, base, args, ", ".join(order), need, proj, spec,
                                         self._flags_tbl, left_out, check=" OR ".join(odd))
                # The check and the page are one statement: one snapshot, one trip. Only a page the re-check left short
                # is read again, with its refills, in a transaction that holds one snapshot for all of them.
                docs = await read(refill=nested)
                if docs is False:
                    async with c.transaction(isolation="repeatable_read", readonly=True):
                        docs = await read()
                if docs is not None:
                    return docs
        return None

    @staticmethod
    async def _read_sorted(c, flt, base: str, args: list, order: str, need: int, proj=None, spec=None,
                           tbl: Optional[str] = None, left_out: tuple = (), *, check: Optional[str] = None,
                           refill: bool = True) -> list[dict] | None | bool:
        """The first `need` matches in `order` (ties in insertion order), read in batches and re-checked. None when
        `check` finds a row that `order` can't place; False when the re-check left the page short and `refill` is off."""
        # Fetch one page first. Keep the existing larger refill for sparse
        # matches, and the smaller media refill to bound thumbnail transfer.
        media = isinstance(proj, dict) and proj.get("thumbnail") == 1
        batch = int(need)
        args = list(args)
        col = _read_col(proj, flt, spec, args, tbl, left_out=left_out)
        flt = _for_recheck(flt)
        first = f"{_any_sql(f'{base} AND ({check})')} AS odd, " if check else ""
        out: list[dict] = []
        offset = 0
        while len(out) < need:
            sql = f"SELECT {first}{col} {base} ORDER BY {order}, seq LIMIT {batch} OFFSET ${len(args) + 1}"
            rows = await c.fetch(sql, *args, offset)
            if first and rows and rows[0]["odd"]:
                return None
            for row in rows:
                d = _load(row["raw"])
                if _match(d, flt):
                    out.append(d)
                    if len(out) == need:
                        return out
            if len(rows) < batch:
                break
            if not refill:
                return False
            first = ""
            offset += batch
            if media:
                # Refill a shortfall without fetching another whole page. If many candidates
                # fail the lossless check, retain a substantial batch instead of walking by ones.
                batch = max(need - len(out), min(need, 64), 32)
            else:
                # Grow with what was read: each page skips the ones before it, so equal pages over a sparse filter
                # cost the square of the table.
                batch = min(max(need * 2, 200, offset), 5000)
        return out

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

    async def _add_light_bounded(self, conn) -> None:
        """The light copy (LIGHT, #1459) of a table that existed before it. Adding a generated column rewrites the table
        with it locked, so on a hosted database the owner job does this once (its check requires it, runtime.py); here
        it waits COMMIT_ORDER_LOCK_TIMEOUT_MS at most for the lock. Without it reads use `doc`, as before; the next start
        tries again. A `light` column built any other way is left alone and never used (_light_ready)."""
        if await _light_ready(conn, self.name, self._tbl):  # looked up first: ALTER TABLE locks even with nothing to do
            self._light = LIGHT[self.name]
            return
        try:
            async with conn.transaction():  # a savepoint
                await conn.execute(f"SET LOCAL lock_timeout = {int(COMMIT_ORDER_LOCK_TIMEOUT_MS)}")
                await conn.execute(f"ALTER TABLE {self._tbl} ADD COLUMN IF NOT EXISTS light jsonb "
                                   f"GENERATED ALWAYS AS {light_sql(self.name)} STORED")
            await conn.execute(UNBOUNDED)  # the rest of first use as before
        except Exception:
            logging.getLogger(__name__).exception(
                "docstore: could not add the light copy to %s (it needs the table to itself). Reads use the whole "
                "record until it is added; the next start tries again.", self.name)
        self._light = LIGHT[self.name] if await _light_ready(conn, self.name, self._tbl) else ()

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
            async with pool.acquire(timeout=ACQUIRE_TIMEOUT) as conn:  # changes a session setting: cleaned on release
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
            where = self._filter_sql(w, flt or {})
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

    async def find_one(self, filter=None, projection=None, *args, sort=None, skip=0, _reader=None, **_ignored):
        if filter is not None and not isinstance(filter, dict):
            filter = {"_id": filter}
        if _reader is not None:
            if sort or skip:
                raise ValueError("Shared reader only supports first-match lookups")
            docs = await self._first_matches(filter, 1, projection, conn=_reader)
            return _project(docs[0], projection) if docs else None
        docs = await Cursor(self, filter, projection, sort=sort, skip=skip, limit=1).to_list(1)
        return docs[0] if docs else None

    async def count_documents(self, filter=None, *, skip=0, limit=0, **_ignored):
        w = self._where()
        where = self._filter_sql(w, filter or {})
        if w.exact:  # the SQL is the exact filter: let Postgres count instead of loading every row
            pool = await self._conn_pool()
            base = f"FROM {self._source(filter)[0]} WHERE " + (f"({where})" if where else "true")
            # One statement is one snapshot: no transaction around it, which is two more trips. Postgres counts the rows
            # it can judge; the rare odd ones (arrays, NUL strings) come back and are checked here.
            counted = "count(*) AS n, NULL AS odd"
            if w.odd:
                odd = "COALESCE(" + " OR ".join(f"({o})" for o in w.odd) + ", false)"
                counted = f"count(*) FILTER (WHERE NOT {odd}) AS n, array_agg(raw) FILTER (WHERE {odd}) AS odd"
            async with _acquire(pool) as c:
                r = await c.fetchrow(f"SELECT {counted} {base}", *w.args)
            n = r["n"] + sum(1 for raw in r["odd"] or () if _match(_load(raw), filter or {}))
        else:  # a count needs no order, and only the fields its filter reads (#1459)
            n = len(await self._select(filter or {}, ordered=False, proj=dict.fromkeys(_filter_paths(filter), 1)))
        n = max(0, n - (skip or 0))
        return min(n, limit) if limit else n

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

    async def distinct_rows(self, fields, filter=None) -> list[tuple[dict, int]]:
        """The distinct combinations of the top-level `fields` among the documents matching `filter`, each with the
        number of documents that hold it, in order of first appearance. Grouped inside Postgres, so a list built from
        a few fields of a large collection reads only its answer (#1019). A missing field is left out of the
        combination. Same filter rule and `doc` caveat as content_checksum."""
        w = _Where()
        where = w.filter(filter or {})
        source = self._tbl if _reads(fields, self._light) else self._source(filter)[0]
        if not w.exact or w.odd:
            raise _Unsupported(f"docstore: distinct_rows can't judge {filter!r} exactly in SQL")
        cols = ", ".join(f"(doc -> {w.arg(f)}::text)::text" for f in fields)  # as text: grouped by hash, not by sort
        # `||` with nothing unpacks each document once for all its fields; OFFSET 0 keeps it apart from the grouping.
        sql = (f"SELECT {cols}, count(*) FROM (SELECT seq, doc || '{{}}'::jsonb AS doc FROM {source}"
               + (f" WHERE {where}" if where else "") + " OFFSET 0) d"
               + f" GROUP BY {', '.join(str(i + 1) for i in range(len(fields)))} ORDER BY min(seq)")
        pool = await self._conn_pool()
        async with _acquire(pool) as c:
            rows = await c.fetch(sql, *w.args)
        values = {v: _load(v) for v in {v for r in rows for v in r[:-1]} if v is not None}  # few, repeated in many rows
        return [({f: values[v] for f, v in zip(fields, r) if v is not None}, r[-1]) for r in rows]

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

    def _audit_rows(self, op: str, pairs: list) -> list[tuple]:
        """The audit entries for a change, as rows. With no hook installed the change is refused here, before it is
        made (#324)."""
        if pairs:
            _refuse_unaudited(self.name, op)
        if AUDIT_HOOK is None or not pairs or self.name == AUDIT_COLLECTION:
            return []
        rows = []
        for entry in AUDIT_HOOK(self.name, op, pairs):
            entry.setdefault("_id", ObjectId())
            raw = _dump(entry)
            rows.append((_key(entry["_id"]), raw, _jsonb_text(raw)))
        return rows

    def _audit_insert(self, rows: list, args: list) -> str:
        n = len(args)
        args += map(list, zip(*rows))
        return (f"INSERT INTO {self.database[AUDIT_COLLECTION]._tbl} (_id, raw, doc) SELECT id, raw, doc::jsonb "
                f"FROM unnest(${n + 1}::text[], ${n + 2}::text[], ${n + 3}::text[]) AS a(id, raw, doc)")

    async def _record(self, conn, op: str, pairs: list) -> None:
        """Store the audit entries for a write, on the write's own connection and transaction."""
        if rows := self._audit_rows(op, pairs):
            args: list = []
            await conn.execute(self._audit_insert(rows, args), *args)

    async def _change(self, conn, op: str, pairs: list, sql: str, args: list) -> int:
        """Make one change and store its audit entries in a single statement, which Postgres commits whole or not at
        all: the usual write is one round trip, where BEGIN, the change, each entry and COMMIT took one each (#1444).
        `sql` defines the CTE `written`, a row for every record changed. None changed: no entries, and nothing the
        audit hook left for after the commit. Returns how many changed."""
        waiting = _AFTER_COMMIT.get()
        kept, changed = len(waiting or ()), 0
        try:
            if rows := self._audit_rows(op, pairs):
                sql += f", noted AS ({self._audit_insert(rows, args)} WHERE EXISTS (SELECT 1 FROM written))"
            changed = await conn.fetchval(f"WITH {sql} SELECT count(*) FROM written", *args)
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None
        finally:
            if waiting and not changed:
                del waiting[kept:]
        return changed

    async def _insert(self, conn, doc: dict, audited: bool = True) -> None:
        raw = _dump(doc)
        await self._change(conn, "insert", [(None, doc)] if audited else [], f"written AS (INSERT INTO {self._tbl} (_id, raw, doc) "
                           "VALUES ($1, $2, $3::jsonb) RETURNING 1)", [_key(doc["_id"]), raw, _jsonb_text(raw)])

    async def _swap(self, conn, op: str, rows: list[tuple], audited: Optional[list] = None) -> bool:
        """Update or delete exactly the versions read, `rows` of (key, before, version, after), in one statement. False,
        and nothing changed, when any of them has been changed or deleted since. Postgres gives every version of a row
        the id of the transaction that wrote it (xmin). The rows are locked before the first is written, but never waited
        for: this statement already holds the table's write lock, so an index being built would wait for it, and every
        other write for the index. A row another writer holds counts as changed. `audited`: the rows its audit entries
        cover, when this is one part of a longer change."""
        args = [[r[0] for r in rows], [r[2] for r in rows]]
        held = (f"held AS MATERIALIZED (SELECT 1 FROM {self._tbl} t JOIN unnest($1::text[], $2::text[]) AS v(id, version) "
                "ON t._id = v.id WHERE t._id = ANY($1::text[]) AND t.xmin::text = v.version ORDER BY t.seq "
                "FOR UPDATE OF t SKIP LOCKED)")
        only = "t._id = ANY($1::text[]) AND (SELECT count(*) FROM held) = cardinality($1::text[])"
        if op == "delete":
            write = f"DELETE FROM {self._tbl} t WHERE {only}"
        else:
            raws = [_dump(r[3]) for r in rows]
            args += [raws, [_jsonb_text(raw) for raw in raws]]
            write = (f"UPDATE {self._tbl} t SET raw = n.raw, doc = n.doc::jsonb FROM unnest($1::text[], $3::text[], $4::text[]) "
                     f"AS n(id, raw, doc) WHERE t._id = n.id AND {only}")
        return bool(await self._change(conn, op, [(r[1], r[3]) for r in (rows if audited is None else audited)],
                                       f"{held}, written AS ({write} RETURNING 1)", args))

    @contextlib.asynccontextmanager
    async def _write_scope(self, join_transaction: bool, *, single_statement: bool = False):
        """By default each write gets its own rollback boundary: a savepoint inside a transaction, and outside one its
        own transaction, or none for a write that is one statement (Postgres commits that alone). Only opt in to joining when
        the caller lets all errors escape its transaction, including audit hook failures."""
        if join_transaction and (_TX_CONN.get() is None or not _TX_CONN.get().is_in_transaction()):
            raise RuntimeError("join_transaction requires docstore.transaction()")
        async with _write_connection(await self._conn_pool()) as conn:
            if join_transaction or (single_statement and not conn.is_in_transaction()):
                yield conn
            else:
                async with conn.transaction():
                    yield conn

    async def insert_one(self, document, *, join_transaction=False, **_ignored):
        if "_id" not in document:
            document["_id"] = ObjectId()
        stored = _derived(self.name, document)
        async with self._write_scope(join_transaction, single_statement=True) as conn:
            await self._insert(conn, stored)
        return InsertOneResult(document["_id"], True)

    async def insert_many(self, documents, ordered=True, **_ignored):
        given = list(documents)
        for d in given:
            if "_id" not in d:
                d["_id"] = ObjectId()
        pool = await self._conn_pool()
        documents = [_derived(self.name, d) for d in given]  # as stored
        first_err = None
        async with _write_connection(pool) as conn:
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
                                await self._insert(conn, d, audited=False)  # they are one act: recorded together below
                            inserted.append(d)
                        except DuplicateKeyError as e:
                            first_err = first_err or e
                            if ordered:
                                break
                await self._record(conn, "insert", [(None, d) for d in inserted])
        if first_err:
            raise first_err
        return InsertManyResult([d["_id"] for d in documents], True)

    async def _targets(self, conn, filter, many: bool, sort=None, *, lock=False) -> list[tuple[str, dict, str]]:
        """The rows a write will touch, found WITHOUT locking unless `lock`: (key, document, version)."""
        rows = await self._select(filter, conn=conn, for_update=lock, versions=True)
        if sort and rows:
            order = _sorted([r[1] for r in rows], _norm_sort(sort))
            by_id = {id(r[1]): r for r in rows}
            rows = [by_id[id(d)] for d in order]
        return rows if many else rows[:1]

    async def _lock_targets(self, conn, filter, many: bool, sort=None, targets=None) -> list[tuple[str, dict, str]]:
        """Find the rows a write will touch WITHOUT locking (`targets`, when just read), then lock only those rows and
        re-check them.

        Locking every candidate row (SELECT ... FOR UPDATE over whatever the SQL push-down can't exclude)
        would lock whole tables for filters that aren't pushed down. Re-checking under the lock keeps
        the write correct if a row changed between the read and the lock.
        """
        for _ in range(5):
            targets = targets or await self._targets(conn, filter, many, sort)
            if not targets:
                return []
            keys = [r[0] for r in targets]
            locked = await conn.fetch(f"SELECT _id, raw, xmin::text AS version FROM {self._tbl} WHERE _id = ANY($1::text[]) "
                                      "ORDER BY seq FOR UPDATE", keys)
            fresh = {r["_id"]: (r["_id"], _load(r["raw"]), r["version"]) for r in locked}
            still = [fresh[k] for k in keys if k in fresh and _match(fresh[k][1], filter)]
            if many or still:
                return still
            targets = None  # the single target changed or vanished between read and lock: look again
        return []

    async def _apply(self, conn, rows: list[tuple], update, *, locked=False):
        """Apply `update` to the rows read. None, and nothing changed, when they must be locked first."""
        changed = []
        before = after = None
        for key, doc, version in rows:
            new = _derived(self.name, _apply_update(doc, update, is_insert=False))
            if "_id" in doc and not _eq(new.get("_id"), doc["_id"]):
                raise OperationFailure("Performing an update on the path '_id' would modify the immutable field '_id'", 66)
            if _dump(new) != _dump(doc):
                changed.append((key, doc, version, new))
            before, after = doc, new
        if not locked and (len(rows) > SWAP_ROWS or (len(changed) < len(rows) and conn.is_in_transaction())):
            return None  # more than one statement; or a row that stays as it is, which a transaction still holds to its end
        for i in range(0, len(changed), SWAP_ROWS):
            # The whole change is one act in the audit trail (#285), so its first part stores every entry.
            if not await self._swap(conn, "update", changed[i:i + SWAP_ROWS], [] if i else changed):
                return None
        return UpdateResult({"n": len(rows), "nModified": len(changed)}, True), before, after

    async def _update(self, filter, update, *, many: bool, upsert: bool, sort=None, join_transaction=False):
        """Shared engine for update_one / update_many / find_one_and_update. Usually two round trips: read the target
        rows without a lock, then change them if they are still the versions read. When another writer got there first,
        for an upsert that finds nothing and for a long list, the target rows are locked in a transaction."""
        async with self._write_scope(join_transaction, single_statement=True) as conn:
            held = _locks_at_once(conn, filter)
            rows = await self._targets(conn, filter, many, sort, lock=held)
            if not rows and not upsert:
                return UpdateResult({"n": 0, "nModified": 0}, True), None, None
            if rows and (done := await self._apply(conn, rows, update, locked=held)):
                return done
            async with (contextlib.nullcontext() if conn.is_in_transaction() else conn.transaction()):
                rows = rows and await self._lock_targets(conn, filter, many, sort, rows)
                if not rows and upsert:
                    # Serialise concurrent upserts on this collection, then re-check.
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", self._tbl + ":upsert")
                    rows = await self._lock_targets(conn, filter, many, sort)
                if rows or not upsert:
                    if done := await self._apply(conn, rows, update, locked=True):
                        return done
                    raise RuntimeError(f"docstore: a locked row of {self.name} changed")  # can't happen; never half done
                new = _derived(self.name, _apply_update(_upsert_seed(filter), update, is_insert=True))
                if "_id" not in new:
                    new = {"_id": ObjectId(), **new}
                await self._insert(conn, new)
                return UpdateResult({"n": 1, "nModified": 0, "upserted": new["_id"]}, True), None, new

    async def update_one(self, filter, update, upsert=False, *, join_transaction=False, **_ignored):
        return (await self._update(filter, update, many=False, upsert=upsert, join_transaction=join_transaction))[0]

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

    async def _delete(self, filter, many: bool, sort=None, *, join_transaction=False):
        async with self._write_scope(join_transaction, single_statement=True) as conn:
            rows = await self._targets(conn, filter, many, sort, lock=_locks_at_once(conn, filter))
            if not rows or (len(rows) <= SWAP_ROWS and await self._swap(conn, "delete", [(*r, None) for r in rows])):
                return rows
            async with (contextlib.nullcontext() if conn.is_in_transaction() else conn.transaction()):
                rows = await self._lock_targets(conn, filter, many, sort, rows)
                if rows:
                    await self._change(conn, "delete", [(r[1], None) for r in rows], f"written AS (DELETE FROM {self._tbl} "
                                       "WHERE _id = ANY($1::text[]) RETURNING 1)", [[r[0] for r in rows]])
                return rows

    async def delete_one(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, False))}, True)

    async def delete_many(self, filter, *, join_transaction=False, **_ignored):
        rows = await self._delete(filter, True, join_transaction=join_transaction)
        return DeleteResult({"n": len(rows)}, True)

    async def find_one_and_delete(self, filter, projection=None, sort=None, **_ignored):
        rows = await self._delete(filter, False, sort=sort)
        return _project(rows[0][1], projection) if rows else None

    # ---- indexes & admin

    async def find_locked(self, filter=None, projection=None) -> list[dict]:
        """Inside docstore.transaction(): the matching documents, locked (SELECT ... FOR UPDATE) until the
        transaction ends, so nobody can change them between this read and the transaction's writes."""
        conn = _TX_CONN.get()
        if conn is None:
            raise RuntimeError("find_locked() must be called inside docstore.transaction()")
        await self._conn_pool()  # make sure the table exists
        rows = await self._select(filter, conn=conn, for_update=True, proj=projection)
        return [_project(d, projection) if projection else d for _, d in rows]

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
            if not self.database._runtime_only:
                try:
                    # Two processes creating the same index at once (replicas starting together) can make Postgres
                    # refuse one with a duplicate pg_class row, IF NOT EXISTS or not: one at a time, across processes.
                    async with conn.transaction():
                        await conn.execute(UNBOUNDED)  # a unique index on a large table may take minutes to build
                        await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "index:" + idx)
                        await conn.execute(sql)
                except asyncpg.PostgresError as e:
                    raise OperationFailure(f"index build failed: {e}") from None
            # Both modes: a matching name alone could hide the wrong expression, filter or an interrupted build, and
            # IF NOT EXISTS keeps a same-named index built differently (#1103).
            row = await conn.fetchrow(
                "SELECT pg_get_expr(i.indpred, i.indrelid) AS pred, "
                "ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, false) FROM generate_series(1, i.indnkeyatts) k) AS keys "
                "FROM pg_index i WHERE i.indrelid = to_regclass($1) AND i.indexrelid = to_regclass($2) "
                "AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate",
                self._tbl, f"{_ident(self.database._schema)}.{idx}")

            def canonical(s):
                # pg_get_expr adds explicit casts and grouping around these fixed, AND-only expressions.
                return re.sub(r"('(?:[^']|'')*')|::text(?:\[\])?|[()\s]", lambda m: m[1] or "", s or "")

            if (not row or canonical(", ".join(row["keys"])) != canonical(exprs)
                    or canonical(row["pred"]) != canonical(" AND ".join(preds))):
                raise OperationFailure(f"Missing or incorrect unique index {idx}. Run the owner migration.")
        return name

    async def drop_index(self, name: str):
        if self.database._runtime_only:
            raise RuntimeError("Runtime may not drop indexes")
        pool = await self._conn_pool()
        idx = _ident((_table_name(self.name)[:30] + "__" + re.sub(r"\W", "_", name))[:63])
        async with _acquire(pool) as conn:
            await conn.execute(f"DROP INDEX IF EXISTS {_ident(self.database._schema)}.{idx}")

    async def create_indexes(self, indexes, **_ignored):
        return [await self.create_index(i.document["key"].items(), **{k: v for k, v in i.document.items() if k != "key"}) for i in indexes]

    async def drop(self, **_ignored):
        """Remove the whole collection. With the audit hook installed the drop is recorded, with how many documents
        went, in the same transaction (#296); the governance stores themselves can't be dropped."""
        if self.database._runtime_only:
            raise RuntimeError("Runtime may not drop collections")
        # The governance stores can't be dropped through docstore at all, with or without a hook or an opt-out
        # (#324 review): the check stands on its own, before anything that depends on the hook.
        if self.name in PROTECTED_FROM_DROP:
            raise RuntimeError(f"{self.name} is a governance store and can't be dropped")
        _refuse_unaudited(self.name, "drop")
        audited = AUDIT_HOOK is not None
        if audited:
            await self.database[AUDIT_COLLECTION]._conn_pool()  # the audit table exists before the transaction
        pool = await self._pool.get()
        async with _write_connection(pool) as conn:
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
        mode = os.environ.get("DB_SCHEMA_MODE", "manage").strip().lower()
        if mode not in ("manage", "runtime"):
            raise RuntimeError("DB_SCHEMA_MODE must be manage or runtime")
        self._runtime_only = mode == "runtime"
        self._schema = re.sub(r"[^a-z0-9_]", "_", name.lower())[:63] or "public"
        self._collections: dict[str, Collection] = {}
        self._ttl: dict[str, list] = {}
        self._schema_ready = False

    async def _ensure_schema(self, pool):
        if not self._schema_ready:
            async with _acquire(pool) as conn:
                if self._runtime_only:
                    from .runtime import inspect_schema
                    async with conn.transaction(isolation="repeatable_read", readonly=True):
                        await inspect_schema(self, conn)
                    self._schema_ready = True
                    return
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
