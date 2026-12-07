"""#489: the TradeAPP Trust Report is sealed when it is built. A sealed PDF verifies; change one character of it
and it no longer does; with no certificate configured it is built unsealed and never says it is sealed."""
import asyncio
import io
import os

import pytest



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


def test_the_report_prints_no_offer_and_no_covers(monkeypatch):
    """Owner, 7 December 2026: the valuation comes first and drives the covers, so it never shows them."""
    from pdf_valuation import build_valuation_pdf
    monkeypatch.delenv("PDF_SEAL_P12_BASE64", raising=False)
    _build().close()  # the environment the builder needs
    sub = {**SUB, "deal": {"dealer_offer_zar": 123456}}
    covers = [{"id": "c1", "price_zar": 654321, "agent_label": "Bob · B Motors",
               "created_at": "2026-12-01T00:00:00+00:00"}]
    text = _text(asyncio.run(build_valuation_pdf(sub, reports=[], cover_offers=covers))).upper()
    assert "COVER" not in text.replace("TRADE COVER", "") and "OFFER PRICES" in text  # only the closing note's wording
    assert "MY OFFER" not in text and "123,456" not in text and "654,321" not in text and "B MOTORS" not in text


