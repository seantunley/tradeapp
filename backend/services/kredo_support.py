"""Helpers shared by the Kredo endpoints: vendor error mapping, condition labels and reading the number plate from a licence disc."""
from __future__ import annotations

import base64
import hashlib
import re
from typing import Optional

from fastapi import HTTPException
from services.kredo_client import KredoAPIError

from core.config import logger
from core.licence_disc_parser import FIELD_COUNT, HEADER, POSITIONS, _parse_license_disk_string
from core.vin import VIN_RE, typed_vin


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


def _extract_plate_from_license_disk(sub: dict, vin: Optional[str] = None) -> Optional[str]:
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
    Each candidate is normalised on its own, so a blank field never hides the next.

    With `vin`, the car's own (the paid order passes it), raises OtherCarsDisc when the barcode text holds another car's
    whole VIN (#1493), unless Registration differs from everything in that text. The app fills Registration in from the
    scan, so a Registration that is also in the text is the other car's plate, not the dealer's own word for this one."""
    raw = sub.get("license_disk_data")
    parsed: dict = {}
    if isinstance(raw, str) and raw.strip():
        parsed = _parse_license_disk_string(raw) or {}
    register = _norm(parsed.get("registerNumber"))
    canonical = _norm(sub.get("license_number"))
    if vin and _text_of_other_car(raw, parsed.get("vin"), vin):
        printed = {_bare(f) for f in raw.split("%")}
        if canonical and _PLATE_SHAPE.match(canonical) and _bare(canonical) not in printed:
            return canonical
        raise OtherCarsDisc
    if canonical and _PLATE_SHAPE.match(canonical) and canonical != register:
        return canonical
    from_disc = _norm(parsed.get("licenseNumber"))
    if from_disc and _PLATE_SHAPE.match(from_disc) and from_disc != register:
        return from_disc
    for field in ("license_plate", "licence_no", "plate"):
        if plate := _read_plate(sub.get(field), register):
            return plate
    return None


class OtherCarsDisc(Exception):
    """The licence disc saved on the car (its barcode text or its photo) is another car's, so its plate is too."""


def _other_cars(disc_vin, vin: str) -> bool:
    """Whether a disc is certainly not this car's: it gives a whole VIN, and another one. A disc whose VIN couldn't be
    read says nothing. One differing character counts: the next car in a fleet differs by no more than a misread does."""
    disc = typed_vin(disc_vin)
    return bool(VIN_RE.match(disc)) and disc != typed_vin(vin)


def _bare(v: str) -> str:
    """A plate's letters and digits only: "CA 123-456" and "CA123456" are the same plate."""
    return re.sub(r"[^A-Z0-9]", "", v.upper())


def _text_of_other_car(raw, parsed_vin, vin: str) -> bool:
    """`_other_cars` for saved barcode text. The parser drops a VIN written with spaces, so each field is also read with
    its spaces removed: the VIN's own field in the 16-field layout, otherwise any field with a digit in it (every VIN
    has one, a description rarely). The car's own VIN anywhere among them settles it: the text is this car's."""
    if not isinstance(raw, str):
        return False
    fields = raw.strip().split("%")
    if len(fields) == FIELD_COUNT and fields[1].strip().upper().startswith(HEADER):
        fields = [fields[POSITIONS["vin"]]]
    found = [parsed_vin, *(f for f in fields if any(c.isdigit() for c in f))]
    return typed_vin(vin) not in map(typed_vin, found) and any(_other_cars(f, vin) for f in found)


# Digests of photos that gave no plate, newest last, so they are never paid for twice: None when none was found, or
# the VIN on the disc when it is another car's.
_NO_PLATE: dict[str, Optional[str]] = {}
_NO_PLATE_MAX = 500


def _no_plate(digest: str, disc_vin: Optional[str] = None) -> None:
    _NO_PLATE[digest] = disc_vin
    if len(_NO_PLATE) > _NO_PLATE_MAX:
        del _NO_PLATE[next(iter(_NO_PLATE))]


async def _ocr_plate_from_disk_photo(photo: str, vin: str) -> Optional[str]:
    """The number plate read off a stored licence disc photo, or None. The ownership order's last resort, when the car
    has a photo but no barcode text and no plate field. The caller decides what to do without a plate.

    Raises only OtherCarsDisc: the disc was read and its VIN is not `vin`, the car's own. The plate would then pair two
    cars on one paid order (#1459).

    `photo` is the value as stored: the image itself (a data URL, or bare base64 from older clients). A link is fetched
    only from our own image hosts (core.media_safety). The scanner's decoder does the reading: the barcode first, then
    the paid text reader. A photo it read without finding a plate is remembered, so ordering again doesn't pay again."""
    if not photo or not isinstance(photo, str):
        return None
    if "://" in photo[:2100]:
        try:
            from core.media_safety import fetchable_image_url
            from core.pdf_support import _pdf_http
            if not fetchable_image_url(photo):
                logger.warning("ocr_plate_from_photo: the stored photo is a link we don't fetch")
                return None
            r = await _pdf_http().get(photo)
            r.raise_for_status()
            photo = base64.b64encode(r.content).decode("ascii")
        except Exception as e:  # noqa: BLE001  the type only: the text can hold the link
            logger.warning("ocr_plate_from_photo: photo download failed (%s)", type(e).__name__)
            return None

    digest = hashlib.sha256(photo.encode()).hexdigest()
    if digest in _NO_PLATE:
        disc_vin = _NO_PLATE[digest]
        if disc_vin is None:
            return None
        if _other_cars(disc_vin, vin):
            raise OtherCarsDisc
        # The car's VIN was corrected to the disc's since: its plate counts now, so the photo is read again.
    from core.licence_disc_parser import LicenseDiskDecodeRequest
    from routes import licence_disc
    try:
        # `decode_license_disk` doesn't use `current`; the scanner's route does the sign-in check.
        result = await licence_disc.decode_license_disk(LicenseDiskDecodeRequest(image_base64=photo),
                                                        current={"id": "internal", "role": "internal"})
    except HTTPException as e:
        logger.info("ocr_plate_from_photo: the photo could not be read (%s)", e.status_code)
        if e.status_code in (413, 422) and e.detail not in (licence_disc.TEXT_READER_OFF, licence_disc.TEXT_READER_FAILED):
            _no_plate(digest)  # this photo will never give one; a reader that is off or failed may later
        return None
    except Exception as e:  # noqa: BLE001  the type only: it can echo what was read off the disc
        logger.warning("ocr_plate_from_photo: the decoder failed (%s)", type(e).__name__)
        return None

    # The plate only (#656): `licenseNumber` ("Licence no.") on both the barcode and the photo path. Never
    # `registration` / `registerNumber`: that is the vehicle register number, printed on the disc beside the plate.
    parsed = (result or {}).get("parsed") or {}
    if _other_cars(parsed.get("vin"), vin):
        _no_plate(digest, typed_vin(parsed.get("vin")))
        raise OtherCarsDisc
    plate = _read_plate(
        parsed.get("licenseNumber") or parsed.get("licenceNo") or parsed.get("license_no") or parsed.get("plate"),
        parsed.get("registerNumber") or parsed.get("registration"),
    )
    if not plate:
        logger.info("ocr_plate_from_photo: no plate read from the photo (the register number is never used)")
        _no_plate(digest)
        return None
    return plate
