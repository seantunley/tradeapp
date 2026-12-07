"""#431 and the #435 review: a dealer's Service History order carries the report's sections as cleaned text, never
the vendor's PDF links, reference numbers, error text, branding, links inside rows or a person's details, and says
when it was shortened. Admins see the stored order. All data is synthetic; no database is needed."""
import asyncio
import json

from core.cover_view import vin_order_view

PART = {"title": "Vehicle Enquiry Report", "pdf_download_url": "https://vendor.example/report.pdf?sig=abc",
        "sections": [{"title": "Engine & Performance", "rows": [{"label": "Engine", "value": "2.0 TSI"}],
                      "pdf_download_url": "https://vendor.example/s.pdf"}]}
HISTORY = {"title": "Kredo Service History", "sections": [{"title": "Services (by CarTrust)", "rows": [
    {"label": "Service date", "value": "2024-06-18"},
    {"label": "Odometer", "value": "81 500 km"},
    {"label": "VIN", "value": "WVWZZZ1KZ6W612345"},
    {"label": "Invoice", "value": "see https://vendor.example/inv/77 or www.kredo.co.za"},
    {"label": "Customer", "value": "Jane Person"},
    {"label": "Contact number", "value": "082 123 4567"},
    {"label": "Notes", "value": "Owner ID 8001015009087, ref X9876543"},
    {"label": "Powered by Kredo", "value": ""},
    "not a row"]}]}
ROW = {"id": "o1", "user_id": "u1", "report_type": "kredo_service_history", "report_label": "Service History",
       "vin": "WVWZZZ1KZ6W612345", "status": "completed", "make": "Volkswagen",
       "result_data": {"client_guid": "guid-123", "reference_number": "REF-999", "vin": "WVWZZZ1KZ6W612345",
                       "reports": {"vehicle": PART, "history": HISTORY}, "url_valid_for_seconds": 900,
                       "errors": {"history": {"status_code": 404, "error": "Vendor says no record"}}}}
LEAKS = ("pdf_download_url", "vendor.example", "Kredo",  # report_type "kredo_service_history" is a machine id
 "CarTrust", "www.", "http", "client_guid", "guid-123",
         "REF-999", "url_valid_for_seconds", "Vendor says", "user_id", "Jane Person", "082 123 4567", "8001015009087",
         "X9876543")


def view(row=ROW):
    return vin_order_view(json.loads(json.dumps(row)))


def test_service_history_rows_are_cleaned_and_kept():
    blob = json.dumps(view())
    for leak in LEAKS:
        assert leak not in blob, leak
    out = view()
    rows = {r["label"]: r["value"] for r in out["result_data"]["reports"]["history"]["sections"][0]["rows"]}
    # What the dealer needs stays: dates, mileage, the VIN.
    assert rows["Service date"] == "2024-06-18" and rows["Odometer"] == "81 500 km"
    assert rows["VIN"] == "WVWZZZ1KZ6W612345"
    assert rows["Customer"] == "[hidden]" and rows["Contact number"] == "[hidden]"
    assert "Powered by" not in blob  # a row of only branding is dropped
    assert out["result_data"]["shortened"] is True  # a malformed row was left out, and that is said
    assert out["result_data"]["reports"]["vehicle"]["sections"][0]["rows"] == [{"label": "Engine", "value": "2.0 TSI"}]
    assert out["report_label"] == "Service History" and out["status"] == "completed"


def test_the_total_is_bounded_and_said(monkeypatch):
    from core import cover_view
    monkeypatch.setattr(cover_view, "SH_MAX_ROWS", 3)
    many = {"reports": {"history": {"title": "History", "sections": [
        {"title": "Services", "rows": [{"label": "Service", "value": f"Stamp {n}"} for n in range(10)]}]}}}
    out = cover_view.service_history_view(many)
    assert len(out["reports"]["history"]["sections"][0]["rows"]) == 3 and out["shortened"] is True
    clean = cover_view.service_history_view({"reports": {"vehicle": PART}})
    assert "shortened" not in clean


def test_other_report_types_are_unchanged():
    row = {"id": "o2", "report_type": "vin_history", "result_data": {"claims": []}}
    assert vin_order_view(row) is row


def test_the_dealer_route_returns_the_view_and_admins_the_stored_order(monkeypatch):
    from routes import vin_reports

    class Orders:
        async def find_one(self, *_a, **_k):
            return json.loads(json.dumps(ROW))

    class Db:
        vin_report_orders = Orders()
    monkeypatch.setattr(vin_reports, "db", Db())
    dealer = json.dumps(asyncio.run(vin_reports.get_order("o1", current={"id": "u1", "role": "dealer"})))
    admin = json.dumps(asyncio.run(vin_reports.get_order("o1", current={"id": "a1", "role": "admin"})))
    for leak in LEAKS:
        assert leak not in dealer, leak
    assert "81 500 km" in dealer
    assert "pdf_download_url" in admin and "guid-123" in admin  # admins see the order as stored
