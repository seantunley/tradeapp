"""A submission's photos (#546): kept beside the record, never inside it. The one module routes, PDFs, the
disc reader and the start-up move call for photos; it alone uses the blob store (core.storage.BLOBS).

A car's record used to hold its photos as base64 (about 4 MB), so every read of the record moved them all. Now:

* the photo bytes are blobs keyed by content hash (core.storage: the database, or private R2 with MEDIA_STORE=r2,
  #148, where every one is sealed with the field encryption key):
  `original/<hash>` is the photo as uploaded, `display/<hash>` a WebP about DISPLAY_EDGE px on the long edge,
  re-encoded from pixels, so it carries no metadata;
* `submission_media` holds one small manifest per submission (`id` = the submission's id) naming them, under the
  record's old field names, only for the fields the record had:
  `photos`: {slot: entry}, `license_disk_photo`: entry or None, where an entry is
  {"original": {"key", "prefix"}, "display": {"key", "type", "w", "h"}}, or {"url": link} for an older https link,
  or {"text": value} for anything else (an empty slot, text that isn't plain base64): kept exactly as it was.

The app is shown display copies. Owner PDFs fingerprint the originals by key and prefix (`pdf_inputs`)
and rebuild the exact values for rendering. Cover reports use only their allowlisted display copies.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import io
import json
import logging
import os
import re
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import HTTPException
from PIL import Image, ImageOps

from core.db import db
from core.media_execution import images as image_pool
from core.media_execution import reports as report_pool
from core.media_refs import (HOLD_PREFIX, MEDIA, ROW_REFS, UPLOADS, USER_MEDIA, blob_key as _key, is_hold,
                             keys as _keys)
from core.storage import BLOBS, list_photo as storage_list_photo, thumbnail
from services.cartrust_store import HOLDERS as CARTRUST_HOLDERS

logger = logging.getLogger(__name__)

FIELDS = ("photos", "license_disk_photo")  # the record's photo fields; both live here now
PANEL_PHOTOS = "panel_photos"  # private inspection photos, keyed by panel ID in the submission manifest only
DISPLAY_EDGE = int(os.environ.get("PHOTO_DISPLAY_EDGE", "1000"))     # px, long edge: sharp on the widest car page
DISPLAY_QUALITY = int(os.environ.get("PHOTO_DISPLAY_QUALITY", "80"))  # WebP: looks the same as the JPEG on screen
MAX_PIXELS = 40_000_000  # a stored photo declaring more is not a photo: kept as it is, never decoded
_PREFIX = re.compile(r"data:image/[a-z+.-]+;base64,", re.I)
_SHOWN_TYPES = {"image/jpeg", "image/png", "image/webp"}
SWEEP_LOCK = "photo-blobs"  # taken by every put and by the sweep, so the sweep never deletes a blob being named

# Photos uploaded while the dealer works (#565, UPLOADS above): processed once on arrival, then named by `upload:<id>`.
UPLOAD_PREFIX = "upload:"
UPLOAD_HOURS = int(os.environ.get("PHOTO_UPLOAD_HOURS", "24"))         # an upload no car used is deleted after this
UPLOAD_MAX_BYTES = int(os.environ.get("PHOTO_UPLOAD_MAX_MB", "8")) * 1024 * 1024
ORIGINAL_EDGE = 2400  # px: the app sends 1600; anything larger is brought down to this once, on arrival
UPLOAD_SLOTS = int(os.environ.get("PHOTO_UPLOAD_SLOTS", "2"))  # photos processed at once (each ~ a few tens of MB)
UPLOAD_WAIT_S = 10.0  # a photo waits this long for a slot before "busy, try again" (the app retries)
UPLOAD_QUEUE = 16     # photos waiting for a slot at most; more are told "busy" at once
_upload_slots = asyncio.Semaphore(UPLOAD_SLOTS)
_upload_waiting = [0]


def off_record() -> bool:
    """The staged cutover (#552 review). Unset (the default): the compatible phase. Every write keeps the photos on
    the record as well (as servers before #546 read them) and the start-up move doesn't run, so an older server, in a
    deploy's overlap or after a rollback, sees every photo; this build already shows the display copies wherever the
    record has none. PHOTOS_OFF_RECORD=1, set once only this build runs: writes keep photos in the store only and the
    start-up move takes them off existing records (the savings). Writes go off-record only when the cutover is also
    recorded (`_CONFIRMED`, read at start-up, #552 review): the flag alone, set too early, changes nothing.
    Tests run with both on unless they say otherwise."""
    return flag_set() and _recorded() >= 1


def _recorded() -> int:
    """The recorded cutover's sweep version as this process read it (0: none). Not read yet (load_cutover): only tests
    count it as recorded, by this build."""
    confirmed = _CONFIRMED[0]
    if confirmed is None:
        from core.config import APP_ENV
        confirmed = SWEEP_VERSION if APP_ENV == "test" else 0
    return int(confirmed)


# Stage 2 (#590, #591, #592): drafts, advertising slots and recon lines name photo bytes too. A sweep from a build
# before them (#552 alone) doesn't know those references and would delete their bytes, so their writers name the store
# only once the cutover was recorded by a build whose sweep knows them (SWEEP_VERSION, recorded with the cutover, whose
# confirmation states every older server is drained). Until then they write exactly as before: the photos on the row,
# no reference, no bytes in the store. A server reads it at start-up, as the cutover; the stage-2 moves check the
# recorded value itself every time (stage2_recorded).
SWEEP_VERSION = 2


def refs_on() -> bool:
    """Drafts, ads and recon lines may name photo store bytes (stage 2 recorded, as this process read it)."""
    return _recorded() >= SWEEP_VERSION


async def stage2_recorded() -> bool:
    """The recorded value itself, for the destructive stage-2 moves (tests that never loaded it count it, as above)."""
    if _CONFIRMED[0] is None:
        from core.config import APP_ENV
        if APP_ENV == "test":
            return True
    return await cutover_version() >= SWEEP_VERSION


def flag_set() -> bool:
    """PHOTOS_OFF_RECORD=1 for this process (the operator's half of the cutover)."""
    from core.config import APP_ENV
    return os.environ.get("PHOTOS_OFF_RECORD", "1" if APP_ENV == "test" else "") == "1"


# The cutover also needs an operator's recorded confirmation that every older server is drained, a backup taken and
# the rollback rehearsed (scripts/photos_cutover.py, #552 review); the rollback script withdraws it. A server reads it
# at start-up (load_cutover): one started before the confirmation keeps writing photos on records until it restarts,
# the safe direction. The destructive steps (the move, the sweep) check the recorded value itself every time.
CUTOVER = "photo-cutover"
_CONFIRMED: list = [None]  # None until load_cutover reads it; then the recorded sweep version (0: not recorded)


async def cutover_version() -> int:
    """0: not recorded. Otherwise the sweep version of the build that recorded it (1: #552's, which didn't say)."""
    doc = await db.migrations.find_one({"id": CUTOVER, "confirmed": True}, {"_id": 0, "sweep": 1})
    return int(doc.get("sweep") or 1) if doc is not None else 0


async def cutover_confirmed() -> bool:
    return bool(await cutover_version())


async def load_cutover() -> bool:
    """Read the recorded cutover into this process (start-up). In tests it counts as recorded, as the flag does."""
    from core.config import APP_ENV
    _CONFIRMED[0] = SWEEP_VERSION if APP_ENV == "test" else await cutover_version()
    return bool(_CONFIRMED[0])


async def confirm_cutover(by: str, steps: dict) -> None:
    """Recorded with this build's sweep version: confirming with a stage-2 build (old servers drained) turns stage 2
    on. A cutover recorded by #552's build is confirmed again with this one (scripts/photos_cutover.py)."""
    from core.util import now_utc
    await db.migrations.update_one({"id": CUTOVER}, {"$set": {"confirmed": True, "by": by, "steps": steps,
                                                              "sweep": SWEEP_VERSION, "confirmed_at": now_utc()}},
                                   upsert=True)
    _CONFIRMED[0] = SWEEP_VERSION


async def withdraw_cutover() -> None:
    await db.migrations.update_one({"id": CUTOVER}, {"$set": {"confirmed": False}}, upsert=True)
    _CONFIRMED[0] = 0


# ----------------------------------------------------------------------------- display copies (pure, run in a thread)

def display_copy(raw: bytes, declared: str = "image/jpeg",
                 edge: Optional[int] = None) -> tuple[bytes, str, Optional[int], Optional[int]]:
    """(bytes, type, width, height) of the display copy of one photo's bytes, `edge` px (default DISPLAY_EDGE) on the
    long edge. One that can't be decoded is shown as it is (as JPEG, PNG or WebP only), so a photo is never lost to a
    failed conversion."""
    edge = edge or DISPLAY_EDGE
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.width * im.height > MAX_PIXELS:
                raise ValueError("too many pixels")
            im.draft("RGB", (edge, edge))  # JPEGs decode straight at a reduced size
            img = ImageOps.exif_transpose(im).convert("RGB")
        img.thumbnail((edge, edge), Image.LANCZOS)
        out = io.BytesIO()
        img.save(out, "WEBP", quality=DISPLAY_QUALITY, method=4)  # no exif=, no icc_profile=: nothing but pixels
        return out.getvalue(), "image/webp", img.width, img.height
    except Exception:  # noqa: BLE001  (a legacy placeholder, a truncated file, anything PIL can't read: kept, logged)
        logger.info("photo store: a photo couldn't be decoded; its display copy is the photo as stored")
        return raw, declared if declared in _SHOWN_TYPES else "image/jpeg", None, None


def _entry(value, blobs: dict, uploads=None, display: bool = True, edge: Optional[int] = None):
    """The manifest entry for one stored value; the bytes it needs go into `blobs` ({key: (bytes, type)}). A photo
    uploaded already (`uploads`: {"upload:<id>": its record}) was processed then: its entry is used as it is. Without
    `display` (a draft's photos: nothing shows them but the form that sends them back) only the original is kept."""
    if isinstance(value, str) and value in (uploads or {}):
        return uploads[value]["entry"]
    if isinstance(value, str) and value.startswith("https://"):
        return {"url": value}
    m = _PREFIX.match(value) if isinstance(value, str) else None
    prefix = m.group(0) if m else ""
    try:
        raw = base64.b64decode(value[len(prefix):], validate=True) if isinstance(value, str) and len(value) > 64 else None
    except (binascii.Error, ValueError):
        raw = None
    if raw is None or prefix + base64.b64encode(raw).decode("ascii") != value:
        return {"text": value}  # not plain base64 (or too short to be a photo): kept exactly, inline
    declared = prefix[5:-8].lower() if prefix else "image/jpeg"
    original = _key("original", raw)
    blobs[original] = (raw, declared)
    if not display:
        return {"original": {"key": original, "prefix": prefix}}
    shown, typ, w, h = display_copy(raw, declared, edge)
    shown_key = _key("display", shown)
    blobs[shown_key] = (shown, typ)
    return {"original": {"key": original, "prefix": prefix}, "display": {"key": shown_key, "type": typ, "w": w, "h": h}}


def _prepare(media: dict, uploads=None) -> dict:
    sets, blobs = {}, {}
    for field, value in media.items():
        if field in ("photos", PANEL_PHOTOS):  # {"slots": {slot: entry}}
            sets[field] = ({"slots": {slot: _entry(v, blobs, uploads) for slot, v in value.items()}}
                           if isinstance(value, dict) else {"text": value})
        else:
            sets[field] = None if value is None else _entry(value, blobs, uploads)
    claims = [{k: u.get(k) for k in ("id", "user_id", "dealership_id")} for u in (uploads or {}).values()]
    return {"set": sets, "blobs": blobs, "uploads": sorted(claims, key=lambda c: c["id"])}


def _entries(doc: dict) -> list:
    out = []
    for f in FIELDS:
        v = (doc or {}).get(f)
        if f == "photos" and isinstance(v, dict) and "slots" in v:
            out += [e for e in v["slots"].values() if isinstance(e, dict)]
        elif isinstance(v, dict):
            out.append(v)
    return out


def _photos_field(v) -> bool:
    return isinstance(v, dict) and isinstance(v.get("slots"), dict)


# ----------------------------------------------------------------------------- writes

async def prepare(media: dict, uploads=None) -> dict:
    """Display copies for `media` ({"photos": {...}} and/or {"license_disk_photo": ...}, as the record held them),
    made off the event loop. Done before a write's transaction; `put` then stores the result inside it. Photos sent
    as `upload:<id>` references use their upload (`uploaded`), processed when it arrived."""
    await tables()
    return await image_pool.run(_prepare, {k: v for k, v in media.items() if k in (*FIELDS, PANEL_PHOTOS)}, uploads)


_TTL_SET = [False]


async def tables() -> None:
    """Create the tables before a transaction uses them (docstore.prepare)."""
    import docstore
    await docstore.prepare(db, [MEDIA, USER_MEDIA, BLOBS.COLL, UPLOADS])
    if not _TTL_SET[0]:  # an upload no car used is deleted after UPLOAD_HOURS (its bytes by the next sweep)
        await db[UPLOADS].create_index("created_at", expireAfterSeconds=UPLOAD_HOURS * 3600)
        _TTL_SET[0] = True


async def put(sub_id: str, prepared: dict, *, timings: Optional[dict] = None) -> None:
    """Store prepared media for a submission, inside the caller's transaction if there is one. Only the fields given
    change. Blobs no manifest names any more are left for `sweep` (another car may share them, or a trashed one).
    Media `stage`d first stores nothing here: its hold is handed to the manifest in this transaction (#923)."""
    if not prepared["set"]:
        return
    import docstore
    from core.util import now_utc
    async with docstore.transaction(db):  # the caller's, as a savepoint, when it has one
        waiting = time.monotonic()
        await docstore.lock(SWEEP_LOCK)  # a sweep never sees these blobs without the manifest naming them
        locked = time.monotonic()
        await _claim_uploads(prepared.get("uploads") or [])
        storing = time.monotonic()
        await _take_over(prepared["blobs"], prepared.get("hold"))
        if timings is not None:  # the outer transaction ends the lock, so the caller measures its full hold
            timings.update(wait=locked - waiting, locked=locked, storage=time.monotonic() - storing)
        await db[MEDIA].update_one({"id": sub_id}, {"$set": {**prepared["set"], "updated_at": now_utc()}}, upsert=True)


async def _hold(keys) -> str:
    """Keep `keys` from the sweep before their files are stored, with a row the sweep reads (`held`). Written under
    SWEEP_LOCK, so a running sweep has finished and one that starts after this commit sees it: the files can then be
    stored with no lock held, even where the same bytes already sit unnamed in the store. Only this small insert is
    under the lock. Expires with the uploads (UPLOAD_HOURS), and its files with the next sweep after that.

    `held` names each key as a manifest entry does, so a sweep from any build (one still running in a deploy's
    overlap included) keeps them. Recovery checks skip holds: their files may not be stored yet (`is_hold`)."""
    import uuid
    from datetime import datetime, timezone
    import docstore
    hold_id = HOLD_PREFIX + uuid.uuid4().hex
    held = [{"thumb_key": k} if k.startswith("thumb/") else {"display" if k.startswith("display/") else "original": {"key": k}}
            for k in sorted(keys)]
    await tables()
    async with docstore.transaction(db):
        await docstore.lock(SWEEP_LOCK)
        await db[UPLOADS].insert_one({"id": hold_id, "created_at": datetime.now(timezone.utc), "held": held})
    return hold_id


async def release(prepared: dict) -> None:
    """Drop a hold the write never used (refused, rolled back): its files are the sweep's again. Best effort; a hold
    left behind expires by itself."""
    if hold := prepared.pop("hold", None):
        try:
            await db[UPLOADS].delete_one({"id": hold})
        except Exception:
            logger.warning("photo hold not released; it expires after %d hours", UPLOAD_HOURS)


async def stage(prepared: dict, *, timings: Optional[dict] = None) -> None:
    """Store prepared media's new files before the write that names them (#923), so a submission's uploads never run
    inside its transaction or under SWEEP_LOCK. `put` then hands the hold to the manifest. Without it, `put` stores
    the files itself, as before. The caller `release`s the hold if its write fails."""
    blobs = prepared.get("blobs") or {}
    if not blobs or prepared.get("hold"):
        return
    started = time.monotonic()
    hold = await _hold(blobs)
    held = time.monotonic()
    try:
        await BLOBS.put_many(blobs)
    except BaseException:
        await release({"hold": hold})
        raise
    prepared["hold"] = hold
    if timings is not None:
        timings.update(hold=held - started, staged=time.monotonic() - held)


@asynccontextmanager
async def staged(prepared: dict):
    """`stage` before the write inside the `async with`, and `release` if that write fails (#1499)."""
    await stage(prepared)
    try:
        yield
    except BaseException:
        await release(prepared)  # nothing names the staged files: the sweep may take them
        raise


async def _take_over(blobs: dict, hold: Optional[str]) -> None:
    """Under SWEEP_LOCK, in the transaction whose row names `blobs`. The hold still there means the sweep kept its
    files: the row names them from this commit on. A hold gone (expired, or never staged) stores the files here,
    under the lock, as before."""
    if not (hold and (await db[UPLOADS].delete_one({"id": hold})).deleted_count):
        await BLOBS.put_many(blobs)


async def _claim_uploads(claims: list) -> None:
    """Use each upload once (#570 review): inside put's transaction and under the sweep lock, each must still exist,
    be the same user's for the same dealership and be within UPLOAD_HOURS; it is then deleted (the manifest names its
    bytes now). A second submission using it, or one whose upload expired or was swept since `uploaded` checked it,
    is refused here and rolled back whole."""
    from datetime import datetime, timedelta, timezone
    if not claims:
        return
    rows = {r["id"]: r for r in await db[UPLOADS].find_locked({"id": {"$in": [c["id"] for c in claims]}})}
    oldest = datetime.now(timezone.utc) - timedelta(hours=UPLOAD_HOURS)
    for c in claims:
        r = rows.get(c["id"]) or {}
        at = r.get("created_at")
        at = at.replace(tzinfo=timezone.utc) if isinstance(at, datetime) and at.tzinfo is None else at
        if (r.get("user_id"), r.get("dealership_id")) != (c["user_id"], c["dealership_id"]) \
                or not isinstance(at, datetime) or at < oldest:
            raise UploadRefused("A photo didn't finish uploading. Please add it again.")
    await db[UPLOADS].delete_many({"id": {"$in": sorted(rows)}})


async def stamp_panel_photos(prepared: dict, user_id: str, *, take_on: bool, replaces_id: Optional[str] = None) -> dict:
    """Keep provenance with each private image, never on a public vehicle or in URLs."""
    from core.util import now_utc
    slots = prepared["set"][PANEL_PHOTOS]["slots"]
    stamp = {"user_id": user_id, "at": now_utc(), "take_on": take_on}
    prior = await _manifest(replaces_id, (PANEL_PHOTOS,)) if replaces_id else None
    previous = ((prior or {}).get(PANEL_PHOTOS) or {}).get("slots") or {}
    for slot, entry in slots.items():
        if not entry.get("display", {}).get("w"):
            raise HTTPException(400, "A panel photo couldn't be opened. Choose a different image or remove the photo.")
        # One uploaded image can fill several slots. Keep each slot's history independent.
        old = previous.get(slot) or {}
        key = entry.get("original", {}).get("key")
        if key and old.get("original", {}).get("key") == key:
            # A legacy photo without capture metadata must stay unattributed.
            slots[slot] = {**entry, "capture": old["capture"]} if old.get("capture") else entry
        else:
            slots[slot] = {**entry, "capture": stamp}
    return slots


async def append_panel_photos(sub_id: str, existing: list, prepared: dict) -> list:
    """Caller holds the submission lock and checked the condition revision. Slots are append-only."""
    doc = await _manifest(sub_id, (PANEL_PHOTOS,))
    previous = ((doc or {}).get(PANEL_PHOTOS) or {}).get("slots") or {}
    incoming = prepared["set"][PANEL_PHOTOS]["slots"]
    if set(previous) != set(existing) or previous.keys() & incoming.keys():
        raise HTTPException(409, "Photos changed or are unavailable. Reopen the editor before adding photos.")
    merged = {**previous, **incoming}
    prepared["set"][PANEL_PHOTOS]["slots"] = merged
    await put(sub_id, prepared)
    return sorted(merged)


async def save(sub_id: str, **media) -> None:
    """prepare + put, for one write outside any transaction of the caller's."""
    await put(sub_id, await prepare(media))


# ----------------------------------------------------------------------------- loose values (drafts, recon lines, ads)
# The same entries and blobs for photos that aren't a car's two photo fields (#590, #591, #592). The record naming
# them keeps the entries itself (ROW_REFS) or in the car's manifest (recon lines); the bytes go through store_blobs.

async def prepare_values(values: dict, display: bool = True, edge: Optional[int] = None, uploads=None) -> dict:
    """{"set": {name: entry}, "blobs": {...}} for `values` ({name: stored value}), made off the event loop. A photo
    named by its upload (`uploads`) was processed when it arrived: its entry is used as it is."""
    await tables()

    def run():
        blobs: dict = {}
        return {"set": {k: _entry(v, blobs, uploads, display=display, edge=edge) for k, v in values.items()}, "blobs": blobs}
    return await image_pool.run(run)


async def store_blobs(blobs: dict, hold: Optional[str] = None) -> None:
    """Store prepared bytes, inside the caller's transaction, which writes (or has locked) the row naming them: row
    locks first, then the sweep lock, as `put` takes them, so the sweep never sees the bytes without their reference.
    Bytes `stage`d first (`hold`) are only handed over to that row, so nothing is uploaded under the lock."""
    if not blobs:
        return
    import docstore
    async with docstore.transaction(db):
        await docstore.lock(SWEEP_LOCK)
        await _take_over(blobs, hold)


async def rebuild_values(entries: dict, strict: bool = False) -> dict:
    """{name: value} exactly as stored, for {name: entry}. `strict`: raise Incomplete if any bytes are missing."""
    keys = {e["original"]["key"] for e in entries.values() if isinstance(e, dict) and "original" in e}
    blobs = await BLOBS.get_many(keys)
    if strict and keys - set(blobs):
        raise Incomplete(f"{len(keys - set(blobs))} photo(s) missing from the store")
    return {k: _rebuilt(e, blobs) for k, e in entries.items()}


async def _display_batch(keys) -> dict:
    """Only immutable display bytes are reused. Preserve the batched storage read for misses."""
    keys = set(keys)
    blobs = {k: _CACHE[k] for k in keys if k.startswith("display/") and k in _CACHE}
    if missing := keys - blobs.keys():
        blobs.update(await BLOBS.get_many(missing))
    return blobs


async def display_values(entries: dict) -> dict:
    """{name: display copy as a data URL} for {name: entry}; a link stays a link, text stays as it was."""
    blobs = await _display_batch(e["display"]["key"] for e in entries.values() if isinstance(e, dict) and "display" in e)
    out = {}
    for k, e in entries.items():
        got = isinstance(e, dict) and "display" in e and blobs.get(e["display"]["key"])
        out[k] = (f"data:{got[1]};base64,{base64.b64encode(got[0]).decode('ascii')}" if got
                  else _rebuilt(e, {}) if isinstance(e, dict) and ("text" in e or "url" in e) else None)
    return out


# ----------------------------------------------------------------------------- uploads (#565)

class UploadRefused(ValueError):
    """Not a photo this server keeps (the message says why, for the dealer)."""


_METADATA_MARKERS = {0xE1, 0xED, 0xFE}  # APP1 (EXIF, XMP: camera, GPS, time), APP13 (IPTC), COM (comments)


def strip_jpeg_metadata(raw: bytes) -> bytes:
    """A JPEG without its metadata segments, the image data untouched (no second compression). Raises UploadRefused
    if the segment structure is broken."""
    if raw[:2] != b"\xff\xd8":
        raise UploadRefused("That file isn't a photo the app can read.")
    out, i = bytearray(raw[:2]), 2
    while i + 4 <= len(raw):
        if raw[i] != 0xFF:
            raise UploadRefused("That file isn't a photo the app can read.")
        marker = raw[i + 1]
        if marker == 0xDA:  # start of scan: the image data follows, to the end
            return bytes(out + raw[i:])
        length = int.from_bytes(raw[i + 2:i + 4], "big")
        if length < 2 or i + 2 + length > len(raw):
            raise UploadRefused("That file isn't a photo the app can read.")
        if marker not in _METADATA_MARKERS:
            out += raw[i:i + 2 + length]
        i += 2 + length
    raise UploadRefused("That file isn't a photo the app can read.")


def process_upload(raw: bytes) -> dict:
    """One uploaded photo, processed once (on a worker thread): the type sniffed from the bytes (JPEG, PNG or WebP;
    never the file name), the dimensions checked before decoding, upright, at most ORIGINAL_EDGE, without metadata;
    plus its display copy and list thumbnail. {"original"|"display"|"thumb": (bytes, type), "w", "h"}."""
    from core.storage import THUMBNAIL_EDGE
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in ("JPEG", "PNG", "WEBP"):
                raise UploadRefused("Only JPEG, PNG or WebP photos can be added.")
            if im.width * im.height > MAX_PIXELS:
                raise UploadRefused("That photo is too large. Please use a smaller one.")
            upright = im.format == "JPEG" and im.getexif().get(0x0112, 1) == 1  # no rotation to apply
            img = ImageOps.exif_transpose(im).convert("RGB")
    except (OSError, SyntaxError, Image.DecompressionBombError):
        raise UploadRefused("That file isn't a photo the app can read.") from None
    if max(img.size) > ORIGINAL_EDGE:
        img.thumbnail((ORIGINAL_EDGE, ORIGINAL_EDGE), Image.LANCZOS)
        upright = False
    if upright:  # the app's own JPEG (resized on the phone): its metadata cut out, the image data kept as it is
        original = strip_jpeg_metadata(raw)
    else:
        out = io.BytesIO()
        img.save(out, "JPEG", quality=85, optimize=True)  # re-encoded from pixels: no EXIF, no profile, no comment
        original = out.getvalue()
    # The original is already encoded. Reuse the RGB buffer instead of copying up to 2400 x 2400 pixels.
    shown, w, h = img, *img.size
    shown.thumbnail((DISPLAY_EDGE, DISPLAY_EDGE), Image.LANCZOS)
    out = io.BytesIO()
    shown.save(out, "WEBP", quality=DISPLAY_QUALITY, method=4)
    display, display_size = out.getvalue(), shown.size
    shown.thumbnail((THUMBNAIL_EDGE, THUMBNAIL_EDGE))
    out = io.BytesIO()
    shown.save(out, "JPEG", quality=72, optimize=True)  # as core.storage.thumbnail makes it (#160)
    return {"original": (original, "image/jpeg"), "display": (display, "image/webp"),
            "thumb": (out.getvalue(), "image/jpeg"), "w": w, "h": h, "display_size": display_size}


async def accept_upload(raw: bytes, user_id: str, dealership_id: Optional[str]) -> dict:
    """Process and keep one uploaded photo for this user and dealership: {"ref": "upload:<id>", "w", "h"}. At most
    UPLOAD_SLOTS are processed at once, on worker threads; a full queue is told to retry (503), so other requests
    never wait behind photos. The same bytes are stored once (content-hash keys)."""
    import uuid
    from datetime import datetime, timezone
    import docstore
    if not raw:
        raise HTTPException(400, "No photo was sent.")
    if len(raw) > UPLOAD_MAX_BYTES:
        raise HTTPException(413, "That photo is too large. Please use a smaller one.")
    if _upload_waiting[0] >= UPLOAD_QUEUE:
        raise HTTPException(503, "Photos are busy uploading. Trying again shortly.")
    _upload_waiting[0] += 1
    try:
        await asyncio.wait_for(_upload_slots.acquire(), UPLOAD_WAIT_S)
    except asyncio.TimeoutError:
        raise HTTPException(503, "Photos are busy uploading. Trying again shortly.") from None
    finally:
        _upload_waiting[0] -= 1
    processing = time.monotonic()
    work = asyncio.ensure_future(image_pool.run(process_upload, raw))
    work.add_done_callback(lambda _: _upload_slots.release())  # freed when the thread ends, even if the caller left
    try:
        p = await asyncio.shield(work)
    except UploadRefused as e:
        raise HTTPException(422, str(e)) from None
    processed = time.monotonic()
    keys = {kind: _key(kind, p[kind][0]) for kind in ("original", "display", "thumb")}
    shown = p["display_size"]
    upload = {"id": uuid.uuid4().hex, "user_id": user_id, "dealership_id": dealership_id,
              "created_at": datetime.now(timezone.utc), "thumb_key": keys["thumb"],
              "entry": {"original": {"key": keys["original"], "prefix": "data:image/jpeg;base64,"},
                        "display": {"key": keys["display"], "type": "image/webp", "w": shown[0], "h": shown[1]}}}
    # The files are stored with no lock held (#923): a hold keeps them from the sweep first, and the upload row
    # takes its place under the lock, so the sweep always sees one or the other naming them.
    waiting = time.monotonic()
    hold = await _hold(keys.values())
    storing = time.monotonic()
    try:
        await BLOBS.put_many({key: p[kind] for kind, key in keys.items()})
        stored = time.monotonic()
        async with docstore.transaction(db):
            await docstore.lock(SWEEP_LOCK)
            locked = time.monotonic()
            await db[UPLOADS].insert_one(upload)
            await db[UPLOADS].delete_one({"id": hold})
    except BaseException:
        await release({"hold": hold})
        raise
    # Only after the upload transaction succeeds. Keep the generated copies, never originals,
    # caller information or grants. The upload claim and manifest are still checked on each use.
    _remember(keys["display"], p["display"])
    _remember(keys["thumb"], p["thumb"])
    logger.debug("photo upload input_bytes=%d blob_bytes=%d process_ms=%.1f hold_ms=%.1f store_ms=%.1f "
                 "name_wait_ms=%.1f name_hold_ms=%.1f", len(raw), sum(len(p[k][0]) for k in keys),
                 (processed - processing) * 1000, (storing - waiting) * 1000, (stored - storing) * 1000,
                 (locked - stored) * 1000, (time.monotonic() - locked) * 1000)
    return {"ref": UPLOAD_PREFIX + upload["id"], "w": p["w"], "h": p["h"]}


async def uploaded(media: dict, user_id: str, dealership_id: Optional[str]) -> dict:
    """{"upload:<id>": upload} for every photo `media` names by reference (recon lines' too, #1029), each uploaded by
    this user for this dealership and not used yet. Raises UploadRefused for any other (unknown, expired, used,
    someone else's)."""
    named = [v for field in ("photos", PANEL_PHOTOS) for v in (media.get(field) or {}).values()]
    named += _flat(recon_photos(media.get(RECON))).values()
    refs = {v for v in named if isinstance(v, str) and v.startswith(UPLOAD_PREFIX)}
    if not refs:
        return {}
    await tables()
    rows = await db[UPLOADS].find({"id": {"$in": sorted(r[len(UPLOAD_PREFIX):] for r in refs)}}, {"_id": 0}).to_list(None)
    mine = {UPLOAD_PREFIX + r["id"]: r for r in rows if r.get("user_id") == user_id and r.get("dealership_id") == dealership_id}
    if refs - set(mine):
        raise UploadRefused("A photo didn't finish uploading. Please add it again.")
    return mine


async def upload_thumbnail(photos, uploads: dict) -> Optional[str]:
    """The list thumbnail (#160) of the first uploaded photo in THUMBNAIL_SLOTS order, made when it was uploaded."""
    from core.storage import THUMBNAIL_SLOTS
    for slot in THUMBNAIL_SLOTS:
        up = uploads.get((photos or {}).get(slot))
        if up and (got := _CACHE.get(up["thumb_key"]) or await BLOBS.get(up["thumb_key"])):
            return "data:image/jpeg;base64," + base64.b64encode(got[0]).decode("ascii")
    return None


async def upload_originals(photos: dict, uploads: dict) -> dict:
    """`photos` with each upload reference replaced by the uploaded photo itself (a data URL), for a record that keeps
    its photos in the compatible phase of the cutover (#552 review): an older server must never see a reference."""
    blobs = await BLOBS.get_many(u["entry"]["original"]["key"] for u in uploads.values())
    out = {}
    for slot, v in photos.items():
        if v in uploads:
            v = _rebuilt(uploads[v]["entry"], blobs)
            if not v:
                raise UploadRefused("A photo didn't finish uploading. Please add it again.")
        out[slot] = v
    return out


# ----------------------------------------------------------------------------- reads

async def _manifest(sub_id: str, fields=FIELDS) -> Optional[dict]:
    return await db[MEDIA].find_one({"id": sub_id}, {"_id": 0, **{f: 1 for f in fields}})


def _rebuilt(entry, blobs: dict):
    if not isinstance(entry, dict):
        return entry
    if "text" in entry:
        return entry["text"]
    if "url" in entry:
        return entry["url"]
    got = blobs.get(entry["original"]["key"])
    return got and entry["original"]["prefix"] + base64.b64encode(got[0]).decode("ascii")


async def originals(sub_id: str, fields=FIELDS) -> dict:
    """The originals of `fields` ({"photos": ..., "license_disk_photo": ...}, only those stored), exactly as the
    record held them, for PDFs and the disc reader."""
    return await _rebuild(await _manifest(sub_id, fields))


async def panel_originals(sub_id: str) -> dict:
    """Rebuild the inspection photos only when the owner edits and re-submits."""
    doc = await _manifest(sub_id, (PANEL_PHOTOS,))
    return await rebuild_values(((doc or {}).get(PANEL_PHOTOS) or {}).get("slots") or {}, strict=True)


class Incomplete(RuntimeError):
    """A manifest names photo bytes the store doesn't hold: the originals can't be rebuilt whole."""


async def _rebuild(doc: Optional[dict], strict: bool = False) -> dict:
    """The originals a manifest names, rebuilt exactly. `strict`: raise Incomplete if any of their bytes is missing
    (a rollback must never put a partial photo set back on a record)."""
    if not doc:
        return {}
    keys = {e["original"]["key"] for e in _entries(doc) if "original" in e}
    blobs = await BLOBS.get_many(keys)
    if strict and keys - set(blobs):
        raise Incomplete(f"{len(keys - set(blobs))} photo(s) missing from the store")
    out = {}
    for f in FIELDS:
        if f in doc:
            v = doc[f]
            out[f] = ({s: _rebuilt(e, blobs) for s, e in v["slots"].items()} if _photos_field(v)
                      else _rebuilt(v, blobs))
    return out


async def with_originals(sub: dict) -> dict:
    """`sub` with its original photos under their old names: what a PDF is built and fingerprinted from, exactly as
    when the photos were on the record. A value on the record itself wins: a record not moved yet, or one an older
    server wrote during a deploy's overlap or after a rollback (the next start-up move takes it into the store)."""
    return await with_recon({**await originals(sub["id"]), **sub}, original=True)


async def cover_pdf_inputs(sub: dict) -> tuple:
    """Fingerprint cover display copies by position and content key. Only a build reads their bytes.

    The record wins over the manifest, independently for the main photos and each recon line.
    Capture one snapshot for the builder. The final access check gets its own fresh snapshot.
    Both inline and restored values must still pass through cover_view before reaching the PDF.
    """
    from core.cover_view import PHOTO_SLOTS

    items = sub.get(RECON)
    fields = [] if "photos" in sub else ["photos"]
    if isinstance(items, list) and any(isinstance(it, dict) and not any(k in it for k in _LINE_PHOTOS)
                                       for it in items):
        fields.append(RECON)
    doc = (await _manifest(sub["id"], fields) or {}) if fields else {}
    slots = None
    if "photos" in fields and _photos_field(doc.get("photos")):
        source = doc["photos"]["slots"]
        slots = {k: source[k] for k in PHOTO_SLOTS if k in source}
    lines = ((doc.get(RECON) or {}).get("lines") or []) if RECON in fields else []
    bound = _bare_lines(items, lines) if lines and isinstance(items, list) else set()
    # Recon positions begin with a numeric index and slash, distinct from PHOTO_SLOTS.
    entries = {**(slots or {}), **_flat(lines, bound)}
    # Pin empty arrays as well as individual entries so even empty lines rehydrate consistently.
    # This identity goes only to the hash, never into a document or an API response.
    identity = {"slots": slots, "lines": [(i, lines[i]) for i in sorted(bound)]}

    async def load():
        keys = {entry["display"]["key"] for entry in entries.values()
                if isinstance(entry, dict) and "display" in entry}
        if any(not isinstance(key, str) or not re.fullmatch(r"display/[0-9a-f]{40}", key) for key in keys):
            raise Incomplete("Invalid cover display key")
        # Reuse immutable displays already served to a gallery. Only misses go to storage, once per key.
        blobs = await _display_batch(keys)

        def restore():
            if any(key not in blobs or _key("display", blobs[key][0]) != key for key in keys):
                raise Incomplete("A cover display copy is missing or has changed")
            values = {}
            for name, entry in entries.items():
                if isinstance(entry, dict) and "display" in entry:
                    data, mime = blobs[entry["display"]["key"]]
                    if mime not in _SHOWN_TYPES or mime != entry["display"].get("type"):
                        raise Incomplete("A cover display copy has changed format")
                    values[name] = f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
                elif isinstance(entry, dict) and ("text" in entry or "url" in entry):
                    values[name] = _rebuilt(entry, {})
                else:
                    values[name] = None
            car = dict(sub)
            if slots is not None:
                car["photos"] = {k: values[k] for k in PHOTO_SLOTS if k in values}
            if bound:
                car[RECON] = [{**item, **_unflat(lines[i], i, values, drop_empty=True)} if i in bound else item
                              for i, item in enumerate(items)]
            return car

        car = await report_pool.run(restore)
        # Only after every content hash and type has passed verification, back on the event loop.
        for key in keys:
            _remember(key, blobs[key])
        return car

    return identity, load


def _slots(doc: dict, fields) -> list:
    """(field, slot, entry) for every photo of `fields` the manifest holds (slot None for the disc)."""
    out = []
    for f in fields:
        v = (doc or {}).get(f)
        if _photos_field(v):
            out += [(f, s, e) for s, e in v["slots"].items() if isinstance(e, dict)]
        elif isinstance(v, dict) and f != "photos":
            out.append((f, None, v))
    return out


def photo_path(sub_id: str, digest: str) -> str:
    return f"/api/submissions/{sub_id}/photos/{digest}"


def _cover_fields(*, urls: bool = False) -> tuple:
    """Docstore trims before transfer. Private slots, originals and inline text stay in the database."""
    from core.cover_view import PHOTO_SLOTS
    parts = ("display", "url") if urls else ("display",)
    return tuple(f"photos.slots.{slot}.{part}" for slot in PHOTO_SLOTS for part in parts)


async def links(sub_id: str, sign, fields=FIELDS, agent: bool = False) -> Optional[dict]:
    """How the app shows each photo of `fields` (#546): a link to its display copy, a file of its own the browser
    caches, signed by `sign(path)` (a photo grant), plus `photo_details` (slot, url, width, height, hash). None when
    nothing is stored for the submission. An older https link stays a link; a value that isn't an image is given
    as it was, except to a cover agent (`agent`), who gets only the six slots' real images, never the disc."""
    projection = _cover_fields(urls=True) if agent and "photos" in fields else fields
    return _display_links(sub_id, await _manifest(sub_id, projection), sign, fields, agent)


def _display_links(sub_id: str, doc: Optional[dict], sign, fields, agent: bool) -> Optional[dict]:
    from core.cover_view import PHOTO_SLOTS, _image
    if doc is None:
        return None
    out: dict = {"photo_details": []}
    for f, slot, e in _slots(doc, ("photos",) if agent else fields):
        if agent and (slot not in PHOTO_SLOTS or e.get("display", {}).get("type", "image/webp") != "image/webp"):
            continue
        if "display" in e:
            digest = e["display"]["key"].split("/", 1)[1]
            path = photo_path(sub_id, digest)
            url = f"{path}?access_token={sign(path)}"
            if f == PANEL_PHOTOS and not agent and e.get("capture"):
                out.setdefault("panel_captures", {})[slot] = e["capture"]
            out["photo_details"].append({"field": f, "slot": slot, "url": url, "w": e["display"]["w"],
                                         "h": e["display"]["h"], "hash": digest})
        elif "url" in e and (url := _image(e["url"]) if agent else e["url"]):
            pass  # an older image-host link; for an agent, only as the allowlist cleans it (cover_view)
        elif not agent and e.get("text"):
            url = e["text"]
        else:
            continue
        if slot is None:
            out[f] = url
        else:
            out.setdefault(f, {})[slot] = url
    if "photos" in doc and "photos" in fields:
        out.setdefault("photos", {})
    return out


# ----------------------------------------------------------------------------- recon line photos (#591)
# Each reconditioning line's `photos` (a list) and legacy `photo` live in the car's manifest too, under
# `reconditioning_items`: {"lines": [{"photos": [entry, ...], "photo": entry} or {}, ...]}, line for line with the
# record's list, holding exactly the photo keys each line had. The record keeps its lines without those keys (after the
# cutover); a line that still has them holds its own photos (not moved yet, or written by an older server).
# Each manifest line also carries `line`, a fingerprint of the record line it was written from (_line_id: what the line
# is, not its supplier); photos are only ever put back on a record line with that same fingerprint at that same place.
# Submitted lines don't change (only a supplier is assigned, routes/suppliers.py) and nothing reorders or removes them,
# but if anything ever did, even an older server, a line's photos could never show on another line: they would show on
# none, and the way back would report the car as not safe (uncovered) instead of guessing.
RECON = "reconditioning_items"
_LINE_PHOTOS = ("photos", "photo")
_LINE_ID = ("category", "label", "area", "amount_zar")


def _line_id(item) -> str:
    what = {k: item.get(k) for k in _LINE_ID} if isinstance(item, dict) else item
    return hashlib.sha256(json.dumps(what, sort_keys=True, default=str).encode()).hexdigest()[:16]


def recon_photos(items) -> list:
    """Each recon line's photo fields, as the record holds them ({} for a line without any)."""
    return ([{k: it[k] for k in _LINE_PHOTOS if k in it} if isinstance(it, dict) else {} for it in items]
            if isinstance(items, list) else [])


def recon_without_photos(items: list) -> list:
    return [{k: v for k, v in it.items() if k not in _LINE_PHOTOS} if isinstance(it, dict) else it for it in items]


def _flat(lines: list, only=None) -> dict:
    """{"<line>/photos/<n>" or "<line>/photo": value} for the lines (all, or the indexes in `only`)."""
    out = {}
    for i, line in enumerate(lines):
        if only is not None and i not in only:
            continue
        for k, v in (line or {}).items():
            if k not in _LINE_PHOTOS:
                continue
            if k == "photos" and isinstance(v, list):
                out |= {f"{i}/photos/{j}": p for j, p in enumerate(v)}
            else:
                out[f"{i}/{k}"] = v
    return out


def _unflat(line: dict, i: int, values: dict, drop_empty: bool = False) -> dict:
    """One line's photo fields rebuilt from `values` (as _flat named them)."""
    out = {}
    for k, v in line.items():
        if k not in _LINE_PHOTOS:
            continue
        if k == "photos" and isinstance(v, list):
            out[k] = [p for j in range(len(v)) if (p := values[f"{i}/photos/{j}"]) is not None or not drop_empty]
        else:
            out[k] = values[f"{i}/{k}"]
    return out


async def recon_originals(items, uploads: dict):
    """The lines with each upload reference replaced by the uploaded photo itself, for a record whose lines keep their
    photos (upload_originals, #1029): a reference is never stored on a record."""
    lines = recon_photos(items)
    flat = _flat(lines)
    named = {v: uploads[v] for v in flat.values() if v in uploads}
    if not named:
        return items
    values = await upload_originals(flat, named)
    return [{**it, **_unflat(lines[i], i, values)} if lines[i] else it for i, it in enumerate(items)]


async def prepare_recon(items, uploads=None) -> dict:
    """The manifest field for a record's recon lines ({"set": {RECON: ...}, "blobs"}), display copies made off the
    event loop, before the write's transaction; `put` stores it. Photos named by `uploads` need no work here."""
    lines = recon_photos(items)
    prepared = await prepare_values(_flat(lines), uploads=uploads)
    return {"set": {RECON: {"lines": [{**_unflat(line, i, prepared["set"]), "line": _line_id(items[i])}
                                      for i, line in enumerate(lines)]}},
            "blobs": prepared["blobs"]}


def _bare_lines(items, lines: list) -> set:
    """The indexes of record lines without photo keys that the manifest holds photos for, written from that very
    line (same place, same fingerprint)."""
    return {i for i, it in enumerate(items) if isinstance(it, dict) and i < len(lines)
            and any(k in lines[i] for k in _LINE_PHOTOS) and lines[i].get("line") == _line_id(it)
            and not any(k in it for k in _LINE_PHOTOS)}


def _unbound_lines(items, lines: list) -> bool:
    """A manifest line holding photos whose record line is gone, moved or changed, and holds no photos of its own:
    photos the record can't show, nor get back."""
    bound = _bare_lines(items, lines)
    return any(any(k in line for k in _LINE_PHOTOS) and i not in bound
               and not (i < len(items) and isinstance(items[i], dict) and any(k in items[i] for k in _LINE_PHOTOS))
               for i, line in enumerate(lines))


def _recon_digest(entry) -> Optional[str]:
    """Only a decoded, re-encoded WebP can have a recon link. Legacy entries use the old inline display path."""
    display = entry.get("display") if isinstance(entry, dict) else None
    if not isinstance(display, dict) or display.get("type") != "image/webp" or not display.get("w") or not display.get("h"):
        return None
    key = display.get("key")
    if isinstance(key, str) and re.fullmatch(r"display/[0-9a-f]{40}", key):
        return key.split("/", 1)[1]
    return None


async def recon_display_key(sub: dict, digest: str) -> Optional[str]:
    """The owner may still see this display copy only while a current line names it at the same position."""
    items = sub.get(RECON)
    if not isinstance(items, list) or not items:
        return None
    doc = await _manifest(sub["id"], (RECON,))
    lines = ((doc or {}).get(RECON) or {}).get("lines") or []
    flat = _flat(lines, _bare_lines(items, lines))
    if any(_recon_digest(entry) == digest for entry in flat.values()):
        return f"display/{digest}"
    return None


async def _fold_recon(items: list, field: dict, original: bool, strict: bool = False, *, link=None) -> list:
    lines = (field or {}).get("lines") or []
    todo = _bare_lines(items, lines)
    if not todo:
        return items
    flat = _flat(lines, todo)
    if original:
        got = await rebuild_values(flat, strict=strict)
    elif link:
        got = {k: link(digest) for k, entry in flat.items() if (digest := _recon_digest(entry))}
        if len(got) != len(flat):
            got.update(await display_values({k: entry for k, entry in flat.items() if k not in got}))
    else:
        got = await display_values(flat)
    return [{**it, **_unflat(lines[i], i, got, drop_empty=not original)} if i in todo else it
            for i, it in enumerate(items)]


def _needs_recon(items) -> bool:
    return isinstance(items, list) and any(isinstance(it, dict) and not any(k in it for k in _LINE_PHOTOS)
                                           for it in items)


async def media_snapshot(sub_id, submitter_id, *, car_fields, user_fields, picture_fields,
                         dealership_id=None, dealership_fields=()):
    """Read descriptors and legacy fields for one already authorised car.
    Do not fetch originals here. A PDF recheck always takes its own snapshot.
    """
    import docstore

    reads, projections, names = [], [], []

    def add(name, collection, identity, fields):
        if identity:
            names.append(name)
            reads.append((collection, {"id": identity}))
            projections.append({"_id": 0, **dict.fromkeys(fields, 1)})

    add("car", MEDIA, sub_id, car_fields)
    add("submitter", "users", submitter_id, user_fields)
    add("pictures", USER_MEDIA, submitter_id, picture_fields)
    add("dealership", "dealerships", dealership_id, dealership_fields)
    parts = await docstore.read_together(db, reads, projections=projections)
    return {name: part[0] for name, part in zip(names, parts) if part}


class GalleryAccess:
    """A dealer's own gallery, projected in the session statement. No bytes or grants.

    Read the first vehicle by ID before restricting by dealership. Only that vehicle's
    submitter can supply the picture descriptors. An ambiguous ID, inline value, legacy
    entry or lossless-only row leaves the ordinary authorised read to handle it.
    """

    tables = ("submissions", MEDIA, USER_MEDIA)

    def __init__(self, sub_id: str):
        self.sub_id = sub_id
        self.rows = None
        self.no_recordings = False

    def columns(self, where) -> str:
        import docstore

        match = where.filter({"id": self.sub_id})
        cars = db.submissions
        car_match = cars._filter_sql(where, {"id": self.sub_id})
        if not match or not car_match:
            return ""
        everything = "whole" if cars._light else "doc"  # the photo fields are not in the light copy (#1459)
        fields = ("id", "dealership_id", "dealer_id", "submitted_by_user_id")
        car = docstore._trim_sql("doc", docstore._proj_tree(fields), where.args)
        raw_car, raw_media, raw_pics, raw_user = (
            docstore._read_whole_sql(db[table]._flags_tbl, where.args) for table in (*self.tables, "users"))
        person = """(doc @> jsonb_build_object('id', c.uid)
                     OR doc @> jsonb_build_object('id', jsonb_build_array(c.uid)))"""
        # A missing pictures row is normal. False distinguishes an unsafe row from missing.
        return f"""
            , (SELECT jsonb_build_object('vehicle', c.vehicle,
                'moved', (SELECT NOT ({raw_user}) AND doc->'id' = c.uid
                            AND coalesce(doc->>'profile_pic', '') = '' AND coalesce(doc->>'cover_photo', '') = ''
                          FROM {db.users._tbl} WHERE {person} ORDER BY seq + 0 LIMIT 1),
                'pictures', (SELECT CASE WHEN {raw_pics} OR doc->'id' <> c.uid THEN 'false'::jsonb
                             ELSE jsonb_build_object(
                                'profile_pic', CASE WHEN doc->>'profile_pic' IS NOT NULL
                                    THEN coalesce(doc #> '{{profile_pic,display}}', 'false'::jsonb) END,
                                'cover_photo', CASE WHEN doc->>'cover_photo' IS NOT NULL
                                    THEN coalesce(doc #> '{{cover_photo,display}}', 'false'::jsonb) END) END
                             FROM {db[USER_MEDIA]._tbl} WHERE {person} ORDER BY seq + 0 LIMIT 1),
                'media', (SELECT CASE WHEN NOT ({raw_media}) AND jsonb_typeof(doc #> '{{photos,slots}}') = 'object'
                            THEN jsonb_build_object('id', doc->'id', 'no_recordings', NOT (doc ? 'recordings'),
                              'slots', (SELECT jsonb_object_agg(key, value->'display')
                                        FROM jsonb_each(doc #> '{{photos,slots}}')),
                              'disc', CASE WHEN doc->>'license_disk_photo' IS NOT NULL
                                  THEN coalesce(doc #> '{{license_disk_photo,display}}', 'false'::jsonb) END) END
                          FROM {db[MEDIA]._tbl} WHERE {match} ORDER BY seq + 0 LIMIT 1))::text
               FROM (SELECT CASE WHEN NOT ({raw_car}) AND NOT ({everything} ?| ARRAY['photos','license_disk_photo'])
                                 THEN {car} END AS vehicle,
                            CASE WHEN doc->>'submitted_by_user_id' <> '' THEN doc->'submitted_by_user_id'
                                 ELSE doc->'dealer_id' END AS uid
                     FROM {cars._light_tbl} WHERE {car_match} ORDER BY seq + 0 LIMIT 1) c
               WHERE u.role = 'dealer' AND jsonb_typeof(u.did) = 'string' AND c.vehicle->'dealership_id' = u.did
                 AND jsonb_typeof(c.uid) = 'string') AS gallery"""

    def collect(self, row):
        import docstore

        if not row["gallery"]:
            return
        data = docstore._load(row["gallery"])
        sub, media, pics = data["vehicle"], data["media"], data["pictures"]
        if not data["moved"] or pics is False or not media or sub.get("id") != self.sub_id or media["id"] != self.sub_id:
            return
        if not isinstance(sub.get("submitted_by_user_id") or sub.get("dealer_id"), str):
            return
        slots = media["slots"] or {}
        # A damaged or legacy entry must not break opening the car or mint
        # a grant for a path assembled from an arbitrary manifest string.
        def display(d):
            return (isinstance(d, dict) and isinstance(d.get("key"), str)
                    and re.fullmatch(r"display/[0-9a-f]{16,64}", d["key"])
                    and all(k in d and (d[k] is None or type(d[k]) is int) for k in ("w", "h")))

        if not slots or not all(display(d) for d in slots.values()):
            return
        if any(d is not None and not display(d) for d in (media["disc"], *(pics or {}).values())):
            return
        car = {"photos": {"slots": {k: {"display": d} for k, d in slots.items()}}}
        if media["disc"]:
            car["license_disk_photo"] = {"display": media["disc"]}
        pictures = {k: {"display": d} for k, d in (pics or {}).items() if d}
        self.no_recordings = media.get("no_recordings") is True
        self.rows = sub, {"car": car, "pictures": pictures}


async def vehicle_links(sub_id, submitter_id, sign, *, agent, rows=None):
    """Apply the same slot restrictions as links() before signing any path."""
    from core import user_photos

    fields = user_photos.FIELDS
    if rows is None or agent:
        rows = await media_snapshot(sub_id, submitter_id,
                                    car_fields=_cover_fields(urls=True) if agent else FIELDS,
                                    user_fields=fields, picture_fields=fields)
    car = _display_links(sub_id, rows.get("car"), sign, ("photos",) if agent else FIELDS, agent)
    linked = user_photos._picture_links(rows.get("pictures", {}), submitter_id, sub_id, sign, fields, agent)
    return car or {}, linked, rows.get("submitter", {})


def cover_projection() -> dict:
    """Only the public display slots and recon descriptors needed by cover_media."""
    return {"_id": 0, "id": 1, RECON: 1, **dict.fromkeys(_cover_fields(urls=True), 1)}


async def cover_media(sub: dict, sign, *, manifests=None) -> tuple:
    """One fresh manifest for the authorised Give Cover detail. Apply the existing allowlist and line bindings."""
    inline = "photos" in sub
    recon = _needs_recon(sub.get(RECON))
    fields = (() if inline else _cover_fields(urls=True)) + ((RECON,) if recon else ())
    if not fields:
        return sub, None
    if manifests is None:
        doc = await _manifest(sub["id"], fields)
    else:
        doc = manifests[0] if len(manifests) == 1 and manifests[0].get("id") == sub["id"] else None
    links = None if inline else _display_links(sub["id"], doc, sign, ("photos",), True)
    if recon and doc and isinstance(doc.get(RECON), dict):
        sub = {**sub, RECON: await _fold_recon(sub[RECON], doc[RECON], False)}
    return sub, links


async def with_recon(sub: dict, original: bool = False, strict: bool = False, *, sign=None, manifests=None) -> dict:
    """`sub` with its recon lines' photos: display copies (the app), or the originals exactly as stored (PDFs, Edit &
    Re-submit). A line holding its own photos keeps them. One small manifest read, only when a line needs it and the
    caller has not made it (`manifests`)."""
    items = sub.get(RECON)
    if not _needs_recon(items):
        return sub
    doc = await _manifest(sub["id"], (RECON,)) if manifests is None else next(iter(manifests), None)
    if not doc or not isinstance(doc.get(RECON), dict):
        return sub
    if sign and not original and refs_on() and off_record():
        urls = {}

        def link(digest):
            if digest not in urls:  # the legacy photo and the first list item often share bytes
                path = photo_path(sub["id"], digest)
                urls[digest] = f"{path}?access_token={sign(path)}"
            return urls[digest]

        return {**sub, RECON: await _fold_recon(items, doc[RECON], False, link=link)}
    return {**sub, RECON: await _fold_recon(items, doc[RECON], original, strict)}


def _map_pdf_photos(sub: dict, submitter: dict, convert) -> tuple[dict, dict]:
    """Map each original at its position in the PDF's input shape. Never touch private panels."""
    sub, submitter = dict(sub), dict(submitter)
    if isinstance(sub.get("photos"), dict):
        sub["photos"] = {slot: convert(value) for slot, value in sub["photos"].items()}
    if "license_disk_photo" in sub:
        sub["license_disk_photo"] = convert(sub["license_disk_photo"])
    if "profile_pic" in submitter:
        submitter["profile_pic"] = convert(submitter["profile_pic"])
    lines = recon_photos(sub.get(RECON))
    if any(lines):
        values = {k: convert(v) for k, v in _flat(lines).items()}
        sub[RECON] = [{**it, **_unflat(lines[i], i, values)} if lines[i] else it
                      for i, it in enumerate(sub[RECON])]
    return sub, submitter


class _LegacyPhoto(Exception):
    """Use the full record-first rebuild for mixed, ambiguous or old media."""


async def pdf_inputs(sub: dict, submitter_id=None, submitter=None, *, manifests: Optional[tuple[dict, dict]] = None) -> tuple:
    """Owner PDFs only. Return the two fingerprint inputs and an async loader for those exact originals.

    A moved photo is fully specified by its content key and its original data URL prefix. Bind each occurrence
    to its field, slot or recon line, including list order. A hit and a recheck need only the small manifests.
    A build reads the captured keys once, inside the build limit, and verifies them before rendering (#925).
    """
    submitter = submitter or {}
    keys = set()

    def reference(entry):
        if entry is None:
            return {"text": None}
        if entry in ({"text": None}, {"text": ""}):
            return entry
        if not isinstance(entry, dict) or "text" in entry or "url" in entry:
            raise _LegacyPhoto
        original = entry.get("original")
        if not isinstance(original, dict):
            raise _LegacyPhoto
        key, prefix = original.get("key"), original.get("prefix")
        if not isinstance(key, str) or not re.fullmatch(r"original/[0-9a-f]{40}", key) \
                or not isinstance(prefix, str) or (prefix and not _PREFIX.fullmatch(prefix)):
            raise _LegacyPhoto
        keys.add(key)
        return {"original": {"key": key, "prefix": prefix}}

    try:
        items = sub.get(RECON)
        if any(sub.get(f) is not None for f in FIELDS) or submitter.get("profile_pic") is not None \
                or any(recon_photos(items)):
            raise _LegacyPhoto
        doc = manifests[0] if manifests is not None else await _manifest(sub["id"], (*FIELDS, RECON)) or {}
        car, person = dict(sub), dict(submitter)
        if "photos" in doc and "photos" not in car:
            if _photos_field(doc["photos"]):
                car["photos"] = doc["photos"]["slots"]
            elif doc["photos"] == {"text": None}:
                car["photos"] = None
            else:
                raise _LegacyPhoto
        if "license_disk_photo" in doc and "license_disk_photo" not in car:
            car["license_disk_photo"] = doc["license_disk_photo"]
        if isinstance(items, list) and doc.get(RECON):
            if not isinstance(doc[RECON], dict):
                raise _LegacyPhoto
            lines = doc[RECON].get("lines") or []
            if not isinstance(lines, list) or not all(isinstance(line, dict) for line in lines) \
                    or _unbound_lines(items, lines):
                raise _LegacyPhoto
            bound = _bare_lines(items, lines)
            photos = recon_photos(lines)
            car[RECON] = [{**it, **photos[i]} if i in bound else it for i, it in enumerate(items)]
        if submitter and "profile_pic" not in submitter:
            pic = manifests[1] if manifests is not None else await db[USER_MEDIA].find_one(
                {"id": submitter_id}, {"_id": 0, "profile_pic": 1})
            if pic and pic.get("profile_pic"):
                if not isinstance(pic["profile_pic"], dict) or "original" not in pic["profile_pic"]:
                    raise _LegacyPhoto
                person["profile_pic"] = pic["profile_pic"]
        car, person = _map_pdf_photos(car, person, reference)
    except _LegacyPhoto:
        from core import user_photos
        car = await with_originals(sub)
        person = {**await user_photos.originals(submitter_id, ("profile_pic",)), **submitter} if submitter else {}

        async def loaded():
            return car, person

        # Hash the actual legacy values the same way a move will, including record-over-manifest precedence.
        canonical = await report_pool.run(_map_pdf_photos, car, person, lambda v: _entry(v, {}, display=False))
        return *canonical, loaded

    async def load():
        if not keys:
            return _map_pdf_photos(car, person, lambda e: _rebuilt(e, {}))
        blobs = await BLOBS.get_many(keys)

        def rebuild():
            if any(k not in blobs or _key("original", blobs[k][0]) != k for k in keys):
                raise Incomplete("A PDF original is missing or has changed")
            return _map_pdf_photos(car, person, lambda e: _rebuilt(e, blobs))

        return await report_pool.run(rebuild)

    return car, person, load


async def rebind_recon(sub_id: str, before: list, after: list, sources: list[int | None], added: Optional[dict] = None) -> None:
    """Keep existing photo references with their original lines through an edit. The submission row must be locked.
    `added`: prepared media whose recon lines are the new ones among `after`, in that order (#1533). Their photos take
    their place beside the saved ones in it, and the caller stores it."""
    doc = await _manifest(sub_id, (RECON,))
    field = (doc or {}).get(RECON)
    new = iter((((added or {}).get("set") or {}).get(RECON) or {}).get("lines") or [])
    lines = (field.get("lines") or []) if isinstance(field, dict) else []
    if _unbound_lines(before, lines):
        raise ValueError("Existing reconditioning photos need to be reconciled before these lines can be edited.")
    bound = _bare_lines(before, lines)
    moved = [{**lines[source], "line": _line_id(item)} if source in bound
             else next(new, {}) if source is None and not item.get("body_panel") else {}
             for item, source in zip(after, sources)]
    if moved == lines or not (isinstance(field, dict) or any(moved)):
        return
    if added is None:
        await put(sub_id, {"set": {RECON: {"lines": moved}}, "blobs": {}})
    else:
        added["set"][RECON] = {"lines": moved}


async def _move_recon_one(sub_id: str) -> bool:
    """Move one record's recon line photos to its manifest: copy, verify, then take them off the lines, in one
    transaction on the locked row. AI results current before the move are re-stamped, so none looks stale because
    the photos left (the lines are an AI input)."""
    import docstore
    rec = await db.submissions.find_one({"id": sub_id}, {"_id": 0, RECON: 1})
    items = (rec or {}).get(RECON)
    if not any(recon_photos(items)):
        return False
    prepared = await prepare_recon(items)
    await docstore.prepare(db, ["submissions", "report_orders", "vin_report_orders"])
    async with docstore.transaction(db):
        locked = (await db.submissions.find_locked({"id": sub_id}) or [None])[0]
        if not locked or locked.get(RECON) != items:
            return False  # changed meanwhile: the next run moves what is there then
        await put(sub_id, prepared)
        bare = recon_without_photos(items)
        if (await with_recon({"id": sub_id, RECON: bare}, original=True, strict=True))[RECON] != items:
            raise RuntimeError(f"recon photo move: the copy of {sub_id} did not verify")  # rolled back
        sets = {RECON: bare, **await _restamped(locked, {**locked, RECON: bare})}
        await db.submissions.update_one({"id": sub_id}, {"$set": sets})
    return True


async def _restamped(before: dict, after: dict) -> dict:
    """AI results whose input fingerprint is `before`'s, re-stamped with `after`'s (the same record, its photos moved
    off or put back): {"<result>.input_fp": fp}."""
    from routes import submission_ai as ai
    keys = [k for k in ai.AI_RESULTS if isinstance(before.get(k), dict) and before[k].get("input_fp")]
    if not keys:
        return {}
    try:
        reports = await ai._reports(before)
    except Exception as e:  # noqa: BLE001  (unreadable reports: results stay as they are; making them again fixes it)
        logger.warning("recon photos: the reports of %s couldn't be read (%s); its AI results keep their stamps",
                       before.get("id"), type(e).__name__)
        return {}
    old, new = ai._input_fp(before, reports), ai._input_fp(after, reports)
    return {f"{k}.input_fp": new for k in keys if before[k]["input_fp"] == old}


async def _move_recon_existing(batch: int = 20) -> int:
    moved, last = 0, ""
    while rows := await db.submissions.find({RECON: {"$exists": True}, "id": {"$gt": last}}, {"_id": 0, "id": 1, RECON: 1}
                                            ).sort("id", 1).limit(batch).to_list(batch):
        for r in rows:
            if any(recon_photos(r.get(RECON))):
                try:
                    moved += await _move_recon_one(r["id"])
                except Exception:
                    logger.exception("recon photo move: %s left on its record; the next start tries again", r["id"])
        last = rows[-1]["id"]
    if moved:
        logger.info("Recon line photos moved off %d submission records (#591)", moved)
    return moved


async def _restore_recon_one(sub_id: str) -> bool:
    """Put one car's recon line photos back on its lines, exactly, all or nothing, re-stamping AI results back."""
    import docstore
    await docstore.prepare(db, ["submissions", "report_orders", "vin_report_orders"])
    async with docstore.transaction(db):
        rec = (await db.submissions.find_locked({"id": sub_id}) or [None])[0]
        if not rec or not isinstance(rec.get(RECON), list):
            return False
        back = (await with_recon(rec, original=True, strict=True))[RECON]
        if back == rec[RECON]:
            return False
        await db.submissions.update_one({"id": sub_id}, {"$set": {RECON: back, **await _restamped(rec, {**rec, RECON: back})}})
        after = await db.submissions.find_one({"id": sub_id}, {"_id": 0, RECON: 1})
        if after.get(RECON) != back:
            raise RuntimeError(f"recon photo restore: {sub_id} did not verify")  # rolled back
    return True


def _recon_uncovered(rec: dict, manifest: dict) -> bool:
    """A recon line without the photos stored for it, or stored photos no line can take back."""
    items = rec.get(RECON) if isinstance(rec.get(RECON), list) else []
    lines = ((manifest or {}).get(RECON) or {}).get("lines") or []
    return bool(_bare_lines(items, lines)) or _unbound_lines(items, lines)


class PhotoAccess:
    """One request's vehicle and public-slot metadata, never a permission or cached on a user.

    A normal display request can take both from the same statement as the live session.
    Keep raw-only records and legacy shapes on the ordinary post-authentication read.
    """

    tables = ("submissions", MEDIA)
    fields = ("id", "dealership_id", "dealer_id", "status", "retracted", "deleted_at")

    def __init__(self, sub_id: str, digest: str):
        self.sub_id = sub_id
        self.digest = digest
        self.rows = None

    def columns(self, where) -> str:
        import docstore
        from core.cover_view import PHOTO_SLOTS

        match = where.filter({"id": self.sub_id})
        cars = db.submissions
        car_match = cars._filter_sql(where, {"id": self.sub_id})
        if not match or not car_match:
            return ""
        car = docstore._trim_sql("doc", docstore._proj_tree(self.fields), where.args)
        raw_car = docstore._read_whole_sql(db.submissions._flags_tbl, where.args)
        raw_media = docstore._read_whole_sql(db[MEDIA]._flags_tbl, where.args)
        where.args.extend((list(PHOTO_SLOTS), f"display/{self.digest}"))
        n = len(where.args)
        # Project just the requested WebP from the first matching manifest. Never skip
        # past a raw-only row or a replacement to an older copy that still has this key.
        return f"""
            , (SELECT CASE WHEN NOT ({raw_car}) THEN {car}::text END
               FROM {cars._light_tbl} WHERE {car_match} ORDER BY seq + 0 LIMIT 1) AS vehicle
            , (SELECT CASE WHEN NOT ({raw_media}) AND jsonb_typeof(doc #> '{{photos,slots}}') = 'object'
                    THEN (SELECT jsonb_build_object('id', doc->'id', 'photos', jsonb_build_object('slots',
                              jsonb_build_object(slot.key, jsonb_build_object('display', jsonb_build_object(
                                  'key', slot.value #> '{{display,key}}', 'type', slot.value #> '{{display,type}}')))))::text
                          FROM jsonb_each(doc #> '{{photos,slots}}') slot
                          WHERE slot.key = ANY(${n - 1}::text[])
                            AND slot.value #> '{{display,key}}' = to_jsonb(${n}::text)
                            AND slot.value #> '{{display,type}}' = '"image/webp"'::jsonb LIMIT 1) END
               FROM {db[MEDIA]._tbl} WHERE {match} ORDER BY seq + 0 LIMIT 1) AS manifest"""

    def collect(self, row):
        import docstore

        if row["vehicle"] and row["manifest"]:
            car, manifest = docstore._load(row["vehicle"]), docstore._load(row["manifest"])
            if car.get("id") == manifest.get("id") == self.sub_id:
                self.rows = car, manifest


async def photo_access_rows(sub_id: str, digest: str, access: Optional[PhotoAccess]) -> tuple[Optional[dict], Optional[dict]]:
    """One snapshot for vehicle access fields and the six shareable display descriptors.
    The caller must authorise the vehicle before using a descriptor, even for a 304.
    Private positions, disc, panel and recon lookups stay on their own authorised paths.
    """
    import docstore

    if access and access.sub_id == sub_id and access.digest == digest and access.rows:
        return access.rows
    fields = dict.fromkeys((*PhotoAccess.fields, "panel_photo_ids"), 1)
    cars, manifests = await docstore.read_together(
        db, [("submissions", {"id": sub_id}), (MEDIA, {"id": sub_id})],
        projections=[{"_id": 0, **fields}, {"_id": 0, **dict.fromkeys(_cover_fields(), 1)}])
    return (cars[0] if cars else None, manifests[0] if manifests else None)


async def display_ref(sub_id: str, digest: str, agent: bool = False, *, panel_photos: bool = False) -> Optional[dict]:
    """{"key", "field"} of the display copy `digest` if this submission's manifest names it (for a cover agent: one
    of the six slots' WebP copies, never the disc), else None. Reads only the small manifest, so a browser's
    revalidation is answered without reading the photo."""
    fields = ("photos",) if agent else (PANEL_PHOTOS,) if panel_photos else FIELDS
    projection = _cover_fields() if agent else fields
    return match_display(await _manifest(sub_id, projection), digest, fields, agent=agent)


def match_display(manifest: Optional[dict], digest: str, fields: tuple, *, agent: bool) -> Optional[dict]:
    from core.cover_view import PHOTO_SLOTS
    key = f"display/{digest}"
    for f, slot, e in _slots(manifest, fields):
        if e.get("display", {}).get("key") != key:
            continue
        if agent and (slot not in PHOTO_SLOTS or e["display"]["type"] != "image/webp"):
            continue
        return {"key": key, "field": f}
    return None


async def display_bytes(key: str) -> Optional[tuple]:
    """(bytes, content type) of a display copy, from a bounded in-memory cache, so repeat views don't read Neon."""
    return await _cached(key)


# Display copies and upload thumbnails share one process-local byte budget. No original or grant is cached.
# Reuse only after route authorisation and a fresh manifest or upload lookup.
CACHE_BYTES = int(os.environ.get("PHOTO_CACHE_MB", "64")) * 1024 * 1024
_CACHE: "OrderedDict[str, tuple]" = OrderedDict()
_CACHED = [0]
_READS: dict[tuple, asyncio.Task] = {}
_MAX_READS = 128


async def _cached(key: str) -> Optional[tuple]:
    if key in _CACHE:
        _CACHE.move_to_end(key)
        return _CACHE[key]
    # Only immutable bytes are shared. Each route still checks the viewer and grant independently.
    identity = (asyncio.get_running_loop(), key)
    task = _READS.get(identity)
    if task is None:
        if len(_READS) >= _MAX_READS:
            return await _read_display(key)
        task = _READS[identity] = asyncio.create_task(_read_display(key))

        def finished(done):
            _READS.pop(identity, None)
            if not done.cancelled():
                done.exception()  # a disconnected sole waiter may have missed a storage failure

        task.add_done_callback(finished)
    return await asyncio.shield(task)


async def _read_display(key: str) -> Optional[tuple]:
    return _remember(key, await BLOBS.get(key))


def _remember(key: str, got: Optional[tuple]) -> Optional[tuple]:
    """Called only on the event loop. A concurrent fill for this immutable hash is counted once."""
    if not key.startswith(("display/", "thumb/")):
        return got
    if key in _CACHE:
        return _CACHE[key]
    if got is None or not got[0] or len(got[0]) > CACHE_BYTES:
        return got
    _CACHE[key] = got
    _CACHED[0] += len(got[0])
    while _CACHED[0] > CACHE_BYTES:
        _, (old, _t) = _CACHE.popitem(last=False)
        _CACHED[0] -= len(old)
    return got


# ----------------------------------------------------------------------------- moving photos off existing records

MOVE_BATCH = 20


def _new_list_photo(value: str) -> dict:
    """What replacing a car's list photo writes. The car itself didn't change, so its `updated_at` stays: this
    revision tells an app that kept the old photo (redesign/ListPhoto) to ask again (#1459)."""
    return {"thumbnail": value, "thumbnail_rev": hashlib.sha256(value.encode()).hexdigest()[:12]}


async def _move_one(sub_id: str) -> bool:
    """Move one record's photos here: copy, verify, then remove them from the record, in one transaction on the
    locked row (a failure anywhere leaves the record as it was). Also gives the record a list thumbnail if it has
    none (what #160's backfill did), or makes it again when the car has both Front and Front Quarter photos, the one
    case the old order chose differently: a car whose move failed until after the #1275 list photo run was recorded
    would otherwise keep its Front photo (#1277 review). Any other list thumbnail stays exactly as it was, so the way
    back restores the record exactly. Re-stamps AI results whose only changed input is the disc photo leaving."""
    import docstore
    rec = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "thumbnail": 1, **{f: 1 for f in FIELDS}})
    media = {f: rec[f] for f in FIELDS if rec and f in rec}
    if not media:
        return False
    prepared = await prepare(media)
    photos = media.get("photos") if isinstance(media.get("photos"), dict) else {}
    remake = "thumbnail" not in rec or bool(photos.get("front") and photos.get("front_quarter"))
    thumb = await image_pool.run(thumbnail, media.get("photos")) if remake else None  # None: the old one stays
    await tables()
    await docstore.prepare(db, ["submissions", "report_orders", "vin_report_orders"])
    async with docstore.transaction(db):
        locked = (await db.submissions.find_locked({"id": sub_id}) or [None])[0]
        if not locked or {f: locked[f] for f in FIELDS if f in locked} != media:
            return False  # changed meanwhile: the next run moves what is there then
        await put(sub_id, prepared)
        stored = await originals(sub_id)
        if any(stored.get(f) != v for f, v in media.items()):
            raise RuntimeError(f"photo move: the copy of {sub_id} did not verify")  # rolled back; the record keeps them
        sets = await _restamped_ai(locked)
        if thumb is not None:
            sets.update(_new_list_photo(thumb))
        await db.submissions.update_one({"id": sub_id}, {"$unset": {f: "" for f in media},
                                                         **({"$set": sets} if sets else {})})
    return True


async def _restamped_ai(rec: dict) -> dict:
    """AI results made while the disc photo counted as an input (before #546) and still current: their
    input fingerprint as it is without it, so moving the photo doesn't make them look stale."""
    from routes import submission_ai as ai
    keys = [k for k in ai.AI_RESULTS if isinstance(rec.get(k), dict) and rec[k].get("input_fp")]
    if not keys or "license_disk_photo" not in rec:
        return {}
    try:
        reports = await ai._reports(rec)
    except Exception as e:  # noqa: BLE001  (unreadable reports: results stay as they are; making them again fixes it)
        logger.warning("photo move: the reports of %s couldn't be read (%s); its AI results keep their stamps",
                       rec.get("id"), type(e).__name__)
        return {}
    before = ai._input_fp(rec, reports, skip=ai._NOT_INPUTS - {"license_disk_photo"})
    after = ai._input_fp(rec, reports)
    return {f"{k}.input_fp": after for k in keys if rec[k]["input_fp"] == before}


SWEEP_BATCH = 200  # files deleted under the lock at a time: about a second and a half in R2


async def delete_unnamed(store, named, *locks: str) -> int:
    """Delete the files in `store` that `named()` doesn't give; the number deleted. For the two sweeps (#1499): the
    bucket is listed and the unnamed files are found with no lock held, so a run with nothing to delete never makes a
    photo save wait. Then `locks` are held for one batch at a time, in which the names are read again before
    deleting: a file named meanwhile (saved again, or its row moved between live and the trash) is kept."""
    import docstore
    unused, gone = sorted(await store.keys() - await named()), 0
    for start in range(0, len(unused), SWEEP_BATCH):
        async with docstore.transaction(db):
            for lock in locks:
                await docstore.lock(lock)
            batch = set(unused[start:start + SWEEP_BATCH]) - await named()
            await store.delete(batch)
        gone += len(batch)
    return gone


async def sweep() -> int:
    """Delete the blobs nothing names: THE one sweep for every kind of photo bytes (#587 review), so no build's sweep can
    know fewer of them than another's. Kept: a car's photos (submission_media), a person's pictures (user_media,
    #585), a photo uploaded and not used yet (photo_uploads, #565), and any of the first two in the trash (it may be
    restored). Through BLOBS, so both stores when R2 is on (#593). Returns how many it deleted.
    ponytail: reads every manifest and trash entry once per run, and once more per batch it deletes; a reference count
    when there are many."""
    import docstore
    import governance
    await tables()
    await docstore.prepare(db, [governance.TRASH_COLLECTION, USER_MEDIA, UPLOADS, *ROW_REFS])
    # Under SWEEP_LOCK every put and every trash move or restore of a manifest (trash.py) has committed or not started,
    # so live and trash are read whole before anything is deleted (#552 review).
    return await delete_unnamed(BLOBS, lambda: _wanted(governance.TRASH_COLLECTION), SWEEP_LOCK)


async def _wanted(trash: str) -> set:
    wanted = await _live_wanted()
    for entry in await db[trash].find(TRASHED, {"_id": 0, "bundle": 1}).to_list(None):
        wanted |= _bundle_keys(entry)
    return wanted


# The trash entries that can name photo store files: a car's or a person's (their manifest is bundled), a draft's or
# an ad slot's (the row names them itself), and any whose root is a record holding CarTrust supplier PDFs by key
# (#588, services.cartrust_store.HOLDERS). The same filter chooses the trash entries R2's certified way back reads
# (#593) and the CarTrust way back walks.
TRASHED = {"collection": {"$in": sorted({"submissions", "users", *ROW_REFS, *CARTRUST_HOLDERS})}}


async def _live_wanted(held: bool = True) -> set:
    """The blobs named by live manifests, pending uploads, drafts and ad slots. `held`: also those a write in progress
    holds (#923), as the sweep must keep them; a recovery snapshot leaves them out, as they may not be stored yet."""
    wanted = set()
    for coll in (MEDIA, USER_MEDIA, UPLOADS):
        for doc in await db[coll].find({}, {"_id": 0}).to_list(None):
            if held or not is_hold(doc):
                wanted |= _keys(doc)
    for coll, field in ROW_REFS.items():  # only the field the server writes: a draft's own data is the dealer's text
        for doc in await db[coll].find({}, {"_id": 0, field: 1}).to_list(None):
            wanted |= _keys(doc.get(field))
    from services import cartrust_files
    wanted |= await cartrust_files.live_keys()  # the supplier's ownership PDFs a car's record names (#588)
    return wanted


def _bundle_keys(entry: dict) -> set:
    """The blobs named by the manifests and rows in one trash entry."""
    wanted = set()
    for part in entry.get("bundle") or []:
        if part.get("collection") in (MEDIA, USER_MEDIA):
            for doc in part.get("documents") or []:
                wanted |= _keys(doc)
        elif part.get("collection") in ROW_REFS:
            for doc in part.get("documents") or []:
                wanted |= _keys(doc.get(ROW_REFS[part["collection"]]))
    from services import cartrust_files
    wanted |= cartrust_files.bundle_keys(entry)  # a trashed car's supplier PDFs (#588)
    return wanted


async def move_existing(batch: int = MOVE_BATCH) -> int:
    """Move the photos off every record that still holds them, `batch` ids at a time in id order (one record's photos
    in memory at once), then sweep unused blobs. Idempotent and safe to re-run or to run on two servers at once: a
    record is only changed under its row lock while it still holds the very photos that were copied."""
    moved, last = 0, ""
    holds = {"$or": [{f: {"$exists": True}} for f in FIELDS]}
    while ids := [r["id"] for r in await db.submissions.find({**holds, "id": {"$gt": last}}, {"_id": 0, "id": 1})
                  .sort("id", 1).limit(batch).to_list(batch)]:
        for sub_id in ids:
            try:
                moved += await _move_one(sub_id)
            except Exception:
                logger.exception("photo move: %s left on its record; the next start tries again", sub_id)
        last = ids[-1]
    if await stage2_recorded():  # stage 2: only once every running sweep knows recon lines, drafts and ads
        from core import ad_images, draft_photos
        await _move_recon_existing(batch)  # #591
        await draft_photos.move_existing(batch)  # #590
        await ad_images.move_existing()  # #592
    from services import cartrust_files
    await cartrust_files.move_existing(batch)  # #588: only for the holders the cutover was recorded with
    swept = await sweep()
    if moved or swept:
        logger.info("Photos moved off %d submission records, %d unused photo blobs deleted (#546)", moved, swept)
    return moved


LIST_PHOTO_RUN = "list-photo-front-quarter"  # #1275: in `migrations` once every car's list photo is right


def _shown(entry) -> bool:
    return isinstance(entry, dict) and ("display" in entry or "url" in entry)


async def refresh_list_photos(batch: int = MOVE_BATCH) -> int:
    """#1275: list photos made while Front came before Front Quarter. A car with both gets its list photo again, from
    the Front Quarter display copy already stored (no original is read), once. Resumable (#1277 review): after each
    batch the row in `migrations` keeps the last car scanned (`after`) and the cars that failed (`failed`), so the next
    start retries only those and carries on from `after`; no car that succeeded is read or encoded again. `done_at` is
    set when no car is left failing. Returns the cars changed by this run."""
    run = await db.migrations.find_one({"id": LIST_PHOTO_RUN}, {"_id": 0}) or {}
    if run.get("done_at"):
        return 0
    fields = {"_id": 0, "id": 1, "photos": 1}
    after, retry, failed, changed = run.get("after", ""), run.get("failed") or [], [], 0

    async def refresh(row) -> None:
        nonlocal changed
        slots = row["photos"]["slots"] if _photos_field(row.get("photos")) else {}
        quarter = slots.get("front_quarter")
        if not (_shown(quarter) and _shown(slots.get("front"))):
            return  # the old order chose the same photo
        try:
            if "url" in quarter:
                small = quarter["url"]
            else:
                got = await BLOBS.get(quarter["display"]["key"])
                if got is None:
                    raise LookupError("its Front Quarter display copy is missing")
                small = await image_pool.run(storage_list_photo, got[0])
            res = await db.submissions.update_one({"id": row["id"], "thumbnail": {"$exists": True}},
                                                  {"$set": _new_list_photo(small)})
            changed += res.modified_count
        except Exception:
            failed.append(row["id"])
            logger.exception("list photo: %s keeps its Front photo; the next start tries again (#1275)", row["id"])

    async def checkpoint(**done) -> None:
        await db.migrations.update_one({"id": LIST_PHOTO_RUN}, {"$set": {
            "after": after, "failed": failed, "cars": int(run.get("cars") or 0) + changed, **done}}, upsert=True)

    for start in range(0, len(retry), batch):  # earlier failures first; a car gone since is simply dropped
        for row in await db[MEDIA].find({"id": {"$in": retry[start:start + batch]}}, fields).to_list(batch):
            await refresh(row)
    while rows := await db[MEDIA].find({"id": {"$gt": after}}, fields).sort("id", 1).limit(batch).to_list(batch):
        for row in rows:
            await refresh(row)
        after = rows[-1]["id"]
        await checkpoint()
    from core.util import now_utc
    await checkpoint(**({} if failed else {"done_at": now_utc()}))
    if changed:
        logger.info("List photo now Front Quarter on %d cars (#1275)", changed)
    return changed


# ----------------------------------------------------------------------------- the way back (rollback)

async def _restore_one(sub_id: str) -> bool:
    """Put one car's originals back on its record, exactly as they were, in one transaction on the locked row, and
    read them back before it commits. The store keeps its copy (a later move finds the same bytes stored already)."""
    import docstore
    from routes import submission_ai as ai
    stored = await _rebuild(await _manifest(sub_id), strict=True)  # all of them, or nothing (#552 review)
    await tables()
    await docstore.prepare(db, ["submissions", "report_orders", "vin_report_orders"])
    async with docstore.transaction(db):
        rec = (await db.submissions.find_locked({"id": sub_id}) or [None])[0]
        back = {f: v for f, v in stored.items() if rec and f not in rec}  # a value on the record is newer: kept
        if not back:
            return False
        sets = dict(back)
        if "license_disk_photo" in back:  # AI results re-stamped by the move: stamped as an older server checks them
            keys = [k for k in ai.AI_RESULTS if isinstance(rec.get(k), dict) and rec[k].get("input_fp")]
            try:
                reports = await ai._reports(rec) if keys else None
            except Exception as e:  # noqa: BLE001
                logger.warning("photo restore: the reports of %s couldn't be read (%s); its AI results keep their stamps",
                               sub_id, type(e).__name__)
                keys = []
            if keys:
                now, old = ai._input_fp(rec, reports), ai._input_fp({**rec, **back}, reports,
                                                                    skip=ai._NOT_INPUTS - {"license_disk_photo"})
                sets |= {f"{k}.input_fp": old for k in keys if rec[k]["input_fp"] == now}
        await db.submissions.update_one({"id": sub_id}, {"$set": sets})
        after = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **{f: 1 for f in back}})
        if any(after.get(f) != v for f, v in back.items()):
            raise RuntimeError(f"photo restore: {sub_id} did not verify")  # rolled back
    return True


