"""Operational trends only. No vehicle, user, dealership, session identifier or speech content."""
import asyncio
import contextvars
from collections import Counter
from datetime import datetime, timedelta

from core import config
from core.db import db
from core.running_costs.tokens import live_duration
from core.util import SAST

FIELDS = ("guided", "notes", "failed", "busy", "duplicates", "closed", "metered", "seconds",
          "peak_slots", "platform_full", "site_full", "check_errors", "check_stops", "restarts",
          "video_seconds", "unknown", "usd_micro", "requests", "priced", "recordings", "indexed", "learned")
_pending = {}
_writer = None


def note(**values):
    """Coalesce per worker, independent of request latency and audit transactions."""
    global _writer
    day = datetime.now(SAST).date().isoformat()
    bucket = _pending.setdefault(day, Counter())
    for key, value in values.items():
        if key in FIELDS and type(value) is int and value > 0:
            if key == "peak_slots":
                bucket[key] = max(bucket[key], value)
            else:
                bucket[key] += value
    if _writer is None or _writer.done():
        _writer = asyncio.create_task(_drain(), context=contextvars.Context(), name="ava-counts")


def closed(usage, video, delegate):
    counts = dict(closed=1, requests=len(delegate.seen) if delegate else 0, priced=delegate.priced if delegate else 0)
    try:
        duration = live_duration(usage)
    except (ValueError, TypeError, OverflowError):
        note(**counts, unknown=1)
        return
    total = duration["seconds"]
    paused = duration["paused_seconds"] or 0
    camera = min(total, video or 0)
    cost = ((total - paused) * .05 + paused * .02 + camera * .02) / 60
    note(**counts, seconds=round(total), video_seconds=round(camera), metered=1,
         usd_micro=round(cost * 1_000_000), unknown=int(video is None))


async def _drain():
    while _pending:
        await asyncio.sleep(.5)
        for day in list(_pending):
            counts = _pending.pop(day)
            try:
                async with asyncio.timeout(4):
                    peak = counts.pop("peak_slots", 0)
                    changes = {"$inc": dict(counts)} if counts else {}
                    if peak:
                        changes["$max"] = {"peak_slots": peak}
                    await db.operations_settings.update_one({"_id": "ava-day-" + day}, changes, upsert=True)
            except Exception:
                # An uncertain commit cannot safely be replayed. Never interfere with inspection or billing.
                config.logger.warning("Ava usage counts may be incomplete.")


async def flush():
    if _writer and not _writer.done():
        await asyncio.shield(_writer)


async def history():
    today = datetime.now(SAST).date()
    keys = {"ava-day-" + str(today - timedelta(days=i)): str(today - timedelta(days=i)) for i in range(30)}
    rows = await db.operations_settings.find({"_id": {"$in": list(keys)}}).to_list(len(keys))
    by_day = {row["_id"]: row for row in rows}
    return [{"day": day, **{name: by_day.get(key, {}).get(name, 0) for name in FIELDS}}
            for key, day in keys.items()]
