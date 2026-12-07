"""#489: the TradeAPP Trust Report is sealed when it is built. A sealed PDF verifies; change one character of it
and it no longer does; with no certificate configured it is built unsealed and never says it is sealed.
#490: the covers on it name the covering dealer."""
import asyncio
import io
import os

import pytest

from test_api_core import URL, auth, run

SUB = {"reference": "TA-000321", "year": 2021, "make_name": "Suzuki", "model_name": "Jimny", "mileage": 88000,
       "photos": {}}


def _build(sub=SUB):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    from pdf_valuation import build_valuation_pdf
    return build_valuation_pdf(dict(sub), reports=[])


def _text(pdf: bytes) -> str:
    import pdfplumber
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return "\n".join(p.extract_text() or "" for p in doc.pages)


@pytest.fixture
def certificate(monkeypatch):
    from scripts.make_pdf_seal import make
    p12, password = make()
    monkeypatch.setenv("PDF_SEAL_P12_BASE64", p12)
    monkeypatch.setenv("PDF_SEAL_PASSWORD", password)


def test_a_sealed_report_verifies_and_any_change_breaks_the_seal(certificate):
    from core import pdf_seal

    async def scenario():
        pdf = await _build()
        changed = pdf.replace(b"TA-000321", b"TA-000329", 1)  # one character of the reference, same length
        appended = pdf + b"\n% added after sealing\n"
        return pdf, changed, await pdf_seal.check(pdf), await pdf_seal.check(changed), await pdf_seal.check(appended)

    pdf, changed, sealed, after_change, after_append = asyncio.run(scenario())
    assert changed != pdf
    assert sealed is True
    assert after_change is False and after_append is False
    text = _text(pdf)
    assert "TRADEAPP TRUST REPORT" in text and "DIGITALLY SEALED BY TRADEAPP" in text


def test_the_seal_certifies_the_document_with_no_changes_allowed(certificate):
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.fields import MDPPerm

    sig = PdfFileReader(io.BytesIO(asyncio.run(_build()))).embedded_signatures[0]
    assert sig.field_name == "TradeAPPSeal" and sig.docmdp_level == MDPPerm.NO_CHANGES


def test_another_certificate_is_not_our_seal(certificate, monkeypatch):
    from core import pdf_seal
    from scripts.make_pdf_seal import make

    async def scenario():
        pdf = await _build()
        other, password = make()
        monkeypatch.setenv("PDF_SEAL_P12_BASE64", other)
        monkeypatch.setenv("PDF_SEAL_PASSWORD", password)
        return await pdf_seal.check(pdf)

    assert asyncio.run(scenario()) is False


def test_without_a_certificate_the_report_is_unsealed_and_does_not_say_otherwise(monkeypatch):
    from core import pdf_seal
    from pyhanko.pdf_utils.reader import PdfFileReader
    monkeypatch.delenv("PDF_SEAL_P12_BASE64", raising=False)
    pdf = asyncio.run(_build())
    assert pdf_seal.configured() is False and pdf_seal.identity() == ""
    assert PdfFileReader(io.BytesIO(pdf)).embedded_signatures == []
    text = _text(pdf)
    assert "sealed" not in text.lower()
    # #491: every report carries the terms, in TradeAPP's name and never the source service's.
    assert "TERMS AND CONDITIONS" in text and "11. This agreement shall be governed" in text
    assert "kredo" not in text.lower() and "cartrust" not in text.lower()


def test_the_seal_is_part_of_a_stored_copys_fingerprint(certificate, monkeypatch):
    from core.pdf_support import _compute_valuation_pdf_etag
    sealed = _compute_valuation_pdf_etag(SUB, [], [], expired=False)
    monkeypatch.delenv("PDF_SEAL_P12_BASE64")
    assert _compute_valuation_pdf_etag(SUB, [], [], expired=False) != sealed  # switched off or on: rebuilt


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_covers_name_the_covering_dealer(monkeypatch):
    from routes import submission_pdfs
    printed = {}

    async def capture(sub, reports, **kw):
        printed.update(kw)
        return b"%PDF-1.4"

    monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", capture)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {
            "first_name": "Ann", "last_name": "Agent", "phone": "082 555 0101"}}})
        await db.cover_offers.insert_one({"id": "k1", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "price_zar": 90000, "status": "active",
                                          "created_at": "2026-12-01T00:00:00+00:00"})
        return await api.get("/api/submissions/sub-b/valuation.pdf", headers=auth(tokens["b"]))

    assert run(monkeypatch, scenario).status_code == 200
    cover = printed["cover_offers"][0]
    assert (cover["agent_name"], cover["agent_dealership_name"], cover["agent_phone"]) == (
        "Ann Agent", "A Motors", "082 555 0101")
