"""#848: a report a dealer ordered never prints what it cost (billing rule, 11 Dec 2026: report screens and PDFs show
no prices), on a car or on the VIN reports page."""
import asyncio
import io
import os
import re

import pytest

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


@pytest.mark.skipif("unused" in os.environ["DATABASE_URL"], reason="needs a database (run via `npm run test:backend`)")
def test_an_older_order_never_shows_its_supplier_cost_to_the_dealer(monkeypatch):
    """Orders placed before 23 Dec 2026 hold what TradeAPP paid the supplier: not in the Trust Report, which goes to
    customers, nor in anything the car's page or its report list is answered; the catalogue has no costs either."""
    from test_api_core import RECENT, auth, run

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({
            "id": "sub-c", "reference": "TA-000848", "dealership_id": "DA", "dealer_id": "ua", "make_name": "BMW",
            "model_name": "3 Series", "year": 2018, "mileage": 90000, "vin": "WBA8E9G50GNT12345", "created_at": RECENT})
        await db.report_orders.insert_one({
            "id": "o-c", "submission_id": "sub-c", "type": "bmw_options", "name": "BMW Factory Options", "cost_zar": 777.0,
            "status": "delivered", "ordered_at": RECENT, "ordered_by": "ua", "dealership_id": "DA",
            "result_data": {"status": "ok", "options": [{"code": "S403", "description": "Glass roof"}]}})
        a = auth(tokens["a"])
        got = [await api.get(p, headers=a) for p in ("/api/submissions/sub-c", "/api/submissions/sub-c/reports",
                                                     "/api/reports/catalog?submission_id=sub-c",
                                                     "/api/submissions/sub-c/valuation.pdf")]
        assert [r.status_code for r in got] == [200] * 4
        return [r.text for r in got[:3]], text(got[3].content)

    answers, pdf = run(monkeypatch, scenario)
    assert "BMW Factory Options" in pdf and "ORDERED REPORTS" in pdf
    assert "777" not in pdf and not re.search(r"\bcost\b", pdf, re.I)
    for body in answers:
        assert "bmw_options" in body and "777" not in body and "cost_zar" not in body
