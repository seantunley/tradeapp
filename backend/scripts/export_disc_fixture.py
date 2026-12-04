"""Export real licence disc barcode strings, made synthetic, into the disc test set (#263).

DISABLED until the privacy review of this script is done: it refuses to run without --i-have-privacy-approval.

How to run (from backend/, against a database you may read; nothing is written to it):

    DATABASE_URL=postgresql://... DB_NAME=<name> python scripts/export_disc_fixture.py --i-have-privacy-approval --limit 300

It reads `license_disk_data` from submissions and keeps only strings in the exact standard layout
(core.licence_disc_parser.standard_fields: 16 fields, the MVL1CC header, a VIN-shaped field 12 and a real expiry
date in field 14); every other string is skipped. Each kept string is rebuilt field by field, nothing copied over
unless it is structure or controlled vocabulary:
  - the header keeps "MVL1CC"; the issuer fields, disc number, plate, register number, model, VIN and engine number
    are replaced by synthetic values of the same length and character classes (a letter becomes a random letter, a
    digit a random digit, anything else stays; a plate keeps its province code, e.g. " GP");
  - the make is kept only if it is on the parser's list of makes, the colour and description only if every word is
    in COLOUR_WORDS / DESCRIPTION_WORDS; otherwise they are replaced the same way;
  - the expiry date is kept.
The run stops if any word of 3 or more characters from a replaced field appears in the synthetic fields. The cases are
written into tests_docstore/fixtures/licence_discs.json as "real 001", ... (an earlier export's are replaced).
`expected` is what the server parser reads from the synthetic string today: before committing, check a sample
against the discs, and read the diff. The repository is public (POPIA).
"""
import argparse
import asyncio
import json
import os
import random
import re
import string
import sys
from pathlib import Path
from typing import Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/, for docstore and core

from core.licence_disc_parser import (  # noqa: E402
    COLOURS, HEADER, KNOWN_MAKES, POSITIONS, _parse_license_disk_string, standard_fields)

APPROVAL = "--i-have-privacy-approval"
FIXTURE = Path(__file__).resolve().parents[1] / "tests_docstore" / "fixtures" / "licence_discs.json"
SYNTHETIC = (2, 3, 4) + tuple(POSITIONS[k] for k in ("discNumber", "licenseNumber", "registerNumber", "model", "vin", "engineNo"))
COLOUR_WORDS = COLOURS | {"WIT", "SWART", "SILWER", "GRYS", "ROOI", "BLOU", "GROEN", "GEEL", "GOUD", "BRUIN", "ORANJE",
                          "PERS", "PIENK", "BRONS", "ROOM", "LIGTE", "DONKER", "LIGHT", "DARK", "METALLIC"}
DESCRIPTION_WORDS = {
    "SEDAN", "CLOSED", "TOP", "TOE", "KAP", "HATCH", "BACK", "HATCHBACK", "LUIKRUG", "STATION", "WAGON", "STASIEWA",
    "LDV", "LBV", "SINGLE", "DOUBLE", "CAB", "ENKELKAJUIT", "DUBBELKAJUIT", "MOTOR", "CAR", "MOTORKAR", "SUV", "COUPE",
    "CONVERTIBLE", "PANEL", "VAN", "PANEELWA", "BUS", "MINIBUS", "BAKKIE", "MPV", "UTILITY", "NUTSVOERTUIG", "M1", "N1",
}
LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ"  # no I, O or Q, so a synthetic VIN is still VIN-shaped
PROVINCE = re.compile(r"^(.*[A-Za-z0-9].*?)(\s?(?:GP|EC|FS|NW|MP|NC|ZN|WP|L))$", re.I)
_rng = random.SystemRandom()


def _shape(value: str, plate: bool = False) -> str:
    """A random value with the same length and character classes, never equal to the original."""
    if plate:
        m = PROVINCE.match(value)
        if m:
            return _shape(m.group(1)) + m.group(2)
    if not any(ch.isalnum() for ch in value):
        return value

    def one(ch: str) -> str:
        if ch.isdigit():
            return _rng.choice(string.digits)
        if ch.isalpha():
            c = _rng.choice(LETTERS)
            return c if ch.isupper() else c.lower()
        return ch
    while True:
        out = "".join(map(one, value))
        if out.upper() != value.upper():
            return out


def _words(value: str) -> list:
    return [w.upper() for w in re.findall(r"[A-Za-z0-9]+", value)]


def mask(raw: str) -> Optional[str]:
    """The synthetic version of a standard disc string (see the module docstring); None when it is not standard."""
    fields = standard_fields(raw)
    if fields is None:
        return None
    kept = {POSITIONS["expiryDate"]}
    if " ".join(fields[POSITIONS["make"]].upper().split()) in KNOWN_MAKES:
        kept.add(POSITIONS["make"])
    for k, words in (("colour", COLOUR_WORDS), ("description", DESCRIPTION_WORDS)):
        if all(w in words for w in _words(fields[POSITIONS[k]])):
            kept.add(POSITIONS[k])
    replaced = [p for p in range(1, POSITIONS["expiryDate"]) if p not in kept]
    secrets_ = {w for p in replaced for w in _words(fields[p][len(HEADER):] if p == 1 else fields[p]) if len(w) >= 3}
    for _ in range(50):  # a random value can, rarely, contain a word of the original by chance: draw again
        out = list(fields)
        out[1] = HEADER + _shape(fields[1][len(HEADER):])
        for p in replaced:
            if p != 1:
                out[p] = _shape(fields[p], plate=p == POSITIONS["licenseNumber"])
        synthetic = "%".join(out[p] for p in replaced).upper()
        if not any(w in synthetic for w in secrets_):
            return "%".join(out)
    raise SystemExit("A value of the original survived; nothing was written.")


async def _strings(limit: int) -> list:
    from docstore import AsyncIOMotorClient
    client = AsyncIOMotorClient(os.environ["DATABASE_URL"])
    db = client[os.environ["DB_NAME"]]
    rows = await db.submissions.find({"license_disk_data": {"$exists": True}}, {"_id": 0, "license_disk_data": 1}).to_list(None)
    raws = list({r["license_disk_data"] for r in rows if isinstance(r.get("license_disk_data"), str)})
    _rng.shuffle(raws)
    return raws


def main(argv: Optional[list] = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--limit", type=int, default=300)
    ap.add_argument(APPROVAL, dest="approved", action="store_true", help="the privacy review of this script is done")
    args = ap.parse_args(argv)
    if not args.approved:
        raise SystemExit(f"Disabled until the privacy review is done: rerun with {APPROVAL} once it is.")
    cases = []
    for raw in asyncio.run(_strings(args.limit)):
        synthetic = mask(raw)
        if synthetic is not None:
            cases.append({"name": f"real {len(cases) + 1:03}", "raw": synthetic, "expected": _parse_license_disk_string(synthetic)})
        if len(cases) >= args.limit:
            break
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    fixture["cases"] = [c for c in fixture["cases"] if not c["name"].startswith("real ")] + cases
    with open(FIXTURE, "w", encoding="utf-8", newline="") as fh:
        json.dump(fixture, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"{len(cases)} synthetic disc strings written to {FIXTURE}. Check a sample against the discs before committing.")


if __name__ == "__main__":
    main()
