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


def test_every_report_type_is_allowlisted_for_a_dealer():
    """#623 review: no report type passes through as stored. The order is cut to its listed fields and the result to
    its type's allowlist; a type without one gets no result."""
    base = {"id": "o2", "user_id": "u1", "vin": "WDD2050422F591204", "make": "Mercedes-Benz", "status": "completed",
            "report_label": "Accident & Claim History", "registration_number": "CA123456", "mileage": 45000,
            "kredo_ack": {"client_guid": "g"}, "requested_by_email": "dealer@example.com"}
    claims = vin_order_view({**base, "report_type": "vin_history", "result_data": {
        "claim_count": 1, "vin": "WDD2050422F591204", "raw": {"x": 1}, "claims": [
            {"id": "CLAIM-REF-1", "accident_date": "2022-05-14", "mileage_at_claim": 61200, "insurer": "Some Insurer",
             "claimant_phone": "082 123 4567", "damage_locations": ["front", "made-up"], "glass_damage": False}]}})
    assert set(claims) <= {"id", "make", "vin", "report_type", "report_label", "status", "ordered_at",
                           "completed_at", "error", "request_id", "result_data"}
    assert claims["result_data"] == {"claim_count": 1, "vin": "WDD2050422F591204", "claims": [
        {"accident_date": "2022-05-14", "mileage_at_claim": 61200, "damage_locations": ["front"], "glass_damage": False}]}

    spec = vin_order_view({**base, "report_type": "outvin", "result_data": {
        "status": "ok", "provider": "outvin", "source": "OutVIN", "make": "Mercedes-Benz", "model": "C 200",
        "power_kw": 150, "available_requests": 14, "raw": {"secret": 1}, "options_total": 2,
        "options": [{"code": "1", "kind": "OPT", "description": "Sunroof"}]}})
    assert spec["result_data"] == {"make": "Mercedes-Benz", "model": "C 200", "power_kw": 150, "options_total": 2}

    unknown = vin_order_view({**base, "report_type": "something_new", "result_data": {"owner": "Jane Person"}})
    assert unknown["result_data"] is None
    for out in (claims, spec, unknown):
        text = json.dumps(out)
        for leak in ("user_id", "CA123456", "client_guid", "dealer@example.com", "CLAIM-REF-1", "Some Insurer",
                     "082 123 4567", "OutVIN", "provider", "secret", "available_requests", "Jane Person"):
            assert leak not in text, leak
        assert "outvin" not in json.dumps(out["result_data"])  # the report type is a machine id; the result never names it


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
