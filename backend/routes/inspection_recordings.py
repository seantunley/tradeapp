"""Private Ava session audio. Keep original bytes out of every vehicle, draft and list response.

The same content store, trash bundles, backup verifier and expiry sweep as vehicle photos protect
the bytes. Only the server builds recording manifests. They have no photo slots or display grants.
"""
from __future__ import annotations

import asyncio
import struct
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

import docstore
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from core import ava_settings, photo_store
from core.auth import get_current_user
from core.db import db
from core.media_refs import MEDIA, UPLOADS, blob_key
from core.tenancy import write_guard
from routes import inspection
from services import ava_metrics

router = APIRouter()
MAX_BYTES = 16 * 1024 * 1024
_UPLOAD_SLOTS = asyncio.Semaphore(2)
_PLAYBACK_SLOTS = asyncio.Semaphore(2)
BODY_TIMEOUT = 75
PREFIX = "recording-"

# Optional transport envelope, only on authenticated clip writes and requested
# plays. One container byte, one count byte, then (seconds, topic ID) triples.
# Strip it before hashing/storing the audio. No transcript or arbitrary labels.
INDEXED = "audio/vnd.tradeapp.recording-v1"  # Skip origin compression like plain audio.
CONTAINERS = ("audio/webm", "audio/mp4", "audio/ogg")
MAX_MARKS = 64
MAX_SECONDS = 900
TOPICS = 40  # Append-only vocabulary in mobile's recordingTopics.ts.


def _unpack(raw):
    if len(raw) >= 2 and raw[0] < len(CONTAINERS) and 0 < raw[1] <= MAX_MARKS:
        start = 2 + raw[1] * 3
        if start < len(raw):
            if len(raw) - start > MAX_BYTES:
                raise HTTPException(413, "Inspection input is too large.")
            marks = raw[2:start]
            points = list(struct.iter_unpack(">HB", marks))
            if points == sorted(set(points)) and all(s <= MAX_SECONDS and topic < TOPICS for s, topic in points):
                return raw[start:], CONTAINERS[raw[0]], marks.hex()
    raise HTTPException(400, "Invalid recording bookmarks.")


def _owner(current, dealership_id):
    return bool(dealership_id and current.get("role") == "dealer"
                and not current.get("view_all") and current.get("active") is not False
                and current.get("dealership_id") == dealership_id)


def _mine(entry, current):
    return entry.get("user_id") == current.get("id") and _owner(current, entry.get("dealership_id"))


def _summary(entry):
    return {k: entry[k] for k in ("id", "created_at", "mode")}


def _audio_type(raw, declared):
    # Browser MediaRecorder containers. Check the header and an audio track, never serve arbitrary client MIME.
    mime = declared.partition(";")[0].strip().lower()
    head = raw[:65536]
    if mime == "audio/webm" and head.startswith(b"\x1aE\xdf\xa3") and b"webm" in head and b"A_OPUS" in head:
        return mime
    if mime == "audio/ogg" and head.startswith(b"OggS") and b"OpusHead" in head:
        return mime
    if mime == "audio/mp4" and head[4:8] == b"ftyp" and b"soun" in raw:
        return mime
    raise HTTPException(415, "This audio recording could not be recognised.")


@router.post("/inspection/recordings")
async def upload_recording(request: Request, mode: Literal["guided", "notes"], current=Depends(get_current_user)):
    """Stage one completed recording for the signed-in dealer, in their selected dealership."""
    if not inspection.enabled():
        raise HTTPException(404, "Inspection recording is unavailable.")
    uid, dealer = inspection._identity(current)
    if _UPLOAD_SLOTS.locked():
        raise HTTPException(503, "Recordings are busy saving. Please try again.")
    async with _UPLOAD_SLOTS:
        declared = request.headers.get("content-type", "")
        indexed = declared == INDEXED
        limit = MAX_BYTES + (2 + MAX_MARKS * 3 if indexed else 0)
        try:
            raw = await asyncio.wait_for(inspection._body(request, limit), timeout=BODY_TIMEOUT)
        except asyncio.TimeoutError:
            raise HTTPException(408, "Recording upload timed out. Please retry.") from None
        marks = None
        if indexed:
            raw, declared, marks = _unpack(raw)
        mime = _audio_type(raw, declared)
        key = blob_key("original", raw)
        staged = {"blobs": {key: (raw, mime)}}
        await photo_store.stage(staged)
        try:
            async with write_guard(dealer, current):
                await docstore.lock(photo_store.SWEEP_LOCK)
                if not (await db[UPLOADS].delete_one({"id": staged["hold"]})).deleted_count:
                    raise HTTPException(409, "The recording expired. Please retry.")
                now = datetime.now(timezone.utc)
                entry = {"id": uuid.uuid4().hex, "user_id": uid, "dealership_id": dealer,
                         "mode": mode, "created_at": now.isoformat(), "original": {"key": key, "type": mime}}
                if marks and await ava_settings.is_enabled("recording_intelligence"):
                    # Server-only manifest, through draft, archive, restore and resubmission.
                    entry["topics_v1"] = marks
                # Neither the ID nor the owner fields match a photo upload reference.
                await db[UPLOADS].insert_one({"id": PREFIX + entry["id"], "created_at": now, "recording": entry})
        except BaseException:
            await photo_store.release(staged)
            raise
        ava_metrics.note(recordings=1, indexed=int(bool(entry.get("topics_v1"))))
        return _summary(entry)


