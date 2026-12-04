"""Parsing the South African licence-disc barcode string into vehicle fields."""
from __future__ import annotations

import re
from datetime import date
from typing import Optional

from pydantic import BaseModel


# ============ License disc decoder ============
class LicenseDiskDecodeRequest(BaseModel):
    """Request payload for the license-disc PDF-417 decoder.

    Exactly one of `image_base64` or `raw` should be supplied.
      - `image_base64`: a full `data:image/...;base64,...` URL (or bare
        base64) — the server decodes the PDF-417 barcode server-side.
      - `raw`: an already-decoded PDF-417 string (from an on-device scan).
    """
    image_base64: Optional[str] = None
    raw: Optional[str] = None


HEADER = "MVL1CC"
# The standard disc string split on "%" has exactly 16 fields: [0] empty, [1] the MVL1CC header, [2]-[4] issuer
# fields, then these, then [15] empty. Confirmed on a real disc, 4 Dec 2026 (#262). The date of test is printed on the
# disc but is not in the barcode.
FIELD_COUNT = 16
POSITIONS = {"discNumber": 5, "licenseNumber": 6, "registerNumber": 7, "description": 8, "make": 9, "model": 10,
             "colour": 11, "vin": 12, "engineNo": 13, "expiryDate": 14}
VIN_RE = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$", re.I)
DATE_RE = re.compile(r"^\d{4}[-/]\d{2}[-/]\d{2}$")
# The shape each positional field must have (description and colour: their English half); a field that doesn't fit
# is left out, never guessed from elsewhere in the string.
FIELD_RE = {k: re.compile(p, re.I) for k, p in {
    "discNumber": r"^[A-Z0-9]{4,20}$",
    "licenseNumber": r"^[A-Z0-9][A-Z0-9 -]{1,11}$",
    "registerNumber": r"^[A-Z0-9]{4,12}$",
    "description": r"^[A-Z][A-Z0-9 ().,-]{0,59}$",
    "make": r"^[A-Z][A-Z0-9 .&-]{0,29}$",
    "model": r"^[A-Z0-9][A-Z0-9 ./()+&-]{0,39}$",
    "colour": r"^[A-Z][A-Z -]{1,29}$",
    "vin": VIN_RE.pattern,
    "engineNo": r"^[A-Z0-9][A-Z0-9-]{2,24}$",
}.items()}
# Makes shown in capitals; every other make is title-cased ("LAND ROVER" -> "Land Rover").
CAPITAL_MAKES = {"BMW", "VW", "GWM", "MINI", "DS", "BYD", "JAC", "BAIC", "MG", "GAC", "DAF", "MAN", "UD"}
# The pattern matching's vocabularies (strings not in the standard layout).
COLOURS = {
    "WHITE", "BLACK", "SILVER", "GREY", "GRAY", "RED", "BLUE", "GREEN", "YELLOW", "GOLD", "BROWN", "BEIGE", "ORANGE",
    "PURPLE", "MAROON", "BURGUNDY", "PINK", "BRONZE", "NAVY", "CHAMPAGNE", "CREAM", "TAN",
}
# SA discs print the make as ONE %-token even when it's multi-word; matched upper-case, single-spaced.
KNOWN_MAKES = {
    "TOYOTA", "VOLKSWAGEN", "VW", "FORD", "BMW", "MERCEDES", "HYUNDAI", "KIA", "NISSAN", "MAZDA", "HONDA", "SUZUKI", "AUDI",
    "SUBARU", "MITSUBISHI", "LEXUS", "PORSCHE", "MINI", "JEEP", "JAGUAR", "VOLVO", "PEUGEOT", "RENAULT", "CITROEN", "FIAT",
    "OPEL", "CHEVROLET", "ISUZU", "DAIHATSU", "HAVAL", "GWM", "CHERY", "TATA", "MAHINDRA", "SEAT", "SKODA", "DODGE",
    "CADILLAC", "FERRARI", "LAMBORGHINI", "MASERATI", "BENTLEY",
    "BYD", "OMODA", "JAECOO", "JAC", "BAIC", "FOTON", "CHANGAN", "GEELY", "JETOUR", "PROTON", "MG", "GAC", "CUPRA",
    "SMART", "IVECO", "HINO", "SCANIA", "MAN", "DAF", "UD", "FUSO",
    "LAND ROVER", "RANGE ROVER", "MERCEDES BENZ", "MERCEDES-BENZ", "ALFA ROMEO", "GREAT WALL", "ASTON MARTIN",
    "ROLLS ROYCE", "ROLLS-ROYCE", "MINI COOPER",
}


