#!/usr/bin/env python3
"""Throwaway: hit POST https://api.kredo.co.za/public/tu_values with the
sample body from Dave's TU_Values_API_Test_Report, using the existing
Kredo auth pattern (x-api-key + authorizationToken bearer from the
identity host). Prints the full response JSON and basic timing info so
we can confirm the monetary field names before building the production
route.

Usage:  python backend/scripts/tu_values_probe.py
"""
from __future__ import annotations
import json
import os
import sys
import time
import uuid
from pathlib import Path

# Load .env ---------------------------------------------------------------
try:
    from dotenv import load_dotenv  # type: ignore
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except Exception:
    pass

import httpx  # noqa: E402

BASE_URL = os.environ.get("KREDO_BASE_URL", "https://api.kredo.co.za").rstrip("/")
IDENTITY_URL = (os.environ.get("KREDO_IDENTITY_BASE_URL") or BASE_URL).rstrip("/")
API_KEY = os.environ.get("KREDO_API_KEY")
USERNAME = os.environ.get("KREDO_USERNAME")
PASSWORD = os.environ.get("KREDO_PASSWORD")

SAMPLE_BODY = {
    "client_guid": str(uuid.uuid4()),
    "vin_number": "W1V44781324191726",
    "reg_number": "KZ22GHGP",
    "mileage": "1000",
    "manufacture_year": "2023",
    "condition": "G",
    "guide_year": "2026",
    "guide_month": "7",
}

# PII redaction scrub for printing ---------------------------------------
_REDACT_KEYS = {"vin_number", "reg_number", "owner", "owner_name", "id_number", "phone"}


def _redact(obj):
    if isinstance(obj, dict):
        return {
            k: ("***redacted***" if k.lower() in _REDACT_KEYS else _redact(v))
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [_redact(x) for x in obj]
    return obj


def _summarise_monetary(data: dict) -> list[tuple[str, str]]:
    hits = []
    if not isinstance(data, dict):
        return hits
    for k, v in data.items():
        lk = k.lower()
        if any(w in lk for w in ("trade", "retail", "price", "value", "estim")):
            hits.append((k, type(v).__name__))
    return hits


def main():
    if not (API_KEY and USERNAME and PASSWORD):
        print("ERROR: KREDO_API_KEY / KREDO_USERNAME / KREDO_PASSWORD not set in backend/.env", file=sys.stderr)
        sys.exit(2)

    print(f"Identity host : {IDENTITY_URL}")
    print(f"Data host     : {BASE_URL}")
    print()

    with httpx.Client(timeout=httpx.Timeout(60.0, connect=5.0)) as http:
        # ---- Auth ----
        t0 = time.time()
        r = http.post(
            f"{IDENTITY_URL}/private/client/user/auth",
            headers={"x-api-key": API_KEY, "Content-Type": "application/json"},
            json={"username": USERNAME, "password": PASSWORD},
        )
        auth_ms = int((time.time() - t0) * 1000)
        print(f"[auth] POST {IDENTITY_URL}/private/client/user/auth -> HTTP {r.status_code}  ({auth_ms} ms)")
        if r.is_error:
            print(f"[auth] body: {r.text[:800]}")
            sys.exit(3)
        auth_data = r.json()
        token = auth_data.get("authorizationToken")
        if not token:
            print(f"[auth] missing authorizationToken in response: {auth_data}")
            sys.exit(4)
        print(f"[auth] got token (len={len(token)}), client_id={auth_data.get('clientId')!r}")
        print()

        # ---- TU values call ----
        t0 = time.time()
        r = http.post(
            f"{BASE_URL}/public/tu_values",
            headers={
                "x-api-key": API_KEY,
                "authorizationToken": token,
                "Content-Type": "application/json",
            },
            json=SAMPLE_BODY,
        )
        tu_ms = int((time.time() - t0) * 1000)
        print(f"[tu_values] POST {BASE_URL}/public/tu_values -> HTTP {r.status_code}  ({tu_ms} ms)")
        print(f"[tu_values] request body: {json.dumps(_redact(SAMPLE_BODY), indent=2)}")
        print()

        try:
            body = r.json()
        except Exception:
            print(f"[tu_values] non-JSON body: {r.text[:1200]}")
            sys.exit(5)

        print("=== Response envelope ===")
        print(json.dumps({"code": body.get("code"), "message": body.get("message"), "meta": body.get("meta")}, indent=2))
        print()

        data = body.get("data")
        if data is None:
            print("[tu_values] response has no `data` key — full body:")
            print(json.dumps(body, indent=2)[:2000])
            sys.exit(0)

        print("=== data block (redacted) ===")
        print(json.dumps(_redact(data), indent=2))
        print()

        print("=== Field types ===")
        if isinstance(data, dict):
            for k, v in data.items():
                print(f"  {k}: {type(v).__name__}")
        elif isinstance(data, list) and data and isinstance(data[0], dict):
            print(f"  (data is a list of {len(data)} dicts, showing types from first entry)")
            for k, v in data[0].items():
                print(f"  {k}: {type(v).__name__}")
        print()

        print("=== Monetary-like field candidates ===")
        if isinstance(data, dict):
            cands = _summarise_monetary(data)
        elif isinstance(data, list) and data:
            cands = _summarise_monetary(data[0])
        else:
            cands = []
        if cands:
            for name, typ in cands:
                print(f"  {name}  ({typ})")
        else:
            print("  (none found in top-level `data`; search deeper if needed)")

        print()
        print("Auth header that worked: `x-api-key` + `authorizationToken` (bearer from "
              "identity host). Same as /api/kredo/value.")


if __name__ == "__main__":
    main()
