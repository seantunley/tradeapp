"""Small, per-loop index of Waiting page keys. Never stores a car, credential or permission.

A poll version alone misses direct SQL, expired feeds and the interval between a
commit and publication. Instead require the same PostgreSQL visibility snapshot,
database, primary instance and clock window. Any intervening committed write,
including an unrelated one, can cost a miss. Routes still load and authorise the
selected cars, decisions and report presence afresh on every request.
"""
import hashlib
import json
import time
from collections import OrderedDict

from anyio.lowlevel import RunVar

import docstore
from docstore.query import NUL_ROWS, not_string, string_key


_pages = RunVar("cover-candidate-pages", default=None)
MAX_PAGES = 128
MAX_BYTES = 64 * 1024
MAX_AGE = 15
# Use the statement's own snapshot, never a version obtained after the query.
# A promoted replica, a restart or a different database must invalidate reuse.
STAMP = """CASE WHEN NOT pg_is_in_recovery() THEN
    ARRAY[current_database(),current_user::text,pg_postmaster_start_time()::text,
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


async def personal_inputs(db, user_id, limit):
    """Read preferences, bounded bookmarks and the visibility stamp in the same statement.

    Only ordinary bookmark keys can use the SQL sort. Keep the cursor fallback
    for unusual legacy data or an imprecise user match.
    """
    async with docstore.read_connection(db, ["cover_preferences", "saved_cars"]) as conn:
        w = docstore._Where()
        pref = w.filter({"_id": user_id})
        saved = w.filter({"user_id": user_id})
        if not pref or not saved:
            return None
        row = await conn.fetchrow(f"""
            SELECT {STAMP} AS stamp, {CLOCK} AS observed,
                   (SELECT raw FROM {db.cover_preferences._tbl} WHERE {pref} LIMIT 1) AS prefs,
                   ARRAY(SELECT raw FROM {db.saved_cars._tbl} WHERE {saved}
                         ORDER BY ({NUL_ROWS} OR {not_string('saved_at')}) IS TRUE DESC,
                                  {string_key('saved_at')} DESC NULLS LAST, seq LIMIT {w.arg(limit)}) AS saved
        """, *w.args)
        probe = None if conn.is_in_transaction() else (row["stamp"], row["observed"])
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
            return json.loads(encoded)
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
