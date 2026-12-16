#!/usr/bin/env python3
"""
Re-import Kredo flatfile from customer-provided Excel into
`backend/vehicle_specs_kredo.json.gz`.

Compared to the previous conversion this preserves the M&M code (`MMCode`)
per variant so we can display it on the vehicle detail Market Values card
without hitting Kredo again.

Rules:
- Include ALL makes / models / derivatives Kredo publishes. Older data
  (RegYear more than 20 years before today) is skipped so the picker
  isn't flooded with obsolete vintage entries — the exact cut-off is
  set by ``MIN_YEAR`` below.
- Only KEEP passenger-car body types (VehicleType ``A``) and light
  commercial / bakkie body types (VehicleType ``B`` — e.g. Hilux S/C
  and D/C). Everything else Kredo publishes (heavy trucks ``H``,
  buses ``Z``, motorbikes ``C``, tractors ``M``, trailers ``T``,
  caravans ``S``) is skipped because TradeAPP does not appraise them.
- Make is stored title-cased for display friendliness (`Land Rover`,
  `Mercedes-Benz`, `Volkswagen`); a small alias table below preserves
  known industry-uppercase brands like `BMW`, `MINI`. Model + derivative
  stay in Kredo's original UPPERCASE + year-ranged / model-prefixed form
  so the Kredo Vehicle Values resolver can pass them straight through.
- Where the Excel has duplicate rows for the same (make, model, variant,
  year) but different `PublicationSection` (Kredo's pricing publication
  code — 'P'assenger, 'B'ase, 'N', 'Q'...), we keep the FIRST row
  encountered. This preserves whatever the previous conversion happened
  to pick, so referenced M&M codes and new-list prices are deterministic.
- Skip rows with missing/empty make/model/variant/year.
"""
import codecs
import csv
import io
import itertools
import json
import re
import sys
from datetime import date
from pathlib import Path

import openpyxl

INPUT = Path(__file__).resolve().parents[2] / "data" / "kredo_flatfile_202607.xlsx"
OUTPUT = Path(__file__).resolve().parents[1] / "vehicle_specs_kredo.json.gz"

# Skip anything older than this many years — keeps the picker useful
# and drops obsolete entries dealers rarely appraise.
# 14 Dec 2026 (owner, #1019): 10 → 20, so the dropdowns go back to 2006
# (previously 2016) and an older car no longer has to be typed in.
MAX_AGE_YEARS = 20
MIN_YEAR = date.today().year - MAX_AGE_YEARS

# Kredo VehicleType codes we accept:
#   A = automobile (passenger car)
#   B = bakkie / light commercial (Hilux, Ranger, etc.)
# Everything else (H heavy trucks, Z buses, M tractors, C motorbikes,
# T trailers, S specialty like caravans) is skipped.
ALLOWED_VEHICLE_TYPES = {"A", "B"}

# Brands that are conventionally rendered all-uppercase (industry style
# rather than sentence case). Everything else is title-cased for display.
UPPERCASE_MAKES = {
    "BMW", "MINI", "GMC", "MG", "TVR", "SEAT", "SMART", "GAC",
    "JAC", "BAIC", "BYD", "GWM", "FAW", "HAVAL", "DFSK", "JMC",
    "KTM", "SAIC", "LDV", "CMC", "CAM", "BAW", "SRM", "AC",
    "AIM", "IVECO", "HAFEI", "FAW",
}

# Manual overrides where auto-titlecasing gets the branding wrong.
MAKE_DISPLAY_OVERRIDES = {
    "ROLLS ROYCE": "Rolls-Royce",
    "ROLLS-ROYCE": "Rolls-Royce",
    "MERCEDES-BENZ": "Mercedes-Benz",
    "MERCEDES BENZ": "Mercedes-Benz",
    "LAND ROVER": "Land Rover",
    "LAND-ROVER": "Land Rover",
    "ALFA ROMEO": "Alfa Romeo",
    "ASTON MARTIN": "Aston Martin",
    "GAC MOTOR": "GAC Motor",
    "US TRUCK": "US Truck",
    "ZX AUTO": "ZX Auto",
    "GOLDEN JOURNEY": "Golden Journey",
    "GOLDEN DRAGON": "Golden Dragon",
    "ASHOK LEYLAND": "Ashok Leyland",
    "BRANDT BRV": "Brandt BRV",
    "B.A.W": "BAW",
    "C.A.M": "CAM",
}


