"""Review of #492 (P1 privacy): nothing private reaches the Trust Report, by any path.

Synthetic private values (ID and passport numbers, phones, e-mail and street addresses, a claim reference, a report
link) are planted in every place supplier data is read from: the owner timeline, the stored report's table sections
(dict rows, list rows, a section about a person, an identifier column, text with an identifier inside it), the loose
fields beside the sections (in several spellings and nestings), and every kind of ordered report. The full text of
the PDF is then searched for each of them. What a dealer may see (owners' names, initials, dates and status, the
vehicle's own details) must still be there. Run for the stored report as a JSON string, as an object, and sealed at
rest."""
import asyncio
import io
import json
import os
import re

import pytest

ID_1, ID_2, ID_3 = "8001015009087", "9002026009088", "7503035009081"
PASSPORT = "A12345678"
PHONE, PHONE_SPACED = "0825550142", "082 555 0142"
EMAIL = "private.owner@example.com"
STREET = "12 Sentinel Street"
CLAIM_REF = "2025-11-11.ZA.N1442544NETASS01"
LINK = "https://reports.example.com/r.pdf?sig=SECRETSIG"
# Shapes no pattern recognises (re-review of #492): only the label beside them says they are private.
SHORT_PASSPORT, SHORT_ID = "XZ123456", "QP4455"
PRIVATE = (ID_1, ID_2, ID_3, PASSPORT, PHONE, "5550142", EMAIL, "private.owner", "Sentinel Street", "N1442544",
           "SECRETSIG", "reports.example.com", SHORT_PASSPORT, SHORT_ID, "Oak Estate", "Elm Estate", "DEEPSECRET")

