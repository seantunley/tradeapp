"""#434 and the review of #437: a Service History order's PDF shows the report's sections, built from the same cleaned
view the dealer's app gets (no links, vendor names or a person's details); every value prints as text, never as
markup or a link; a part that couldn't be retrieved is said, and an empty report is told apart from it; the build is
bounded and the caller and order are checked again after it."""
import asyncio
import io
import json

import pdfplumber
import pytest
from fastapi import HTTPException

from tests_docstore.test_service_history_view import LEAKS, ROW


def pdf_for(monkeypatch, rows, role="dealer"):
    """GET /api/vin-reports/{id}/pdf with the order read as `rows` (one per read; the last repeats)."""
    from routes import cartrust_reports, vin_reports
    reads = [json.loads(json.dumps(r)) for r in (rows if isinstance(rows, list) else [rows])]

    class Orders:
        async def find_one(self, *_a, **_k):
            return reads.pop(0) if len(reads) > 1 else reads[0]

    class Db:
        vin_report_orders = Orders()

    async def reload_user(current):  # the caller read again: unchanged
        return dict(current)
    monkeypatch.setattr(vin_reports, "db", Db())
    monkeypatch.setattr(cartrust_reports, "reload_user", reload_user)
    resp = asyncio.run(vin_reports.get_order_pdf("o1", current={"id": "u1", "role": role}))
    assert resp.headers["cache-control"] == "private, no-store"
    with pdfplumber.open(io.BytesIO(resp.body)) as pdf:
        links = [link for page in pdf.pages for link in page.hyperlinks]
        return " ".join(" ".join((p.extract_text() or "").split()) for p in pdf.pages), links


def test_the_pdf_shows_the_sections_cleaned(monkeypatch):
    for role in ("dealer", "admin"):
        text, links = pdf_for(monkeypatch, ROW, role)
        for expected in ("Engine & Performance", "2.0 TSI", "Service date", "2024-06-18", "81 500 km",
                         "WVWZZZ1KZ6W612345", "could not be shown in full"):
            assert expected.lower() in text.lower(), (role, expected)  # section headings print in capitals
        for leak in LEAKS:
            assert leak not in text, (role, leak)
        assert links == []


def test_values_print_as_text_never_markup(monkeypatch):
    rows = [{"label": "Workshop <b>note</b>", "value": "R&D <i>done</i> <a href=x>here</a> &amp; <font size=40>big</font>"}]
    order = {**ROW, "make": "VW & <b>Co</b>",
             "result_data": {"reports": {"history": {"title": "History", "sections": [{"title": "A & B", "rows": rows}]}}}}
    text, links = pdf_for(monkeypatch, order)
    assert "R&D" in text and "<i>done</i>" in text and "&amp;" in text and "<b>note</b>" in text
    assert "VW & <b>Co</b>" in text and links == []


def test_a_part_that_failed_is_said_and_an_empty_report_is_told_apart(monkeypatch):
    failed = {**ROW, "result_data": {"reports": {"vehicle": ROW["result_data"]["reports"]["vehicle"]},
                                     "errors": {"history": {"status_code": 404, "error": "Vendor says no"}}}}
    text, _ = pdf_for(monkeypatch, failed)
    assert "The service records couldn't be retrieved for this VIN." in text and "2.0 TSI" in text
    assert "No service records came back" not in text and "Vendor says" not in text
    empty, _ = pdf_for(monkeypatch, {**ROW, "result_data": {"reports": {}}})
    assert "No service records came back for this VIN." in empty and "couldn't be retrieved" not in empty


@pytest.mark.parametrize("change, status", [("replaced", 409), ("access", 403)])
def test_the_order_and_access_are_checked_again_after_the_build(monkeypatch, change, status):
    later = {**ROW, "completed_at": "2026-12-07T12:00:00+00:00"} if change == "replaced" else {**ROW, "user_id": "u2"}
    with pytest.raises(HTTPException) as e:
        pdf_for(monkeypatch, [ROW, later])
    assert e.value.status_code == status
