"""Small, per-loop index of live page keys. Never stores a car, credential or permission.

A poll version alone misses direct SQL, expired feeds and the interval between a
commit and publication. Instead require the same PostgreSQL visibility snapshot,
database, primary instance and clock window. Any intervening committed write,
including an unrelated one, can cost a miss. Routes still load and authorise the
selected cars, decisions and report presence afresh on every request.
"""
import hashlib
import json
import logging
import time
from collections import OrderedDict
from typing import NamedTuple

from anyio.lowlevel import RunVar

import docstore
from docstore.query import NUL_ROWS, not_string, string_key


_pages = RunVar("cover-candidate-pages", default=None)
_hints = RunVar("cover-window-hints", default=None)
_reuse = RunVar("cover-page-reuse", default=(0, 0))
MAX_PAGES = 128
MAX_BYTES = 64 * 1024
MAX_AGE = 15
# Use the statement's own snapshot, never a version obtained after the query.
# A promoted replica, a restart or a different database must invalidate reuse.
STAMP = """CASE WHEN NOT pg_is_in_recovery() THEN
    ARRAY[current_database()::text,current_user::text,pg_postmaster_start_time()::text,
          current_setting('TimeZone'), pg_current_snapshot()::text] END"""
CLOCK = "extract(epoch from now())::float8"
BOUNDARY = """extract(epoch from least(
    min(deadline),
    (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
))::float8"""
# At midnight "today" changes. A vehicle also becomes due 24 hours before expiry.
DASHBOARD_BOUNDARY = """extract(epoch from least(
    min(deadline), min(deadline - interval '24 hours') FILTER (WHERE deadline > now() + interval '24 hours'),
    (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC',
    (date_trunc('day', now() AT TIME ZONE 'Africa/Johannesburg') + interval '1 day') AT TIME ZONE 'Africa/Johannesburg'
))::float8"""


class _Hint(NamedTuple):
    expires: float
    version: str
    stamp: list[str]
    sql: str
    args: list
    personal: tuple[str, int] | None
    facts: str


class WindowRead:
    """A repeated authenticated read can issue the same bounded card SELECT with the account.

    Only the statement, bound keys and aggregate display facts survive. The caller still reconstructs
    the query from scratch after authorisation. Discard speculative rows unless
    the version, scope, ordered keys and complete statement still agree.
    """
    tables = ()

    def __init__(self, db, request, token, acting):
        self.db = db
        self.key = _key(db, request.url.path, (request.scope["query_string"], token, acting))
        self.hint = (_hints.get() or {}).get(self.key)
        if self.hint and (time.monotonic() >= self.hint.expires or docstore._TX_CONN.get() is not None):
            self.hint = None
        self.rows = self.probe = self.version = self.personal = self.inputs = None

    def columns(self, where):
        fields = f", {STAMP} AS window_stamp, {CLOCK} AS window_time"
        if not self.hint:
            return fields
        _, _, stamp, sql, args, personal, _ = self.hint
        # This must be the first projection. Its query owns $1..$n.
        if where.args:
            raise ValueError("Window keys must come first")
        where.args.extend(args)
        same = f"{STAMP} = {where.arg(stamp)}::text[]"
        if personal:
            fields += ", " + _personal_columns(self.db, where, *personal, guard=same)
        return fields + f""", CASE WHEN {same} THEN
            (SELECT array_agg(ARRAY[part::text, seq::text, raw] ORDER BY part,seq)
               FROM ({sql}) AS page_rows) END AS window_rows"""

    def collect(self, row):
        if row["window_stamp"] and docstore._TX_CONN.get() is None:
            self.probe = (row["window_stamp"], row["window_time"])
            if self.hint:
                self.rows = row["window_rows"]
                if self.hint.personal and self.probe[0] == self.hint.stamp:
                    self.inputs = _personal_values(row, self.hint.personal[0], self.probe)

    def bind(self, db, current, version):
        if (db is not self.db or not self.probe or current.get("role") != "dealer"
                or not current.get("dealership_id") or current.get("dealer_group_id") or not version):
            return None
        self.version = version
        if self.hint and version != self.hint.version:
            self.rows = self.probe = None
            _hints.get().pop(self.key, None)
            return None
        return self

    def take(self, sql, args):
        if not self.probe or docstore._TX_CONN.get() is not None:
            return None
        if (self.rows and self.hint.sql == sql and self.hint.args == args
                and self.hint.personal == self.personal):
            fresh = [{"part": int(part), "seq": int(seq), "raw": raw} for part, seq, raw in self.rows]
            return fresh, json.loads(self.hint.facts)
        return None

    def remember(self, sql, args, facts):
        # Never store a vehicle, an offer, a view or any permission decision.
        if not self.probe or docstore._TX_CONN.get() is not None:
            return
        encoded = json.dumps(facts, separators=(",", ":"))
        if len(sql) + len(repr(args)) + len(encoded) <= MAX_BYTES and len(self.probe[0][-1]) <= 4096:
            hints = _hints.get()
            if hints is None:
                hints = OrderedDict()
                _hints.set(hints)
            hints[self.key] = _Hint(time.monotonic() + MAX_AGE, self.version, self.probe[0], sql, args,
                                    self.personal, encoded)
            hints.move_to_end(self.key)
            while len(hints) > MAX_PAGES:
                hints.popitem(last=False)


