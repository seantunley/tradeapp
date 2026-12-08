"""Licence disc scan measurement (#261): one event per scan attempt (how it ended, how long it took, on what), and the
operations console's scan figures for the last 7 and 30 days.

    POST /api/scan-events               signed-in users. Closed fields only, each checked: result, ms_to_result,
                                        platform, browser (a closed list), stream size; anything else is refused, so
                                        no VIN, plate, register number or image can be stored. PER_HOUR an hour per
                                        user, counted in scan_event_quota (one row per user per UTC hour) under a
                                        per-user lock, so concurrent requests can't pass the cap.
    GET  /api/operations/scan-metrics   admins: success rate, count by result, median time to a read, by platform;
                                        and the server's photo decodes: by result, which barcode pass read them,
                                        median decode time.

The server's own rows (origin "server", one per photo the scanner's decode route takes) sit in the same collection:
no user (so no quota), no platform (so never in the app's figures), no VIN, plate or photo; just result (one of
SERVER_RESULTS: how the request ended, so a refused, busy or timed-out photo is never counted as "not read"), pass,
decode_ms and megapixels. purge() removes them with the rest. They are written off the request: record_decode() puts
one on a queue of at most SERVER_QUEUE and returns at once; one writer (start_writer(), at start-up; stop_writer() at
shutdown) inserts them, each within WRITE_TIMEOUT_S. A full queue, a slow or failing database: the row is dropped
and counted (dropped, shown with the figures), never waited for.

Counts are SQL counts; the median is taken from the latest MEDIAN_SAMPLE reads of each window (so a request never
loads more than that). purge() deletes events older than KEEP_DAYS and spent quota rows, every PURGE_EVERY_SECONDS
from start-up (start()), whether or not events arrive."""
from __future__ import annotations

import asyncio

from core import economy  # the shared wake-up in economy mode
import logging
import statistics
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

import docstore
from core.auth import get_current_user, require_admin
from core.db import db

logger = logging.getLogger(__name__)
router = APIRouter()
PER_HOUR = 120
KEEP_DAYS = 35
PURGE_EVERY_SECONDS = 3600
MEDIAN_SAMPLE = 2000
WINDOWS = (7, 30)
RESULTS = ("live", "photo", "upload", "ocr", "manual", "cancelled")
READS = ["live", "photo", "upload", "ocr"]  # success; manual (typed in) and cancelled (left) are not
PLATFORMS = ("web", "ios", "android")
# How a photo sent to the server's decode ended: read by barcode or text; genuinely not read; or never properly tried
# (not an image, too large, the reader busy, the text reader too slow or switched off, an unexpected error).
SERVER_RESULTS = ("barcode", "ocr", "no_read", "invalid_image", "too_large", "busy", "timeout", "ai_unavailable", "error")
SERVER_QUEUE = 200
WRITE_TIMEOUT_S = 2.0
MAX_SIDE = 8192
_decodes: Optional[asyncio.Queue] = None  # made by start_writer(), on the running loop
_writer: Optional[asyncio.Task] = None
dropped = 0  # server rows not written since this process started: queue full, database slow or failing, shutdown
WARN_EVERY_S = 60
_unwarned = 0  # failed writes since the last warning
_warned_at = float("-inf")


def _write_failed() -> None:
    """A row the database didn't take: counted; warned about at most every WARN_EVERY_S, with how many."""
    global dropped, _unwarned, _warned_at
    dropped += 1
    _unwarned += 1
    if time.monotonic() - _warned_at >= WARN_EVERY_S:
        logger.warning("%d disc decode event(s) not recorded since the last warning (database slow or failing)",
                       _unwarned, exc_info=True)
        _unwarned, _warned_at = 0, time.monotonic()


def record_decode(event: dict) -> None:
    """Queue a server decode row for the writer. Never waits and never raises: no room, or no writer, drops it."""
    global dropped
    try:
        _decodes.put_nowait(event)
    except (AttributeError, asyncio.QueueFull):
        dropped += 1


async def _write_decodes(queue: asyncio.Queue) -> None:
    global dropped
    while True:
        event = await queue.get()
        try:
            await asyncio.wait_for(db.scan_events.insert_one(event), WRITE_TIMEOUT_S)
        except asyncio.CancelledError:
            dropped += 1  # stopped mid-write (shutdown): this row is lost too
            raise
        except Exception:
            _write_failed()
        finally:
            queue.task_done()


def start_writer() -> None:
    """At start-up: the queue and its one writer."""
    global _decodes, _writer
    _decodes = asyncio.Queue(maxsize=SERVER_QUEUE)
    _writer = asyncio.create_task(_write_decodes(_decodes), name="scan-decode-writer")


async def stop_writer(grace_s: float = WRITE_TIMEOUT_S) -> None:
    """At shutdown: write what is queued for up to grace_s, then stop; anything left is dropped."""
    global _decodes, _writer, dropped
    queue, task, _decodes, _writer = _decodes, _writer, None, None  # new rows are dropped from here
    if task is None:
        return
    try:
        await asyncio.wait_for(queue.join(), grace_s)
    except asyncio.TimeoutError:
        pass
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    dropped += queue.qsize()


class ScanEventIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    result: Literal["live", "photo", "upload", "ocr", "manual", "cancelled"]
    ms_to_result: Optional[int] = Field(default=None, ge=0, le=3_600_000)
    platform: Literal["web", "ios", "android"]
    browser: Optional[Literal["chrome", "safari", "firefox", "edge", "samsung", "other"]] = None
    stream: Optional[str] = Field(default=None, pattern=r"^\d{1,4}x\d{1,4}$")

    @field_validator("stream")
    @classmethod
    def _sides(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and not all(1 <= int(s) <= MAX_SIDE for s in v.split("x")):
            raise ValueError(f"each side 1 to {MAX_SIDE}")
        return v


@router.post("/scan-events", status_code=204)
async def record_scan_event(body: ScanEventIn, current: dict = Depends(get_current_user)):
    now = datetime.now(timezone.utc)
    hour = now.strftime("%Y-%m-%dT%H")
    async with docstore.transaction(db):
        await docstore.lock("scan-events:" + current["id"])
        key = f"{current['id']}:{hour}"
        row = await db.scan_event_quota.find_one({"id": key}, {"_id": 0, "count": 1}) or {}
        if (row.get("count") or 0) >= PER_HOUR:
            raise HTTPException(429, "Too many scan events")
        await db.scan_event_quota.update_one({"id": key}, {"$inc": {"count": 1}, "$set": {"hour": hour}}, upsert=True)
        await db.scan_events.insert_one({"id": uuid.uuid4().hex, "user_id": current["id"],
                                         "dealership_id": current.get("dealership_id"), "at": now.isoformat(),
                                         **body.model_dump()})
    return Response(status_code=204)


async def purge(now: Optional[datetime] = None) -> int:
    """Delete events older than KEEP_DAYS and quota rows of past hours. Returns how many events went."""
    now = now or datetime.now(timezone.utc)
    await db.scan_event_quota.delete_many({"hour": {"$lt": now.strftime("%Y-%m-%dT%H")}})
    return (await db.scan_events.delete_many({"at": {"$lt": (now - timedelta(days=KEEP_DAYS)).isoformat()}})).deleted_count


def start(background: set) -> None:
    """At start-up: the server decode writer, and purge now and every PURGE_EVERY_SECONDS."""
    start_writer()  # stopped by server.py's shutdown (stop_writer)

    async def run():
        while True:
            try:
                gone = await purge()
                if gone:
                    logger.info("Scan events purged: %d", gone)
            except Exception:
                logger.exception("Scan event purge failed; it runs again later")
            await asyncio.sleep(economy.interval(PURGE_EVERY_SECONDS))
    task = asyncio.create_task(run(), name="scan-event-purge")
    background.add(task)
    task.add_done_callback(background.discard)


def _median(rows: list) -> Optional[int]:
    times = [r["ms_to_result"] for r in rows if isinstance(r.get("ms_to_result"), int)]
    return round(statistics.median(times)) if times else None


async def _window(days: int, now: datetime) -> dict:
    since = {"at": {"$gte": (now - timedelta(days=days)).isoformat()}}
    counts = {p: {r: await db.scan_events.count_documents({**since, "platform": p, "result": r}) for r in RESULTS}
              for p in PLATFORMS}
    sample = await db.scan_events.find({**since, "platform": {"$in": list(PLATFORMS)}, "result": {"$in": READS},
                                        "ms_to_result": {"$ne": None}},
                                       {"_id": 0, "ms_to_result": 1, "platform": 1},
                                       sort=[("at", -1)], limit=MEDIAN_SAMPLE).to_list(MEDIAN_SAMPLE)

    def summary(by_result: dict, rows: list) -> dict:
        total = sum(by_result.values())
        ok = sum(by_result[r] for r in READS)
        return {"total": total, "success_rate": round(ok / total, 4) if total else None, "median_ms": _median(rows)}
    by_result = {r: sum(counts[p][r] for p in PLATFORMS) for r in RESULTS}
    return {"days": days, **summary(by_result, sample), "by_result": by_result,
            "median_sample": len(sample), "median_capped": len(sample) >= MEDIAN_SAMPLE,
            "by_platform": {p: summary(counts[p], [r for r in sample if r.get("platform") == p]) for p in PLATFORMS},
            "server": await _server(since)}


async def _server(since: dict) -> dict:
    """The server's photo decodes in a window: by result; by the barcode pass that read them (every pass the decoder
    has, in the order tried, 0 where it read none: a pass that stays at 0 can go); the median decode time of the
    latest MEDIAN_SAMPLE photos the reader worked on (read or genuinely not read: a refusal or "busy" takes no time
    worth measuring), with how many it covers; and the rows this process couldn't write."""
    from routes.licence_disc import PASSES
    mine = {**since, "origin": "server"}
    by_result = {r: await db.scan_events.count_documents({**mine, "result": r}) for r in SERVER_RESULTS}
    by_pass = {p: await db.scan_events.count_documents({**mine, "result": "barcode", "pass": p}) for p in PASSES}
    sample = await db.scan_events.find({**mine, "result": {"$in": ["barcode", "ocr", "no_read"]}, "decode_ms": {"$ne": None}},
                                       {"_id": 0, "decode_ms": 1}, sort=[("at", -1)], limit=MEDIAN_SAMPLE).to_list(MEDIAN_SAMPLE)
    times = [r["decode_ms"] for r in sample if isinstance(r.get("decode_ms"), int)]
    return {"total": sum(by_result.values()), "by_result": by_result, "by_pass": by_pass,
            "median_decode_ms": round(statistics.median(times)) if times else None,
            "median_sample": len(sample), "median_capped": len(sample) >= MEDIAN_SAMPLE, "dropped_since_start": dropped}


@router.get("/operations/scan-metrics")
async def scan_metrics(response: Response, _admin: dict = Depends(require_admin)):
    """Success = any read (live, photo, upload, ocr); manual and cancelled are not. The median counts reads only."""
    response.headers["Cache-Control"] = "private, no-store"
    now = datetime.now(timezone.utc)
    # median_sample_limit: each median is taken over at most this many of the latest rows (median_capped says when).
    return {"median_sample_limit": MEDIAN_SAMPLE, "windows": [await _window(days, now) for days in WINDOWS]}
