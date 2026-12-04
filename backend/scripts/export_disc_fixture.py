"""Export real licence disc barcode strings, masked, into the disc test set (#263).

How to run (from backend/, against a database you may read; nothing is written to it):

    DATABASE_URL=postgresql://... DB_NAME=<name> python scripts/export_disc_fixture.py --limit 300

It reads `license_disk_data` from submissions, masks every identifying value and writes the strings into
tests_docstore/fixtures/licence_discs.json as cases named "real 001", "real 002", ... (cases from an earlier export
are replaced; the synthetic cases are kept). `expected` is what the server parser reads from the masked string
today, so the test set then guards against a parser change that reads fewer fields. Before committing, check a
sample against the printed discs, correct any `expected` value the parser got wrong, and read the diff: the
repository is public (POPIA).

Masking keeps the length and the character classes (a letter becomes a random letter, a digit a random digit,
anything else stays) so the parser sees the same shapes. In a standard string (MVL1CC header) the issuer fields, the
disc number, plate, register number, VIN and engine number are masked by position. In any other string every token
is masked except the ones the parser read as the make, model, colour, description or a date. The same value is masked
the same way within one string. Unmasked values are never written: the run stops if one survives.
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

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/, for docstore and core

from core.licence_disc_parser import DATE_RE, HEADER, POSITIONS, _parse_license_disk_string  # noqa: E402

FIXTURE = Path(__file__).resolve().parents[1] / "tests_docstore" / "fixtures" / "licence_discs.json"
MASKED_POSITIONS = (2, 3, 4) + tuple(POSITIONS[k] for k in ("discNumber", "licenseNumber", "registerNumber", "vin", "engineNo"))
LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ"  # no I, O or Q, so a masked VIN is still VIN-shaped
PROVINCE = re.compile(r"^(.*[A-Za-z0-9].*?)(\s?(?:GP|EC|FS|NW|MP|NC|ZN|WP|L))$", re.I)
_rng = random.SystemRandom()


def _mask_value(value: str, plate: bool = False) -> str:
    if plate:  # a plate keeps its province code ("... GP"), which the pattern matching relies on
        m = PROVINCE.match(value)
        if m:
            return _mask_value(m.group(1)) + m.group(2)

    def one() -> str:
        out = []
        for ch in value:
            if ch.isdigit():
                out.append(_rng.choice(string.digits))
            elif ch.isalpha():
                c = _rng.choice(LETTERS)
                out.append(c if ch.isupper() else c.lower())
            else:
                out.append(ch)
        return "".join(out)
    masked = one()
    while masked.upper() == value.upper() and re.search(r"[A-Za-z0-9]", value):
        masked = one()
    return masked


def mask(raw: str) -> str:
    """The string with every identifying value masked (see the module docstring)."""
    fields = raw.split("%")
    parsed = _parse_license_disk_string(raw)
    plate = (parsed.get("licenseNumber") or "").upper()
    seen: dict = {}

    def m(v: str, is_plate: bool = False) -> str:
        if not v.strip():
            return v
        if v not in seen:
            seen[v] = _mask_value(v, is_plate or " ".join(v.upper().split()) == plate)
        return seen[v]

    start = next((i for i, f in enumerate(fields[:2]) if f.strip().upper().startswith(HEADER)), None)
    if start is not None and len(fields) >= start + max(POSITIONS.values()):
        head = fields[start].strip()
        fields[start] = head[:len(HEADER)] + _mask_value(head[len(HEADER):]) if len(head) > len(HEADER) else head
        for p in MASKED_POSITIONS:
            fields[p + start - 1] = m(fields[p + start - 1], p == POSITIONS["licenseNumber"])
        masked = fields
    else:
        keep = {str(parsed.get(k) or "").upper() for k in ("make", "model", "colour", "description")} - {""}
        masked = [f if not f.strip() or DATE_RE.match(f.strip()) or _keep(f, keep) else m(f) for f in fields]
    out = "%".join(masked)
    for k in ("vin", "engineNo", "licenseNumber", "registerNumber", "discNumber"):
        v = parsed.get(k)
        if v and len(v) >= 4 and v.upper() in out.upper():
            raise SystemExit("A value survived masking; nothing was written.")
    return out


def _keep(field: str, keep: set) -> bool:
    f = " ".join(field.upper().split())
    return f in keep or f.split("/", 1)[0].strip() in keep


async def _strings(limit: int) -> list:
    from docstore import AsyncIOMotorClient
    client = AsyncIOMotorClient(os.environ["DATABASE_URL"])
    db = client[os.environ["DB_NAME"]]
    rows = await db.submissions.find({"license_disk_data": {"$exists": True}}, {"_id": 0, "license_disk_data": 1}).to_list(None)
    raws = list({r["license_disk_data"] for r in rows if isinstance(r.get("license_disk_data"), str) and "%" in r["license_disk_data"]})
    _rng.shuffle(raws)
    return raws[:limit]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--limit", type=int, default=300)
    args = ap.parse_args()
    raws = asyncio.run(_strings(args.limit))
    cases = []
    for n, raw in enumerate(raws, 1):
        masked = mask(raw)
        cases.append({"name": f"real {n:03}", "raw": masked, "expected": _parse_license_disk_string(masked)})
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    fixture["cases"] = [c for c in fixture["cases"] if not c["name"].startswith("real ")] + cases
    with open(FIXTURE, "w", encoding="utf-8", newline="") as fh:
        json.dump(fixture, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"{len(cases)} masked disc strings written to {FIXTURE}. Check a sample against the discs before committing.")


if __name__ == "__main__":
    main()
