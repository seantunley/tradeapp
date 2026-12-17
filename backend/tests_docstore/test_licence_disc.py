"""Licence-disc barcode parsing: the plate is licenseNumber and the eNaTIS register number is registerNumber,
for every province, matching the OCR path and the app. The photo decode: it reads a hard real-world photo, refuses
photos too large or not images before decoding, reads only PDF-417s that are discs, keeps to its time budget, and
decodes a bounded number of photos at once."""
import asyncio
import io
import os
import struct
import threading
import time
import zlib

import pytest
from fastapi import HTTPException

DISC = "%MVL1CC09%0157%4024T0B4%1%4024046J9YPK%CA123456%Hatchback%Volkswagen%Polo%White%WVWZZZ6RZEY000001%CZE123456%2026-10-31%"


def decoder():
    parse("")  # the app's environment
    import routes.licence_disc as ld
    return ld


def jpeg(img):
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=85)
    return buf.getvalue()


def code_photo(text, fmt):
    """`text` as a barcode, 4 px a module, on a plain 1200x900 photo."""
    import zxingcpp
    from PIL import Image
    code = Image.fromarray(zxingcpp.create_barcode(text, fmt).to_image(scale=4)).convert("RGB")
    photo = Image.new("RGB", (max(1200, code.width + 100), 900), (235, 235, 225))
    photo.paste(code, (50, 100))
    return jpeg(photo)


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


