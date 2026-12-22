"""#656: the ownership order sends the car's number plate ("Licence no.", the Registration field), never the vehicle
register number printed beside it on the disc. The owner's Polo: plate DWAGAGP (personalised, no digits), register
number HNL275K."""
import asyncio
import base64

from core import licence_disc_parser as ldp
from services import kredo_support as ks

VIN = "AAVZZZAWZKU063361"


def _disc(plate: str, register: str) -> str:
    """A disc barcode string in the exact standard layout (core.licence_disc_parser)."""
    f = [""] * ldp.FIELD_COUNT
    f[1] = ldp.HEADER
    f[ldp.POSITIONS["discNumber"]] = "4024048F2T46"
    f[ldp.POSITIONS["licenseNumber"]] = plate
    f[ldp.POSITIONS["registerNumber"]] = register
    f[ldp.POSITIONS["make"]] = "VOLKSWAGEN"
    f[ldp.POSITIONS["vin"]] = VIN
    f[ldp.POSITIONS["expiryDate"]] = "2027-01-31"
    return "%".join(f)


def test_the_registration_field_comes_first_even_over_a_wrong_plate_saved_before():
    assert ks._extract_plate_from_license_disk({"license_number": "DWAGAGP", "license_plate": "HNL275K"}) == "DWAGAGP"


def test_the_barcode_gives_the_plate_never_the_register_number():
    assert ks._extract_plate_from_license_disk({"license_disk_data": _disc("DWAGAGP", "HNL275K")}) == "DWAGAGP"
    assert ks._extract_plate_from_license_disk({"license_disk_data": _disc("", "HNL275K")}) is None  # no plate: none


def test_a_read_plate_is_plate_shaped_and_not_the_register_number():
    assert ks._read_plate("DWAGAGP", "HNL275K") == "DWAGAGP"   # personalised, no digits
    assert ks._read_plate("CA 123-456") == "CA123-456"
    assert ks._read_plate("ML37YVGP") == "ML37YVGP"
    assert ks._read_plate("HNL275K") is None                  # shaped like a register number
    assert ks._read_plate("XY12ZZGP", "XY12ZZGP") is None     # the same as the register number read
    assert ks._read_plate("REGISTRATION") is None             # a misread word


