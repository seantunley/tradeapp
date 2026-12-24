"""The licence disc's AI text reader: its model comes from the AI settings (#260) and a model the provider refuses
says "text reading unavailable", logged once; the register-number top-up uses the shrunken photo and is time-boxed
(#267); a text-read VIN is flagged for confirmation and its maker code checked against the make (#266)."""
import asyncio
import base64
import io
import time

import pytest
from fastapi import HTTPException

from test_api_core import URL, run
from test_licence_disc import decoder, jpeg


def photo():
    from PIL import Image
    return base64.b64encode(jpeg(Image.new("RGB", (4000, 3000), (200, 200, 200)))).decode()


def decode(ld, **payload):
    from core.licence_disc_parser import LicenseDiskDecodeRequest
    return ld.decode_license_disk(LicenseDiskDecodeRequest(**payload), {"id": "ua", "role": "dealer"})


def reader(monkeypatch, ld, answer, model="m-test"):
    """The text reader answers with `answer(chat, message)`; the barcode read finds nothing."""
    import llm_compat
    from services import ai_settings

    async def fixed():
        return model

    monkeypatch.setattr(ai_settings, "vision_model", fixed)
    monkeypatch.setattr(ld, "GEMINI_ENABLED", True)
    monkeypatch.setattr(llm_compat.LlmChat, "send_message", answer)


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_model_from_settings_and_a_refused_model_says_unavailable(monkeypatch):
    from google.genai import errors

    import llm_compat
    ld = decoder()
    from services import ai_settings
    monkeypatch.setattr(ld, "GEMINI_ENABLED", True)
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: None)
    monkeypatch.setattr(ld, "_reported_models", set())
    logged, asked = [], []
    monkeypatch.setattr(ld.logger, "error", lambda *a: logged.append(a))

    async def gone(chat, message):
        asked.append(chat.model)
        raise errors.ClientError(404, {"error": {"code": 404, "message": "model not found", "status": "NOT_FOUND"}})

    monkeypatch.setattr(llm_compat.LlmChat, "send_message", gone)

    async def scenario(api, tokens, db):
        monkeypatch.delenv("GEMINI_MODEL", raising=False)
        default = await ai_settings.vision_model()
        monkeypatch.setenv("GEMINI_MODEL", "gemini-from-env")
        from_env = await ai_settings.vision_model()
        await ai_settings.save({"models": {**(await ai_settings.load())["models"], "gemini": "gemini-from-settings"}})
        refused = []
        for _ in range(2):
            with pytest.raises(HTTPException) as e:
                await decode(ld, image_base64=photo())
            refused.append(e.value)
        return default, from_env, refused

    default, from_env, refused = run(monkeypatch, scenario)
    assert (default, from_env) == (ai_settings.VISION_DEFAULT_MODEL, "gemini-from-env")
    assert asked == ["gemini-from-settings"] * 2
    assert all(e.status_code == 422 and e.detail == ld.TEXT_READER_OFF for e in refused)  # not "bad photo"
    assert len(logged) == 1 and "gemini-from-settings" in logged[0] and 404 in logged[0]  # once per model


def test_register_top_up_uses_the_shrunken_photo_and_is_time_boxed(monkeypatch):
    from PIL import Image
    ld = decoder()
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: "%raw%")
    monkeypatch.setattr(ld, "_parse_license_disk_string", lambda raw: {"vin": "AHTFR22G406012345"})
    sizes = []

    async def quick(chat, message):
        sizes.append(Image.open(io.BytesIO(base64.b64decode(message.file_contents[0].image_base64))).size)
        return '{"registerNumber": "fgx388x"}'

    reader(monkeypatch, ld, quick)
    out = asyncio.run(decode(ld, image_base64=photo()))
    assert out["parsed"]["registerNumber"] == "FGX388X" and out["source"] == "barcode"
    assert sizes == [(1600, 1200)]  # not the 4000x3000 photo

    async def slow(chat, message):
        await asyncio.sleep(5)
        return '{"registerNumber": "LATE1"}'

    reader(monkeypatch, ld, slow)
    monkeypatch.setattr(ld, "TOPUP_TIMEOUT_S", 0.3)
    started = time.monotonic()
    out = asyncio.run(decode(ld, image_base64=photo()))
    assert time.monotonic() - started < 2.5
    assert out["parsed"] == {"vin": "AHTFR22G406012345"} and out["source"] == "barcode"


def test_a_register_number_must_look_like_one_and_never_be_the_plate(monkeypatch):
    ld = decoder()
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: "%raw%")
    monkeypatch.setattr(ld, "_parse_license_disk_string", lambda raw: {"vin": "AHTFR22G406012345", "licenseNumber": "ABC123D"})
    prompts = []

    def answering(value):
        async def answer(chat, message):
            prompts.append(message.text)
            return '{"registerNumber": "%s"}' % value
        return answer

    for value, kept in (("fgx 388x", "FGX388X"), ("ABC 123D", None), ("ML37YVGP", None), ("12", None)):
        reader(monkeypatch, ld, answering(value))
        assert asyncio.run(decode(ld, image_base64=photo()))["parsed"].get("registerNumber") == kept, value
    assert "NOT the registration plate" in prompts[0] and "printed plate" not in prompts[0]

    # The main text path: the plate copied into the register number is dropped; the legacy name is accepted.
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: None)
    for fields, kept in (('"licenseNumber": "ML37YVGP", "registerNumber": "ML37YVGP"', None),
                         ('"licenseNumber": "ML37YVGP", "registration": "fgx388x"', "FGX388X")):
        async def answer(chat, message, fields=fields):
            return '{"vin": "AHTFR22G406012345", %s}' % fields
        reader(monkeypatch, ld, answer)
        parsed = asyncio.run(decode(ld, image_base64=photo()))["parsed"]
        assert (parsed.get("registerNumber"), parsed.get("registration")) == (kept, kept)
        assert parsed["licenseNumber"] == "ML37YVGP"