CARTRUST = {
    "pdf_sections": {
        "vehicle_confirmation": {"heading": "Vehicle Confirmation",
                                 "columns": ["Description", "Information Supplied", "Information Verified"], "rows": [
            {"Description": "Manufacturer", "Information Supplied": "Suzuki", "Information Verified": "Suzuki"},
            {"Description": "Vin or Chassis Number", "Information Supplied": "JSAGJB74V00164500",
             "Information Verified": "MATCH"},
            # #498: an engine number shows in its own row; an ID or phone put in that row is still hidden.
            {"Description": "Engine Number", "Information Supplied": "NOT SUPPLIED",
             "Information Verified": "K15BN1234567"},
            {"Description": "Engine No", "Information Supplied": ID_2, "Information Verified": PHONE_SPACED},
            # Re-review: the row's label says the value is private; no pattern would catch these shapes.
            {"Description": "Owner residence", "Information Supplied": "Flat B, Elm Estate",
             "Information Verified": SHORT_ID},
            {"Description": "Registered Owner", "Information Supplied": f"ROWOWNER {ID_1}",
             "Information Verified": {"passport": SHORT_PASSPORT, "owner_address": "Flat A, Oak Estate",
                                      "a": {"b": {"c": {"d": "DEEPSECRET"}}}}},
            {"Description": "Requested by", "Information Supplied": f"Dave, ID {ID_1}, call {PHONE_SPACED}",
             "Information Verified": f"mail {EMAIL} at {STREET}, Sandton"}]},
        "owners": {"heading": "Registered Owners",
                   "columns": ["Owner Name", "Initials", "ID Number", "Passport", "Cell", "Email", "Address", "Date",
                               "Status", "Account"],
                   "rows": [{"Owner Name": "VISIBLEOWNER", "Initials": "JQ", "ID Number": ID_1, "Passport": PASSPORT,
                             "Cell": PHONE, "Email": EMAIL, "Address": STREET, "Date": "2024-09-18",
                             "Status": "CURRENT", "Account": ID_3},
                            ["LISTOWNER", "LM", ID_2, PASSPORT, PHONE_SPACED, EMAIL, STREET, "2023-05-23", "PREVIOUS",
                             ID_3]]},
        "contact": {"heading": "Contact Person", "columns": [], "rows": [[f"Call {PHONE}", ID_2, EMAIL]]},
        # Re-review of 3ed1609: a column's header is read by the same rule as a row's label, in any section.
        "residence": {"heading": "Vehicle Check", "columns": ["Vehicle", "Owner residence", "Owner Name"],
                      "rows": [["Jimny", "Flat A, Oak Estate", f"COLOWNER {SHORT_ID}99"]]},
        # #498: a column headed "Engine" shows its numbers, one shaped like a passport number included.
        "microdot": {"heading": "Microdot", "columns": ["Fitted", "Engine", "Note"],
                     "rows": [{"Fitted": "Yes", "Engine": "ZR7654321", "Note": f"Holder {ID_3}"}]},
        "financial_interest": {"heading": "Financial Interest (Kredo CarTrust)", "columns": ["Description", "Value"],
                               "rows": [{"Description": "Open Account #", "Value": "No"},
                                        {"Description": "Account holder ID", "Value": ID_2},
                                        {"Description": "Owner passport", "Value": SHORT_PASSPORT},
                                        {"Description": "Residential address", "Value": "Flat A, Oak Estate"},
                                        ["Passport", SHORT_PASSPORT],
                                        {"Description": "Detail", "Value": {"passport": SHORT_PASSPORT,
                                                                           "nested": [{"owner_address": "Oak Estate"}]}},
                                        {"Description": "Report link", "Value": LINK},
                                        {"Description": "Note", "Value": f"Holder {ID_3} passport {PASSPORT}"}]},
        f"ID {ID_1}": {"heading": f"Notes for {EMAIL}", "columns": [f"Phone {PHONE}", "Value"],
                       "rows": [{f"Phone {PHONE}": "x", "Value": "FACTVALUE"}]},
    },
    # Loose fields beside the sections: none of these is printed.
    "ownership": {"OwnerId": ID_1, "OwnerID": ID_1, "Owner_ID_Number": ID_2, "owneridnumber": ID_2,
                  "PreviousOwnerId": ID_3, "OwnerSurname": "LOOSESURNAME", "OwnerPhone": PHONE, "OwnerEmail": EMAIL,
                  "nested": {"owner": {"id_number": ID_1, "passport": PASSPORT, "address": STREET}}},
    "vehicle_confirmation": {"owner_passport": PASSPORT, "contact": PHONE_SPACED, "ID Number": ID_1},
    "vehicle": {"registered_to": f"{ID_2} {EMAIL}"},
    "accident_claims": [{"accident_date": "2025-01-01", "description": f"Driver {ID_1} {PHONE}", "insurer": EMAIL}],
    "notes": [f"Call the owner on {PHONE}", f"ID {ID_3}", {"email": EMAIL}],
    "contact": EMAIL,
    "third_party_checks": {"police_interest": {"outcome": "no_data", "message": f"owner {ID_1}"}},
    "pdf_download_url": LINK,
}
TIMELINE = {"count": 3, "last_change": "2024-09-18", "timeline": [
    {"name": f"TITLEBANK {ID_3}", "kind": "current", "role": f"title_holder {ID_2}", "date_iso": "2024-09-18"},
    {"name": f"TITLEFINANCE {ID_3}", "kind": "previous", "role": "title_holder", "date_iso": "2024-09-18"},
    {"name": f"TIMELINEOWNER {ID_1}", "kind": "current", "role": "owner", "date_iso": "2024-09-18"},
    {"name": f"SECONDOWNER (tel {PHONE_SPACED}, {EMAIL})", "kind": "previous", "date_iso": "2023-05-23"},
    {"name": "THIRDOWNER", "kind": f"previous {ID_2}", "date_iso": f"2021-03-05 {PASSPORT}"},
]}
REPORTS = [
    {"type": "kredo_vin_history", "name": f"Accident / Claim History (Kredo VIN) {EMAIL}", "status": "delivered",
     "ordered_at": "2026-12-05T09:00:00+00:00",
     "result_data": {"claim_count": 1, "last_claim_date": f"2025-11-04 {ID_2}", "claims": [
         {"accident_date": "2025-11-04", "manufacturer": f"Suzuki [50] {PHONE}", "model": f"Jimny 2021 [53] {EMAIL}",
          "mileage_at_claim": 0, "damage_locations": ["rear-left", f"owner {ID_1}"], "id": CLAIM_REF}]}},
    {"type": "landrover_osh", "name": "Online Service History", "status": "delivered",
     "ordered_at": "2026-12-05T09:00:00+00:00",
     "result_data": {"vehicle": {"vin": "SALGS2SE5LA000001", "model_name": f"Range Rover {EMAIL}", "colour": "Black"},
                     "last_service": {"type": "A Service", "date": "2026-01-10", "job_number": ID_3,
                                      "repairer_name": "VISIBLEREPAIRER", "repairer_location": f"{STREET}, Sandton",
                                      "service_items": [f"Oil change, customer {PHONE}", "Brake fluid"]},
                     "services": [{"job_date": "2025-01-10", "odometer": "84089", "repairer": "VISIBLEREPAIRER",
                                   "job_number": ID_1, "details": f"Booked by {EMAIL} tel {PHONE_SPACED}"}],
                     "alerts": [f"Recall outstanding, owner ID {ID_2}"], "captured_at": "2026-12-05T09:00:00+00:00"}},
    {"type": "something_new", "name": f"Custom report for {EMAIL}", "status": "delivered",
     "ordered_at": f"{ID_1}",
     "result_data": {"summary": f"Owner ID {ID_1}, phone {PHONE_SPACED}. See {LINK}. VISIBLESUMMARY stays.",
                     "sections": {"Owner details": {"ID Number": ID_1, "Passport No": PASSPORT, "Cell": PHONE,
                                                    "E-mail": EMAIL, "Address": STREET, "Name": "GENERICNAME",
                                                    f"Field {ID_3}": "v"},
                                  f"Notes {PHONE}": [f"Mail {EMAIL}", f"Lives at {STREET}", "VISIBLENOTE"],
                                  "Vehicle": {"Engine Number": "QR25DE7788990", "Chassis No.": ID_1,
                                              "Extra": {"passport": SHORT_PASSPORT, "owner_address": "Flat A, Oak Estate",
                                                        "keeper": {"residence": "Elm Estate"}, "colour": "NESTEDBLUE"},
                                              "Lines": ["LISTFACT", {"passport": SHORT_PASSPORT}]},
                                  "Seller": {"Name": "SELLERNAME", "Residence": "Flat B, Elm Estate",
                                             "Reference": SHORT_ID},
                                  "Buyer notes": ["Lives at Flat A, Oak Estate"],
                                  "Scalar": f"ID {ID_2}"}}},
]


