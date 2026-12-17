"""An exact public market response per source and normalised criteria, never a dealer's private match."""
import asyncio
import json
import logging
import math
import os
import time
from collections import Counter
from datetime import datetime, timezone

from anyio.lowlevel import RunVar

import docstore
from core.db import db
from services import live_listings as ll, live_listings_net as net, market_listings as history, market_queue as queue

logger = logging.getLogger(__name__)
MAX_AGE = 6 * 3600
RETENTION = 24 * 3600
REFRESH_INTERVAL = 300
PASS_LIMIT = 6
stats = Counter()
_batches = RunVar("market-snapshot-batches")
_reads = set()


class ReadUnavailable(Exception):
    """Store pressure must never create a wave of new provider requests."""


async def _fetch_group(database, group):
    """One exact primary-key query for up to sixteen simultaneous public lookups."""
    try:
        coll = database.market_snapshots
        async with asyncio.timeout(0.8):
            async with docstore._acquire(await coll._conn_pool()) as conn:
                rows = await conn.fetch(f"SELECT _id, raw FROM {coll._tbl} WHERE _id = ANY($1::text[])",
                                        list(group))
        found = {r["_id"]: json.loads(r["raw"]) for r in rows}
        for key, futures in group.items():
            for future in futures:
                if not future.done():
                    future.set_result(found.get(key))
    except Exception as exc:  # silent-ok: forward to every waiter. lookup logs and counts the read failure.
        for futures in group.values():
            for future in futures:
                if not future.done():
                    future.set_exception(exc)


async def _point(digest):
    if docstore._TX_CONN.get() is not None:
        return await db.market_snapshots.find_one({"_id": digest})
    try:
        batches = _batches.get()
    except LookupError:
        batches = {}
        _batches.set(batches)
    loop = asyncio.get_running_loop()
    database = db
    group = batches.get(id(database))
    if group is None:
        group = batches[id(database)] = {}

        def start():
            if batches.get(id(database)) is group:
                batches.pop(id(database))
            task = loop.create_task(_fetch_group(database, group))
            _reads.add(task)
            task.add_done_callback(_reads.discard)

        loop.call_soon(start)
    future = loop.create_future()
    group.setdefault("s:" + digest, []).append(future)
    if len(group) >= 16:
        batches.pop(id(database), None)
    return await future


def enabled():
    return os.getenv("MARKET_LOCAL_READS") == "1" and net.queued() and history.storing()


def _stamp(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="microseconds")


async def save(site, make, model, criteria, data):
    """Called only after the worker has successfully published with a current lease."""
    if not enabled() or not queue._valid(site, make, model, criteria):
        return
    digest = queue._digest(site, make, model, criteria)
    public = queue._public(data, site)
    observed = public["fetched_at"]
    if not 0 <= time.time() - observed < MAX_AGE:
        return
    features = [ll.advert_features(row, make, model) for row in public["listings"]]
    payload = json.dumps({**public, "features": features}, separators=(",", ":"), allow_nan=False)
    if len(payload) > queue.MAX_RESULT:
        return
    await docstore.prepare(db, ["market_snapshots"])
    async with docstore.transaction(db):
        await docstore.lock("market_snapshot:" + digest)
        previous = await db.market_snapshots.find_one({"_id": digest}, {"observed_at": 1})
        stamp = _stamp(observed)
        if previous and previous["observed_at"] >= stamp:
            return
        await db.market_snapshots.update_one({"_id": digest}, {"$set": {
            "observed_at": stamp, "source": site, "version": 1, "payload": payload}}, upsert=True)
    stats["stored"] += 1


async def lookup(site, make, model, criteria):
    if not enabled() or not queue._valid(site, make, model, criteria):
        return None
    try:
        digest = queue._digest(site, make, model, criteria)
        async with asyncio.timeout(1):
            row = await _point(digest)
        if not row or row.get("_id") != digest or row.get("version") != 1 or row.get("source") != site:
            stats["miss"] += 1
            return None
        if len(row["payload"]) > queue.MAX_RESULT:
            raise ValueError("Invalid snapshot length")
        data = json.loads(row["payload"])
        public = queue._public(data, site)
        features = data["features"]
        if len(features) != len(public["listings"]) or any(
            not isinstance(label, str) or not isinstance(key, str) or not isinstance(got, dict)
            or got.keys() != ll._ATTRS.keys() or any(v is not None and not isinstance(v, str) for v in got.values())
            for label, key, got in features
        ):
            raise ValueError("Invalid comparison features")
        stamp = public["fetched_at"]
        age = time.time() - stamp
        if not math.isfinite(age) or age < 0 or age >= MAX_AGE or row["observed_at"] != _stamp(stamp):
            stats["expired"] += 1
            return None
        stale = age >= ll.CACHE_TTL_S
        if stale and not public["listings"]:
            stats["expired"] += 1
            return None
        stats["older" if stale else "hit"] += 1
        return {**public, "_features": features, "_local": True, "_older": stale}
    except Exception as exc:
        stats["read_error"] += 1
        from core.util import warn_once
        warn_once(logger, "snapshot.read", "Market index read unavailable (%s)", type(exc).__name__)
        raise ReadUnavailable from None


async def expire():
    """Bound cleanup and recheck the observed timestamp in case a refresh won the race."""
    cutoff = _stamp(time.time() - RETENTION)
    rows = await db.market_snapshots.find({"observed_at": {"$lt": cutoff}}, {"_id": 1}).sort(
        "observed_at", 1).limit(500).to_list(500)
    if rows:
        await db.market_snapshots.delete_many({"_id": {"$in": [r["_id"] for r in rows]},
                                               "observed_at": {"$lt": cutoff}})


async def read_or_enqueue(source, make, model, criteria, user_id, dealership_id):
    """Serve current data immediately. Older, nonempty observations may bridge one asynchronous refresh."""
    try:
        local = await lookup(source, make, model, criteria)
    except ReadUnavailable:
        # Read an existing Redis result or join current work. No fresh admission on an uncertain miss.
        return await queue.dispatch(source, make, model, criteria, user_id, dealership_id, poll=True)
    if local and not local["_older"]:
        return "ok", local
    try:
        async with asyncio.timeout(0.15 if local else 2.5):
            state, result = await queue.dispatch(source, make, model, criteria, user_id, dealership_id, defer=True)
    except Exception as exc:
        if not local:
            raise
        logger.warning("Market refresh unavailable (%s)", type(exc).__name__)
        state, result = "unavailable", None
    if local and (not result or result["fetched_at"] <= local["fetched_at"]):
        stats["refresh_" + state] += 1
        return "ok", local
    return state, result