def _photo(text: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(text).decode()


def _decoder(monkeypatch, answers):
    """The scanner's decoder, answering `answers` in turn (an exception is raised). Returns what it was given."""
    from routes import licence_disc
    given, left = [], iter(answers)

    async def decode(req, current):
        given.append(req.image_base64)
        answer = next(left)
        if isinstance(answer, Exception):
            raise answer
        return answer
    monkeypatch.setattr(licence_disc, "decode_license_disk", decode)
    monkeypatch.setattr(ks, "_NO_PLATE", {})
    return given


def _no_fetch(monkeypatch):
    import httpx

    async def send(self, request, **k):
        raise AssertionError("nothing may be fetched")
    monkeypatch.setattr(httpx.AsyncClient, "send", send)


def _reread(photo):
    return asyncio.run(ks._ocr_plate_from_disk_photo(photo))


PLATE = {"parsed": {"licenseNumber": "DWAGAGP", "registerNumber": "HNL275K", "registration": "HNL275K"}}
REGISTER_ONLY = {"parsed": {"licenseNumber": None, "registerNumber": "HNL275K", "registration": "HNL275K"}}


def test_the_stored_photo_itself_is_read_and_gives_the_plate_not_the_register_number(monkeypatch):
    """#1459 (B1): the stored photo is image data. It was treated as an address to download, so it was never read."""
    _no_fetch(monkeypatch)
    given = _decoder(monkeypatch, [REGISTER_ONLY, PLATE, PLATE])
    first, second, bare = _photo(b"one"), _photo(b"two"), base64.b64encode(b"three").decode()
    assert [_reread(p) for p in (first, second, bare)] == [None, "DWAGAGP", "DWAGAGP"]
    assert given == [first, second, bare]  # as stored: the decoder takes both forms


def test_a_real_disc_barcode_in_the_stored_photo_is_read_by_the_real_decoder(monkeypatch):
    import io

    import zxingcpp
    from PIL import Image
    _no_fetch(monkeypatch)
    monkeypatch.setattr(ks, "_NO_PLATE", {})
    from routes import licence_disc

    async def no_top_up(*a, **k):
        return None
    monkeypatch.setattr(licence_disc, "_register_number", no_top_up)
    text = _disc("DWAGAGP", "HNL275K")
    code = Image.fromarray(zxingcpp.create_barcode(text, zxingcpp.BarcodeFormat.PDF417).to_image(scale=3)).convert("RGB")
    page = Image.new("RGB", (code.width + 200, code.height + 200), "white")
    page.paste(code, (100, 100))
    out = io.BytesIO()
    page.save(out, "JPEG", quality=95)
    assert _reread(_photo(out.getvalue())) == "DWAGAGP"


def test_a_photo_without_a_plate_is_paid_for_once_and_a_failed_reader_is_tried_again(monkeypatch):
    from fastapi import HTTPException

    from routes import licence_disc
    _no_fetch(monkeypatch)
    unreadable = HTTPException(422, "Could not read the license disc.")
    down, slow = HTTPException(422, licence_disc.TEXT_READER_FAILED), HTTPException(503, licence_disc.TEXT_READER_SLOW)
    given = _decoder(monkeypatch, [REGISTER_ONLY, unreadable, down, slow, RuntimeError("x"), PLATE])
    a, b, c = _photo(b"a"), _photo(b"b"), _photo(b"c")
    assert [_reread(p) for p in (a, a, b, b)] == [None] * 4
    assert given == [a, b]
    assert [_reread(c) for _ in range(4)] == [None, None, None, "DWAGAGP"]
    monkeypatch.setattr(ks, "_NO_PLATE_MAX", 2)
    for n in range(4):
        ks._no_plate(str(n))
    assert list(ks._NO_PLATE) == ["2", "3"]  # bounded, oldest first out


def test_a_stored_link_is_fetched_only_from_our_own_image_host(monkeypatch):
    import httpx
    given, asked = _decoder(monkeypatch, [PLATE]), []

    async def send(self, request, **k):
        asked.append(str(request.url))
        return httpx.Response(200, content=b"jpeg", request=request)
    monkeypatch.setattr(httpx.AsyncClient, "send", send)
    monkeypatch.setenv("IMAGE_URL_HOSTS", "photos.example")
    for link in ("http://photos.example/d.jpg", "https://other.example/d.jpg", "https://169.254.169.254/latest", "file:///etc/passwd"):
        assert _reread(link) is None
    assert asked == [] and given == []
    assert _reread("https://photos.example/d.jpg") == "DWAGAGP"
    assert asked == ["https://photos.example/d.jpg"] and given == [base64.b64encode(b"jpeg").decode()]


def test_a_wrong_plate_saved_before_never_beats_the_barcode_and_is_never_sent_alone():
    """#657 review: the old re-read saved the register number as `license_plate`. With the barcode, its plate wins;
    without it, the register-shaped value is refused (no paid order on it). A blank field never hides the next."""
    disc = _disc("DWAGAGP", "HNL275K")
    assert ks._extract_plate_from_license_disk({"license_plate": "HNL275K", "license_disk_data": disc}) == "DWAGAGP"
    assert ks._extract_plate_from_license_disk({"license_plate": "HNL275K"}) is None
    assert ks._extract_plate_from_license_disk({"license_number": "  ", "license_plate": "CA 123456"}) == "CA123456"
    # Registration as the dealer kept it counts even when register-like, unless it is the disc's own register number.
    assert ks._extract_plate_from_license_disk({"license_number": "BBB123T"}) == "BBB123T"
    assert ks._extract_plate_from_license_disk({"license_number": "HNL275K", "license_disk_data": disc}) == "DWAGAGP"


def test_the_order_sends_the_plate_and_refuses_without_one(monkeypatch):
    """The order endpoint itself (#657 review): the projection reads Registration, the supplier gets the plate, and a
    car with only the register number gets no supplier call at all."""
    from test_api_core import auth, run

    from routes import cartrust
    sent = []

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            sent.append(kw["registration_number"])
            return {"client_guid": f"g-{len(sent)}"}

    async def no_plate(_photo):
        return None
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    monkeypatch.setattr(cartrust, "_ocr_plate_from_disk_photo", no_plate)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "vin": VIN}
        await db.submissions.insert_many([
            {**car, "id": "kept", "license_number": "DWAGAGP", "license_plate": "HNL275K"},
            {**car, "id": "barcode", "license_plate": "HNL275K", "license_disk_data": _disc("DWAGAGP", "HNL275K")},
            {**car, "id": "register-only", "license_plate": "HNL275K"}])
        b = auth(tokens["b"])
        return [(await api.post("/api/kredo/cartrust/order", headers=b, json={"submission_id": s})).status_code
                for s in ("kept", "barcode", "register-only")]

    codes = run(monkeypatch, scenario)
    assert codes == [200, 200, 400]
    assert sent == ["DWAGAGP", "DWAGAGP"]  # the register-only car never reached the supplier
