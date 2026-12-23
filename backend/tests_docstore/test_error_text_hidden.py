"""#369: a failure's own text (exception messages, validator echoes, file paths) never reaches the caller; the
response says what went wrong in our words and the detail stays in the log."""
import asyncio

import pytest
from fastapi import HTTPException
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_catalogue_checksum import URL_UPLOAD, csv_file, run_api, uploads

SECRET = "SECRET-internal /srv/app/backend/x.py"


def test_flatfile_conversion_failures_keep_their_text(monkeypatch, tmp_path):
    import scripts.import_kredo_flatfile as conv
    uploads(monkeypatch, tmp_path)

    def failing(exc):
        def convert(wb):
            raise exc
        return convert

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        out = {}
        for name, exc in {"value": ValueError(SECRET), "other": RuntimeError(SECRET)}.items():
            monkeypatch.setattr(conv, "convert_workbook_to_specs", failing(exc))
            out[name] = await api.post(URL_UPLOAD, headers=admin, files=csv_file())
        return out

    out = run_api(monkeypatch, scenario)
    assert out["value"].status_code == 500 and out["other"].status_code == 500
    for r in out.values():
        assert SECRET not in r.text and "Nothing was changed" in r.json()["detail"]


def test_public_disc_decode_does_not_echo_the_payload(monkeypatch):
    monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")  # the module is off by default (#1459)

    async def scenario(api, tokens, db):
        return await api.post("/api/public/license-disk/decode", json={"image_base64": {"nested": SECRET}})

    r = run(monkeypatch, scenario)
    assert r.status_code == 400 and SECRET not in r.text
    assert r.json()["detail"] == "The scan couldn't be read. Try again."


def test_passkey_registration_failure_keeps_the_library_text(monkeypatch):
    import core.passkeys as passkeys

    async def challenge(cid, kind):
        return {"user_id": "u1", "owner": "s1", "challenge": "AAAA"}

    def verify(**kw):
        raise ValueError(SECRET)

    monkeypatch.setattr(passkeys.mfa, "take_challenge", challenge)
    monkeypatch.setattr(passkeys, "session_key", lambda claims: "s1")
    monkeypatch.setattr(passkeys, "verify_registration_response", verify)
    with pytest.raises(HTTPException) as e:
        asyncio.run(passkeys.register({"id": "u1"}, {}, "c1", {}, "Laptop"))
    assert e.value.status_code == 400 and SECRET not in str(e.value.detail)