def _display_make(m: str) -> str:
    m_upper = m.upper().strip()
    if m_upper in MAKE_DISPLAY_OVERRIDES:
        return MAKE_DISPLAY_OVERRIDES[m_upper]
    if m_upper in UPPERCASE_MAKES:
        return m_upper
    # Title-case word-by-word, preserving hyphens.
    return " ".join(
        "-".join(x.capitalize() for x in w.split("-"))
        for w in m_upper.split()
    )


_INT = re.compile(r"-?\d+")
_DEC = re.compile(r"-?\d+\.\d+")


def _csv_cell(v: str, decimal_comma: bool):
    """A CSV cell as the workbook gives it: empty is None, whole numbers int, decimals float, else the text."""
    s = v.strip()
    if not s:
        return None
    if decimal_comma and re.fullmatch(r"-?\d+,\d+", s):
        s = s.replace(",", ".")
    if _INT.fullmatch(s):
        return int(s)
    if _DEC.fullmatch(s):
        return float(s)
    return v


class _CsvSheet:
    """One pass over the CSV's typed rows, header first, read as the converter asks for them: the file is never
    held as decoded text or as a list of rows (a 60 MB upload stays about the size of its bytes)."""

    def __init__(self, header: list, reader, decimal_comma: bool):
        self._header, self._reader, self._decimal_comma = header, reader, decimal_comma

    def iter_rows(self, values_only=True):
        yield self._header
        pad = (None,) * len(self._header)  # a short row reads as empty cells, as the workbook's would
        for r in self._reader:
            if any(v.strip() for v in r):
                yield (tuple(_csv_cell(v, self._decimal_comma) for v in r) + pad)[:max(len(r), len(self._header))]


def _is_utf8(data: bytes) -> bool:
    """Whether `data` decodes as UTF-8, checked in 1 MB pieces (no decoded copy of the whole file)."""
    decoder = codecs.getincrementaldecoder("utf-8")()
    try:
        for i in range(0, len(data), 1 << 20):
            decoder.decode(data[i:i + (1 << 20)])
        decoder.decode(b"", final=True)
    except UnicodeDecodeError:
        return False
    return True


def workbook_from_csv(data: bytes) -> dict:
    """The flat-file CSV (UTF-8 with or without a BOM, else cp1252; comma or semicolon delimited), shaped as the
    workbook convert_workbook_to_specs reads: {"Final": sheet}, with cell values typed as the workbook's are. An
    empty file is refused here (ValueError); a malformed row raises csv.Error while the converter reads it."""
    text = io.TextIOWrapper(io.BytesIO(data), encoding="utf-8-sig" if _is_utf8(data) else "cp1252", newline="")
    first = text.readline()
    if not first.strip():
        raise ValueError("the file is empty or has no header row")
    delimiter = ";" if first.count(";") > first.count(",") else ","
    reader = csv.reader(itertools.chain([first], text), delimiter=delimiter, strict=True)
    header = [h.strip() for h in next(reader)]
    return {"Final": _CsvSheet(header, reader, delimiter == ";")}


class MissingColumns(ValueError):
    """The flat-file lacks columns the import needs; `columns` names them, so a caller can say so in its own words (#369)."""

    def __init__(self, columns: list[str]):
        self.columns = columns
        super().__init__(f"Missing headers: {columns}")


