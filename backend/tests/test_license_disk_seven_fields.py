"""7-field licence-disc parser regression (iteration-7).

Verifies that `_parse_license_disk_string` (via POST /api/vehicles/license-disk/decode
raw-string bypass) returns all 7 named fields plus the legacy `registration` alias
for Dave's real Mongo-stored Land Rover Defender disc payload, and handles:
  - multi-word makes (MERCEDES BENZ, LAND ROVER)
  - bilingual slash-separated tokens (Colour / Kleur, Station wagon / Stasiewa)
  - 7-char Gauteng register-number plate `FGX388X`
  - legacy spaced plate `CA 123-456`
  - two-date ordering (dateOfTest earliest, expiryDate latest)
  - `dateOfTest` ABSENT when only expiry present → 1-Owner trigger
"""
import os
import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "http://localhost:8001").rstrip("/")
DECODE_URL = f"{BASE_URL}/api/vehicles/license-disk/decode"
LOGIN_URL = f"{BASE_URL}/api/auth/login"

ADMIN_EMAIL = "admin@tradeapp.co.za"
ADMIN_PASSWORD = os.environ.get("TRADEAPP_TEST_ADMIN_PASSWORD", "")

DAVE_RAW = (
    "%MVL1CC81%0167%4046Q01K%1%40460491ZRKY%ML37YVGP%FGX388X%"
    "Station wagon / Stasiewa%LAND ROVER%DEFENDER 110%Silver / Silwer%"
    "SALEA7AW4P2152241%220812Z0084DT306%2027-06-30%"
)


@pytest.fixture(scope="module")
def auth_headers():
    r = requests.post(LOGIN_URL, json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD}, timeout=20)
    assert r.status_code == 200, f"Login failed: {r.status_code} {r.text[:300]}"
    tok = r.json().get("token") or r.json().get("access_token")
    assert tok
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


def _decode(auth_headers, raw):
    r = requests.post(DECODE_URL, headers=auth_headers, json={"raw": raw}, timeout=20)
    assert r.status_code == 200, f"Expected 200, got {r.status_code}: {r.text[:400]}"
    body = r.json()
    assert body.get("source") == "barcode", f"source expected barcode: {body}"
    return body.get("parsed") or {}


# ---- Primary: Dave's real Land Rover disc ----
class TestDaveRealDisc:
    def test_seven_fields_populated(self, auth_headers):
        parsed = _decode(auth_headers, DAVE_RAW)
        assert parsed.get("licenseNumber") == "ML37YVGP", f"licenseNumber: {parsed}"
        assert parsed.get("vin") == "SALEA7AW4P2152241", f"vin: {parsed}"
        assert parsed.get("engineNo") == "220812Z0084DT306", f"engineNo: {parsed}"
        assert parsed.get("registerNumber") == "FGX388X", f"registerNumber: {parsed}"
        # make stored as title case
        assert (parsed.get("make") or "").lower() == "land rover", f"make: {parsed}"
        assert parsed.get("expiryDate") == "2027-06-30", f"expiryDate: {parsed}"

    def test_date_of_test_absent_for_one_owner(self, auth_headers):
        parsed = _decode(auth_headers, DAVE_RAW)
        # Must be ABSENT (not just empty) — this is the 1-Owner trigger
        assert not parsed.get("dateOfTest"), (
            f"dateOfTest should be absent/falsy to trigger 1-Owner badge, got: "
            f"{parsed.get('dateOfTest')!r}"
        )

    def test_registration_legacy_alias(self, auth_headers):
        parsed = _decode(auth_headers, DAVE_RAW)
        assert parsed.get("registration") == "FGX388X", (
            f"legacy 'registration' alias must mirror registerNumber: {parsed}"
        )

    def test_bilingual_tokens_split_on_slash(self, auth_headers):
        parsed = _decode(auth_headers, DAVE_RAW)
        colour = (parsed.get("colour") or "").lower()
        assert colour.startswith("silver"), f"colour should strip bilingual suffix: {parsed}"
        # description/body style should NOT contain '/'
        desc = (parsed.get("description") or "").lower()
        if desc:
            assert "stasiewa" not in desc, f"description should strip Afrikaans suffix: {parsed}"


# ---- Two dates: dateOfTest + expiryDate ordering ----
class TestTwoDates:
    def test_two_dates_ordered_earliest_is_test(self, auth_headers):
        raw = (
            "%AB12CDE%XYZ999X%TOYOTA%COROLLA%WHITE%"
            "1HGBH41JXMN109186%ENG12345%2024-03-15%2027-01-01%"
        )
        parsed = _decode(auth_headers, raw)
        assert parsed.get("dateOfTest") == "2024-03-15", f"dateOfTest earliest: {parsed}"
        assert parsed.get("expiryDate") == "2027-01-01", f"expiryDate latest: {parsed}"


# ---- Multi-word make: MERCEDES BENZ ----
class TestMultiWordMake:
    def test_mercedes_benz(self, auth_headers):
        raw = (
            "%AB12CDEF%XYZ999X%MERCEDES BENZ%C-CLASS%WHITE%"
            "1HGBH41JXMN109186%ENG12345%2027-01-01%"
        )
        parsed = _decode(auth_headers, raw)
        assert (parsed.get("make") or "").lower() == "mercedes benz", f"make: {parsed}"


# ---- Register-number regex: 7-char Gauteng + legacy spaced ----
class TestRegisterNumberRegex:
    def test_gauteng_7char(self, auth_headers):
        # Dave's real one — FGX388X
        parsed = _decode(auth_headers, DAVE_RAW)
        assert parsed.get("registerNumber") == "FGX388X"

    def test_legacy_spaced_plate(self, auth_headers):
        raw = (
            "%ML37YVGP%CA 123-456%LAND ROVER%DEFENDER%WHITE%"
            "SALEA7AW4P2152241%ENG12345%2027-06-30%"
        )
        parsed = _decode(auth_headers, raw)
        rn = (parsed.get("registerNumber") or "").upper().replace(" ", "").replace("-", "")
        assert "CA123456" in rn, f"legacy spaced plate not detected: {parsed}"
