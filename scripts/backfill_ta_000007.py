#!/usr/bin/env python3
"""One-shot backfill for submission reference `TA-000007`.

Context
-------
TA-000007 (2019 Nissan NP200 1.5 DCi A/C SAFETY PACK P/U S/C, owner
`dave@tradeapp.co.za`) predates the Submit-screen fix that started
persisting the plate as both `license_number` (top-level) and
`license_disk_info.licenseNumber` on new submissions. Its doc on prod
therefore only carries the raw `license_disk_data` blob, so the TU
values resolver `_extract_reg_number_from_submission`
(server.py:3164-3195) falls through to the raw-parser branch and
reads the eNaTIS admin number instead of the plate.

The correct plate per the vehicle's physical disc is `JS38YRGP` —
confirmed with the dealer. This script sets:

  * `license_number`                   = "JS38YRGP"
  * `license_disk_info.licenseNumber`  = "JS38YRGP"

The resolver's first branch returns `license_disk_info.licenseNumber`
when present, so once this script has run the TU lookup can resolve
the plate without touching the rest of the submission doc.

Scope / safety
--------------
* Idempotent: if the fields are already set correctly, the script
  reports a no-op and exits with code 0.
* Narrow: `update_one` with `{"reference": "TA-000007"}`; refuses to
  run if more than one doc matches that reference.
* Non-destructive: only two scalar fields are touched. All other
  fields on the submission (photos, condition, TU-value cache if
  present, etc.) are left untouched.
* Dry run: pass `--dry-run` to see the before snapshot and planned
  change without writing.
* Env-driven: reads `MONGO_URL` and `DB_NAME` from the current
  environment (same `/app/backend/.env` convention the FastAPI
  backend uses). Run against prod by exporting the prod values before
  invocation, e.g.
    MONGO_URL=<prod-mongo> DB_NAME=<prod-db> python3 \\
        /app/scripts/backfill_ta_000007.py

Not supervised. Not scheduled. Not called from any backend route.
Run once, confirm, leave on disk for audit.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

try:
    from dotenv import load_dotenv  # type: ignore
except Exception:  # pragma: no cover
    load_dotenv = lambda *_a, **_kw: None  # noqa: E731

import pymongo


REFERENCE = "TA-000007"
CORRECT_PLATE = "JS38YRGP"


def _load_env() -> None:
    # Prefer explicit env; fall back to the backend .env for convenience.
    if not os.environ.get("MONGO_URL"):
        candidate = Path(__file__).resolve().parent.parent / "backend" / ".env"
        if candidate.exists():
            load_dotenv(dotenv_path=str(candidate))


def _snapshot(doc: dict) -> dict:
    """Return a copy of the doc with the big raw blob trimmed for display."""
    blob = doc.get("license_disk_data")
    out = {k: v for k, v in doc.items() if k not in ("_id",)}
    if isinstance(blob, str) and len(blob) > 160:
        out["license_disk_data"] = f"<blob {len(blob)} chars>"
    return out


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Show the before snapshot and planned change; do not write.",
    )
    args = parser.parse_args(argv)

    _load_env()
    mongo_url = os.environ.get("MONGO_URL")
    db_name = os.environ.get("DB_NAME")
    if not mongo_url or not db_name:
        print("ERROR: MONGO_URL and DB_NAME must be set.", file=sys.stderr)
        return 2

    client = pymongo.MongoClient(mongo_url, serverSelectionTimeoutMS=5000)
    db = client[db_name]
    print(f"[backfill] connected: db={db.name}")

    matches = db.submissions.count_documents({"reference": REFERENCE})
    print(f"[backfill] matches for reference={REFERENCE!r}: {matches}")
    if matches == 0:
        print(
            f"[backfill] no submission with reference={REFERENCE!r} found in "
            f"this database — nothing to do."
        )
        return 0
    if matches > 1:
        print(
            f"[backfill] REFUSING to run: {matches} docs match "
            f"reference={REFERENCE!r}; expected exactly 1.",
            file=sys.stderr,
        )
        return 3

    projection = {
        "id": 1, "reference": 1, "make_name": 1, "model_name": 1, "year": 1,
        "vin": 1, "license_number": 1, "license_disk_info": 1,
        "license_disk_data": 1,
    }
    before = db.submissions.find_one({"reference": REFERENCE}, projection)
    assert before is not None  # count_documents guaranteed existence
    print("\n[backfill] BEFORE:")
    print(json.dumps(_snapshot(before), indent=2, default=str))

    cur_license_number = (before.get("license_number") or "").strip().upper()
    cur_info_license = (
        ((before.get("license_disk_info") or {}).get("licenseNumber") or "")
        .strip()
        .upper()
    )
    already_correct = (
        cur_license_number == CORRECT_PLATE
        and cur_info_license == CORRECT_PLATE
    )
    if already_correct:
        print(
            f"\n[backfill] fields already correct "
            f"(license_number={cur_license_number!r}, "
            f"license_disk_info.licenseNumber={cur_info_license!r}); "
            f"no-op."
        )
        return 0

    if args.dry_run:
        print(
            f"\n[backfill] DRY RUN — would set license_number="
            f"{CORRECT_PLATE!r} and license_disk_info.licenseNumber="
            f"{CORRECT_PLATE!r}. No write performed."
        )
        return 0

    result = db.submissions.update_one(
        {"reference": REFERENCE},
        {
            "$set": {
                "license_number": CORRECT_PLATE,
                "license_disk_info.licenseNumber": CORRECT_PLATE,
            }
        },
    )
    print(
        f"\n[backfill] update_one -> matched={result.matched_count} "
        f"modified={result.modified_count}"
    )

    after = db.submissions.find_one({"reference": REFERENCE}, projection)
    print("\n[backfill] AFTER:")
    print(json.dumps(_snapshot(after or {}), indent=2, default=str))

    # Final sanity assertion
    new_license_number = (after or {}).get("license_number")
    new_info_license = ((after or {}).get("license_disk_info") or {}).get(
        "licenseNumber"
    )
    if new_license_number != CORRECT_PLATE or new_info_license != CORRECT_PLATE:
        print(
            "\n[backfill] POST-WRITE VERIFICATION FAILED",
            file=sys.stderr,
        )
        return 4
    print(
        f"\n[backfill] verified: license_number={new_license_number!r}, "
        f"license_disk_info.licenseNumber={new_info_license!r}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
