"""#390: dealers always get TradeAPP's own ownership report, never the vendor's branded PDF. It carries every section
of the stored vendor PDF and callback JSON, plus a car's tyre estimate and recalls when run, and names no data source
and uses no AI wording. All data here is synthetic."""
import asyncio
import base64
import io
import json
import re

import pdfplumber
import pytest
from fastapi import HTTPException

SOURCE_OR_AI = re.compile(r"kredo|car\s*trust|whozhoo|www\.|https?://|\bAI\b|\bGPT|\bmodel\b|generated", re.I)


def vendor_pdf() -> bytes:
    """A small PDF shaped like the vendor's: a branded title, bold section headings, a bold table header, owner rows
    with the [HIDDEN] marker, page numbers and a disclaimer."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    y = [800]

    def line(text, bold=False, size=10):
        c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        c.drawString(40, y[0], text)
        y[0] -= 18

    line("CarTrust Vehicle Report", bold=True, size=16)
    line("Powered by Kredo Mobility - www.kredo.co.za")
    line("Requested By", bold=True, size=12)
    line("Name: Jane Dealer")
    line("Email: jane@example-dealer.test")
    line("Vehicle Confirmation", bold=True, size=12)
    line("Make: TESTMAKE  Registration: XYZ123GP")
    line("Ownership History", bold=True, size=12)
    line("Name ID Type Date", bold=True)
    line("EXAMPLE HOLDINGS (PTY) LTD [HIDDEN] CURRENT OWNER 14/04/2026")
    line("DOE [HIDDEN] PREVIOUS OWNER 25/11/2020")
    line("Page 1 of 2")
    c.showPage()
    y[0] = 800
    line("Mileage History", bold=True, size=12)
    line("12/03/2022 45 000 km")
    line("18/06/2024 81 500 km")
    line("Disclaimer", bold=True, size=12)
    line("This report is supplied by Kredo and CarTrust under licence.")
    line("Liability is limited to the fee paid.")
    line("Page 2 of 2")
    c.save()
    return buf.getvalue()


CT_JSON = json.dumps({"pdf_sections": {
    "finance": {"heading": "Financial Interest", "columns": ["Bank", "Status"], "rows": [{"Bank": "SAMPLE BANK",
                                                                                         "Status": "Settled"}]},
    "microdot": {"heading": "Microdot Verification", "columns": ["Result"], "rows": [{"Result": "PIN MATCHED"}]},
    "vehicle": {"heading": "Vehicle Confirmation", "columns": ["Make"], "rows": [{"Make": "TESTMAKE"}]},
}})

SUB = {"reference": "FB-TEST01", "year": 2019, "make_name": "Testmake", "derivative_name": "1.4 Base", "vin": "TESTVIN0000000001",
       "tyre_estimate": {"estimate": {"tyre_spec": "205/55 R16", "set_of_four_zar": {"low": 6000, "high": 8000},
                                      "fitment_and_balance_zar": 600, "total_replacement_estimate_zar": 7600,
                                      "recommended_brands": ["BrandOne", "BrandTwo"]}},
       "vehicle_insights": {"insights": {
           "recalls": [{"title": "Airbag inflator recall", "summary": "Inflator replaced free of charge.",
                        "year_range": "2018-2020"}],
           "common_issues": [{"title": "Water pump leak", "summary": "Check for coolant loss."}],
           "buying_checklist": ["Check the service book stamps"]}}}


def pdf_text(pdf_bytes: bytes) -> str:
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        return "\n".join(p.extract_text() or "" for p in pdf.pages)


def test_every_section_appears_and_no_source_or_ai_wording():
    from pdf_documents.cartrust import render_ownership_report
    out = render_ownership_report(SUB, CT_JSON, vendor_pdf())
    text = pdf_text(out)
    for expected in ("Ownership Report", "FB-TEST01",
                     "Requested By", "Jane Dealer", "jane@example-dealer.test",          # requested-by
                     "Vehicle Confirmation", "XYZ123GP",
                     "Ownership History", "EXAMPLE HOLDINGS (PTY) LTD", "Current owner", "14/04/2026",
                     "DOE", "Previous owner", "25/11/2020",                               # owner history
                     "Mileage History", "45 000 km", "81 500 km",                         # mileage over time
                     "Financial Interest", "SAMPLE BANK", "Microdot Verification", "PIN MATCHED",  # JSON sections
                     "Tyre replacement estimate", "205/55 R16", "BrandOne",
                     "Recalls and known issues", "Airbag inflator recall", "Water pump leak",
                     "Confirm recall status with the manufacturer by VIN"):
        assert expected in text, expected
    assert not SOURCE_OR_AI.search(text), SOURCE_OR_AI.search(text)
    assert "[HIDDEN]" not in text and "Page 1 of 2" not in text and "Liability" not in text  # vendor furniture
    assert "Name ID Type Date" not in text  # the vendor's owner-table header: ours replaces it
    assert text.count("Vehicle Confirmation") == 1  # a JSON section the PDF already has is not repeated
    meta = pdfplumber.open(io.BytesIO(out)).metadata
    assert not SOURCE_OR_AI.search(json.dumps({k: str(v) for k, v in meta.items() if k != "Producer"}))


def test_tyre_and_recalls_absent_cleanly_when_not_run():
    from pdf_documents.cartrust import render_ownership_report
    sub = {k: v for k, v in SUB.items() if k not in ("tyre_estimate", "vehicle_insights")}
    text = pdf_text(render_ownership_report(sub, CT_JSON, vendor_pdf()))
    assert "Ownership History" in text
    assert "Tyre" not in text and "Recall" not in text


def test_a_corrupt_vendor_pdf_still_gives_the_report_from_the_json():
    from pdf_documents.cartrust import render_ownership_report
    from services.cartrust_ownership import _pdf_extract_sections
    from services.cartrust_ownership import _pdf_extract_ownership_summary
    assert _pdf_extract_ownership_summary(vendor_pdf())["count"] == 2  # the app's owner-history peek reads it too
    assert _pdf_extract_sections(b"%PDF-1.4 not really a pdf") == []
    text = pdf_text(render_ownership_report(SUB, CT_JSON, b"%PDF-1.4 not really a pdf"))
    assert "Financial Interest" in text and "SAMPLE BANK" in text and "Vehicle Confirmation" in text


VENDOR = vendor_pdf()
STORED = {"status": "completed", "pdf_b64": base64.b64encode(VENDOR).decode(), "callback_payload": {"cartrust_json": CT_JSON}}


class _Coll:
    def __init__(self, doc):
        self.doc = doc

    async def find_one(self, *_a, **_k):
        return self.doc


class _Db:
    def __init__(self, sub=None, order=None):
        self.submissions, self.vin_report_orders = _Coll(sub), _Coll(order)


@pytest.mark.parametrize("role", ["dealer", "admin"])
def test_neither_route_returns_the_vendor_pdf(monkeypatch, role):
    from routes import cartrust_reports, vin_reports

    async def owns(*_a):
        return True
    monkeypatch.setattr(cartrust_reports, "owns", owns)
    user = {"id": "u1", "role": role}
    monkeypatch.setattr(cartrust_reports, "db", _Db(sub={**SUB, "dealership_id": "D1",
                                                          "reports": {"kredo_cartrust": STORED}}))
    monkeypatch.setattr(vin_reports, "db", _Db(order={"id": "o1", "user_id": "u1", "status": "completed",
                                                      "report_type": "kredo_cartrust", "vin": SUB["vin"],
                                                      "make": "Testmake", "result_data": STORED}))
    sub_pdf = asyncio.run(cartrust_reports.kredo_cartrust_pdf("S1", original=False, current=user)).body
    order_pdf = asyncio.run(vin_reports.get_order_pdf("o1", original=False, current=user)).body
    for body in (sub_pdf, order_pdf):
        assert body != VENDOR and "Ownership History" in pdf_text(body)
    assert "Airbag inflator recall" in pdf_text(sub_pdf)        # the car's recalls on the submission's report
    assert "Recall" not in pdf_text(order_pdf)                    # a VIN order has no submission

    # ?original=1 opens the vendor's PDF for an admin only; a dealer still gets TradeAPP's report.
    sub_orig = asyncio.run(cartrust_reports.kredo_cartrust_pdf("S1", original=True, current=user)).body
    order_orig = asyncio.run(vin_reports.get_order_pdf("o1", original=True, current=user)).body
    assert (sub_orig == VENDOR) == (role == "admin") and (order_orig == VENDOR) == (role == "admin")


def test_no_stored_data_is_a_plain_404():
    from routes.cartrust_reports import ownership_report_pdf
    with pytest.raises(HTTPException) as e:
        asyncio.run(ownership_report_pdf({"status": "completed"}, {}))
    assert e.value.status_code == 404
