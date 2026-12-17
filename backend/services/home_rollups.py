"""Short-lived Home snapshots. Only invalidation signals cross process boundaries.

Every request resolves its own dealer predicate before entry. A writer can race a
read, so publish only when the revision matches on both sides of the database work.
Time also moves the comparison period. Reconcile active scopes even without a write.
"""
import asyncio
import contextvars
import json
import logging
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime
from time import monotonic

from anyio.lowlevel import RunVar

from core import live_changes, scale_store
from core.util import SAST, warn_once
from services import home_analytics

MAX_SCOPES = 128
MAX_BYTES = 16 * 1024 * 1024
MAX_AGE = 30
ACTIVE_SECONDS = 45
TICK = 10
_state = RunVar("home-rollups")


@dataclass
class _Entry:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    touched: float = field(default_factory=monotonic)
    hot: bool = False
    version: str | None = None
    as_of: datetime | None = None
    saved: float = 0
    body: bytes | None = None


class _Store:
    def __init__(self):
        self.entries = OrderedDict()
        self.worker = None
        self.builders = asyncio.Semaphore(3)

    async def build(self, entry, db, scope, now, offset, version):
        started = monotonic()
        summary = await home_analytics._compute(db, scope, now, offset, expanded=True)
        entry.body = None
        if not version or await live_changes.rollup_version() != version:
            return summary
        try:
            body = json.dumps(summary, separators=(",", ":"), allow_nan=False).encode()
        except (TypeError, ValueError) as exc:
            warn_once(logging.getLogger(__name__), "home_rollups.encode",
                      "Home summary could not be stored (%s)", type(exc).__name__)
            return summary
        if len(body) > MAX_BYTES:
            return summary
        # A dealership with many completed deals can have a much larger snapshot.
        # Enforce a single byte budget in addition to the LRU scope count.
        used = sum(len(e.body) for e in self.entries.values() if e.body)
        for other in self.entries.values():
            if used + len(body) <= MAX_BYTES:
                break
            if other.body:
                used -= len(other.body)
                other.body = None
        entry.body = body
        entry.version, entry.saved, entry.as_of = version, started, now
        return summary

    async def read(self, db, scope, now, offset):
        # Keep the complete resolved predicate including group membership and the
        # legacy owner branch. Never derive visibility from a revision or token.
        key = (db, json.dumps(scope, sort_keys=True), now.date(), offset)
        entry = self.entries.pop(key, None)
        if entry is None:
            entry = _Entry()
        else:
            entry.hot = True
            entry.touched = monotonic()
        self.entries[key] = entry
        if len(self.entries) > MAX_SCOPES:
            self.entries.popitem(last=False)
        if self.worker is None or self.worker.done():
            # No request, transaction, or authentication context follows the worker.
            self.worker = contextvars.Context().run(asyncio.create_task, self.maintain())
        while True:
            version = await live_changes.rollup_version()
            if not version:
                # With no signal there is nothing for another request to reuse.
                # Avoid queuing a whole dealership behind repeated failed probes.
                entry.body = None
                async with self.builders:
                    return await home_analytics._compute(db, scope, now, offset, expanded=True)
            if (version == entry.version and entry.body and now >= entry.as_of
                    and monotonic() - entry.saved < MAX_AGE):
                return json.loads(entry.body)
            if entry.lock.locked():
                # Wait for the builder, then revalidate without serialising every
                # network round trip behind that lock on a sign-in burst.
                async with entry.lock:
                    continue
            async with entry.lock, self.builders:
                return await self.build(entry, db, scope, now, offset, version)

    async def reconcile(self, now):
        # Only revisit recently repeated queries. Bound both work and pool pressure
        # when a write invalidates many scopes. Cold scopes rebuild on demand.
        for key, entry in list(self.entries.items()):
            if key[2] != now.date() or monotonic() - entry.touched >= ACTIVE_SECONDS:
                del self.entries[key]
        active = [(key, e) for key, e in reversed(self.entries.items()) if e.hot and e.body]
        if not active or not scale_store.enabled():
            return
        version = await live_changes.rollup_version()
        if not version:
            return
        refreshed = 0
        for key, entry in active:
            if self.entries.get(key) is not entry or entry.lock.locked():
                continue
            if entry.version == version and monotonic() - entry.saved < MAX_AGE - TICK:
                continue
            db, query, _, offset = key
            pool = await db.client._pool.get()
            if self.builders.locked() or pool.get_idle_size() < 2:
                return
            if (self.entries.get(key) is not entry or not entry.body
                    or entry.lock.locked() or entry.as_of > now):
                continue
            async with entry.lock, self.builders:
                await self.build(entry, db, json.loads(query), now, offset, version)
            refreshed += 1
            if refreshed >= 3 or entry.body is None:
                return

    async def maintain(self):
        while self.entries:
            await asyncio.sleep(TICK)
            try:
                await self.reconcile(datetime.now(SAST))
            except Exception as exc:
                warn_once(logging.getLogger(__name__), "home_rollups.refresh",
                          "Home refresh deferred (%s)", type(exc).__name__)


async def read(db, scope, now, offset):
    try:
        store = _state.get()
    except LookupError:
        store = _Store()
        _state.set(store)
    return await store.read(db, scope, now, offset)


async def close():
    try:
        store = _state.get()
    except LookupError:
        return
    store.entries.clear()
    if store.worker is not None:
        store.worker.cancel()
        await asyncio.gather(store.worker, return_exceptions=True)
        store.worker = None
