"""#840: a factory options report, ordered on a car or on the VIN reports page, is printed in the Trust Report's design
with its grouped options section; no supplier is named."""
import asyncio
import io
import os
import re

import pytest

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)

OPTIONS = [{"code": "a1kab0", "description": "WITH REAR MUDFLAPS"}, {"code": "S430A", "description": "LEATHER SEATS"},
           {"code": "S6NSA", "description": "NAVIGATION SYSTEM PROFESSIONAL"}, {"code": "U001", "description": ""}]
SUPPLIERS = re.compile(r"outvin|bimmer|mbtools|kredo|cartrust|vendor|provider", re.I)


def text(pdf: bytes) -> str:
    import pdfplumber
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return "\n".join(re.sub(r"[ \t]+", " ", p.extract_text() or "") for p in doc.pages)


def check(out: str) -> None:
    assert "Factory options report" in out and "Page 1 of 1" in out
    assert "4 options fitted" in out  # three named, one code with no description
    assert "Exterior (1)" in out and "With Rear Mudflaps a1kab0" in out
    assert "Fitted, no description from the manufacturer (1): U001" in out
    assert not SUPPLIERS.search(out), SUPPLIERS.search(out)


@pytest.mark.parametrize("report_type", ["bmw_options", "mb_options", "outvin_spec"])
def test_ordered_on_a_car(report_type):
    from pdf_documents.report import _build_report_pdf
    sub = {"reference": "TA-000003", "year": 2021, "make_name": "BMW", "model_name": "X5", "vin": "WBAJU0108N9K12345"}
    order = {"type": report_type, "vin": sub["vin"], "delivered_at": "2026-12-11T10:00:00Z",
             "result_data": {"make": "BMW", "series": "223", "options": OPTIONS}}
    out = text(asyncio.run(_build_report_pdf(sub, order)))
    check(out)
    assert "TA-000003" in out and "2021 BMW X5" in out


@pytest.mark.parametrize("report_type", ["outvin", "bimmervin"])  # bimmervin: older orders on that page
def test_ordered_on_the_vin_reports_page(report_type):
    from pdf_documents.vin_report import _build_vin_report_pdf
    order = {"report_type": report_type, "make": "BMW", "vin": "WBAJU0108N9K12345", "completed_at": "2026-12-11T10:00:00Z",
             "result_data": {"status": "ok", "make": "BMW", "model": "X5 xDrive30d", "options": OPTIONS}}
    out = text(_build_vin_report_pdf(order))
    check(out)
    assert "WBAJU0108N9K12345" in out


def test_older_stored_option_shapes_still_print():
    """#843 review: older VIN orders hold `factory_options` or `equipment`, with option_code/id and name/label."""
    from pdf_documents.vin_report import _build_vin_report_pdf
    for key, entry in (("factory_options", {"option_code": "S337A", "name": "M SPORT PACKAGE"}),
                       ("equipment", {"id": "S6NR", "label": "Apple CarPlay preparation"})):
        order = {"report_type": "bimmervin", "make": "BMW", "vin": "WBAJB1C50KB123456",
                 "completed_at": "2026-09-01T10:00:00Z", "result_data": {key: [entry]}}
        out = text(_build_vin_report_pdf(order))
        assert "1 options fitted" in out, (key, out)
        code = entry.get("option_code") or entry["id"]
        assert code in out and (entry.get("name") or entry["label"]).split()[0].title() in out.title(), (key, out)


def test_older_vin_order_keeps_text_options_model_and_build_date():
    """#843 re-review: a mixed list keeps the text-only option, and the BMW model and build date still print."""
    from pdf_documents.vin_report import _build_vin_report_pdf
    order = {"report_type": "bimmervin", "make": "BMW", "vin": "WBAJB1C50KB123456",
             "completed_at": "2026-09-01T10:00:00Z",
             "result_data": {"model": "X5", "series": "xDrive30d", "build_date": "2019-03-12",
                             "colour_code": "475", "fabric_code": "LCSW", "fa_version": "0319",
                             "summary": {"engine_type": "B57D30A", "plant": "Spartanburg"},
                             "options": [{"code": "S337A", "name": "M SPORT PACKAGE"}, "Heated rear seats", " "]}}
    out = text(_build_vin_report_pdf(order))
    assert "2 options fitted" in out, out
    assert "Heated rear seats" in out and "S337A" in out, out
    assert "X5 xDrive30d" in out and "12 Mar 2019" in out, out
    for value in ("Paint code 475", "Trim code LCSW", "FA version 0319", "Engine B57D30A", "Plant Spartanburg"):
        assert value in out, (value, out)
