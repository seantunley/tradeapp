"""Supporting documents on a dealer application (#728, from #968): uploaded in the wizard, kept private, read by admins.

- **Where**: the private R2 bucket, namespace "applications" (core/r2.py): no public link, no signed link, and every
  file is sealed with the field encryption key, bound to its object name, before it leaves the server. Object names
  are "applications/<application id>/<random id>": no name, file name or other personal data. Nothing is kept in
  Postgres but a short list on the application row (id, kind, type, size, hash, time), so reading the application or
  the queue never reads a file (design principle, 8 December 2026). Without R2 the step stays informational.
- **Who**: the applicant, by the draft's capability (its token, sent in the X-Draft-Token header, never in a URL),
  may add and remove files while the draft is open; they can't read one back. Once submitted the files are fixed. Only
  an admin reads one, from the open application's review, and every read is on the audit trail.
- **What**: a PDF, JPEG, PNG or WebP of at most MAX_BYTES, recognised by its own bytes (the declared type is
  ignored). Photos and scans are decoded and saved again as a plain JPEG at most IMAGE_EDGE px on the long edge, which
  drops anything hidden in the file and its metadata (location, device). A PDF is read object by object and refused
  when it is encrypted or carries active content: scripts, launch, form submission, embedded files, media, XFA or
  automatic actions. There is no virus scanner: these checks, and the admin download as an attachment that a
  browser never runs, stand in for one (#728 lists a scanner as later work).
- **How many**: MAX_FILES on one application, MAX_TOTAL_BYTES in all, and MAX_UPLOADS uploads over the draft's life
  (removing one doesn't give the upload back), so a capability can't be used to fill the bucket.
- **How long**: as long as the application row: a discarded draft's files go at once, and the daily retention job
  (routes/access_requests.purge_expired) deletes the files of every row it deletes, then any file no row names.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import HTTPException

logger = logging.getLogger(__name__)

NAMESPACE = "applications"
KINDS = {
    "registration": "Company registration document",
    "address": "Proof of trading address",
    "other": "Other verification document",
}
MAX_BYTES = 10 * 1024 * 1024         # one file as sent
MAX_FILES = 8                       # kept on one application
MAX_TOTAL_BYTES = 40 * 1024 * 1024  # kept on one application, after processing
MAX_UPLOADS = 30                    # accepted over a draft's life, removed ones included
IMAGE_EDGE = 2400                   # px, long edge: an A4 scan stays readable
IMAGE_PIXELS = 50_000_000           # refuse larger images before decoding them
PDF_OBJECTS = 50_000                # a 10 MB document has far fewer; more is refused unread
SLOTS = asyncio.Semaphore(2)        # files checked at once on the single API worker
TOKEN = re.compile(r"[a-f0-9]{64}")
DOCUMENT_ID = re.compile(r"[a-f0-9]{32}")

# PDF dictionary keys and action types that make a viewer run, open or send something.
_ACTIVE_KEYS = {"JS", "JavaScript", "AA", "Launch", "EmbeddedFile", "EmbeddedFiles", "RichMedia", "XFA"}
_ACTIVE_NAMES = {"JavaScript", "Launch", "SubmitForm", "ImportData", "GoToE", "GoToR", "RichMedia", "EmbeddedFile",
                 "Movie", "Sound", "Rendition"}
EXTENSIONS = {"application/pdf": "pdf", "image/jpeg": "jpg"}


class Refused(ValueError):
    """The file can't be kept; the message is for the applicant."""


def store():
    """The applications namespace in R2, or None when R2 isn't configured (then uploads are off)."""
    from core import storage
    return storage.r2_store(NAMESPACE)


def available() -> bool:
    return store() is not None


def object_key(application_id: str, document_id: str) -> str:
    return f"{application_id}/{document_id}"


# ----------------------------------------------------------------------------- checking a file (worker thread)

def _image(raw: bytes) -> bytes:
    from PIL import Image, ImageOps
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in ("JPEG", "PNG", "WEBP"):
                raise Refused("Upload a PDF, JPEG or PNG file.")
            if im.width * im.height > IMAGE_PIXELS:
                raise Refused("That image is too large. Take the photo again or use a smaller scan.")
            im.draft("RGB", (IMAGE_EDGE, IMAGE_EDGE))  # JPEGs decode straight at a reduced size
            clean = ImageOps.exif_transpose(im).convert("RGB")
    except Refused:
        raise
    except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
        raise Refused("That image couldn't be read. Take the photo again or upload a PDF.") from None
    clean.thumbnail((IMAGE_EDGE, IMAGE_EDGE))
    out = io.BytesIO()
    clean.save(out, "JPEG", quality=82, optimize=True)  # no EXIF, no ICC, no comments: pixels only
    return out.getvalue()


def _active(value, depth: int = 0) -> bool:
    """True when a PDF object holds an active key or action type, looked for through nested arrays and dictionaries
    (not through references: every indirect object is checked on its own)."""
    from pdfminer.pdftypes import PDFStream
    from pdfminer.psparser import PSLiteral
    if depth > 50:
        return True  # nesting no real document has: refuse rather than guess
    if isinstance(value, PDFStream):
        value = value.attrs
    if isinstance(value, dict):
        if any(str(k) in _ACTIVE_KEYS for k in value):
            return True
        return any(_active(v, depth + 1) for v in value.values())
    if isinstance(value, (list, tuple)):
        return any(_active(v, depth + 1) for v in value)
    if isinstance(value, PSLiteral):
        return str(value.name) in _ACTIVE_NAMES
    return False