OPTIONS = {"status": "ok", "make": f"Suzuki {EMAIL}", "vin": "JSAGJB74V00164500", "model": f"Jimny {EMAIL}",
           "colour": f"Green, owner {ID_1}", "options_total": 1,
           "options": [{"kind": "OPT", "code": "P01", "description": f"VISIBLEOPTION, fitted for {PHONE_SPACED} {EMAIL}"},
                       {"kind": {"k": "x"}, "code": {"passport": SHORT_PASSPORT},
                        "description": {"text": "NESTEDOPTION", "owner_address": "Flat A, Oak Estate"}},
                       "not an option"]}


def _sub(cartrust, summary=TIMELINE):
    return {"reference": "TA-000777", "year": 2021, "make_name": "Suzuki", "model_name": "Jimny", "mileage": 88000,
            "vin": "JSAGJB74V00164500", "photos": {}, "outvin_spec": OPTIONS,
            "bimmer_spec": {**OPTIONS, "options": [{"kind": "SA", "code": "S01", "description": f"Mail {EMAIL}"}]},
            "mb_spec": {**OPTIONS, "options": [{"kind": "SA", "code": "M01", "description": f"ID {ID_2}"}]},
            "reports": {"kredo_cartrust": {"ownership_summary": summary, "callback_payload": cartrust}}}


def _text(sub, reports, sections=None) -> str:
    for key, value in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
                       ("DATABASE_URL", "postgresql://unused")):
        os.environ.setdefault(key, value)
    os.environ.pop("PDF_SEAL_P12_BASE64", None)
    import pdfplumber
    from pdf_valuation import build_valuation_pdf
    pdf = asyncio.run(build_valuation_pdf(sub, reports=reports, sections=sections))
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return "\n".join(p.extract_text() or "" for p in doc.pages)


def _leaks(text: str) -> list:
    squeezed = re.sub(r"\s+", "", text)  # a value wrapped across lines or cells is still a leak
    return [p for p in PRIVATE if p in text or re.sub(r"\s+", "", p) in squeezed]


def _stored(shape: str):
    """The stored callback and owner history in each shape they are kept in."""
    if shape == "json string":
        return {"cartrust_json": json.dumps(CARTRUST)}, TIMELINE
    if shape == "object":
        return {"cartrust_json": CARTRUST}, TIMELINE
    from services.cartrust_store import seal_payload, seal_summary
    return seal_payload({"cartrust_json": json.dumps(CARTRUST)}), seal_summary(TIMELINE)