def _fresh(row, current):
    time = row.get("created_at")
    if isinstance(time, datetime):
        if time.tzinfo is None:
            time = time.replace(tzinfo=timezone.utc)
        if time > datetime.now(timezone.utc) - timedelta(hours=photo_store.UPLOAD_HOURS):
            entry = row.get("recording") or {}
            if _mine(entry, current):
                return entry
    return None


def draft_scope(current):
    """A personal draft containing recordings also requires its original acting dealership, and so does one restored from
    the trash (trash.restore, #1612)."""
    allowed = [None]
    if _owner(current, current.get("dealership_id")):
        allowed.append(current["dealership_id"])
    return {"dealer_id": current["id"], "recording_dealership_id": {"$in": allowed}}


def _draft_entries(draft, current):
    return {item["recording"]["id"]: item["recording"] for item in draft.get("media") or []
            if "recording" in item and _mine(item["recording"], current)}


async def _claim(ids, draft_id, current, *, submitting):
    """Transfer references inside the draft or submission transaction. Lock rows before the sweep."""
    match = {"id": draft_id, **draft_scope(current)}
    draft = {}
    if draft_id:
        rows = await db.submission_drafts.find_locked(match, {"media": 1})
        draft = rows[0] if rows else {}
    entries = _draft_entries(draft, current)
    missing = [PREFIX + i for i in ids if i not in entries]
    if missing:
        rows = await db[UPLOADS].find_locked({"id": {"$in": missing}})
        for row in rows:
            if entry := _fresh(row, current):
                entries[entry["id"]] = entry
    if any(i not in entries for i in ids):
        raise HTTPException(409, "An inspection recording is no longer available. Reopen the draft or retry the upload.")
    if submitting and draft and len(missing) < len(ids):
        # Prevent another submission from taking the same saved recording, even after a lost response.
        remaining = [item for item in draft["media"] if item.get("recording", {}).get("id") not in ids]
        update = {"$set": {"media": remaining,
            "data.inspection_recording_ids": [i for i in entries if i not in ids]}}
        if not any("recording" in item for item in remaining):
            update["$unset"] = {"recording_dealership_id": ""}
        await db.submission_drafts.update_one(match, update)
    await docstore.lock(photo_store.SWEEP_LOCK)
    if missing:
        await db[UPLOADS].delete_many({"id": {"$in": missing}})
    return [entries[i] for i in ids]


async def keep_draft(ids, draft_id, current):
    return [{"recording": entry} for entry in await _claim(ids, draft_id, current, submitting=False)]


async def _attached(sub_id, dealership_id, manifests=None):
    if manifests is None:
        manifests = [await db[MEDIA].find_one({"id": sub_id}, {"_id": 0, "recordings": 1})]
    manifest = manifests[0] or {} if manifests else {}
    return [row for row in manifest.get("recordings", []) if row["dealership_id"] == dealership_id]


async def bind(payload, media, current, dealership_id, previous=None):
    """Only a re-submission of this exact vehicle can inherit already attached recordings."""
    ids = payload.inspection_recording_ids
    recordings = await _attached(previous, dealership_id) if previous else []
    if ids:
        if not _owner(current, dealership_id):
            raise HTTPException(403, "Choose the dealership for this inspection.")
        recordings.extend(await _claim(ids, payload.inspection_recording_draft_id, current, submitting=True))
    if recordings:
        media["set"]["recordings"] = recordings


async def add_summaries(sub, current, manifests=None):
    if _owner(current, sub.get("dealership_id")):
        entries = await _attached(sub["id"], sub["dealership_id"], manifests)
        if entries:
            sub["inspection_recordings"] = [_summary(e) for e in entries]


async def _play(entry, indexed):
    if entry:
        if _PLAYBACK_SLOTS.locked():
            raise HTTPException(503, "Recordings are busy. Please try again.")
        async with _PLAYBACK_SLOTS:
            original = entry["original"]
            got = await photo_store.BLOBS.get(original["key"])
            if got and got[1] == original["type"]:
                audio, mime = got
                if indexed and entry.get("topics_v1") and await ava_settings.is_enabled("recording_intelligence"):
                    marks = bytes.fromhex(entry["topics_v1"])
                    audio = bytes((CONTAINERS.index(mime), len(marks) // 3)) + marks + audio
                    mime = INDEXED
                return Response(audio, media_type=mime,
                                headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
    raise HTTPException(404, "Recording not found.")


@router.get("/inspection/recordings/{recording_id}")
async def play_draft(recording_id: str, draft_id: str | None = None, indexed: bool = False, current=Depends(get_current_user)):
    """The uploader only, including when the recording has been checkpointed in their private draft."""
    row = await db[UPLOADS].find_one({"id": PREFIX + recording_id}) or {}
    entry = _fresh(row, current)
    if not entry and draft_id:
        draft = await db.submission_drafts.find_one({"id": draft_id, "dealer_id": current["id"]}, {"media": 1})
        entry = _draft_entries(draft or {}, current).get(recording_id)
    return await _play(entry, indexed)


@router.get("/submissions/{sub_id}/recordings/{recording_id}")
async def play_recording(sub_id: str, recording_id: str, indexed: bool = False, current=Depends(get_current_user)):
    """Recheck the saved vehicle on every play, including archived vehicles in History."""
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "dealership_id": 1})
    entries = await _attached(sub_id, sub["dealership_id"]) if sub and _owner(current, sub.get("dealership_id")) else []
    return await _play(next((e for e in entries if e["id"] == recording_id), None), indexed)
