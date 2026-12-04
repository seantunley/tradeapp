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


def test_photo_decode_reads_a_small_crooked_blurred_noisy_disc():
    """A phone photo as the server gets it: 4000x3000 JPEG, the disc small, turned 7°, grainy and a little soft.
    The plain read misses it; the extra passes (middle enlarged, turned back) read it."""
    import io
    import random

    import zxingcpp
    from PIL import Image, ImageChops, ImageFilter

    parse("")  # the app's environment, as above
    from routes.licence_disc import _decode_barcode

    text = "%MVL1CC09%0157%4024T0B4%1%4024046J9YPK%CA123456%Hatchback%Volkswagen%Polo%White%WVWZZZ6RZEY000001%CZE123456%2026-10-31%"
    code = Image.fromarray(zxingcpp.create_barcode(text, zxingcpp.BarcodeFormat.PDF417).to_image(scale=1)).convert("RGB")
    code = code.resize((525, code.height * 525 // code.width), Image.BILINEAR)
    disc = Image.new("RGB", (code.width + 80, code.height + 80), (235, 235, 225))
    disc.paste(code, (40, 40))
    rng = random.Random(7)
    grain = Image.frombytes("L", disc.size, bytes(rng.randrange(256) for _ in range(disc.width * disc.height))).convert("RGB")
    disc = ImageChops.add(ImageChops.subtract(disc, grain.point(lambda v: v * 60 // 255)), grain.point(lambda v: v * 60 // 510))
    photo = Image.new("RGB", (4000, 3000), (170, 175, 165))
    photo.paste(disc.rotate(7, expand=True, resample=Image.BILINEAR, fillcolor=(170, 175, 165)), (1700, 1300))
    buf = io.BytesIO()
    photo.filter(ImageFilter.GaussianBlur(1.5)).save(buf, "JPEG", quality=85)

    assert zxingcpp.read_barcodes(Image.open(io.BytesIO(buf.getvalue()))) == []
    assert _decode_barcode(buf.getvalue()) == text
