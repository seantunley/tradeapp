"""#434: a Service History order's PDF shows the report's sections, built from the same cleaned view the dealer's app
gets (no links, vendor names or a person's details), and says so when there is nothing or it was shortened."""
import asyncio
import io
import json

import pdfplumber

from tests_docstore.test_service_history_view import LEAKS, ROW


def pdf_for(row, role="dealer"):
    from routes import vin_reports

    class Orders:
        async def find_one(self, *_a, **_k):
            return json.loads(json.dumps(row))

    class Db:
        vin_report_orders = Orders()
    vin_reports.db, saved = Db(), vin_reports.db
    try:
        resp = asyncio.run(vin_reports.get_order_pdf("o1", current={"id": "u1", "role": role}))
    finally:
        vin_reports.db = saved
    with pdfplumber.open(io.BytesIO(resp.body)) as pdf:
        return " ".join(" ".join((p.extract_text() or "").split()) for p in pdf.pages)


def test_the_pdf_shows_the_sections_cleaned():
    for role in ("dealer", "admin"):
        text = pdf_for(ROW, role)
        for expected in ("Engine & Performance", "2.0 TSI", "Service date", "2024-06-18", "81 500 km",
                         "WVWZZZ1KZ6W612345", "could not be shown in full"):
            assert expected.lower() in text.lower(), (role, expected)  # section headings print in capitals
        for leak in LEAKS:
            assert leak not in text, (role, leak)


def test_nothing_to_show_is_said():
    empty = {**ROW, "result_data": {"reports": {}, "errors": {"history": {"status_code": 404}}}}
    assert "No service records came back for this VIN." in pdf_for(empty)
