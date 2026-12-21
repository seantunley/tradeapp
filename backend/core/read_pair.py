"""Bound independent read fan-out across dealer lists, Home and report inputs."""
import asyncio

from anyio.lowlevel import RunVar

import docstore


_overlap: RunVar[asyncio.Lock] = RunVar("dealer-read-overlap")


def loop_lock(slot):
    try:
        return slot.get()
    except LookupError:
        lock = asyncio.Lock()
        slot.set(lock)
        return lock


async def read_pair(db, first, second):
    """Overlap two independent reads only with warm capacity. Never queue for the extra slot.

    One additional read at most across all callers per event loop. A transaction
    owns one connection, so the two queries must always run sequentially there.
    """
    lock = loop_lock(_overlap)
    if docstore._TX_CONN.get() is not None:
        return await first(), await second()
    pool = await db.client._pool.get()
    if lock.locked() or pool.get_idle_size() < 2:
        return await first(), await second()
    async with lock:
        other = asyncio.create_task(second())
        try:
            return await first(), await other
        finally:
            # Drain the other read if its sibling fails or the caller disconnects.
            if not other.done():
                other.cancel()
            await asyncio.gather(other, return_exceptions=True)
