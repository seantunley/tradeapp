"""#864 (billing module, #862): the sealed tax invoice. Built from plain dicts, no database.

Checked from the PDF's own text: the words "Tax Invoice", both VAT numbers, the money to the cent, the amount due, the
payment reference, SAST dates, the table header repeated on every page of a long invoice, no supplier's name, and a
certified seal that breaks when a byte changes. Every company detail below is a sample: the VAT numbers, registration
number and bank account are made up."""
import asyncio
import io
import os

import pytest

SELLER = {"legal_name": "SAMPLE TradeAPP (Pty) Ltd", "address": ["1 Sample Road", "Sandton", "2196"],
          "vat_number": "4999999999", "registration_number": "2099/999999/07", "email": "billing@sample.invalid",
          "bank": {"bank_name": "Sample Bank", "account_holder": "SAMPLE TradeAPP (Pty) Ltd",
                   "account_number": "62000000000", "branch_code": "250655", "account_type": "Business current"},
          "payment_note": "Send proof of payment to billing@sample.invalid."}
CLIENT = {"name": "Sample Motors Group", "address": "5 Dealer Street\nCenturion\n0157", "vat_number": "4888888888",
          "billing_email": "accounts@sample-motors.invalid", "dealerships": ["Sample Motors Pretoria", "Sample Motors Cape"]}
SUPPLIERS = ("kredo", "cartrust", "outvin", "bimmervin", "mbtools")


def _env():
    for key, value in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
                       ("DATABASE_URL", "postgresql://unused")):
        os.environ.setdefault(key, value)
    os.environ.setdefault("APP_ENV", "test")


def invoice(extra_lines: int = 0, **over) -> dict:
    lines = [{"description": "Monthly subscription (pro-rata)", "quantity": "0.5161", "unit_price_cents": 250000,
              "amount_cents": 129025, "period_from": "2026-12-16", "period_to": "2026-12-31"}]
    for i in range(extra_lines):
        lines.append({"description": f"Ownership history report {i + 1}", "quantity": 1,
                      "unit_price_cents": 4550 + i, "amount_cents": 4550 + i})
    subtotal = sum(ln["amount_cents"] for ln in lines)
    vat = (subtotal * 15 + 50) // 100
    base = {"number": "INV-2026-000123", "issue_date": "2026-12-01", "due_date": "2026-12-07",
            "period_from": "2026-12-01", "period_to": "2026-12-31", "lines": lines, "subtotal_cents": subtotal,
            "vat_cents": vat, "total_cents": subtotal + vat, "paid_cents": 0, "payment_status": "unpaid"}
    base.update(over)
    return base


def _build(inv, seller=SELLER, client=CLIENT) -> bytes:
    _env()
    from pdf_documents.tax_invoice import build_tax_invoice_pdf
    return build_tax_invoice_pdf(inv, seller, client)


def _pages(pdf: bytes) -> list:
    import pdfplumber
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return [p.extract_text() or "" for p in doc.pages]


def _money(cents: int) -> str:
    return f"R {cents // 100:,}.{cents % 100:02d}".replace(",", " ")


def test_a_one_line_invoice_shows_everything_a_tax_invoice_needs():
    inv = invoice()
    pages = _pages(_build(inv))
    text = "\n".join(pages)
    assert len(pages) == 1
    assert "TAX INVOICE" in text and "Tax Invoice" in text
    assert SELLER["vat_number"] in text and CLIENT["vat_number"] in text
    assert SELLER["registration_number"] in text and SELLER["legal_name"] in text
    assert "INV-2026-000123" in text
    assert "1 Dec 2026" in text and "7 Dec 2026" in text and "16 Dec 2026 to 31 Dec 2026" in text
    for cents in (inv["subtotal_cents"], inv["vat_cents"], inv["total_cents"], 250000):
        assert _money(cents) in text
    assert inv["vat_cents"] == 19354 and _money(inv["vat_cents"]) == "R 193.54"  # 15% of R 1 290.25, to the cent
    assert "AMOUNT DUE" in text and _money(inv["total_cents"]) in text.split("AMOUNT DUE", 1)[1]
    assert "Payment reference" in text and text.count("INV-2026-000123") >= 3  # card, header, reference
    assert "62000000000" in text and "250655" in text
    assert "Sample Motors Pretoria" in text and "0.5161" in text


def test_dates_are_shown_in_sast():
    # 22:30 UTC on 30 November is 00:30 on 1 December in South Africa.
    text = "\n".join(_pages(_build(invoice(issue_date="2026-11-30T22:30:00Z"))))
    assert "Issued 1 Dec 2026" in text and "30 Nov 2026" not in text