def convert_workbook_to_specs(wb) -> tuple[list[dict], dict]:
    """Turn an already-opened openpyxl workbook into the flat
    JSON structure the app expects.

    Returns (rows, stats) where `stats` is a dict of counters for
    diagnostics. Never touches disk — the caller decides where to
    write the output. This is the reusable core used by both the
    local script (below) and the admin-cockpit uploader endpoint
    that admins can trigger to refresh the flat-file
    without a code deploy.
    """
    ws = wb["Final"]
    rows_iter = ws.iter_rows(values_only=True)
    header = next(rows_iter)
    idx = {h: i for i, h in enumerate(header)}

    required = [
        "Make", "Model", "Variant", "RegYear", "MMCode", "NewListPrice",
        "FuelType", "ManualAuto", "BodyType", "NoOfDoors", "Drive",
        "Seats", "CubicCapacity", "Kilowatts", "NoCylinders", "VehicleType",
    ]
    missing = [k for k in required if k not in idx]
    if missing:
        raise MissingColumns(missing)

    out: list[dict] = []
    seen: set[tuple[str, str, str, int]] = set()
    total = 0
    kept = 0
    skipped_vehicle_type = 0
    skipped_old = 0
    skipped_dupes = 0

    for r in rows_iter:
        total += 1
        make = str(r[idx["Make"]] or "").strip()
        if not make:
            continue
        vtype = str(r[idx["VehicleType"]] or "").strip().upper()
        if vtype not in ALLOWED_VEHICLE_TYPES:
            skipped_vehicle_type += 1
            continue
        model = str(r[idx["Model"]] or "").strip()
        variant = str(r[idx["Variant"]] or "").strip()
        year_raw = r[idx["RegYear"]]
        if not (model and variant and year_raw):
            continue
        try:
            year = int(year_raw)
        except (TypeError, ValueError):
            continue
        if year < MIN_YEAR:
            skipped_old += 1
            continue

        key = (make.upper(), model, variant, year)
        if key in seen:
            skipped_dupes += 1
            continue
        seen.add(key)

        trans_raw = r[idx["ManualAuto"]]
        trans = None
        if isinstance(trans_raw, str):
            trans = {"M": "Manual", "A": "Automatic"}.get(trans_raw.strip().upper()) or trans_raw

        fuel_raw = r[idx["FuelType"]]
        fuel = None
        if isinstance(fuel_raw, str):
            fuel = {
                "P": "Petrol", "D": "Diesel", "E": "Electric", "H": "Hybrid", "G": "LPG",
            }.get(fuel_raw.strip().upper()) or fuel_raw

        mm_code = r[idx["MMCode"]]
        try:
            mm_code_str = str(int(mm_code)) if mm_code not in (None, "") else None
        except (TypeError, ValueError):
            mm_code_str = str(mm_code).strip() or None if mm_code else None

        new_price = r[idx["NewListPrice"]]
        try:
            new_price_num = float(new_price) if new_price not in (None, "") else None
        except (TypeError, ValueError):
            new_price_num = None

        entry = {
            "make": _display_make(make.upper()),
            "model": model,
            "derivative": variant,
            "fuel_type": fuel,
            "transmission": trans,
            "year_of_production": year,
            "body_type": r[idx["BodyType"]],
            "doors": r[idx["NoOfDoors"]],
            "drive": r[idx["Drive"]],
            "seats": r[idx["Seats"]],
            "cc": r[idx["CubicCapacity"]],
            "kw": r[idx["Kilowatts"]],
            "cylinders": r[idx["NoCylinders"]],
            "new_list_price_zar": new_price_num,
            "mm_code": mm_code_str,
        }
        out.append(entry)
        kept += 1

    stats = {
        "total_rows_scanned": total,
        "kept_variants": kept,
        "skipped_vehicle_type": skipped_vehicle_type,
        "skipped_older_than_min_year": skipped_old,
        "skipped_duplicate_variants": skipped_dupes,
        # kept as the file has them, never guessed: the picker can't finish with one (#1021 review)
        "incomplete_variants": sum(not (r["fuel_type"] and r["transmission"]) for r in out),
        "min_year": MIN_YEAR,
    }
    return out, stats


def main() -> int:
    if not INPUT.exists():
        print(f"input not found: {INPUT}")
        return 1

    wb = openpyxl.load_workbook(str(INPUT), read_only=True)
    try:
        out, stats = convert_workbook_to_specs(wb)
    except ValueError as e:
        print("MISSING HEADERS:", e)
        return 2

    import gzip
    with gzip.open(OUTPUT, "wt", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"scanned rows: {stats['total_rows_scanned']}")
    print(f"kept variants: {stats['kept_variants']}")
    from collections import Counter
    counts = Counter(e["make"] for e in out)
    for m, c in counts.most_common():
        print(f"  {m}: {c}")
    print(f"wrote: {OUTPUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
