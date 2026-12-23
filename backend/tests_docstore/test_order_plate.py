"""#656: the ownership order sends the car's number plate ("Licence no.", the Registration field), never the vehicle
register number printed beside it on the disc. The owner's Polo: plate DWAGAGP (personalised, no digits), register
number HNL275K."""
import asyncio
import base64

import pytest
from fastapi import HTTPException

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


def _reread(photo, vin=VIN):
    return asyncio.run(ks._ocr_plate_from_disk_photo(photo, vin))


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

    async def no_plate(_photo, _vin):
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


OTHER_VIN = "WVWZZZ1KZAW000001"


def test_a_disc_of_another_car_gives_no_plate_and_is_paid_for_once(monkeypatch):
    """PR 1464 review: the VIN the decoder read beside the plate was thrown away."""
    import pytest
    _no_fetch(monkeypatch)
    other = {"parsed": {**PLATE["parsed"], "vin": OTHER_VIN}}
    given = _decoder(monkeypatch, [other, other, {"parsed": {**PLATE["parsed"], "vin": " aavzzz awzku063361 "}},
                                   {"parsed": {**PLATE["parsed"], "vin": "AAVZZZAW"}}])
    for _ in range(2):
        with pytest.raises(ks.OtherCarsDisc):
            _reread(_photo(b"other"))
    assert len(given) == 1
    assert _reread(_photo(b"other"), OTHER_VIN) == "DWAGAGP"  # the car's VIN was corrected to the disc's
    assert _reread(_photo(b"own")) == "DWAGAGP"               # the same VIN, however it is written
    assert _reread(_photo(b"part of a VIN")) == "DWAGAGP"     # no verdict


def test_the_order_checks_the_discs_vin_before_it_saves_a_plate_or_calls_the_supplier(monkeypatch):
    """PR 1464 review, through the order endpoint: the disc's VIN is this car's, another car's, or not read."""
    from test_api_core import auth, run

    from routes import cartrust
    sent = []

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            sent.append((kw["vin"], kw["registration_number"]))
            return {"client_guid": f"g-{len(sent)}"}
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    discs = {"own": VIN, "other": OTHER_VIN, "unread": None}
    given = _decoder(monkeypatch, [{"parsed": {"licenseNumber": f"CA{n}", "vin": v}} for n, v in enumerate(discs.values())])

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            {"id": name, "dealership_id": "DB", "dealer_id": "ub", "status": "priced", "vin": VIN, "license_plate": "HNL275K",
             "license_disk_photo": _photo(name.encode())} for name in discs])
        answers = [await api.post("/api/kredo/cartrust/order", headers=auth(tokens["b"]), json={"submission_id": name})
                   for name in (*discs, "other")]
        rows = {r["id"]: r for r in await db.submissions.find({}, {"_id": 0}).to_list(None)}
        return answers, rows

    answers, rows = run(monkeypatch, scenario)
    assert [a.status_code for a in answers] == [200, 400, 200, 400] and len(given) == 3  # the second try costs nothing
    assert answers[1].json()["detail"] == answers[3].json()["detail"] == cartrust.OTHER_CARS_DISC
    assert sent == [(VIN, "CA0"), (VIN, "CA2")]
    assert {name: rows[name]["license_plate"] for name in discs} == {"own": "CA0", "other": "HNL275K", "unread": "CA2"}
    assert not (rows["other"].get("reports") or {}).get("kredo_cartrust")  # nothing pending: it can be ordered later


