"""VIN clean-up shared by every place that accepts a VIN, and the maker-code check for a VIN read off a photo."""
from __future__ import annotations

import re
from typing import Optional


def clean_vin(raw) -> str:
    """Trimmed and upper-cased; "" for a missing VIN."""
    return (raw or "").strip().upper()


# A VIN as typed by a dealer (#456): 17 characters, letters and digits, never I, O or Q (ISO 3779). A format check
# only, with no check-digit test: it can't prove the VIN is genuine or belongs to the car.
VIN_RE = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")
VIN_RULE = "A VIN is 17 characters: letters and numbers only, with no I, O or Q."


def typed_vin(raw) -> str:
    """A typed VIN with every space removed and upper-cased ("" for none). Check it with VIN_RE. Upper case only for
    plain ASCII: "ß" would otherwise become "SS" and pass; anything non-ASCII stays as typed and fails VIN_RE."""
    s = "".join(str(raw or "").split())
    return s.upper() if s.isascii() else s


def vin_unknown(raw) -> bool:
    """No VIN yet: nothing typed, or the "TBC" placeholder (any case, any spaces)."""
    return typed_vin(raw) in ("", "TBC")


def police_vin(raw) -> bool:
    """The police gave this car a new VIN, starting AAPV: its own was missing or tampered with (#1632). It doesn't say
    the car was stolen. The app checks the same (mobile/src/utils/vin.ts)."""
    return typed_vin(raw).startswith("AAPV")


# A VIN's first three characters name its maker (the WMI). Brands common in South Africa, with the makes a disc may
# print for them (letters only, upper case; a printed make matches when it starts with one). Only codes we are sure
# of: an unknown code gives no verdict. "JT" covers every Toyota-group code from Japan.
_MAKERS = {
    ("TOYOTA", "LEXUS"): ("JT", "AHT", "SB1", "NMT", "MR0"),
    ("VOLKSWAGEN", "VW"): ("WVW", "WVG", "WV1", "WV2", "AAV"),
    ("FORD",): ("AFA", "WF0", "1FA", "1FM", "1FT"),
    ("NISSAN", "DATSUN"): ("JN1", "JN8", "ADN", "SJN", "VSK", "MDH"),
    ("HYUNDAI",): ("KMH", "MAL", "TMA"),
    ("KIA",): ("KNA", "KND", "KNE", "U5Y"),
    ("SUZUKI", "MARUTI"): ("JSA", "JS2", "JS3", "MA3", "TSM"),
    ("RENAULT", "DACIA"): ("VF1", "UU1", "MEE"),
    ("BMW",): ("WBA", "WBS", "WBY", "5UX", "5YM"),
    ("MERCEDES", "MBENZ"): ("WDB", "WDD", "WDC", "WDF", "W1K", "W1N", "W1V"),
    ("AUDI",): ("WAU", "WA1", "TRU", "WUA"),
    ("ISUZU",): ("JAA", "JAL", "MPA"),
    ("MAHINDRA",): ("MA1",),
    ("GWM", "HAVAL", "GREATWALL"): ("LGW",),
    ("CHERY", "OMODA", "JAECOO"): ("LVV",),
    ("HONDA",): ("JHM", "SHH", "MAK", "MRH", "1HG", "2HG"),
    ("MAZDA",): ("JM1", "JM3", "JMZ"),
    ("MITSUBISHI",): ("JMB", "JA3", "JA4"),
    ("OPEL",): ("W0L", "W0V"),
    ("PEUGEOT",): ("VF3", "VR3"),
    ("BYD",): ("LGX", "LC0"),
}
WMI_MAKES = {code: makes for makes, codes in _MAKERS.items() for code in codes}


def wmi_matches_make(vin: Optional[str], make: Optional[str]) -> Optional[bool]:
    """Whether the VIN's maker code agrees with the make read off the disc; None when either is missing or the
    code is not one we know (no verdict, not a failure)."""
    vin, make = clean_vin(vin), re.sub(r"[^A-Z]", "", (make or "").upper())
    makes = WMI_MAKES.get(vin[:3]) or WMI_MAKES.get(vin[:2])
    if not makes or not make:
        return None
    return make.startswith(makes)
