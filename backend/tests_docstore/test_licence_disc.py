"""Licence-disc barcode parsing: the plate is licenseNumber and the eNaTIS register number is registerNumber,
for every province, matching the OCR path and the app."""
import os


def parse(raw):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    import server
    return server._parse_license_disk_string(raw)


def test_gauteng_disc():
    d = parse("%MVL1CC24%ML37YVGP%FGX388X%Sedan%BMW%320I%White / Wit%WBA8E36070NU12345%N20B20A123%2024-01-01%2025-01-31%")
    assert (d["licenseNumber"], d["registerNumber"], d["make"], d["engineNo"]) == ("ML37YVGP", "FGX388X", "BMW", "N20B20A123")
    assert (d["dateOfTest"], d["expiryDate"]) == ("2024-01-01", "2025-01-31")


def test_other_provinces_plate_is_the_licence_number():
    wc = parse("%CA 123-456%FGX388X%VW%POLO%WVWZZZ6RZEY012345%2025-02-28%")
    kzn = parse("%BMW%X5%ND 12345%WBA8E36070NU12345%N20B20A123%2025-02-28%")
    assert (wc["licenseNumber"], wc["registerNumber"], wc["make"]) == ("CA 123-456", "FGX388X", "VW")
    assert "engineNo" not in wc  # the expiry date after the VIN is not an engine number
    assert kzn["licenseNumber"] == "ND 12345" and kzn["model"] == "X5"