@pytest.mark.parametrize("shape", ["json string", "object", "sealed at rest"])
def test_no_private_value_reaches_the_report_by_any_path(shape):
    payload, summary = _stored(shape)
    text = _text(_sub(payload, summary), REPORTS)
    assert _leaks(text) == []
    # None of the loose fields is printed, whatever it is called.
    assert "LOOSESURNAME" not in text and "no_data" not in text and "retryable" not in text
    # What a dealer may see is still there: owners' names, initials, dates and status; the vehicle's own details.
    for visible in ("TITLEFINANCE", "Title holder",  # title holders are listed with their type (#1087)
                    "TIMELINEOWNER", "SECONDOWNER", "THIRDOWNER", "Current", "Previous", "18 Sep 2024", "23 May 2023",
                    "VISIBLEOWNER", "LISTOWNER", "JQ", "LM", "2024-09-18", "CURRENT", "JSAGJB74V00164500", "MATCH",
                    "Jimny 2021", "Rear Left", "VISIBLEREPAIRER", "SALGS2SE5LA000001", "84089 km",
                    "Brake fluid", "VISIBLESUMMARY", "GENERICNAME", "VISIBLENOTE", "[hidden]",
                    "K15BN1234567", "ZR7654321", "QR25DE7788990",  # engine numbers show (#498)
                    "ROWOWNER", "NESTEDBLUE", "LISTFACT", "SELLERNAME", "VISIBLEOPTION", "NESTEDOPTION",
                    "COLOWNER", "SUZUKI [HIDDEN] FACTORY OPTIONS"):  # the make's planted e-mail is cleaned
        assert visible in text, visible
    # Supplier names are gone from titles and headings too.
    assert "kredo" not in text.lower() and "cartrust" not in text.lower()


@pytest.mark.parametrize("shape", ["json string", "object", "sealed at rest"])
def test_finance_history_alone_prints_only_the_title_holders_names_through_the_cleaner(shape):
    """#1479: finance history bought without the ownership report: the banks or finance houses holding the title
    (#1087), names only, through person_text; no owner, no ownership report page, nothing private, no supplier."""
    payload, summary = _stored(shape)
    text = _text(_sub(payload, summary), REPORTS, frozenset({"finance"}))
    assert _leaks(text) == []
    assert "FINANCE HISTORY" in text and "TITLEFINANCE" in text and "Bank or finance house" in text
    for owner in ("OWNERSHIP HISTORY", "OWNERSHIP REPORT", "TIMELINEOWNER", "SECONDOWNER", "THIRDOWNER",
                  "VISIBLEOWNER", "LISTOWNER", "owners on record"):
        assert owner not in text, owner
    assert "kredo" not in text.lower() and "cartrust" not in text.lower()


@pytest.mark.parametrize("shape", ["json string", "object", "sealed at rest"])
def test_the_ownership_report_alone_leaves_the_title_holders_and_financial_interest_out(shape):
    """#1479: the ownership report bought without finance history: owners as before, no title holder, and the
    report page's financial interest section is left out with them."""
    payload, summary = _stored(shape)
    text = _text(_sub(payload, summary), REPORTS, frozenset({"ownership"}))
    assert _leaks(text) == []
    for visible in ("OWNERSHIP HISTORY", "TIMELINEOWNER", "SECONDOWNER", "OWNERSHIP REPORT", "VISIBLEOWNER"):
        assert visible in text, visible
    for finance in ("TITLEFINANCE", "Title holder", "FINANCE HISTORY", "FINANCIAL INTEREST", "Open Account"):
        assert finance not in text, finance


def test_the_trust_report_gives_no_finance_value_under_any_label_or_column_without_finance_history():
    """#1488 review: the same forms as the downloaded ownership report's test, on the Trust Report's own page."""
    from test_ownership_report import FINANCE_FORMS, FINANCE_KEPT
    sub = _sub({"cartrust_json": FINANCE_FORMS}, {"count": 0, "timeline": []})
    text = _text(sub, [], frozenset({"ownership"}))
    assert "SAMPLE" not in text and "SAMPLE" in _text(sub, [], frozenset({"ownership", "finance"}))
    for kept in FINANCE_KEPT:
        assert kept in text, kept


