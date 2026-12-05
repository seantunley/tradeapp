"""Generated PDFs kept on the car's record, versioned (#383).

Every PDF built for a submission (the valuation, a report, the reconditioning sheet, the profit analysis) is stored
as a version in `stored_documents`, never in the submission's own row, which stays small:

- `kind`: what it is ("valuation", "report:<type>", "reconditioning", "profit");
- `audience`: whose view it was built from: "owner" (the owning dealership's full view) or "agent:<id>" (a cover
  agent's allowlisted view, core/cover_view). Copies for different audiences are never served to each other;
- `fingerprint`: a hash of everything the PDF was built from. A download serves the latest version for its kind and
  audience while the fingerprint still matches; otherwise a new version is built, stored beside the old ones and
  served. A version is never changed or overwritten, so there is a record of exactly what was shown and when;
- `created_at` and `requested_by`: when, and for whom, it was built.

The bytes go through core.storage.store_pdf/load_pdf, the one seam private storage (#148) replaces. Callers check
access to the car first; the rows are kept until the retention policy (#364) says otherwise, and go to the trash and
back with their submission (routes/admin_submissions.py).
"""
from __future__ import annotations

import hashlib
import json
import uuid
from typing import Awaitable, Callable

from pymongo.errors import DuplicateKeyError

from core.config import logger
from core.db import db
from core.storage import load_pdf, store_pdf
from core.util import now_utc

_indexed_for = None


def fingerprint(version: str, **inputs) -> str:
    """A hash of what a PDF is built from. `version` is the builder's own version: bump it when the builder changes
    what it renders, so copies made by older code are rebuilt."""
    canonical = json.dumps({"v": version, **inputs}, sort_keys=True, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def audience(owner: bool, user: dict) -> str:
    """Whose view the PDF shows: the owner's, or this cover agent's own allowlisted view."""
    return "owner" if owner else f"agent:{user['id']}"


async def stored_pdf(sub: dict, kind: str, audience: str, fp: str, build: Callable[[], Awaitable[bytes]],
                     requested_by: dict) -> bytes:
    """The PDF for this submission, kind and audience: the latest stored version while its fingerprint is `fp`,
    otherwise `build()`, stored as the next version. A failure to store is logged, never kept from the caller."""
    global _indexed_for
    if _indexed_for is not db:  # once per database: two downloads at once can't both store the same version
        await db.stored_documents.create_index([("submission_id", 1), ("kind", 1), ("audience", 1), ("version", 1)],
                                               unique=True)
        _indexed_for = db
    where = {"submission_id": sub["id"], "kind": kind, "audience": audience}
    latest = await db.stored_documents.find_one(where, {"_id": 0}, sort=[("version", -1)])
    if latest and latest.get("fingerprint") == fp:
        return load_pdf(latest["stored"])
    pdf = await build()
    version = (latest or {}).get("version", 0) + 1
    row_id = str(uuid.uuid4())
    try:
        await db.stored_documents.insert_one({
            "id": row_id, **where, "version": version, "fingerprint": fp,
            "dealership_id": sub.get("dealership_id"), "dealer_id": sub.get("dealer_id"),
            "created_at": now_utc(), "requested_by": {"id": requested_by.get("id"), "role": requested_by.get("role")},
            "size_bytes": len(pdf), "stored": store_pdf(pdf, f"submissions/{sub['id']}/{kind}/{audience}/{row_id}.pdf"),
        })
    except DuplicateKeyError:
        pass  # another download stored this version a moment ago; this copy is served all the same
    except Exception:
        logger.exception("stored_documents: couldn't store %s for %s; served without storing", kind, sub["id"])
    return pdf
