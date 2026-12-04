"""Licence disc scan measurement (#261): one event per scan attempt (how it ended, how long it took, on what), and the
operations console's scan success rate over the last 7 and 30 days.

    POST /api/scan-events               signed-in users; a closed set of checked fields, so no VIN, plate, register
                                        number or image can be stored. PER_HOUR events an hour per user.
    GET  /api/operations/scan-metrics   admins: success rate, share by result, median time to a read, by platform;
                                        and the server's photo decodes: result, which barcode pass read them, median
                                        decode time.

The server's own rows (origin "server", written by routes/licence_disc.py for each photo decoded) sit in the same
collection: no user, no VIN, plate or photo; just result, pass, decode_ms and megapixels.

Events older than KEEP_DAYS are deleted as new ones arrive. Written outside a transaction (not in TX_COLLECTIONS)."""
from __future__ import annotations

import statistics
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from core.auth import get_current_user, require_admin
from core.db import db

router = APIRouter()
PER_HOUR = 120
KEEP_DAYS = 35
WINDOWS = (7, 30)
RESULTS = ("live", "photo", "upload", "ocr", "manual", "cancelled")
FAILED = {"manual", "cancelled"}  # gave up on scanning: typed it in, or left
PLATFORMS = ("web", "ios", "android")
SERVER_RESULTS = ("barcode", "ocr", "none")  # a photo decoded on the server: barcode, text reading, or neither


class ScanEventIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    result: Literal["live", "photo", "upload", "ocr", "manual", "cancelled"]
    ms_to_result: Optional[int] = Field(default=None, ge=0, le=3_600_000)
    platform: Literal["web", "ios", "android"]
    browser: Optional[str] = Field(default=None, max_length=60, pattern=r"^[A-Za-z0-9 ._/()-]*$")
    stream: Optional[str] = Field(default=None, pattern=r"^\d{1,5}x\d{1,5}$")


@router.post("/scan-events", status_code=204)
async def record_scan_event(body: ScanEventIn, current: dict = Depends(get_current_user)):
    now = datetime.now(timezone.utc)
    # ponytail: count then insert, unlocked: a burst can pass the cap by a few. Lock per user if that ever matters.
    if await db.scan_events.count_documents({"user_id": current["id"], "at": {"$gte": (now - timedelta(hours=1)).isoformat()}}) >= PER_HOUR:
        raise HTTPException(429, "Too many scan events")
    await db.scan_events.insert_one({"id": uuid.uuid4().hex, "user_id": current["id"], "dealership_id": current.get("dealership_id"),
                                     "at": now.isoformat(), **body.model_dump()})
    await db.scan_events.delete_many({"at": {"$lt": (now - timedelta(days=KEEP_DAYS)).isoformat()}})
    return Response(status_code=204)


def _summary(rows: list) -> dict:
    ok = [r for r in rows if r.get("result") not in FAILED]
    times = [r["ms_to_result"] for r in ok if isinstance(r.get("ms_to_result"), int)]
    return {"total": len(rows), "success_rate": round(len(ok) / len(rows), 4) if rows else None,
            "median_ms": round(statistics.median(times)) if times else None}


@router.get("/operations/scan-metrics")
async def scan_metrics(response: Response, _admin: dict = Depends(require_admin)):
    """Success = any read (live, photo, upload, ocr); manual and cancelled are not. The median time counts reads only."""
    response.headers["Cache-Control"] = "private, no-store"
    now = datetime.now(timezone.utc)
    # ponytail: summed in Python over 30 days of events; move to SQL if that reaches hundreds of thousands of rows.
    every = await db.scan_events.find({"at": {"$gte": (now - timedelta(days=max(WINDOWS))).isoformat()}},
                                      {"_id": 0, "at": 1, "result": 1, "ms_to_result": 1, "platform": 1, "origin": 1,
                                       "pass": 1, "decode_ms": 1}).to_list(None)
    rows = [r for r in every if r.get("origin") != "server"]
    decodes = [r for r in every if r.get("origin") == "server"]
    windows = []
    for days in WINDOWS:
        cut = (now - timedelta(days=days)).isoformat()
        got = [r for r in rows if r["at"] >= cut]
        counts = Counter(r.get("result") for r in got)
        windows.append({"days": days, **_summary(got),
                        "by_result": {k: counts[k] for k in RESULTS},
                        "by_platform": {p: _summary([r for r in got if r.get("platform") == p]) for p in PLATFORMS},
                        "server": _decodes([r for r in decodes if r["at"] >= cut])})
    return {"windows": windows}


def _decodes(rows: list) -> dict:
    """The server's photo decodes: how they ended, which barcode pass read them (most first), median time."""
    counts = Counter(r.get("result") for r in rows)
    times = [r["decode_ms"] for r in rows if isinstance(r.get("decode_ms"), int)]
    return {"total": len(rows), "by_result": {k: counts[k] for k in SERVER_RESULTS},
            "by_pass": dict(Counter(r["pass"] for r in rows if r.get("pass")).most_common()),
            "median_decode_ms": round(statistics.median(times)) if times else None}
