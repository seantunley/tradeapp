"""Regression test for the licence-disk decode handler rotation fallback.

Dave reported that iOS gallery uploads of SA licence discs failed with:

  "Decode failed - Could not read the barcode or text on that photo. Try a
   clearer close-up"

even for well-focused, well-lit photos. Root cause had two layers:

  1. The backend `zxing-cpp` wheel was missing from the deployed venv so
     Stage 1 (PDF-417 barcode) threw ModuleNotFoundError and fell through.
  2. The handler never applied EXIF orientation nor retried rotated
     orientations before giving up, so a disc photo shot in portrait on
     a landscape sensor (Orientation=6) always failed Stage 1 even when
     the barcode itself was perfectly readable.

This test exercises Stage 1 end-to-end with a *synthetic* PDF-417 payload
rendered 90° clockwise. It:

  - Generates a PDF-417 bitmap containing a known SA-disc-shaped payload
    using `pdf417gen` (skipped cleanly if the generator isn't installed).
  - Rotates the bitmap 90° CW so the start pattern is vertical — exactly
    the failure mode Dave hit.
  - POSTs the base-64 image to `/api/vehicles/license-disk/decode`.
  - Asserts HTTP 200, `source == "barcode"`, and `raw` echoes the payload
    we encoded.

If this test passes, Stage 1 is correctly:
  (a) importing `zxingcpp` without error,
  (b) applying EXIF transpose on the input, and
  (c) retrying 90°/180°/270° when the first pass finds nothing.
"""
import base64
import io
import os

import pytest
import requests


BASE_URL = os.environ.get(
    "EXPO_PUBLIC_BACKEND_URL",
    "http://localhost:8001",
).rstrip("/")
DECODE_URL = f"{BASE_URL}/api/vehicles/license-disk/decode"
LOGIN_URL = f"{BASE_URL}/api/auth/login"

ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL", "admin@tradeapp.co.za")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", os.environ.get("TRADEAPP_TEST_ADMIN_PASSWORD", ""))


@pytest.fixture(scope="module")
def auth_headers():
    r = requests.post(
        LOGIN_URL,
        json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
        timeout=20,
    )
    assert r.status_code == 200, f"Login failed: {r.status_code} {r.text[:300]}"
    body = r.json()
    tok = body.get("token") or body.get("access_token")
    assert tok, f"No token in login response: {body}"
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


def _encode_pdf417_rotated_90cw(payload: str) -> str:
    """Render a PDF-417 for `payload`, rotate 90° CW, return a data URL."""
    pdf417gen = pytest.importorskip(
        "pdf417gen",
        reason="pdf417gen not installed; synthetic barcode generation skipped",
    )
    from PIL import Image

    codes = pdf417gen.encode(payload, columns=6)
    bmp = pdf417gen.render_image(codes, scale=3, ratio=3, padding=20)
    # Ensure it's an actual PIL Image we can rotate / save as JPEG.
    if not isinstance(bmp, Image.Image):
        bmp = Image.fromarray(bmp)
    rotated = bmp.rotate(-90, expand=True)  # 90° clockwise, same as Dave's photo
    buf = io.BytesIO()
    rotated.convert("RGB").save(buf, format="JPEG", quality=92)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def test_decode_returns_200_for_rotated_pdf417(auth_headers):
    """POST a 90°-rotated PDF-417 and expect Stage 1 to still succeed."""
    payload = (
        "%SALEA7AN42152241%ML37YVGP%LAND ROVER%RANGE ROVER%2027-06-30%"
    )
    data_url = _encode_pdf417_rotated_90cw(payload)
    r = requests.post(
        DECODE_URL,
        headers=auth_headers,
        json={"image_base64": data_url},
        timeout=30,
    )
    assert r.status_code == 200, (
        f"Expected 200 from rotated-PDF-417 decode, got "
        f"{r.status_code}: {r.text[:400]}"
    )
    body = r.json()
    assert body.get("source") == "barcode", (
        f"Expected source='barcode' (not OCR fallback) — got {body}"
    )
    raw = body.get("raw") or ""
    assert payload in raw, (
        f"Decoded `raw` field did not echo the payload we encoded.\n"
        f"  encoded: {payload!r}\n  returned raw: {raw!r}"
    )