def test_the_real_decoder_keeps_a_vin_read_with_spaces_so_another_cars_disc_is_refused(monkeypatch):
    """PR 1464 second review: the text reader wrote the VIN with a space, the decoder dropped it as malformed, and with
    an engine number read the disc then passed as one without a VIN. Only the text reader itself is stubbed here."""
    import io
    import json

    from PIL import Image
    from test_api_core import auth, run

    from routes import cartrust, licence_disc
    monkeypatch.setattr(ks, "_NO_PLATE", {})
    monkeypatch.setattr(licence_disc, "GEMINI_ENABLED", True)

    def spaced(vin):
        return f"{vin[:8]} {vin[8:]}"
    discs = {"own": VIN, "own-spaced": spaced(VIN), "own-lower": f" {spaced(VIN.lower())}\n",
             "other": OTHER_VIN, "other-spaced": spaced(OTHER_VIN), "other-groups": " ".join(OTHER_VIN)}
    sent, reads, left = [], [], iter(discs.values())

    async def read_text(*a, **k):
        reads.append(next(left))
        return json.dumps({"vin": reads[-1], "engineNo": "CAX123456", "licenseNumber": "CA123456", "registerNumber": None})
    monkeypatch.setattr(licence_disc, "_read_text", read_text)

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            sent.append((kw["vin"], kw["registration_number"]))
            return {"client_guid": f"g-{len(sent)}"}
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())

    def photo(n):
        out = io.BytesIO()
        Image.new("RGB", (300, 300), (200, 200, 200 + n)).save(out, "JPEG")
        return _photo(out.getvalue())

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            {"id": name, "dealership_id": "DB", "dealer_id": "ub", "status": "priced", "vin": VIN, "license_plate": "HNL275K",
             "license_disk_photo": photo(n)} for n, name in enumerate(discs)])
        answers = {name: await api.post("/api/kredo/cartrust/order", headers=auth(tokens["b"]), json={"submission_id": name})
                   for name in discs}
        return answers, await db.submissions.find({}, {"_id": 0}).to_list(None)

    answers, rows = run(monkeypatch, scenario)
    assert reads == list(discs.values())  # the real decoder ran for every photo
    own = [name for name in discs if name.startswith("own")]
    assert {name: a.status_code for name, a in answers.items()} == {n: 200 if n in own else 400 for n in discs}
    assert all(answers[n].json()["detail"] == cartrust.OTHER_CARS_DISC for n in discs if n not in own)
    assert sent == [(VIN, "CA123456")] * len(own)  # nothing sent on a mismatch, and nothing written
    saved = {r["id"]: r for r in rows if r["id"] in discs}
    assert {n: r["license_plate"] for n, r in saved.items()} == {n: "CA123456" if n in own else "HNL275K" for n in discs}
    assert not any((r.get("reports") or {}).get("kredo_cartrust") for n, r in saved.items() if n not in own)


def test_the_barcode_text_of_another_car_gives_the_order_no_plate():
    """#1493: with the car's VIN given, text holding another whole VIN is refused, whatever plate would come from it."""
    import pytest
    text = _disc("DWAGAGP", "HNL275K")
    read = ks._extract_plate_from_license_disk
    for sub in ({"license_disk_data": text}, {"license_disk_data": text, "license_plate": "CA123456"},
                {"license_disk_data": text, "license_number": "HNL275K"},  # the other car's register number
                {"license_disk_data": f"%{OTHER_VIN}%ML37YVGP%"}):         # not the standard layout
        with pytest.raises(ks.OtherCarsDisc):
            read(sub, "WVWZZZ1KZAW000002")
    assert read({"license_disk_data": text}, " aavzzz awzku063361 ") == "DWAGAGP"               # the same VIN, however written
    assert read({"license_disk_data": text, "license_number": "CA 1"}, OTHER_VIN) == "CA1"      # Registration wins
    assert read({"license_disk_data": "%ML37YVGP%AAVZZZAW%"}, OTHER_VIN) == "ML37YVGP"          # part of a VIN: no verdict
    assert read({"license_disk_data": text}) == "DWAGAGP"                                       # lists and pages: as before


def test_the_order_checks_the_vin_in_the_saved_barcode_text(monkeypatch):
    """#1493, through the order endpoint: the text's VIN is this car's, another car's, or not there. The other car's
    text stops the order before its photo is read, anything is saved or the supplier is called."""
    from test_api_core import auth, run

    from routes import cartrust
    sent = []

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            sent.append((kw["vin"], kw["registration_number"]))
            return {"client_guid": f"g-{len(sent)}"}
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    given = _decoder(monkeypatch, [])
    text = _disc("DWAGAGP", "HNL275K")
    cars = {"own": {"vin": VIN, "license_disk_data": text},
            "other": {"vin": OTHER_VIN, "license_disk_data": text, "license_disk_photo": _photo(b"disc")},
            "typed": {"vin": OTHER_VIN, "license_disk_data": text, "license_number": "CA123456"},
            "no-vin": {"vin": OTHER_VIN, "license_disk_data": "%ML37YVGP%AAVZZZAW%"}}

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": name, "dealership_id": "DB", "dealer_id": "ub", "status": "priced", **car}
                                          for name, car in cars.items()])
        answers = {name: await api.post("/api/kredo/cartrust/order", headers=auth(tokens["b"]), json={"submission_id": name})
                   for name in cars}
        return answers, await db.submissions.find_one({"id": "other"}, {"_id": 0})

    answers, other = run(monkeypatch, scenario)
    assert {name: a.status_code for name, a in answers.items()} == {"own": 200, "other": 400, "typed": 200, "no-vin": 200}
    assert answers["other"].json()["detail"] == cartrust.OTHER_CARS_DISC
    assert sent == [(VIN, "DWAGAGP"), (OTHER_VIN, "CA123456"), (OTHER_VIN, "ML37YVGP")] and given == []
    assert "license_plate" not in other
    assert not (other.get("reports") or {}).get("kredo_cartrust")  # nothing pending: it can be ordered later