async def _restore_trashed() -> tuple[int, list]:
    """Cars in the trash: their bundled records get their photos back from the bundled manifest, so restoring one from
    the trash on a server from before #546 brings its photos (it would ignore the manifest). (fixed, failed ids)."""
    import docstore
    import governance
    trash = governance.TRASH_COLLECTION
    fixed, failed = 0, []
    for entry in await db[trash].find({"collection": "submissions"}, {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        manifests = {d.get("id"): d for p in entry.get("bundle") or [] if p.get("collection") == MEDIA
                     for d in p.get("documents") or []}
        if not manifests:
            continue
        try:
            bundle, changed = entry["bundle"], False
            for part in bundle:
                if part.get("collection") != "submissions":
                    continue
                for doc in part.get("documents") or []:
                    m = manifests.get(doc.get("id"))
                    back = {f: v for f, v in (await _rebuild(m, strict=True)).items() if f not in doc}
                    if isinstance(doc.get(RECON), list) and isinstance((m or {}).get(RECON), dict):  # #591
                        lines = await _fold_recon(doc[RECON], m[RECON], original=True, strict=True)
                        if lines != doc[RECON]:
                            back[RECON] = lines
                    doc.update(back)
                    changed |= bool(back)
            if changed:
                await docstore.prepare(db, [trash])
                await db[trash].update_one({"id": entry["id"]}, {"$set": {"bundle": bundle}})
                fixed += 1
        except Exception:
            logger.exception("photo restore: trash entry %s not restored", entry.get("id"))
            failed.append(f"trash:{entry.get('id')}")
    return fixed, failed


async def uncovered() -> list:
    """Every car, live or in the trash, with a stored photo field its record doesn't hold: what a server from before
    #546 would show without photos. (A field put back was verified byte for byte as it was written, _restore_one; one
    an older server wrote since is the record's own.) Empty: safe to deploy an older server."""
    import governance
    out = []
    for m in await db[MEDIA].find({}, {"_id": 0}).to_list(None):
        rec = await db.submissions.find_one({"id": m["id"]}, {"_id": 0, "id": 1, RECON: 1, **{f: 1 for f in FIELDS}})
        if rec is not None and (any(f in m and f not in rec for f in FIELDS)  # none: deleted, or in the trash (below)
                                or _recon_uncovered(rec, m)):  # #591: a recon line without the photos stored for it
            out.append(m["id"])
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": "submissions"},
                                                            {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        parts = {p.get("collection"): p.get("documents") or [] for p in entry.get("bundle") or []}
        recs = {d.get("id"): d for d in parts.get("submissions", [])}
        if any(f in m and f not in (recs.get(m.get("id")) or {}) for m in parts.get(MEDIA, []) for f in FIELDS) or any(
                _recon_uncovered(recs.get(m.get("id")) or {}, m) for m in parts.get(MEDIA, [])):
            out.append(f"trash:{entry['id']}")
    return out


async def restore_inline(batch: int = MOVE_BATCH) -> dict:
    """Rollback (#552 review): every car's photos back on its record, live and in the trash, so a server from before
    #546 shows and prints them; then checks that every stored photo is on its record (`uncovered`). Never changes the
    store. {"restored", "trash", "failed", "uncovered"}: deploy the older server only when the last two are empty.
    Run with writers paused (PHOTOS_OFF_RECORD unset, so this build keeps photos on records) and old servers drained;
    see scripts/photos_back_on_records.py."""
    restored, recon, failed, last = 0, 0, [], ""
    while ids := [r["id"] for r in await db[MEDIA].find({"id": {"$gt": last}}, {"_id": 0, "id": 1})
                  .sort("id", 1).limit(batch).to_list(batch)]:
        for sub_id in ids:
            try:
                restored += await _restore_one(sub_id)
                recon += await _restore_recon_one(sub_id)  # #591: and its recon line photos
            except Exception:
                logger.exception("photo restore: %s not restored", sub_id)
                failed.append(sub_id)
        last = ids[-1]
    trash, trash_failed = await _restore_trashed()
    from core import ad_images, draft_photos
    drafts = await draft_photos.restore_inline(batch)  # #590: drafts' photos back in their data too
    ads = await ad_images.restore_inline()  # #592: advertising images back on their slots too
    from services import cartrust_files
    ct = await cartrust_files.restore_inline(batch)  # #588: the supplier's ownership PDFs back on their records too
    return {"restored": restored, "recon": recon, "trash": trash, "drafts": drafts["restored"] + drafts["trash"],
            "ads": ads["restored"] + ads["trash"], "cartrust": ct["restored"] + ct["trash"],
            "failed": failed + trash_failed + drafts["failed"] + ads["failed"] + ct["failed"],
            "uncovered": await uncovered() + drafts["uncovered"] + ads["uncovered"] + ct["uncovered"]}