def _pdf(raw: bytes) -> bytes:
    from pdfminer.pdfdocument import PDFDocument
    from pdfminer.pdfparser import PDFParser
    try:
        doc = PDFDocument(PDFParser(io.BytesIO(raw)))
    except Exception:  # pdfminer raises many types for a damaged or protected file
        raise Refused("That PDF couldn't be read, or it is password-protected. Upload an unprotected copy.") from None
    if doc.encryption is not None:
        raise Refused("That PDF is password-protected. Upload an unprotected copy.")
    active = Refused("That PDF contains active content. Print it to a new PDF or scan it, then upload that copy.")
    if _active(doc.catalog) or any(_active(x.get_trailer()) for x in doc.xrefs):
        raise active
    ids = {i for xref in doc.xrefs for i in xref.get_objids()}
    if len(ids) > PDF_OBJECTS:
        raise Refused("That PDF is too complex. Print it to a new PDF or scan it, then upload that copy.")
    for objid in sorted(ids):
        try:
            obj = doc.getobj(objid)
        except Exception:  # silent-ok: a free or unreadable entry holds nothing a viewer can run
            continue
        if _active(obj):
            raise active
    return raw


def inspect(raw: bytes) -> tuple[bytes, str]:
    """(the bytes to keep, their type) for an uploaded file, or Refused. Recognised by its own first bytes."""
    if not raw:
        raise Refused("No file was sent.")
    if len(raw) > MAX_BYTES:
        raise Refused(f"That file is larger than {MAX_BYTES // (1024 * 1024)} MB. Upload a smaller copy.")
    head = raw[:1024]
    if b"%PDF-" in head and head.lstrip().startswith(b"%PDF-"):
        return _pdf(raw), "application/pdf"
    if raw[:3] == b"\xff\xd8\xff" or raw[:8] == b"\x89PNG\r\n\x1a\n" or (raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"):
        return _image(raw), "image/jpeg"
    raise Refused("Upload a PDF, JPEG or PNG file.")


async def checked(raw: bytes) -> tuple[bytes, str]:
    """inspect() off the event loop, at most two at once; a busy server says so (503) rather than queueing."""
    try:
        await asyncio.wait_for(SLOTS.acquire(), 20)
    except asyncio.TimeoutError:
        raise HTTPException(503, "Uploads are busy. Please try again in a moment.") from None
    try:
        return await asyncio.to_thread(inspect, raw)
    except Refused as e:
        raise HTTPException(422, str(e)) from None
    finally:
        SLOTS.release()


# ----------------------------------------------------------------------------- the list kept on the application row

def entry(document_id: str, kind: str, data: bytes, content_type: str) -> dict:
    return {"id": document_id, "kind": kind, "type": content_type, "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "uploaded_at": datetime.now(timezone.utc).isoformat()}


def public(entries) -> list:
    """What the applicant's wizard and the admin's review are shown about each file (no hash, no key)."""
    return [{"id": d["id"], "kind": d["kind"], "label": KINDS.get(d["kind"], "Document"), "type": d["type"],
             "size": d["size"], "uploaded_at": d["uploaded_at"]} for d in entries or []]


def new_id() -> str:
    return uuid.uuid4().hex


def find(entries, document_id: str) -> Optional[dict]:
    return next((d for d in entries or [] if d.get("id") == document_id), None)


def limit_problem(entries, size: int, uploads: int) -> Optional[str]:
    """Why one more file of `size` bytes can't be added, or None."""
    entries = entries or []
    if len(entries) >= MAX_FILES:
        return f"An application can hold {MAX_FILES} documents. Remove one to add another."
    if sum(d.get("size", 0) for d in entries) + size > MAX_TOTAL_BYTES:
        return "These documents are too large together. Remove one or upload smaller copies."
    if uploads >= MAX_UPLOADS:
        return "This application has reached its upload limit. Contact TradeApp support to send more documents."
    return None


# ----------------------------------------------------------------------------- removal

async def delete_objects(application_id: str, document_ids) -> None:
    """Delete these files from R2. Best effort: a failure is logged and the daily sweep removes what is left."""
    s = store()
    keys = [object_key(application_id, d) for d in document_ids or []]
    if not s or not keys:
        return
    try:
        await s.delete(keys)
    except Exception as e:  # never fail the request that already committed; sweep() retries tomorrow
        logger.warning("onboarding documents: %d file(s) not deleted yet (%s)", len(keys), type(e).__name__)


async def sweep(db) -> int:
    """Delete every file no application names any more: rows purged or discarded, files removed or decided before
    their row changed. A file under an open draft that its row doesn't name yet is left alone, as it may be an upload
    still being recorded; it goes when the draft does. Returns how many were deleted."""
    s = store()
    if not s:
        return 0
    keys = await s.keys()
    if not keys:
        return 0
    by_app: dict = {}
    for key in keys:
        app_id, _, doc_id = key.partition("/")
        by_app.setdefault(app_id, set()).add(doc_id)
    rows = await db.access_requests.find({"id": {"$in": sorted(by_app)}},
                                         {"_id": 0, "id": 1, "status": 1, "documents": 1}).to_list(None)
    rows = {r["id"]: r for r in rows}
    filed: dict = {}  # application id -> its document ids on a dealership's file: kept until an admin removes one
    for site in await db.dealerships.find({"verification_documents": {"$exists": True}},
                                          {"_id": 0, "verification_documents": 1}).to_list(None):
        for d in site.get("verification_documents") or []:
            filed.setdefault(d.get("application_id"), set()).add(d.get("id"))
    gone = []
    for app_id, doc_ids in by_app.items():
        row = rows.get(app_id)
        if row and row.get("status") in ("draft", "needs_info"):  # an upload to a draft or an answer may be in flight
            continue
        named = {d.get("id") for d in (row or {}).get("documents") or []} | filed.get(app_id, set())
        gone += [object_key(app_id, d) for d in doc_ids - named]
    if gone:
        await s.delete(gone)
    return len(gone)