def test_finance_history_says_plainly_when_no_title_holder_is_recorded():
    owner = {"name": "ONLYOWNER", "kind": "current", "role": "owner", "date_iso": "2024-09-18"}
    sub = _sub({"cartrust_json": {"pdf_sections": {}}}, {"count": 1, "timeline": [owner]})
    sub["reports"]["kredo_cartrust"]["ownership_status"] = "populated"
    text = _text(sub, [], frozenset({"finance"}))
    assert "No bank or finance house is recorded as holding the title" in text and "ONLYOWNER" not in text


def test_the_shared_cleaner_hides_by_row_label_and_nested_key():
    """The dealer's standalone ownership report reads the same sections (re-review of #492)."""
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    for key in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):
        os.environ.setdefault(key, "test-only")
    from services.cartrust_ownership import HIDDEN, _json_sections, label_kind
    rows = _json_sections(CARTRUST, set())
    flat = json.dumps(rows)
    assert _leaks(flat) == []
    by_label = {r[0]: r[1:] for s in rows for r in s["rows"] if r}
    assert by_label["Owner passport"] == [HIDDEN] and by_label["Residential address"] == [HIDDEN]
    assert by_label["Engine Number"] == ["NOT SUPPLIED", "K15BN1234567"]
    assert by_label["Registered Owner"][0] == f"ROWOWNER {HIDDEN}"
    # A header is read like a row label: private wins, a person's column hides numbers, in any section.
    assert by_label["Jimny"] == [HIDDEN, f"COLOWNER {HIDDEN}"]
    assert [label_kind(x) for x in ("Owner passport", "Owner residence", "Owner Name", "Registered owner",
                                    "Engine Number", "Manufacturer")] == ["private", "private", "person", "person", "", ""]


def test_the_report_says_when_personal_details_were_hidden():
    text = _text(_sub({"cartrust_json": CARTRUST}), [])
    assert "Personal identifiers and contact details are not shown" in text


def test_a_report_with_nothing_private_is_printed_in_full():
    clean = {"pdf_sections": {"police": {"heading": "Police Interest", "columns": ["Description", "Value"],
                                         "rows": [{"Description": "Police Interest", "Value": "No thefts, vehicle OK"}]}}}
    sub = {k: v for k, v in _sub({"cartrust_json": clean}, None).items() if not k.endswith("_spec")}
    text = _text(sub, [])
    assert "POLICE INTEREST" in text and "No thefts, vehicle OK" in text
    assert "[hidden]" not in text and "not shown" not in text


def test_the_owner_count_never_counts_title_holders():
    """#1087 review: the heading counts owners only; a stored zero stays zero; a missing count counts owner rows."""
    bank = {"name": "TITLEBANK", "kind": "current", "role": "title_holder", "date_iso": "2024-09-18"}
    owner = {"name": "ONLYOWNER", "kind": "current", "role": "owner", "date_iso": "2024-09-18"}
    clean = {"pdf_sections": {}}
    title_only = _text(_sub(clean, {"count": 0, "timeline": [bank, {**bank, "name": "TITLEFINANCE"}]}), [])
    assert "0 owners on record" in title_only and "TITLEFINANCE" in title_only
    no_count = _text(_sub(clean, {"timeline": [bank, owner, {**bank, "name": "TITLEFINANCE"}]}), [])
    assert "1 owner on record" in no_count and "3 owners" not in no_count


def test_long_lists_are_cut_and_the_report_says_so():
    rows = [{"Description": f"Row {i}", "Value": f"Value {i}"} for i in range(700)]
    big = {"pdf_sections": {"big": {"heading": "Big Section", "columns": ["Description", "Value"], "rows": rows}}}
    services = [{"job_date": "2025-01-10", "odometer": str(1000 + i), "repairer": "R", "details": f"D{i}"}
                for i in range(200)]
    text = _text(_sub({"cartrust_json": big}, None),
                 [{"type": "landrover_osh", "name": "Service history", "status": "delivered",
                   "result_data": {"services": services}}])
    assert "Row 499" in text and "Row 500" not in text      # the cleaner's own row limit
    assert "D59" in text and "D60" not in text               # this report's list limit
    assert text.count("This report was shortened") == 2      # said on each page it happened on
