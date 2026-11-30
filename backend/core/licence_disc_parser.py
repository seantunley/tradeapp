"""Parsing the South African licence-disc barcode string into vehicle fields."""
from __future__ import annotations

import re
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


def _parse_license_disk_string(raw: str) -> dict:
    """Parse a decoded SA licence-disc PDF-417 string into structured fields.

    Field layout is not perfectly standardised across issuers, so we use
    positional AND heuristic detection (VIN = 17-char alnum, expiry =
    YYYY-MM-DD, colour = known dictionary token, etc). Mirrors the
    frontend `decodeLicenseDisk` utility used by the live-camera path so
    both entry points return the same shape.
    """
    tokens = [t.strip() for t in (raw or "").split("%") if t.strip()]
    out: dict = {}

    # VIN — 17 char alphanumeric.
    vin_re = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$", re.I)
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
    date_re = re.compile(r"^\d{4}[-/]\d{2}[-/]\d{2}$")
    all_dates: list[str] = []
    for t in tokens:
        if date_re.match(t):
            all_dates.append(t.replace("/", "-"))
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
    colours = {
        "WHITE", "BLACK", "SILVER", "GREY", "GRAY", "RED", "BLUE",
        "GREEN", "YELLOW", "GOLD", "BROWN", "BEIGE", "ORANGE",
        "PURPLE", "MAROON", "BURGUNDY", "PINK", "BRONZE",
    }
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
    known_makes = {
        # Single-word
        "TOYOTA", "VOLKSWAGEN", "VW", "FORD", "BMW", "MERCEDES",
        "HYUNDAI", "KIA", "NISSAN", "MAZDA", "HONDA", "SUZUKI", "AUDI",
        "SUBARU", "MITSUBISHI", "LEXUS", "PORSCHE", "MINI", "JEEP",
        "JAGUAR", "VOLVO", "PEUGEOT", "RENAULT", "CITROEN", "FIAT",
        "OPEL", "CHEVROLET", "ISUZU", "DAIHATSU", "HAVAL", "GWM",
        "CHERY", "TATA", "MAHINDRA", "SEAT", "SKODA", "DODGE", "CADILLAC",
        "FERRARI", "LAMBORGHINI", "MASERATI", "BENTLEY",
        # Multi-word (upper-case normalised, single-space separator)
        "LAND ROVER", "RANGE ROVER", "MERCEDES BENZ", "MERCEDES-BENZ",
        "ALFA ROMEO", "GREAT WALL", "ASTON MARTIN", "ROLLS ROYCE",
        "ROLLS-ROYCE", "MINI COOPER",
    }
    make_idx = -1
    for i, t in enumerate(tokens):
        # Normalise double-spaces + case for membership check.
        candidate = " ".join(t.upper().split())
        if candidate in known_makes:
            # Title-case for display ("Land Rover"), but acronym makes stay in capitals (BMW, VW, GWM).
            out["make"] = candidate if candidate in {"BMW", "VW", "GWM", "MINI", "DS"} else candidate.title()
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
        try:
            vin_idx = tokens.index(out["vin"])
            if vin_idx + 1 < len(tokens):
                cand = tokens[vin_idx + 1]
                # Not a date, plate or register number that happens to follow the VIN.
                if (4 <= len(cand) <= 20 and cand.upper() != out["vin"] and not date_re.match(cand)
                        and cand.upper() not in (out.get("licenseNumber"), out.get("registerNumber"))):
                    out["engineNo"] = cand.upper()
        except ValueError:
            pass

    return out