def test_a_long_invoice_runs_onto_more_pages_and_repeats_the_table_header():
    inv = invoice(extra_lines=60)
    pages = _pages(_build(inv))
    assert len(pages) > 1
    assert inv["subtotal_cents"] == sum(ln["amount_cents"] for ln in inv["lines"])
    on_pages = [p for p in pages if "Ownership history report" in p or "Monthly subscription" in p]
    assert len(on_pages) > 1 and all("Unit price excl. VAT" in p for p in on_pages)
    for n, page in enumerate(pages, 1):
        assert f"Page {n} of {len(pages)}" in page
    text = "\n".join(pages)
    assert "Ownership history report 60" in text
    assert _money(inv["total_cents"]) in text and _money(inv["vat_cents"]) in text


def test_a_paid_invoice_says_so_and_has_no_payment_details():
    inv = invoice()
    inv.update(paid_cents=inv["total_cents"], payment_status="paid")
    text = "\n".join(_pages(_build(inv)))
    assert "PAID" in text and "paid in full" in text and "R 0.00" in text
    assert "62000000000" not in text


def test_no_supplier_is_ever_named_and_markup_in_text_is_shown_literally():
    inv = invoice()
    inv["lines"][0]["description"] = "Accident history (Kredo VIN) & <b>CarTrust</b> NaTIS History, OutVIN options"
    inv["lines"].append({"description": "Bimmervin and MBTools extras", "quantity": 1, "unit_price_cents": 100,
                         "amount_cents": 100})
    inv["subtotal_cents"] += 100
    inv["vat_cents"] = (inv["subtotal_cents"] * 15 + 50) // 100
    inv["total_cents"] = inv["subtotal_cents"] + inv["vat_cents"]
    text = "\n".join(_pages(_build(inv, client={**CLIENT, "name": "Dealer <script> & Sons"}))).lower()
    assert not any(name in text for name in SUPPLIERS)
    assert "accident history" in text and "dealer <script> & sons" in text


@pytest.mark.parametrize("change", [{"vat_cents": 1}, {"total_cents": 1}, {"due_cents": 5}, {"subtotal_cents": 1},
                                    {"number": ""}, {"lines": []}, {"currency": "USD"}])
def test_an_invoice_whose_numbers_do_not_add_up_is_not_built(change):
    from pdf_documents.tax_invoice import InvoiceError
    with pytest.raises(InvoiceError):
        _build(invoice(**change))


def test_money_format():
    _env()
    from pdf_documents.tax_invoice import money
    assert money(0) == "R 0.00" and money(5) == "R 0.05" and money(123456) == "R 1 234.56"
    assert money(12345678) == "R 123 456.78" and money(-500) == "-R 5.00"


@pytest.fixture
def certificate(monkeypatch):
    _env()
    from scripts.make_pdf_seal import make
    p12, password = make()
    monkeypatch.setenv("PDF_SEAL_P12_BASE64", p12)
    monkeypatch.setenv("PDF_SEAL_PASSWORD", password)


def test_the_stored_invoice_is_sealed_and_any_change_breaks_the_seal(certificate):
    from core import pdf_seal
    from pdf_documents.tax_invoice import render_tax_invoice_pdf
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.fields import MDPPerm

    async def scenario():
        pdf = await render_tax_invoice_pdf(invoice(), SELLER, CLIENT)
        changed = pdf.replace(b"INV-2026-000123", b"INV-2026-000124", 1)
        return pdf, changed, await pdf_seal.check(pdf), await pdf_seal.check(changed)

    pdf, changed, sealed, after_change = asyncio.run(scenario())
    sigs = PdfFileReader(io.BytesIO(pdf)).embedded_signatures
    assert len(sigs) == 1 and sigs[0].field_name == pdf_seal.SEAL_FIELD
    assert sealed is True and changed != pdf and after_change is False
    assert "DIGITALLY SEALED BY TRADEAPP" in "\n".join(_pages(pdf))
    assert sigs[0].docmdp_level == MDPPerm.NO_CHANGES


def test_an_unsealed_build_says_nothing_of_a_seal_and_a_server_that_must_seal_refuses(monkeypatch):
    _env()
    monkeypatch.delenv("PDF_SEAL_P12_BASE64", raising=False)
    from core import pdf_seal
    from pdf_documents.tax_invoice import render_tax_invoice_pdf
    pdf = asyncio.run(render_tax_invoice_pdf(invoice(), SELLER, CLIENT))
    assert "SEALED" not in "\n".join(_pages(pdf)).upper().replace("UNSEALED", "")
    monkeypatch.setattr(pdf_seal, "APP_ENV", "production")
    monkeypatch.setattr(pdf_seal, "APP_STAGE", "production")
    with pytest.raises(pdf_seal.SealError):
        asyncio.run(render_tax_invoice_pdf(invoice(), SELLER, CLIENT))
