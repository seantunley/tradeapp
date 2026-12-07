"""#431: a dealer's Service History order carries the report's sections, never the vendor's PDF links, reference
numbers or error text."""
import json

from core.cover_view import vin_order_view

PART = {"title": "Vehicle Enquiry Report", "pdf_download_url": "https://vendor.example/report.pdf?sig=abc",
        "sections": [{"title": "Engine & Performance", "rows": [{"label": "Engine", "value": "2.0 TSI"}],
                      "pdf_download_url": "https://vendor.example/s.pdf"}]}
ROW = {"id": "o1", "user_id": "u1", "report_type": "kredo_service_history", "report_label": "Service History",
       "vin": "WVWZZZ1KZ6W612345", "status": "completed", "make": "Volkswagen",
       "result_data": {"client_guid": "guid-123", "reference_number": "REF-999", "vin": "WVWZZZ1KZ6W612345",
                       "reports": {"vehicle": PART, "history": PART}, "url_valid_for_seconds": 900,
                       "errors": {"history": {"status_code": 404, "error": "Vendor says no record"}}}}


def test_service_history_order_keeps_sections_and_drops_vendor_links():
    blob = json.dumps(vin_order_view(json.loads(json.dumps(ROW))))
    for leak in ("pdf_download_url", "vendor.example", "client_guid", "guid-123", "REF-999", "url_valid_for_seconds",
                 "Vendor says", "user_id"):
        assert leak not in blob, leak
    view = json.loads(blob)
    assert view["result_data"]["reports"]["vehicle"]["sections"][0]["rows"] == [{"label": "Engine", "value": "2.0 TSI"}]
    assert view["report_label"] == "Service History" and view["status"] == "completed"


def test_other_report_types_are_unchanged():
    row = {"id": "o2", "report_type": "vin_history", "result_data": {"claims": []}}
    assert vin_order_view(row) is row
