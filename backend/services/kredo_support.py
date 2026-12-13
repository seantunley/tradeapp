"""Helpers shared by the Kredo endpoints: vendor error mapping, condition labels and reading the number plate from a licence disc."""
from __future__ import annotations

import re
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


# The eNaTIS vehicle register number ("Veh. register no.", e.g. HNL275K), printed on the disc beside the plate but never
# the plate itself (#656). A plate read from a disc is never sent when it has this shape or equals the register number.
_REGISTER_SHAPE = re.compile(r"^[A-Z]{3}[0-9]{3}[A-Z]$")
# A plate: letters and digits, a dash allowed (CA 123-456), at most 10 without spaces (a personalised plate's 7 and
# its province); a personalised plate may have no digits (DWAGAGP). A misread word ("REGISTRATION") is too long.
_PLATE_SHAPE = re.compile(r"^[A-Z0-9][A-Z0-9-]{1,9}$")
PLATE_INPUT_FIELDS = ("license_number", "license_plate", "licence_no", "plate", "license_disk_data")


def _norm(v) -> Optional[str]:
    return v.strip().upper().replace(" ", "") if isinstance(v, str) and v.strip() else None


def _read_plate(plate, register=None) -> Optional[str]:
    """A plate read off a disc (barcode or photo): kept only when it is plate-shaped and not the register number."""
    p, r = _norm(plate), _norm(register)
    if not p or not _PLATE_SHAPE.match(p) or p == r or _REGISTER_SHAPE.match(p):
        return None
    return p


def _extract_plate_from_license_disk(sub: dict) -> Optional[str]:
    """The car's SA number plate, for the paid ownership order (#656), or None (the caller then reads the disc photo
    or asks for a re-scan: no supplier call without a plate).

    The disc's barcode is read first for evidence: its plate (`licenseNumber`, "Licence no.") and its vehicle register
    number (`registerNumber`, printed beside it, never the plate). Then, in order of trust:
    1. Registration as the dealer kept it on Submit (`license_number`): plate-shaped and not the disc's register
       number. A register-like shape alone doesn't reject it: the dealer confirmed it.
    2. The barcode's plate: read by position, plate-shaped, not the register number.
    3. A plate saved on the record before (`license_plate` / `licence_no` / `plate`, the last of which an older
       server's photo re-read may have filled with the register number): only plate-shaped, not the register number
       and not shaped like one.
    Each candidate is normalised on its own, so a blank field never hides the next."""
    raw = sub.get("license_disk_data")
    parsed: dict = {}
    if isinstance(raw, str) and raw.strip():
        from core.licence_disc_parser import _parse_license_disk_string
        parsed = _parse_license_disk_string(raw) or {}
    register = _norm(parsed.get("registerNumber"))
    canonical = _norm(sub.get("license_number"))
    if canonical and _PLATE_SHAPE.match(canonical) and canonical != register:
        return canonical
    from_disc = _norm(parsed.get("licenseNumber"))
    if from_disc and _PLATE_SHAPE.match(from_disc) and from_disc != register:
        return from_disc
    for field in ("license_plate", "licence_no", "plate"):
        if plate := _read_plate(sub.get(field), register):
            return plate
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

    # The plate only (#656): `licenseNumber` ("Licence no.") on both the barcode and the photo path. Never
    # `registration` / `registerNumber`: that is the vehicle register number, printed on the disc beside the plate.
    parsed = (result or {}).get("parsed") or {}
    plate = _read_plate(
        parsed.get("licenseNumber") or parsed.get("licenceNo") or parsed.get("license_no") or parsed.get("plate"),
        parsed.get("registerNumber") or parsed.get("registration"),
    )
    if not plate:
        logger.info("ocr_plate_from_photo: no plate read from the photo (the register number is never used)")
        return None
    return plate