def test_the_text_read_is_bounded_and_never_logs_what_it_read(monkeypatch):
    ld = decoder()
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: None)

    async def slow(chat, message):
        await asyncio.sleep(5)

    reader(monkeypatch, ld, slow)
    monkeypatch.setattr(ld, "OCR_TIMEOUT_S", 0.3)
    started = time.monotonic()
    with pytest.raises(HTTPException) as late:
        asyncio.run(decode(ld, image_base64=photo()))
    assert time.monotonic() - started < 2.5
    assert late.value.status_code == 503 and late.value.detail == ld.TEXT_READER_SLOW

    monkeypatch.setattr(ld, "OCR_TIMEOUT_S", 20.0)
    monkeypatch.setattr(ld, "_ai_slots", asyncio.Semaphore(0))  # every turn taken
    monkeypatch.setattr(ld, "DECODE_WAIT_S", 0.1)
    with pytest.raises(HTTPException) as busy:
        asyncio.run(decode(ld, image_base64=photo()))
    assert busy.value.status_code == 503 and "busy" in busy.value.detail
    monkeypatch.setattr(ld, "_ai_slots", asyncio.Semaphore(1))

    async def prose(chat, message):
        return "The VIN is AHTFR22G406012345 and the plate ML37YVGP"

    logged = []
    monkeypatch.setattr(ld.logger, "warning", lambda *a: logged.append(a))
    reader(monkeypatch, ld, prose)
    with pytest.raises(HTTPException) as bad:
        asyncio.run(decode(ld, image_base64=photo()))
    assert bad.value.status_code == 422
    assert logged and not any("AHTFR22G406012345" in str(a) or "ML37YVGP" in str(a) for a in logged)


def test_the_time_limit_holds_when_it_ends_while_the_read_takes_its_turn(monkeypatch):
    """asyncio.wait_for inside the time limit dropped it on Python 3.11 when both ended together (#1456): the dealer
    then waited for the whole call. The model lookup blocks past the limit here, so they always end together."""
    from services import ai_settings
    ld = decoder()
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: None)
    monkeypatch.setattr(ld, "_ocr_jpeg", lambda b: b)
    finished = []

    async def slow(chat, message):
        await asyncio.sleep(3)
        finished.append(True)

    async def late_model():
        time.sleep(0.6)
        return "m-test"

    reader(monkeypatch, ld, slow)
    monkeypatch.setattr(ai_settings, "vision_model", late_model)
    monkeypatch.setattr(ld, "OCR_TIMEOUT_S", 0.3)
    monkeypatch.setattr(ld, "_ai_slots", asyncio.Semaphore(1))
    with pytest.raises(HTTPException) as late:
        asyncio.run(decode(ld, image_base64=photo()))
    assert late.value.status_code == 503 and late.value.detail == ld.TEXT_READER_SLOW
    assert not finished and not ld._ai_slots.locked()  # the call was stopped and its turn given back


def test_a_text_read_vin_needs_confirmation_and_its_maker_code_is_checked(monkeypatch):
    from core.vin import wmi_matches_make
    assert wmi_matches_make("AHTFR22G406012345", "TOYOTA") is True
    assert wmi_matches_make("JTDKB20U403012345", "Lexus") is True  # every Toyota-group code from Japan
    assert wmi_matches_make("WDD2050422F012345", "MERCEDES-BENZ") is True
    assert wmi_matches_make("AAVZZZ6RZEU012345", "VOLKSWAGEN") is True
    assert wmi_matches_make("AAVZZZ6RZEU012345", "TOYOTA") is False
    assert wmi_matches_make("XYZ12345678901234", "TOYOTA") is None  # a maker code we don't know: no verdict
    assert wmi_matches_make("AHTFR22G406012345", None) is None

    ld = decoder()
    monkeypatch.setattr(ld, "_decode_barcode", lambda b: None)

    def disc(make):
        async def answer(chat, message):
            return '{"vin": "ahtfr22g406012345", "engineNo": "2GD123", "make": "%s"}' % make
        return answer

    for make, verdict in (("TOYOTA", True), ("VOLKSWAGEN", False)):
        reader(monkeypatch, ld, disc(make))
        out = asyncio.run(decode(ld, image_base64=photo()))
        assert out["source"] == "ocr" and out["vin_needs_confirmation"] is True
        assert out["vin_checks"] == {"wmi": "AHT", "wmi_matches_make": verdict}
