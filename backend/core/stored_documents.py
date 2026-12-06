"""Generated PDFs kept on the car's record, versioned (#383). Off unless STORED_DOCUMENTS_ENABLED is set.

Off (the default), every PDF is built fresh and served, and nothing is stored, exactly as before #383. It stays
off until the owner has decided how stored PDFs are protected at rest (private storage #148, retention #364).

On, every PDF built for a submission (the valuation, a report, the reconditioning sheet, the profit analysis) is
stored as a version in `stored_documents`, never in the submission's own row:

- `kind`: what it is ("valuation", "report:<type>", "reconditioning", "profit");
- `audience`: whose view it was built from: "owner" (the owning dealership's full view) or "agent:<id>" (a cover
  agent's allowlisted view, core/cover_view). Copies for different audiences are never served to each other;
- `fingerprint`: a hash of exactly the inputs the builder is given. A download serves the latest version for its
  kind and audience while the fingerprint still matches; otherwise a new version is built, stored and served;
- `created_at`, `requested_by`, `size_bytes`, `sha256`: when and for whom it was built, and its integrity check.

Every PDF served with this on is the stored copy: a PDF is never served unless it was stored, except one larger
than MAX_PDF_BYTES, which is served as built, not stored, and logged.

Retention and bounds: at most MAX_VERSIONS versions per (submission, kind, audience); storing one more deletes
the oldest permanently. Rows live as long as their submission, go to the trash with it and come back on restore
(moved, never copied: routes/admin_submissions.py), and are never kept beyond that. The audit trail records their
metadata only, never the bytes (governance.AUDIT_OMIT_FIELDS).

The bytes go through core.storage.store_pdf/load_pdf, the one seam private storage (#148) replaces.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import uuid
import weakref
from typing import Awaitable, Callable

from fastapi import HTTPException

import docstore
from core.config import logger
from core.db import db
from core.storage import load_pdf, store_pdf
from core.util import now_utc

MAX_PDF_BYTES = int(os.environ.get("STORED_DOCUMENTS_MAX_BYTES") or 10 * 1024 * 1024)
MAX_VERSIONS = max(1, int(os.environ.get("STORED_DOCUMENTS_MAX_VERSIONS") or 5))
BUILD_TIMEOUT = 120  # seconds: a stuck build doesn't hold its key's lock forever

# ponytail: in-process lock per (submission, kind, audience), so one build at a time per key and a second download
# waits for the first's stored copy. The app runs as one process; with several, they'd each build once, and the
# submission's row lock in _commit still keeps versions consistent (no duplicates, every served PDF stored).
_locks: "weakref.WeakValueDictionary[tuple, asyncio.Lock]" = weakref.WeakValueDictionary()


def enabled() -> bool:
    return os.environ.get("STORED_DOCUMENTS_ENABLED", "").strip().lower() in ("1", "true", "yes")


def fingerprint(version: str, **inputs) -> str:
    """A hash of what a PDF is built from. `version` is the builder's own version: bump it when the builder changes
    what it renders, so copies made by older code are rebuilt."""
    canonical = json.dumps({"v": version, **inputs}, sort_keys=True, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def audience(owner: bool, user: dict) -> str:
    """Whose view the PDF shows: the owner's, or this cover agent's own allowlisted view."""
    return "owner" if owner else f"agent:{user['id']}"


async def _matching(where: dict, fp: str) -> tuple[dict | None, bytes | None]:
    """The latest version, and its bytes when it was built from `fp` and is intact."""
    latest = await db.stored_documents.find_one(where, {"_id": 0}, sort=[("version", -1)])
    if not latest or latest.get("fingerprint") != fp:
        return latest, None
    try:
        pdf = load_pdf(latest["stored"])
    except Exception:
        pdf = None
    if pdf is not None and hashlib.sha256(pdf).hexdigest() == latest.get("sha256"):
        return latest, pdf
    logger.error("stored_documents: version %s of %s for %s failed its integrity check; building a new one",
                 latest.get("version"), where["kind"], where["submission_id"])
    return latest, None


async def stored_pdf(sub_id: str, kind: str, audience: str, fp: str, build: Callable[[], Awaitable[bytes]], *,
                     requested_by: dict, allowed: Callable[[dict], Awaitable[bool]]) -> bytes:
    """The PDF for this submission, kind and audience. Off: `build()`. On: the latest stored version while its
    fingerprint is `fp`, otherwise `build()`, stored as the next version and served. `allowed(sub)` is asked again,
    on the submission as it is when the copy is stored: a car deleted during the build gets 404, and a caller who
    lost access 403, with nothing stored."""
    if not enabled():
        return await build()
    where = {"submission_id": sub_id, "kind": kind, "audience": audience}
    lock = _locks.setdefault((sub_id, kind, audience), asyncio.Lock())
    async with lock:
        _, pdf = await _matching(where, fp)
        if pdf is not None:
            return pdf
        pdf = await asyncio.wait_for(build(), BUILD_TIMEOUT)
        if len(pdf) > MAX_PDF_BYTES:
            logger.warning("stored_documents: %s for %s is %d bytes, over the %d limit; served without storing",
                           kind, sub_id, len(pdf), MAX_PDF_BYTES)
            return pdf
        return await _commit(where, fp, pdf, requested_by, allowed)


async def _commit(where: dict, fp: str, pdf: bytes, requested_by: dict, allowed) -> bytes:
    async with docstore.transaction(db):
        # The submission's row, locked until this commits. Every store for the car, in any process, takes this lock
        # first, so the version read next is the latest. An admin delete locks it too: it waits for this (and then
        # takes this copy to the trash), or this waits for it and finds the car gone, so no orphan is ever stored.
        parent = await db.submissions.find_locked({"id": where["submission_id"]})
        if not parent:
            raise HTTPException(404, "Submission not found")
        if not await allowed(parent[0]):
            raise HTTPException(403, "Not authorized")
        latest, stored = await _matching(where, fp)
        if stored is not None:
            return stored  # another process stored this exact copy while we built: serve that one
        version = (latest or {}).get("version", 0) + 1
        row_id = str(uuid.uuid4())
        await db.stored_documents.insert_one({
            "id": row_id, **where, "version": version, "fingerprint": fp,
            "dealership_id": parent[0].get("dealership_id"), "dealer_id": parent[0].get("dealer_id"),
            "created_at": now_utc(), "requested_by": {"id": requested_by.get("id"), "role": requested_by.get("role")},
            "size_bytes": len(pdf), "sha256": hashlib.sha256(pdf).hexdigest(),
            "stored": store_pdf(pdf, f"submissions/{where['submission_id']}/{row_id}.pdf"),
        })
        await db.stored_documents.delete_many({**where, "version": {"$lte": version - MAX_VERSIONS}})
    return pdf
