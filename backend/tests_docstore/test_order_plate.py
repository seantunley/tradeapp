"""#656: the ownership order sends the car's number plate ("Licence no.", the Registration field), never the vehicle
register number printed beside it on the disc. The owner's Polo: plate DWAGAGP (personalised, no digits), register
number HNL275K."""
import asyncio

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


def test_the_photo_reread_takes_the_plate_not_the_legacy_registration_alias(monkeypatch):
    import httpx

    from routes import licence_disc

    class Reply:
        status_code, content = 200, b"jpeg"

    class Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url):
            return Reply()

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    answers = iter([{"parsed": {"licenseNumber": None, "registerNumber": "HNL275K", "registration": "HNL275K"}},
                    {"parsed": {"licenseNumber": "DWAGAGP", "registerNumber": "HNL275K", "registration": "HNL275K"}}])

    async def decode(req, current):
        return next(answers)
    monkeypatch.setattr(licence_disc, "decode_license_disk", decode)
    got = [asyncio.run(ks._ocr_plate_from_disk_photo("https://photos.example/disc.jpg")) for _ in range(2)]
    assert got == [None, "DWAGAGP"]  # only the register number read: nothing is sent
