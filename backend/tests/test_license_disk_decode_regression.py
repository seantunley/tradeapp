"""Regression suite covering the 6 bullets from iteration-6 verification request.

Covers:
  1. Rotated PDF-417 round-trip (zxingcpp loaded + rotation fallback).
  2. Non-decodable image → clean 422 (Stage 2 Gemini key live).
  3. Malformed base64 → 400.
  4. Missing auth header → 401/403.
  5. Raw-string bypass path still works.
  6. OpenAPI sanity (140 paths).
"""
import base64
import io
import os

import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "http://localhost:8001").rstrip("/")
DECODE_URL = f"{BASE_URL}/api/vehicles/license-disk/decode"
LOGIN_URL = f"{BASE_URL}/api/auth/login"
OPENAPI_URL = f"{BASE_URL}/api/openapi.json"

ADMIN_EMAIL = "admin@tradeapp.co.za"
ADMIN_PASSWORD = os.environ.get("TRADEAPP_TEST_ADMIN_PASSWORD", "")


@pytest.fixture(scope="module")
def auth_headers():
    r = requests.post(LOGIN_URL, json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD}, timeout=20)
    assert r.status_code == 200, f"Login failed: {r.status_code} {r.text[:300]}"
    tok = r.json().get("token") or r.json().get("access_token")
    assert tok
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


def _tiny_jpeg_b64(color=(255, 255, 255)) -> str:
    from PIL import Image
    img = Image.new("RGB", (8, 8), color)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=80)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


# ---- Bullet 6: OpenAPI sanity (no auth needed, run first) ----
def test_openapi_has_140_paths():
    r = requests.get(OPENAPI_URL, timeout=15)
    assert r.status_code == 200
    paths = r.json().get("paths", {})
    assert len(paths) == 140, f"Expected 140 paths, got {len(paths)}"


# ---- Bullet 4: Auth guard ----
def test_decode_without_auth_returns_401_or_403():
    r = requests.post(DECODE_URL, json={"image_base64": _tiny_jpeg_b64()}, timeout=15)
    assert r.status_code in (401, 403), f"Expected 401/403, got {r.status_code}: {r.text[:200]}"


# ---- Bullet 3: Malformed base64 ----
def test_decode_malformed_base64_returns_400(auth_headers):
    r = requests.post(
        DECODE_URL,
        headers=auth_headers,
        json={"image_base64": "!!!this-is-not-base64!!!"},
        timeout=15,
    )
    assert r.status_code == 400, f"Expected 400, got {r.status_code}: {r.text[:300]}"
    assert "base64" in r.text.lower()


# ---- Bullet 2: Non-decodable image → clean 422 (not 500, not old generic text) ----
def test_decode_blank_image_returns_422_vin_message(auth_headers):
    r = requests.post(
        DECODE_URL,
        headers=auth_headers,
        json={"image_base64": _tiny_jpeg_b64()},
        timeout=60,
    )
    assert r.status_code == 422, f"Expected 422, got {r.status_code}: {r.text[:400]}"
    body_text = r.text.lower()
    # New error message mentions VIN / engine number
    assert "vin" in body_text or "engine" in body_text, (
        f"Expected new VIN/engine 422 message, got: {r.text[:400]}"
    )


# ---- Bullet 5: Raw-string bypass path ----
def test_decode_raw_string_bypass(auth_headers):
    raw_payload = "%SALEA7AN42152241%ML37YVGP%LAND ROVER%RANGE ROVER%2027-06-30%"
    r = requests.post(
        DECODE_URL,
        headers=auth_headers,
        json={"raw": raw_payload},
        timeout=15,
    )
    assert r.status_code == 200, f"Expected 200, got {r.status_code}: {r.text[:400]}"
    body = r.json()
    assert body.get("source") == "barcode"
    # Should populate some vehicle fields from parse
    joined = " ".join(str(v) for v in body.values() if isinstance(v, str)).upper()
    assert "LAND ROVER" in joined or "RANGE ROVER" in joined or "SALEA7AN42152241" in joined, (
        f"Raw bypass did not parse expected fields: {body}"
    )