def _spaced(text: str) -> str:
    return text.replace(VIN, f"{VIN[:6]} {VIN[6:]}")


def test_a_registration_copied_from_another_cars_disc_or_a_spaced_vin_stops_the_order(monkeypatch):
    """PR 1494 review. The app fills Registration in from the scan, so after only the VIN is corrected it still holds
    the other car's plate. And the parser drops a VIN written with a space, which hid the mismatch."""
    from test_api_core import auth, run

    from routes import cartrust
    sent = []

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            sent.append((kw["vin"], kw["registration_number"]))
            return {"client_guid": f"g-{len(sent)}"}
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    given = _decoder(monkeypatch, [])
    text = _disc("ML37YVGP", "HNL275K")
    dashed = _disc("CA 123-456", "HNL275K")
    refused = {"copied": {"license_disk_data": text, "license_number": "ML37YVGP"},
               "copied-dash": {"license_disk_data": dashed, "license_number": "CA123456"},
               "copied-spaced": {"license_disk_data": _spaced(text), "license_number": "ml37 yv gp"},
               "copied-other-layout": {"license_disk_data": f"%{VIN}%DWAGAGP%", "license_number": "DWAGAGP"},
               "spaced": {"license_disk_data": _spaced(text)},
               "spaced-saved-plate": {"license_disk_data": _spaced(text), "license_plate": "ML37YVGP"},
               "spaced-other-layout": {"license_disk_data": _spaced(f"%{VIN}%ML37YVGP%")}}
    refused = {name: {**car, "vin": OTHER_VIN, "license_disk_photo": _photo(b"disc")} for name, car in refused.items()}
    placed = {"corrected": {"vin": OTHER_VIN, "license_disk_data": _spaced(text), "license_number": "CA987654"},
              "own-copied": {"vin": VIN, "license_disk_data": text, "license_number": "ML37YVGP"},
              "own-spaced": {"vin": VIN, "license_disk_data": _spaced(text)},
              "part": {"vin": OTHER_VIN, "license_disk_data": text.replace(VIN, "AAVZZZ AWZKU")}}

    async def before_send():
        raise AssertionError("nothing may be dispatched")
    for name, car in refused.items():
        with pytest.raises(HTTPException) as refusal:
            asyncio.run(cartrust._kredo_order({}, {"id": name, **car}, OTHER_VIN, before_send))
        assert refusal.value.status_code == 400 and refusal.value.detail == cartrust.OTHER_CARS_DISC

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": name, "dealership_id": "DB", "dealer_id": "ub", "status": "priced", **car}
                                          for name, car in (refused | placed).items()])
        codes = {name: (await api.post("/api/kredo/cartrust/order", headers=auth(tokens["b"]), json={"submission_id": name}))
                 .status_code for name in refused | placed}
        return codes, {r["id"]: r for r in await db.submissions.find({}, {"_id": 0}).to_list(None)}

    codes, rows = run(monkeypatch, scenario)
    assert codes == {**dict.fromkeys(refused, 400), **dict.fromkeys(placed, 200)}
    assert sent == [(OTHER_VIN, "CA987654"), (VIN, "ML37YVGP"), (VIN, "ML37YVGP"), (OTHER_VIN, "ML37YVGP")]
    assert given == []  # no photo was read
    for name, car in refused.items():
        assert rows[name].get("license_plate") == car.get("license_plate")
        assert not (rows[name].get("reports") or {}).get("kredo_cartrust")