def test_photo_decode_reads_a_disc_at_any_angle():
    """#525: people photograph discs at any angle, and one real disc has its PDF-417 printed 10° off its text. The
    plain read takes only about 4° of tilt; turned every 4° (and zxing's own quarter turns), every tilt reads."""
    import io

    import zxingcpp
    from PIL import Image

    parse("")  # the app's environment, as above
    from routes.licence_disc import _decode_barcode

    text = "%MVL1CC09%0154%4024T0B4%1%4024048AAAAA%AB12CDGP%Pick-up / Bakkie%FORD%RANGER%White%AAAAAAAAAAAA00001%AA1AAA00001%2027-07-31%"
    code = Image.fromarray(zxingcpp.create_barcode(text, zxingcpp.BarcodeFormat.PDF417).to_image(scale=3)).convert("RGB")
    missed = []
    for tilt in (-11, 6, 17, -23, 30, -42, 100, 200, 313):
        photo = Image.new("RGB", (1600, 1600), (235, 235, 225))
        tilted = code.rotate(tilt, expand=True, resample=Image.BICUBIC, fillcolor=(235, 235, 225))
        photo.paste(tilted, ((1600 - tilted.width) // 2, (1600 - tilted.height) // 2))
        shot = jpeg(photo)
        if tilt == -11:
            assert zxingcpp.read_barcodes(Image.open(io.BytesIO(shot))) == []  # the plain read misses it
        if _decode_barcode(shot) != text:  # the production budget
            missed.append(tilt)
    assert missed == []


def test_a_tilted_barcode_is_levelled_by_its_own_angle():
    """#535: the photo's strongest edge directions are the barcode's, so turning back by one reads it at once,
    before the 4° turns; and the measurement always gives BAR_ANGLES angles, even for a blank photo."""
    import zxingcpp
    from PIL import Image

    parse("")  # the app's environment, as above
    from routes.licence_disc import BAR_ANGLES, _bar_angles, _decode_barcode

    text = "%MVL1CC09%0154%4024T0B4%1%4024048AAAAA%AB12CDGP%Pick-up / Bakkie%FORD%RANGER%White%AAAAAAAAAAAA00001%AA1AAA00001%2027-07-31%"
    code = Image.fromarray(zxingcpp.create_barcode(text, zxingcpp.BarcodeFormat.PDF417).to_image(scale=3)).convert("RGB")
    for tilt in (23, -31, 13):
        photo = Image.new("RGB", (1600, 1600), (235, 235, 225))
        tilted = code.rotate(tilt, expand=True, resample=Image.BICUBIC, fillcolor=(235, 235, 225))
        photo.paste(tilted, ((1600 - tilted.width) // 2, (1600 - tilted.height) // 2))
        info = {}
        assert _decode_barcode(jpeg(photo), info=info) == text, tilt  # the production budget
        assert info["pass"].startswith("aligned-"), (tilt, info["pass"])
    assert len(_bar_angles(Image.new("RGB", (400, 300), (200, 200, 200)))) == BAR_ANGLES


def test_a_small_off_centre_barcode_is_found_then_read():
    """#541: a disc small and off-centre in a busy, slightly soft 4000x3000 photo. Read whole (at most 2400 px) its
    bars are too thin, and it is outside the middle, so every view before #541 misses it. Found as the photo's
    busiest patch of fine edges, cropped and enlarged, it reads within the production budget. A blank photo has no
    such patch."""
    import random

    import zxingcpp
    from PIL import Image, ImageDraw, ImageFilter

    parse("")  # the app's environment, as above
    from routes.licence_disc import _barcode_regions, _decode_barcode, _load_photo

    rng = random.Random(4)
    photo = Image.new("RGB", (4000, 3000), (60, 64, 70))
    draw = ImageDraw.Draw(photo)
    for _ in range(40):  # a dashboard
        x, y = rng.randrange(4000), rng.randrange(3000)
        draw.rounded_rectangle((x, y, x + rng.randrange(150, 700), y + rng.randrange(100, 500)), radius=30,
                               fill=tuple(rng.randrange(40, 200) for _ in range(3)))
    code = Image.fromarray(zxingcpp.create_barcode(DISC, zxingcpp.BarcodeFormat.PDF417).to_image(scale=1)).convert("RGB")
    code = code.resize((340, code.height * 340 // code.width), Image.BILINEAR)
    disc = Image.new("RGB", (code.width + 60, code.height + 60), (235, 235, 225))
    disc.paste(code, (30, 30))
    photo.paste(disc, (3200 - disc.width, 2600 - disc.height))
    shot = jpeg(photo.filter(ImageFilter.GaussianBlur(1)))

    assert zxingcpp.read_barcodes(_load_photo(shot)) == []  # the photo as the reader works on it
    info = {}
    assert _decode_barcode(shot, info=info) == DISC  # the production budget
    assert info["pass"].startswith("found-"), info["pass"]
    assert _barcode_regions(Image.new("RGB", (400, 300), (200, 200, 200))) == []


def test_an_over_exposed_tilted_disc_reads_darkened():
    """#610: a phone photo through a windscreen, the disc washed out by the light (its grey levels lifted, so a thin
    bar's grey sits above the local average the binarizer cuts at), the barcode tilted 15° under a glare band. Every
    view misses it, in about half the budget; the same views darkened read it in the time that is left."""
    import zxingcpp
    from PIL import Image, ImageChops, ImageDraw, ImageFilter

    parse("")  # the app's environment, as above
    from routes.licence_disc import _decode_barcode

    code = Image.fromarray(zxingcpp.create_barcode(DISC, zxingcpp.BarcodeFormat.PDF417).to_image(scale=4)).convert("L")
    code = code.resize((340, code.height * 340 // code.width), Image.BOX)
    disc = Image.new("L", (460, code.height + 200), 235)
    disc.paste(code, (60, 100))
    photo = Image.new("L", (600, 1000), 90)
    turned = disc.rotate(15, expand=True, resample=Image.BICUBIC, fillcolor=90)
    photo.paste(turned, ((600 - turned.width) // 2, (1000 - turned.height) // 2))
    glare = Image.new("L", photo.size, 0)
    ImageDraw.Draw(glare).polygon([(0, 440), (600, 340), (600, 400), (0, 500)], fill=40)
    photo = ImageChops.add(photo.filter(ImageFilter.GaussianBlur(0.8)), glare.filter(ImageFilter.GaussianBlur(15)))
    shot = jpeg(photo.point([round(255 * (v / 255) ** (1 / 3)) for v in range(256)]).convert("RGB"))  # washed out

    info = {}
    assert _decode_barcode(shot, info=info) == DISC  # the production budget
    assert info["pass"].endswith("-darkened"), info["pass"]  # no view as it is read it


def decoy_photo(width):
    """A 2000x1500 photo with two patches of black and white specks in its corners, busier than any barcode (so the
    finder's first guess is wrong), and a disc `width` px wide, small in the middle."""
    import random

    import zxingcpp
    from PIL import Image, ImageDraw

    rng = random.Random(6)
    photo = Image.new("RGB", (2000, 1500), (60, 64, 70))
    draw = ImageDraw.Draw(photo)
    for x0, y0 in ((60, 60), (1500, 1100)):
        for y in range(y0, y0 + 300, 4):
            for x in range(x0, x0 + 400, 4):
                draw.rectangle((x, y, x + 3, y + 3), fill=(0, 0, 0) if rng.random() < 0.5 else (255, 255, 255))
    code = Image.fromarray(zxingcpp.create_barcode(DISC, zxingcpp.BarcodeFormat.PDF417).to_image(scale=1)).convert("RGB")
    code = code.resize((width, code.height * width // code.width), Image.BILINEAR)
    disc = Image.new("RGB", (code.width + 30, code.height + 30), (235, 235, 225))
    disc.paste(code, (15, 15))
    photo.paste(disc, ((2000 - disc.width) // 2, (1500 - disc.height) // 2))
    return photo


def test_a_wrong_guess_does_not_starve_the_older_rescues():
    """#541 review: when the busiest patch is not the barcode, its found views stop after FOUND_SHARE_S and the older
    rescues still run within the production budget: the disc small in the middle reads by the middle enlarged."""
    parse("")  # the app's environment, as above
    from routes.licence_disc import _barcode_regions, _decode_barcode, _load_photo

    shot = jpeg(decoy_photo(200))
    (x, y), *_ = _barcode_regions(_load_photo(shot))
    assert abs(x - 1000) > 300 or abs(y - 750) > 300  # the first guess is a decoy, not the disc
    info = {}
    assert _decode_barcode(shot, info=info) == DISC  # the production budget
    assert info["pass"] in ("middle", "sharpened", "middle-sharpened"), info["pass"]


def test_found_views_take_a_bounded_share_of_the_budget(monkeypatch):
    """#541 review, on a fake clock where every view takes 1/8 s and none reads: the views are tried in PASSES order,
    the first found area's stop after FOUND_SHARE_S, and the older rescues (middle … middle-turned--5) and then the
    4° turns still run before the 6 s budget ends."""
    ld = decoder()
    from PIL import Image

    photo = jpeg(decoy_photo(200).resize((800, 600), Image.BOX))  # small: the enlarged turns come too
    assert ld._barcode_regions(ld._load_photo(photo))  # a found area: its views are real, not stand-ins
    clock = [0.0]
    monkeypatch.setattr(ld.time, "monotonic", lambda: clock[0])
    step = 0.125
    share = int(ld.FOUND_SHARE_S / step)
    found1 = [p for p in ld.PASSES if p.startswith("found-1-")]
    expected = [p for p in ld.PASSES if p not in found1[share:]][:int(ld.DECODE_BUDGET_S / step)]
    assert "middle-turned--5" in expected and expected[-1].startswith("tilted-")

    def run(target):
        calls = [0]

        def read(view):
            clock[0] += step
            calls[0] += 1
            return "x" if calls[0] == target else None
        clock[0] = 0.0
        monkeypatch.setattr(ld, "_read_disc", read)
        info = {}
        got = ld._decode_barcode(photo, info=info)
        return calls[0], got and info["pass"]

    assert run(None) == (len(expected), None)  # every view tried within the budget, none after it
    first_found = expected.index("found-1-1-1")
    for i in (0, first_found - 1, first_found, first_found + share - 1, first_found + share, expected.index(
            "middle-turned--5"), len(expected) - 1):
        assert run(i + 1) == (i + 1, expected[i])


def test_a_very_narrow_photo_is_read_to_the_end(monkeypatch):
    """#541 review: a photo too narrow to look for the barcode in has no found areas, and every view still comes
    (stand-ins for the found ones), so the last view is reached and nothing raises."""
    ld = decoder()
    from PIL import Image

    for size in ((6, 1200), (1200, 6), (1, 900)):
        photo = jpeg(Image.new("RGB", size, (200, 200, 200)))
        assert ld._barcode_regions(ld._load_photo(photo)) == []
        calls = [0]

        def read(view):  # only the last view reads
            calls[0] += 1
            return "x" if calls[0] == len(ld.PASSES) else None
        monkeypatch.setattr(ld, "_read_disc", read)
        info = {}
        assert ld._decode_barcode(photo, 60, info) == "x", size
        assert info["pass"] == ld.PASSES[-1], size


def png_header(w, h):
    """Only a PNG's header and an empty image-data chunk: enough to know its size, nothing to decode."""
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr))
            + struct.pack(">I", 0) + b"IDAT" + struct.pack(">I", zlib.crc32(b"IDAT")))


def test_photo_too_large_or_not_an_image_is_refused_before_decoding():
    ld = decoder()
    for w, h in ((9000, 6000), (200_000, 200_000)):  # 54 MP; far past Pillow's own bomb limit
        with pytest.raises(HTTPException) as big:
            ld._decode_barcode(png_header(w, h))
        assert big.value.status_code == 413
    with pytest.raises(HTTPException) as junk:
        ld._decode_barcode(b"%PDF-1.4 not a photo")
    assert junk.value.status_code == 422
    with pytest.raises(HTTPException) as cut:  # a real header, no image data after it
        ld._decode_barcode(png_header(800, 600))
    assert cut.value.status_code == 422


def test_only_a_pdf417_that_is_a_disc_counts():
    import zxingcpp
    ld = decoder()
    assert ld._decode_barcode(code_photo(DISC, zxingcpp.BarcodeFormat.PDF417)) == DISC
    assert ld._decode_barcode(code_photo("HELLO, THIS IS NOT A LICENCE DISC", zxingcpp.BarcodeFormat.PDF417)) is None
    assert ld._decode_barcode(code_photo(DISC, zxingcpp.BarcodeFormat.QRCode)) is None  # a disc's text, but a QR code


def test_no_view_is_started_after_the_budget(monkeypatch):
    from PIL import Image
    ld = decoder()
    reads = []
    monkeypatch.setattr(ld, "_read_disc", lambda img: reads.append(img.size) or time.sleep(0.1))
    started = time.monotonic()
    assert ld._decode_barcode(jpeg(Image.new("RGB", (1000, 800), (200, 200, 200))), budget_s=0.25) is None
    assert time.monotonic() - started < 1.0
    assert 1 <= len(reads) <= 4  # of the 14 views a photo this size has


def test_a_bounded_number_of_photos_decode_at_once(monkeypatch):
    ld = decoder()
    monkeypatch.setattr(ld, "_slots", asyncio.Semaphore(1))
    monkeypatch.setattr(ld, "DECODE_WAIT_S", 0.2)
    gate = threading.Event()

    async def go():
        first = asyncio.ensure_future(ld._in_decoder(gate.wait, 5))
        await asyncio.sleep(0.05)
        with pytest.raises(HTTPException) as busy:  # no slot within the wait
            await ld._in_decoder(lambda: "second")
        assert busy.value.status_code == 503
        monkeypatch.setattr(ld, "DECODE_QUEUE", 0)
        with pytest.raises(HTTPException) as queue_full:  # turned away at once
            await ld._in_decoder(lambda: "third")
        assert queue_full.value.status_code == 503
        monkeypatch.setattr(ld, "DECODE_QUEUE", 6)
        gate.set()
        assert await first is True
        assert await ld._in_decoder(lambda: "free again") == "free again"

    asyncio.run(go())


def test_upload_conversion_and_barcode_share_a_decoder_slot(monkeypatch):
    from types import SimpleNamespace
    ld = decoder()
    owner = threading.get_ident()
    seen = []

    def read(photo):
        assert photo == b"test" and threading.get_ident() != owner
        seen.append(photo)
        return DISC

    monkeypatch.setattr(ld, "_decode_barcode", read)
    monkeypatch.setattr(ld, "GEMINI_ENABLED", False)
    upload = SimpleNamespace(raw=None, image_base64="data:image/jpeg;base64,dGVzdA==")
    result = asyncio.run(ld.decode_license_disk(upload, {}))
    assert result["raw"] == DISC and seen == [b"test"]

    # A saturated queue is rejected before even attempting base64 conversion.
    upload.image_base64 = "a"
    monkeypatch.setattr(ld, "DECODE_QUEUE", 0)
    with pytest.raises(HTTPException) as busy:
        asyncio.run(ld.decode_license_disk(upload, {}))
    assert busy.value.status_code == 503
    with pytest.raises(HTTPException) as invalid:
        ld._decode_upload("a", read)
    assert invalid.value.status_code == 400