def _make_display(make: str) -> str:
    make = " ".join(make.upper().split())
    return make if make in CAPITAL_MAKES else make.title()


def _real_date(s: str) -> Optional[str]:
    """`YYYY-MM-DD` (or with slashes) when it is a real calendar date, else None (2026-02-30 is not)."""
    if not DATE_RE.match(s):
        return None
    try:
        return date(int(s[:4]), int(s[5:7]), int(s[8:10])).isoformat()
    except ValueError:
        return None


def standard_fields(raw: str) -> Optional[list]:
    """The 16 fields (whitespace squashed) of a string in the exact standard layout, else None: the header in field
    1, empty fields at both ends, a VIN-shaped field 12 and a real date in field 14. Anything shifted, truncated or
    extended is not standard."""
    fields = [" ".join(f.split()) for f in (raw or "").strip().split("%")]
    if (len(fields) != FIELD_COUNT or fields[0] or fields[-1] or not fields[1].upper().startswith(HEADER)
            or not VIN_RE.match(fields[POSITIONS["vin"]]) or not _real_date(fields[POSITIONS["expiryDate"]])):
        return None
    return fields


def _parse_by_position(raw: str) -> Optional[dict]:
    """The fields of a standard disc string, read by position, each checked against its shape; None when the string
    is not in the standard layout."""
    fields = standard_fields(raw)
    if fields is None:
        return None
    out: dict = {}
    for k, p in POSITIONS.items():
        v = fields[p]
        if k in ("description", "colour"):
            v = v.split("/", 1)[0].strip()  # bilingual "White / Wit": the English half
        if k == "expiryDate":
            out[k] = _real_date(v)
            continue
        if not v or not FIELD_RE[k].match(v):
            continue
        out[k] = v.title() if k in ("description", "colour") else _make_display(v) if k == "make" else v.upper()
    return out


def _parse_license_disk_string(raw: str) -> dict:
    """Parse a decoded SA licence-disc PDF-417 string into structured fields.

    A string in the exact standard layout (standard_fields) is read by position only: a field that is empty or the
    wrong shape stays absent. Any other string uses the pattern matching. The app's offline parser
    (mobile/src/utils/licenseDisk.ts) mirrors this; both are tested against tests_docstore/fixtures/licence_discs.json.
    """
    out = _parse_by_position(raw)
    if out is None:
        return _parse_by_pattern(raw)
    if out.get("registerNumber"):
        out["registration"] = out["registerNumber"]  # legacy alias
    return out


