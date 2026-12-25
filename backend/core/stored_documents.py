"""Generated PDFs kept on the car's record, versioned (#383). Off unless STORED_DOCUMENTS_ENABLED is set.

Off (the default), every PDF is built fresh and served, and nothing is stored, exactly as before #383. On in
development for the owner's testing (6 December 2026); the bytes stay in the database (base64, Neon) until private
storage (#148) exists, when they move there (owner, 6 December 2026). Retention: #364.

On, every PDF built for a submission (the valuation, a report, the reconditioning sheet) is
stored as a version in `stored_documents`, never in the submission's own row:

- `kind`: what it is ("valuation", "report:<type>", "reconditioning"). The profit analysis (kind "profit") is retired (#833):
  rows stored before stay as they are, and nothing builds or serves them;
- `audience`: whose view it was built from: "owner" (the owning dealership's full view) or "agent:<id>" (a cover
  agent's allowlisted view, core/cover_view). Copies for different audiences are never served to each other;
- `fingerprint`: a hash of exactly the inputs the builder is given, and of the builders' own code (BUILDER_CODE). A
  download serves the latest version for its kind and audience while the fingerprint still matches; otherwise a new
  version is built, stored and served;
- `created_at`, `requested_by`, `size_bytes`, `sha256`: when and for whom it was built, and its integrity check.

Every PDF served with this on is checked again just before it is served, whichever way it was got (a stored copy, a
new build, or one too big to store): the user is read afresh (core.auth.reload_user: account, dealership, session,
group reach) and the route reads the car and everything the PDF is built from again (`recheck`). Lost access, a car
gone, or a car changed meanwhile, and nothing is served or stored. A PDF is never served unless it was stored, except
one larger than MAX_PDF_BYTES, which is served as built, not stored, and logged.

Bounds: at most MAX_BUILDS builds at once in this process (a download waits up to ADMISSION_WAIT seconds for a slot,
then gets 503); at most MAX_VERSIONS versions per (submission, kind, audience) and MAX_PER_CAR in all per car, the
oldest deleted permanently first (owner, 6 December 2026: the latest 5 per car, PDF type and audience are kept).
Rows live as long as their submission, go to the trash with it and come back on restore (moved, never copied:
routes/admin_submissions.py), pruned to the same bounds on the way back (trash.restore), and are never kept beyond
that. The audit trail and the trash preview show their metadata only, never the bytes (governance.AUDIT_OMIT_FIELDS).

The bytes go through core.storage.store_pdf/load_pdf: inline (base64) or, with MEDIA_STORE=r2, sealed in private R2
(#148); `sweep_r2` deletes R2 copies no row names any more (pruned, purged from the trash) at start-up.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import uuid
import weakref
from collections import Counter
from pathlib import Path
from typing import Awaitable, Callable

from fastapi import HTTPException

import docstore
from core import notify_outbox
from core.auth import reload_user
from core.config import logger
from core.db import db
from core.media_execution import checks as check_pool
from core.storage import load_pdf, pdfs_in_r2, store_pdf
from core.util import now_utc

MAX_PDF_BYTES = int(os.environ.get("STORED_DOCUMENTS_MAX_BYTES") or 10 * 1024 * 1024)
MAX_VERSIONS = max(1, int(os.environ.get("STORED_DOCUMENTS_MAX_VERSIONS") or 5))
# Every kind (valuation, reconditioning, five report types) for the owner and one cover agent's view.
MAX_PER_CAR = max(MAX_VERSIONS, int(os.environ.get("STORED_DOCUMENTS_MAX_PER_CAR") or MAX_VERSIONS * 8 * 2))
MAX_CAR_BYTES = max(MAX_PDF_BYTES, int(os.environ.get("STORED_DOCUMENTS_MAX_CAR_BYTES") or 50 * 1024 * 1024))
# Every car's stored PDFs together: 2 GB in the database, 20 GB once they go to R2 (owner, 8 December 2026, #148).
MAX_TOTAL_BYTES = int(os.environ.get("STORED_DOCUMENTS_MAX_TOTAL_BYTES") or (20 if pdfs_in_r2() else 2) * 1024 ** 3)
MAX_BUILDS = max(1, int(os.environ.get("STORED_DOCUMENTS_MAX_BUILDS") or 4))
MAX_WAITING = max(1, int(os.environ.get("STORED_DOCUMENTS_MAX_WAITING") or MAX_BUILDS * 4))  # queued for a slot
ADMISSION_WAIT = 30  # seconds a download waits for a build slot, or for its key's build, before 503
BUILD_TIMEOUT = 120  # seconds a caller waits for a build before 503 (the build itself keeps its slot until it ends)
PRUNE_BATCH = 200    # rows read and deleted at a time by prune
BUSY = "Many documents are being prepared right now. Please try again in a minute."
CHANGED = "This vehicle changed while its document was being prepared. Please download it again."
TRUST_REPORT_KINDS = ("valuation", "valuation:customer-offer", "valuation:dealer-file")

# The code that renders the PDFs: any change to it rebuilds every stored copy, so wording changed on main (#379, #389,
# #371...) never leaves an older copy being served, whether or not a version constant was bumped.
_BACKEND = Path(__file__).resolve().parent.parent
# The artwork the builders draw counts too (#445 review): a new logo rebuilds every stored copy. The valuation PDF's
# header draws the logo (pdf_valuation/render.py; the image ships beside the backend, backend/Dockerfile).
LOGO = _BACKEND.parent / "mobile" / "assets" / "images" / "logo-tradeapp.png"
LOGO_LIGHT = LOGO.with_name("logo-tradeapp-on-light.png")
BUILDER_FILES = sorted([
    *(_BACKEND / "pdf_valuation").glob("*.py"), *(_BACKEND / "pdf_documents").glob("*.py"),
    *(_BACKEND / "pdf_valuation" / "fonts").glob("*.ttf"),  # the Trust Report's heading face (#1546)
    _BACKEND / "core" / "pdf_support.py", _BACKEND / "core" / "pdf_seal.py", _BACKEND / "core" / "sast.py", _BACKEND / "core" / "report_catalog.py",
    _BACKEND / "pdf_safety.py", _BACKEND / "services" / "cartrust_ownership.py",  # the cleaner the reports print through
    _BACKEND / "core" / "value_estimate.py",  # when the report prints the estimated trade and retail (#704)
    *sorted(LOGO.parent.glob("condition-*.webp")),  # interior and dashboard illustrations
    *sorted(LOGO.parent.glob("body-panels.*")),  # inspection paths, palette and illustration
    *([LOGO] if LOGO.exists() else []), *([LOGO_LIGHT] if LOGO_LIGHT.exists() else []),
    *sorted((_BACKEND.parent / "mobile" / "assets" / "make-logos").glob("*.png")),  # the reports' make logos (#685)
])
BUILDER_CODE = hashlib.sha256(b"".join(p.read_bytes() for p in BUILDER_FILES)).hexdigest()[:16]

# ponytail: in-process lock per (submission, kind, audience), so one build at a time per key and a second download
# waits for the first's stored copy. The app runs as one process; with several, they'd each build once, and the
# submission's row lock in _commit still keeps versions consistent (no duplicates, every served PDF stored).
_locks: "weakref.WeakValueDictionary[tuple, asyncio.Lock]" = weakref.WeakValueDictionary()
# The build slots and how many wait for one, per event loop (the app runs one; tests start one per test).
# ponytail: per process, like _locks.
_slots: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict]" = weakref.WeakKeyDictionary()
# Read inside _commit's transaction (the recheck): their tables made before it takes its connection.
_TX_COLLECTIONS = ("users", "dealerships", "dealer_groups", "submissions", "stored_documents", "report_orders",
                   "cover_offers", "vin_report_orders", notify_outbox.COLL)

Recheck = Callable[[dict], Awaitable[tuple]]


def enabled() -> bool:
    return os.environ.get("STORED_DOCUMENTS_ENABLED", "").strip().lower() in ("1", "true", "yes")


def fingerprint(version: str, **inputs) -> str:
    """A hash of what a PDF is built from. `version` is the builder's own version: bump it when what it renders
    changes other than through its code (BUILDER_CODE covers that)."""
    canonical = json.dumps({"v": version, **inputs}, sort_keys=True, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def audience(owner: bool, user: dict) -> str:
    """Whose view the PDF shows: the owner's, or this cover agent's own allowlisted view."""
    return "owner" if owner else f"agent:{user['id']}"


async def submissions_with_trust_report(sub_ids: list[str]) -> set[str]:
    """Find submissions with a saved owner Trust Report without reading PDF data."""
    if not sub_ids:
        return set()
    rows = await db.stored_documents.find(
        {"submission_id": {"$in": sub_ids}, "kind": {"$in": list(TRUST_REPORT_KINDS)}, "audience": "owner"},
        {"_id": 0, "submission_id": 1},
    ).to_list(None)
    return {row["submission_id"] for row in rows}


async def _matching(where: dict, fp: str) -> tuple[dict | None, bytes | None]:
    """The latest version (without its bytes), and its bytes when it was built from `fp` and is intact. The bytes are
    read only then, so a copy that no longer matches costs its small row, not the PDF (#557)."""
    latest = await db.stored_documents.find_one(where, {"_id": 0, "stored": 0}, sort=[("version", -1)])
    if not latest or latest.get("fingerprint") != fp:
        return latest, None
    row = await db.stored_documents.find_one({**where, "version": latest.get("version"), "fingerprint": fp},
                                             {"_id": 0, "stored": 1, "sha256": 1})
    if not row:  # pruned since: built again
        return latest, None
    try:
        pdf = await load_pdf(row["stored"])
    except Exception:  # silent-ok: an unreadable copy fails the integrity check, logged as an ERROR just below
        pdf = None
    if pdf is not None and (await check_pool.run(hashlib.sha256, pdf)).hexdigest() == row.get("sha256"):
        return latest, pdf
    logger.error("stored_documents: version %s of %s for %s failed its integrity check; building a new one",
                 latest.get("version"), where["kind"], where["submission_id"])
    return latest, None


async def stored_pdf(sub_id: str, kind: str, audience: str, fp: str, build: Callable[[], Awaitable[bytes]], *,
                     requested_by: dict, recheck: Recheck, check_when_disabled: bool = False, persist: bool = True) -> bytes:
    """The PDF for this submission, kind and audience. Off: `build()`, under the build bounds. On: the latest stored version while its
    fingerprint is `fp`, otherwise `build()`, stored as the next version and served.
    `persist=False` builds under the same limits, skips storage entirely and always rechecks the fingerprint.

    `recheck(user)` is the route's own preparation run again for `user` (read afresh): it reads the car and what the
    PDF is built from, raises as the route would (404 gone, 403 no access, 400 not available) and returns
    (audience, fingerprint, ...). It runs before any PDF is served or stored; another audience or fingerprint than
    this request's means the car changed meanwhile: 409, nothing served or stored."""
    if not persist or not enabled():
        pdf = await _build(build)  # still uses the build queue and timeout
        if check_when_disabled or not persist:
            await _still_current((audience, fp), requested_by, recheck)
        return pdf
    key = (audience, fp)
    stored_fp = f"{fp}:{BUILDER_CODE}"
    where = {"submission_id": sub_id, "kind": kind, "audience": audience}
    lock_key = (sub_id, kind, audience)
    lock = _locks.setdefault(lock_key, asyncio.Lock())
    if _key_waiting[lock_key] >= MAX_WAITING:  # downloads of the same PDF queued behind its build: bounded too
        raise HTTPException(503, BUSY)
    _key_waiting[lock_key] += 1
    try:  # a second download of the same PDF waits for the first's copy, but not for ever
        await asyncio.wait_for(lock.acquire(), ADMISSION_WAIT)
    except asyncio.TimeoutError:
        raise HTTPException(503, BUSY) from None
    finally:
        _key_waiting[lock_key] -= 1
        if not _key_waiting[lock_key]:
            del _key_waiting[lock_key]
    try:
        _, pdf = await _matching(where, stored_fp)
        if pdf is None:
            pdf = await _build(build)
            if len(pdf) <= MAX_PDF_BYTES:
                return await _commit(where, stored_fp, pdf, key, requested_by, recheck)
            logger.warning("stored_documents: %s for %s is %d bytes, over the %d limit; served without storing",
                           kind, sub_id, len(pdf), MAX_PDF_BYTES)
        await _still_current(key, requested_by, recheck)  # a stored copy, or one too big to store
        return pdf
    finally:
        lock.release()


_key_waiting: Counter = Counter()  # per (submission, kind, audience): downloads waiting for its lock
TOTAL_LOCK = "stored-documents-total"  # every store and restore takes it, so the total can't be raced (#430 review)


class _Full(Exception):
    """The store would take every car's stored PDFs past MAX_TOTAL_BYTES: its transaction is rolled back."""


def footprint(size_bytes: int) -> int:
    """What a PDF takes in the database: base64, 4 bytes for every 3 (core.storage.store_pdf)."""
    return 4 * ((int(size_bytes or 0) + 2) // 3)


async def total_footprint() -> int:
    """Every stored PDF's footprint, summed. ponytail: reads each row's size (the projection is applied in Postgres,
    so only the numbers leave the database), under TOTAL_LOCK; a running total kept in one row when the table holds
    more than a few hundred thousand copies."""
    rows = await db.stored_documents.find({}, {"_id": 0, "size_bytes": 1}).to_list(None)
    return sum(footprint(r.get("size_bytes")) for r in rows)


async def _still_current(key: tuple, requested_by: dict, recheck: Recheck) -> None:
    """Raises unless the requester, read afresh, may still have this PDF and the car is as it was built from."""
    if tuple((await recheck(await reload_user(requested_by)))[:2]) != key:
        raise HTTPException(409, CHANGED)


async def _build(build: Callable[[], Awaitable[bytes]]) -> bytes:
    """One build, once a slot is free: at most MAX_BUILDS run at once and at most MAX_WAITING wait for a slot (more,
    or no slot within ADMISSION_WAIT: 503). The build runs as its own task, shielded from the caller: a caller that
    times out (BUILD_TIMEOUT: 503) or goes away leaves it running, and its slot is held until the build really ends,
    worker threads included (a running render can't be stopped), so timeouts and disconnects can never
    start more than MAX_BUILDS at once. A late failure is collected, never left unretrieved (review of #430)."""
    state = _slots.setdefault(asyncio.get_running_loop(), {"sem": asyncio.Semaphore(MAX_BUILDS), "waiting": 0})
    sem = state["sem"]
    if state["waiting"] >= MAX_WAITING:
        raise HTTPException(503, BUSY)
    state["waiting"] += 1
    try:
        await asyncio.wait_for(sem.acquire(), ADMISSION_WAIT)
    except asyncio.TimeoutError:
        raise HTTPException(503, BUSY) from None
    finally:
        state["waiting"] -= 1
    try:
        task = asyncio.ensure_future(build())
    except BaseException:
        sem.release()
        raise

    abandoned = []  # set while the build still runs, when its caller timed out or went away

    def done(t: asyncio.Future) -> None:
        sem.release()
        failed = None if t.cancelled() else t.exception()  # always retrieved: never "exception was never retrieved"
        if failed is not None and abandoned:
            logger.warning("stored_documents: a build failed after its caller had gone (%s)", type(failed).__name__)
    task.add_done_callback(done)
    try:
        return await asyncio.wait_for(asyncio.shield(task), BUILD_TIMEOUT)
    except asyncio.TimeoutError:
        abandoned.append(True)
        logger.warning("stored_documents: a build passed %ss; the caller gets 503, the build keeps its slot until it "
                       "ends", BUILD_TIMEOUT)
        raise HTTPException(503, BUSY) from None
    except asyncio.CancelledError:
        abandoned.append(True)  # the caller went away: the shielded build runs on and frees its slot when it ends
        raise


async def _commit(where: dict, fp: str, pdf: bytes, key: tuple, requested_by: dict, recheck: Recheck) -> bytes:
    await docstore.prepare(db, _TX_COLLECTIONS)
    try:
        return await _store(where, fp, pdf, key, requested_by, recheck)
    except _Full:  # rolled back: nothing stored, and the access recheck inside it had passed
        logger.error("stored_documents: CAPACITY: stored PDFs would pass %d bytes in all; %s for %s served without "
                     "storing", MAX_TOTAL_BYTES, where["kind"], where["submission_id"])
        return pdf


async def _store(where: dict, fp: str, pdf: bytes, key: tuple, requested_by: dict, recheck: Recheck) -> bytes:
    digest = (await check_pool.run(hashlib.sha256, pdf)).hexdigest()
    async with docstore.transaction(db):
        # The submission's row, locked until this commits. Every store for the car, in any process, takes this lock
        # first, so the version read next is the latest. An admin delete locks it too: it waits for this (and then
        # takes this copy to the trash), or this waits for it and finds the car gone, so no orphan is ever stored.
        parent = await db.submissions.find_locked({"id": where["submission_id"]})
        if not parent:
            raise HTTPException(404, "Submission not found")
        await _still_current(key, requested_by, recheck)
        latest, stored = await _matching(where, fp)
        if stored is not None:
            return stored  # another process stored this exact copy while we built: serve that one
        await docstore.lock(TOTAL_LOCK)  # after the car's row lock, as restore takes them: one store at a time
        version = (latest or {}).get("version", 0) + 1
        row_id = str(uuid.uuid4())
        await db.stored_documents.insert_one({
            "id": row_id, **where, "version": version, "fingerprint": fp,
            "dealership_id": parent[0].get("dealership_id"), "dealer_id": parent[0].get("dealer_id"),
            "created_at": now_utc(), "requested_by": {"id": requested_by.get("id"), "role": requested_by.get("role")},
            "size_bytes": len(pdf), "sha256": digest,
            "stored": await store_pdf(pdf),  # R2: uploaded here, under TOTAL_LOCK, which sweep_r2 takes too
        })
        if not latest and where["audience"] == "owner" and where["kind"] in TRUST_REPORT_KINDS:
            # Saved searches for cars "With Trust Report" are looked at now: a new car never has one yet (#1499). One
            # scan for each car, whichever version of the report comes first.
            await notify_outbox.enqueue(f"saved-search-scan:{where['submission_id']}:report", "saved_search_scan",
                                        where["submission_id"], {"reported": True})
        await prune(where["submission_id"])
        # Checked after the car's own pruning, so a copy that replaces older ones counts only what it adds.
        if await total_footprint() > MAX_TOTAL_BYTES:
            raise _Full
    return pdf


async def prune(sub_id: str) -> None:
    """Keep this car's newest MAX_VERSIONS per kind and audience, at most MAX_PER_CAR in all and MAX_CAR_BYTES in all
    (the newest copy is always kept); delete the rest permanently. Called after every store and every restore from
    the trash. Bounded however many rows an older car has: it reads only the rows it may keep plus one batch, and
    deletes a batch at a time, until nothing is left to drop."""
    while True:
        rows = await db.stored_documents.find(
            {"submission_id": sub_id},
            {"_id": 0, "id": 1, "kind": 1, "audience": 1, "version": 1, "created_at": 1, "size_bytes": 1},
            sort=[("created_at", -1), ("version", -1)], limit=MAX_PER_CAR + PRUNE_BATCH,  # newest first
        ).to_list(None)
        per_key, kept, kept_bytes, drop = Counter(), 0, 0, []
        for r in rows:
            size = int(r.get("size_bytes") or 0)
            per_key[(r.get("kind"), r.get("audience"))] += 1
            if per_key[(r.get("kind"), r.get("audience"))] > MAX_VERSIONS or kept >= MAX_PER_CAR \
                    or (kept and kept_bytes + size > MAX_CAR_BYTES):
                drop.append(r["id"])
            else:
                kept += 1
                kept_bytes += size
        for i in range(0, len(drop), PRUNE_BATCH):
            await db.stored_documents.delete_many({"id": {"$in": drop[i:i + PRUNE_BATCH]}})
        if not drop or len(rows) < MAX_PER_CAR + PRUNE_BATCH:
            return


async def sweep_r2() -> int:
    """Delete stored PDFs in R2 that no row names: not a live car's, not one in the trash (it may be restored), and
    not an inline row's copied there (scripts/r2_copy.py). Under the photo sweep's lock, which every trash move and
    restore of a car takes after its rows (trash.py), then TOTAL_LOCK, which every store takes before it uploads and
    every restore of stored PDFs takes, in that order: so a copy being stored, or a row moving between live and the
    trash, is never deleted (#593 review). The locks are held for one batch of deletions at a time, never while the
    bucket is listed (photo_store.delete_unnamed). Returns how many. ponytail: reads every row's hash once per start,
    and once more per batch; a reference count when there are hundreds of thousands."""
    from core import photo_store, r2, storage
    import governance
    docs = storage.documents()
    if docs is None:
        return 0
    await docstore.prepare(db, ["stored_documents", governance.TRASH_COLLECTION])

    async def named() -> set:
        wanted = {r2.pdf_key(r["sha256"]) for r in await db.stored_documents.find({}, {"_id": 0, "sha256": 1}).to_list(None)}
        for entry in await db[governance.TRASH_COLLECTION].find({"collection": "submissions"},
                                                                {"_id": 0, "bundle": 1}).to_list(None):
            for part in entry.get("bundle") or []:
                if part.get("collection") == "stored_documents":
                    wanted |= {r2.pdf_key(d["sha256"]) for d in part.get("documents") or [] if d.get("sha256")}
        return wanted

    gone = await photo_store.delete_unnamed(docs, named, photo_store.SWEEP_LOCK, TOTAL_LOCK)
    if gone:
        logger.info("stored_documents: %d stored PDFs no row names deleted from R2 (#148)", gone)
    return gone
