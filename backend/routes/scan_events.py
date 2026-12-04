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

The server's own rows (origin "server", written by routes/licence_disc.py for each photo decoded) sit in the same
collection: no user (so no quota), no platform (so never in the app's figures), no VIN, plate or photo; just result
(barcode, ocr, none), pass, decode_ms and megapixels. purge() removes them with the rest.

Counts are SQL counts; the median is taken from the latest MEDIAN_SAMPLE reads of each window (so a request never
loads more than that). purge() deletes events older than KEEP_DAYS and spent quota rows, every PURGE_EVERY_SECONDS
from start-up (start()), whether or not events arrive."""
from __future__ import annotations

import asyncio
import logging
import statistics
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
SERVER_RESULTS = ("barcode", "ocr", "none")  # a photo decoded on the server: barcode, text reading, or neither
MAX_SIDE = 8192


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
    """At start-up: purge now and every PURGE_EVERY_SECONDS."""
    async def run():
        while True:
            try:
                gone = await purge()
                if gone:
                    logger.info("Scan events purged: %d", gone)
            except Exception:
                logger.exception("Scan event purge failed; it runs again later")
            await asyncio.sleep(PURGE_EVERY_SECONDS)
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
    """The server's photo decodes in a window: by result, by the barcode pass that read them (most first, passes that
    read none left out), and the median decode time of the latest MEDIAN_SAMPLE."""
    from routes.licence_disc import PASSES
    mine = {**since, "origin": "server"}
    by_result = {r: await db.scan_events.count_documents({**mine, "result": r}) for r in SERVER_RESULTS}
    by_pass = {p: await db.scan_events.count_documents({**mine, "result": "barcode", "pass": p}) for p in PASSES}
    sample = await db.scan_events.find({**mine, "decode_ms": {"$ne": None}}, {"_id": 0, "decode_ms": 1},
                                       sort=[("at", -1)], limit=MEDIAN_SAMPLE).to_list(MEDIAN_SAMPLE)
    times = [r["decode_ms"] for r in sample if isinstance(r.get("decode_ms"), int)]
    return {"total": sum(by_result.values()), "by_result": by_result,
            "by_pass": dict(sorted(((p, n) for p, n in by_pass.items() if n), key=lambda x: -x[1])),
            "median_decode_ms": round(statistics.median(times)) if times else None}


@router.get("/operations/scan-metrics")
async def scan_metrics(response: Response, _admin: dict = Depends(require_admin)):
    """Success = any read (live, photo, upload, ocr); manual and cancelled are not. The median counts reads only."""
    response.headers["Cache-Control"] = "private, no-store"
    now = datetime.now(timezone.utc)
    return {"windows": [await _window(days, now) for days in WINDOWS]}