def _parse_by_pattern(raw: str) -> dict:
    """Fields found by their shape (VIN = 17-char alnum, expiry = YYYY-MM-DD, colour = known dictionary token, etc),
    for strings not in the standard layout."""
    tokens = [t.strip() for t in (raw or "").split("%") if t.strip()]
    out: dict = {}

    # VIN — 17 char alphanumeric.
    vin_re = VIN_RE
    for t in tokens:
        if vin_re.match(t):
            out["vin"] = t.upper()
            break

    # Two identifiers, with the same meaning as the OCR path and the app (CORE-10):
    #   • licenseNumber  = the number PLATE ("Licence no."): Gauteng `ML37YVGP`, or provincial shapes such as
    #                      `CA 123-456` / `ND 12345`.
    #   • registerNumber = the eNaTIS vehicle register number ("Vehicle register no."), `FGX388X`.
    # Previously only the Gauteng shape counted as a plate and every other province's plate was filed as the
    # register number, so non-Gauteng cars had no plate for TransUnion lookups.
    register_re = re.compile(r"^[A-Z]{3}\d{3}[A-Z]$", re.I)                              # FGX388X
    plate_patterns = [
        re.compile(r"^[A-Z]{2}\d{2}[A-Z]{2}GP$", re.I),                                   # ML37YVGP (Gauteng)
        re.compile(r"^[A-Z]{2,3}[- ]?\d{3}(?:[- ]?\d{1,3})?(?:[- ]?[A-Z]{1,3})?$", re.I),  # CA 123-456, ND 12345 (not X5)
    ]
    for t in tokens:
        if register_re.match(t) and t.upper() != (out.get("vin") or ""):
            out["registerNumber"] = t.upper()
            out["registration"] = out["registerNumber"]  # legacy alias
            break
    for t in tokens:
        up = t.upper()
        if up in (out.get("vin"), out.get("registerNumber")) or register_re.match(t):
            continue
        if any(pat.match(t) for pat in plate_patterns):
            out["licenseNumber"] = up
            break

    # Dates — the SA disc barcode carries BOTH:
    #   • Date of test    (last roadworthy / COR test)  — earlier
    #   • Date of expiry  (licence disc expiry)         — later
    # …in that order. Older parser only grabbed the first token and
    # labelled it `expiryDate` which meant the test date was silently
    # discarded on discs that carry both. Collect ALL YYYY-MM-DD tokens
    # then assign by chronological order.
    date_re = DATE_RE
    all_dates: list[str] = [d for d in map(_real_date, tokens) if d]  # real calendar dates only
    # Dedupe preserving order.
    seen: set = set()
    dates_ordered: list[str] = []
    for d in all_dates:
        if d not in seen:
            seen.add(d)
            dates_ordered.append(d)
    if len(dates_ordered) >= 2:
        dates_ordered.sort()
        out["dateOfTest"] = dates_ordered[0]
        out["expiryDate"] = dates_ordered[-1]
    elif len(dates_ordered) == 1:
        # Single-date disc — treat as expiry; dateOfTest stays blank.
        # (Aug 2026: the downstream "1-Owner from new" badge that used
        # this signal has been removed as unreliable.)
        out["expiryDate"] = dates_ordered[0]

    # Colour — known SA vocabulary. SA discs often print bilingual
    # "Silver / Silwer" or "Black / Swart" as a SINGLE token; strip
    # anything after a `/` before matching.
    colours = COLOURS
    for t in tokens:
        head = t.split("/", 1)[0].strip().upper()
        if head in colours:
            out["colour"] = head.title()
            break

    # Make — SA discs print the make as ONE %-token even when it's
    # multi-word (e.g. "LAND ROVER", "MERCEDES BENZ", "ALFA ROMEO").
    # Previously only single-word tokens matched the hard-coded set
    # and Land Rover / Range Rover / Mercedes Benz silently fell
    # through, cascading into model-detection also missing. Match
    # against a widened set that includes the common multi-word SA
    # makes explicitly.
    known_makes = KNOWN_MAKES
    make_idx = -1
    for i, t in enumerate(tokens):
        # Normalise double-spaces + case for membership check.
        candidate = " ".join(t.upper().split())
        if candidate in known_makes:
            out["make"] = _make_display(candidate)
            make_idx = i
            break

    # Model — token immediately after the make (skip pure numeric tokens).
    if make_idx >= 0:
        for j in range(make_idx + 1, len(tokens)):
            t = tokens[j]
            head = t.split("/", 1)[0].strip()
            if head.isdigit() or len(head) < 2:
                continue
            if head.upper() in colours:  # don't grab the colour
                continue
            out["model"] = head.upper()
            break

    # Description — anything matching common body-style words. Also
    # handles the bilingual "Station wagon / Stasiewa" shape by
    # splitting on `/` and matching the English half.
    body_styles = re.compile(
        r"^(SEDAN|HATCH[- ]?BACK|HATCH|SUV|COUPE|COUP[EÉ]|CONVERTIBLE|"
        r"PICKUP|BAKKIE|STATION[- ]?WAGON|WAGON|VAN|MPV|CROSSOVER|MOTOR CAR).*$",
        re.I,
    )
    for t in tokens:
        head = t.split("/", 1)[0].strip()
        if body_styles.match(head):
            out["description"] = head.title()
            break

    # Engine — the token IMMEDIATELY AFTER the VIN is conventionally the
    # engine number on SA discs (see the frontend decoder for the same
    # rule). We prefer that positional heuristic over regex to avoid
    # misclassifying similar-looking tokens elsewhere in the payload.
    if "vin" in out:
        vin_idx = next(i for i, t in enumerate(tokens) if t.upper() == out["vin"])
        if vin_idx + 1 < len(tokens):
            cand = tokens[vin_idx + 1]
            # Not a date, plate or register number that happens to follow the VIN.
            if (4 <= len(cand) <= 20 and cand.upper() != out["vin"] and not date_re.match(cand)
                    and cand.upper() not in (out.get("licenseNumber"), out.get("registerNumber"))):
                out["engineNo"] = cand.upper()

    return out
