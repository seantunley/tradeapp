"""Helpers shared by the Kredo endpoints: vendor error mapping, condition labels and reading the number plate from a licence disc."""
from __future__ import annotations

from typing import Optional

from fastapi import HTTPException
from services.kredo_client import KredoAPIError

from core.config import logger


VENDOR_DOWN = "This vehicle information couldn't be fetched just now. Try again in a moment."


def log_supplier_failure(operation: str, status, ref: Optional[str] = None) -> None:
    """One bounded log line for a supplier failure: what we asked, its HTTP status and our own id. Never the
    supplier's message, body or exception text (#511 review): those can carry its name, personal data or secrets."""
    try:
        code = int(status)
    except (TypeError, ValueError):
        code = 0
    logger.warning("supplier_failed op=%s status=%d ref=%s", operation[:40], code, str(ref or "-")[:64])


def _kredo_502(e: KredoAPIError, operation: str, ref: Optional[str] = None) -> HTTPException:
    """Map a KredoAPIError to a 502. Dealers reach these routes, so the reply never names the supplier nor carries
    its text (owner's rule, 5 December 2026, #511)."""
    log_supplier_failure(operation, e.upstream_status, ref)
    return HTTPException(status_code=502, detail=VENDOR_DOWN)


def _condition_label_from_score(score: Optional[int]) -> str:
    """Map our 1-10 condition score to a Kredo `vehicle_condition` label
    (per the docs: Excellent / Very Good / Good / Fair / Poor)."""
    if score is None:
        return "Good"
    try:
        s = int(score)
    except (TypeError, ValueError):
        return "Good"
    if s >= 9:
        return "Excellent"
    if s >= 7:
        return "Very Good"
    if s >= 5:
        return "Good"
    if s >= 3:
        return "Fair"
    return "Poor"


def _extract_plate_from_license_disk(sub: dict) -> Optional[str]:
    """Best-effort extract of the SA number plate from a submission.

    Submissions store the raw license-disc scan string in `license_disk_data`
    as `%`-separated tokens; we look for the first token that matches a
    generic SA plate pattern (letters+digits+optional letters, 5-10 chars).
    Falls back to `sub.license_plate` / `sub.plate` if those top-level
    fields ever get set explicitly.
    """
    import re as _re
    top = (
        sub.get("license_plate")
        or sub.get("licence_no")
        or sub.get("plate")
    )
    if top:
        return str(top).strip().upper().replace(" ", "")
    raw = sub.get("license_disk_data")
    if not isinstance(raw, str):
        return None
    # Plate pattern: 2-3 letters, 1-6 digits, 0-4 letters. Rejects pure-
    # numeric tokens and the 12-char alnum disc number.
    pat = _re.compile(r"^[A-Z]{2,3}[0-9]{2,6}[A-Z]{0,4}$")
    tokens = [t.strip().upper() for t in raw.split("%") if t.strip()]
    for tok in tokens:
        # Skip the disc-number token (typically 12 alnum chars, all-caps).
        if len(tok) == 12 and tok.isalnum():
            continue
        if pat.match(tok):
            return tok
    return None


async def _ocr_plate_from_disk_photo(photo_url: str) -> Optional[str]:
    """Fetch a license-disk photograph and OCR the registration plate.

    Used as a fallback in `/kredo/cartrust/order` when the submission has
    a photo but no decoded PDF-417 barcode string (typical when the
    original submission decoded the disc via the LLM-OCR fallback, whose
    result was previously not persisted as a top-level plate field).

    Reuses the existing `/api/vehicles/license-disk/decode` handler
    (`decode_license_disk`) so behaviour stays consistent — it does the
    barcode attempt first, then LLM-vision OCR, and returns a normalised
    `parsed.registration` value.

    Returns the plate string (uppercased, spaces stripped) or None if we
    couldn't recover anything. Never raises — the caller decides what to
    do on failure.
    """
    import re as _re
    if not photo_url or not isinstance(photo_url, str):
        return None
    try:
        import httpx
        async with httpx.AsyncClient(timeout=20.0) as h:
            r = await h.get(photo_url)
        if r.status_code != 200 or not r.content:
            logger.warning(
                "ocr_plate_from_photo: fetch %s returned %s", photo_url, r.status_code
            )
            return None
        import base64 as _b64
        img_b64 = _b64.b64encode(r.content).decode("ascii")
    except Exception:
        logger.exception("ocr_plate_from_photo: photo download failed")
        return None

    # Reuse the existing decode endpoint's handler.
    try:
        from core.licence_disc_parser import LicenseDiskDecodeRequest
        from routes.licence_disc import decode_license_disk
    except Exception:
        logger.exception("ocr_plate_from_photo: could not import decode_license_disk")
        return None

    try:
        req = LicenseDiskDecodeRequest(image_base64=img_b64)
        # `decode_license_disk` doesn't consult `current` — a stub role
        # keeps it happy and avoids a real dependency-injection chain.
        result = await decode_license_disk(
            req, current={"id": "internal", "role": "internal"}
        )
    except Exception:
        logger.exception("ocr_plate_from_photo: decode_license_disk raised")
        return None

    # Two possible shapes: barcode path (has `raw` + `parsed` dict from
    # `_parse_license_disk_string`), or OCR path (has `parsed.registration`).
    parsed = (result or {}).get("parsed") or {}
    plate = (
        parsed.get("registration")
        or parsed.get("licenceNo")
        or parsed.get("license_no")
        or parsed.get("plate")
    )
    if not plate or not isinstance(plate, str):
        return None
    plate = plate.strip().upper().replace(" ", "")
    # Sanity-check against the same pattern the barcode extractor uses so
    # a hallucinated OCR value like "REGISTRATION" or a random word never
    # gets forwarded to Kredo.
    if not _re.match(r"^[A-Z]{1,3}[0-9]{1,6}[A-Z]{0,4}$", plate):
        logger.info("ocr_plate_from_photo: dropped implausible plate %r", plate)
        return None
    return plate