def _personal_columns(db, w, user_id, limit, *, guard="true"):
    pref = w.filter({"_id": user_id})
    saved = w.filter({"user_id": user_id})
    if not pref or not saved:
        return None
    return f"""CASE WHEN {guard} THEN
                 (SELECT raw FROM {db.cover_preferences._tbl} WHERE {pref} LIMIT 1) END AS prefs,
               CASE WHEN {guard} THEN ARRAY(SELECT raw FROM {db.saved_cars._tbl} WHERE {saved}
                     ORDER BY ({NUL_ROWS} OR {not_string('saved_at')}) IS TRUE DESC,
                              {string_key('saved_at')} DESC NULLS LAST, seq LIMIT {w.arg(limit)}) END AS saved"""


async def personal_inputs(db, user_id, limit, read=None):
    """Read preferences, bounded bookmarks and the visibility stamp in the same statement.

    Only ordinary bookmark keys can use the SQL sort. Keep the cursor fallback
    for unusual legacy data or an imprecise user match.
    """
    if read and read.inputs and read.hint.personal == (user_id, limit):
        read.personal = (user_id, limit)
        return read.inputs
    async with docstore.read_connection(db, ["cover_preferences", "saved_cars"]) as conn:
        w = docstore._Where()
        columns = _personal_columns(db, w, user_id, limit)
        if not columns:
            return None
        row = await conn.fetchrow(f"SELECT {STAMP} AS stamp, {CLOCK} AS observed, {columns}", *w.args)
        probe = None if conn.is_in_transaction() else (row["stamp"], row["observed"])
    if read:
        read.rows = None
        read.personal = (user_id, limit)
    return _personal_values(row, user_id, probe)


def _personal_values(row, user_id, probe):
    prefs = docstore._load(row["prefs"]) if row["prefs"] else None
    if prefs is not None:
        if prefs.get("_id") != user_id:
            return None
        prefs = docstore._project(prefs, {"_id": 0, "picks": 1, "learning": 1})
    bookmarks = [docstore._load(raw) for raw in row["saved"]]
    for item, raw in zip(bookmarks, row["saved"]):
        if (item.get("user_id") != user_id or "\\u0000" in raw
                or not isinstance(item.get("saved_at"), (str, type(None)))):
            return None
    return prefs, list(dict.fromkeys(item["submission_id"] for item in bookmarks)), probe


def _key(db, sql, args):
    # Do not keep search text or user preferences in the cache key.
    return db, hashlib.sha256(sql.encode() + b"\0" + repr(args).encode()).digest()


def _count_selection(hit: bool) -> None:
    # One sample per eligible candidate selection. A probe miss only counts
    # once the replacement query returns. No SQL, keys or request identifiers.
    reads, hits = _reuse.get()
    reads += 1
    hits += int(hit)
    if reads == 100:
        _reuse.set((0, 0))
        logging.getLogger(__name__).info("Cover page selections reads=%d hits=%d", reads, hits)
    else:
        _reuse.set((reads, hits))


def lookup(db, sql, args, probe):
    index = _pages.get()
    if not index or probe is None or docstore._TX_CONN.get() is not None:
        return None
    key = _key(db, sql, args)
    entry = index.get(key)
    if entry:
        expires, previous, start, stop, encoded = entry
        stamp, now = probe
        if time.monotonic() < expires and stamp == previous and start <= now < stop:
            index.move_to_end(key)
            result = json.loads(encoded)
            _count_selection(True)
            return result
    return None


async def read(db, conn, sql, args, *, waiting, checked=False):
    """SQL and its complete argument list include user, scope, sort, votes, filters and offset."""
    if not waiting or docstore._TX_CONN.get() is not None or conn.is_in_transaction():
        row = dict(await conn.fetchrow(sql, *args))
        if waiting:
            for name in ("_stamp", "_start", "_stop"):
                row.pop(name)
        return row
    index = _pages.get()
    if index is None:
        index = OrderedDict()
        _pages.set(index)
    key = _key(db, sql, args)
    if not checked and key in index and time.monotonic() < index[key][0]:
        hit = lookup(db, sql, args, await conn.fetchrow(f"SELECT {STAMP}, {CLOCK}"))
        if hit is not None:
            return hit

    # The query only returns IDs and public facets/counts, never card projections.
    row = dict(await conn.fetchrow(sql, *args))
    _count_selection(False)
    stamp = row.pop("_stamp")
    start, stop = row.pop("_start"), row.pop("_stop")
    if stamp and start < stop and len(stamp[-1]) <= 4096:
        encoded = json.dumps(row, separators=(",", ":"))
        if len(encoded) <= MAX_BYTES:
            index[key] = (time.monotonic() + MAX_AGE, stamp, start, min(stop, start + MAX_AGE), encoded)
            index.move_to_end(key)
            while len(index) > MAX_PAGES:
                index.popitem(last=False)
    return row
