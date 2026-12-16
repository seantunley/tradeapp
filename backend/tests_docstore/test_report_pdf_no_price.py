"""#848: a report a dealer ordered never prints what it cost (billing rule, 11 Dec 2026: report screens and PDFs show
no prices), on a car or on the VIN reports page."""
import asyncio
import io
import os
import re

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)

PRICE = re.compile(r"\bcost\b|R\s?250\b|\bfree\b", re.I)


def text(pdf: bytes) -> str:
    import pdfplumber
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return "\n".join(p.extract_text() or "" for p in doc.pages)


def test_report_on_a_car_has_no_price():
    from pdf_documents.report import _build_report_pdf
    sub = {"reference": "TA-000003", "year": 2021, "make_name": "Toyota", "model_name": "Hilux", "vin": "AHTKB3CD702614573"}
    order = {"id": "ord-1", "type": "accident_history", "vin": sub["vin"], "cost_zar": 250,
             "delivered_at": "2026-12-11T10:00:00Z", "result_data": {}}
    out = text(asyncio.run(_build_report_pdf(sub, order)))
    assert "TA-000003" in out and "Order ID: ord-1" in out, out
    assert not PRICE.search(out), PRICE.search(out)


def test_report_on_the_vin_reports_page_has_no_price():
    from pdf_documents.vin_report import _build_vin_report_pdf
    for cost in (250, 0):  # a paid order said "R250", a free one "Free"
        order = {"report_type": "accident_history", "make": "Toyota", "vin": "AHTKB3CD702614573", "cost_zar": cost,
                 "ordered_by_name": "Test Dealer", "completed_at": "2026-12-11T10:00:00Z", "result_data": {}}
        out = text(_build_vin_report_pdf(order))
        assert "AHTKB3CD702614573" in out, out
        assert not PRICE.search(out), (cost, PRICE.search(out))
