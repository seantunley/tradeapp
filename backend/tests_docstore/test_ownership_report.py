"""#390: dealers always get TradeAPP's own ownership report, never the vendor's branded PDF nor its raw payload. It
carries the sections of the stored vendor PDF merged with the callback JSON, plus a car's tyre estimate and recalls
when run and still current; it names no data source, uses no AI wording, hides owner identifiers and contact details,
says when its source could not be read in full, and refuses when there is nothing to report. Renders are bounded.
All data here is synthetic; no database is needed."""
import asyncio
import base64
import io
import json
import re
import threading

import pdfplumber
import pytest
from fastapi import HTTPException

SOURCE_OR_AI = re.compile(r"kredo|car\s*trust|whozhoo|www\.|https?://|\bAI\b|\bGPT|\bmodel\b|generated", re.I)
# Canaries: none of these may reach the report's text or metadata.
CANARIES = ("8001015009087", "7001015009088", "082 123 4567", "0821234567", "+27 82 555 0000", "owner@example.test",
            "jane@example-dealer.test", "12 Main Road", "A12345678", "kredo.co.za", "Kredo", "CarTrust", "http", "www.")


def vendor_pdf(pages: int = 2, image_page: bool = False) -> bytes:
    """A PDF shaped like the vendor's: a branded title, bold section headings, a bold table header, owner rows with
    the [HIDDEN] marker (and one with a raw ID), owner contact details, page numbers and a disclaimer."""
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
    line("Colour: WHITE (verified by CarTrust)")
    line("Ownership History", bold=True, size=12)
    line("Name ID Type Date", bold=True)
    line("EXAMPLE HOLDINGS (PTY) LTD [HIDDEN] CURRENT OWNER 14/04/2026")
    line("EXAMPLE FINANCE [HIDDEN] CURRENT TITLE_HOLDER 14/04/2026")
    line("DOE [HIDDEN] PREVIOUS OWNER 25/11/2020")
    line("SMITH 8001015009087 PREVIOUS OWNER 02/02/2018")
    line("Owner Details", bold=True, size=12)
    line("Owner ID: 8001015009087")
    line("Cell: 082 123 4567  Alt: +27 82 555 0000")
    line("Email: owner@example.test")
    line("Address: 12 Main Road Sandton")
    line("Passport A12345678")
    line("Financial Interest", bold=True, size=12)
    line("Bank: SAMPLE BANK  Status: Settled")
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
    for n in range(2, pages):
        c.showPage()
        y[0] = 800
        line(f"Extra page {n} odometer note")
    if image_page:
        from PIL import Image
        from reportlab.lib.utils import ImageReader
        c.showPage()
        c.drawImage(ImageReader(Image.new("RGB", (20, 20), "white")), 40, 600, 100, 100)
    c.save()
    return buf.getvalue()


CT_JSON = json.dumps({"pdf_sections": {
    # Same heading as the PDF's section: its rows are merged in, not dropped.
    "finance": {"heading": "Financial Interest", "columns": ["Bank", "Status"],
                "rows": [{"Bank": "SAMPLE BANK", "Status": "Settled"}, {"Bank": "OTHER BANK", "Status": "Active"}]},
    "microdot": {"heading": "Microdot Verification", "columns": ["Result"], "rows": [{"Result": "PIN MATCHED"}]},
    "vehicle": {"heading": "Vehicle Confirmation", "columns": ["Make"], "rows": [{"Make": "TESTMAKE"}]},
    "owner": {"heading": "Owner (by Kredo)", "columns": ["Surname", "OwnerID", "Contact"],
              "rows": [{"Surname": "NKOSI", "OwnerID": "7001015009088", "Contact": "0821234567"}]},
}})

SUB = {"id": "S1", "reference": "FB-TEST01", "year": 2019, "make_name": "Testmake", "derivative_name": "1.4 Base",
       "vin": "TESTVIN0000000001",
       "tyre_estimate": {"input_fp": "fp", "estimate": {
           "tyre_spec": "205/55 R16", "set_of_four_zar": {"low": 6000, "high": 8000}, "fitment_and_balance_zar": 600,
           "total_replacement_estimate_zar": 7600, "recommended_brands": ["BrandOne", "BrandTwo"]}},
       "vehicle_insights": {"input_fp": "fp", "insights": {
           "recalls": [{"title": "Airbag inflator recall", "summary": "Inflator replaced free of charge.",
                        "year_range": "2018-2020"}],
           "common_issues": [{"title": "Water pump leak", "summary": "Check for coolant loss."}],
           "buying_checklist": ["Check the service book stamps"], "verified": False}}}


def pdf_text(pdf_bytes: bytes) -> str:
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        return " ".join(" ".join((p.extract_text() or "").split()) for p in pdf.pages)


def render(sub=SUB, ct=CT_JSON, pdf=None):
    from pdf_documents.cartrust import render_ownership_report
    return render_ownership_report(sub, ct, vendor_pdf() if pdf is None else pdf)


def test_sections_merged_and_no_source_or_ai_wording():
    out = render()
    text = pdf_text(out)
    for expected in ("Ownership Report", "FB-TEST01",
                     "Requested By", "Jane Dealer",                                        # requested-by
                     "Vehicle Confirmation", "XYZ123GP", "Colour: WHITE (verified)",       # a branded token, line kept
                     "Ownership History", "EXAMPLE HOLDINGS (PTY) LTD", "Current owner", "14/04/2026",
                         "EXAMPLE FINANCE", "Current title holder",                            # title holders (#1087)
                     "DOE", "Previous owner", "25/11/2020", "SMITH", "02/02/2018",          # owner history
                     "Mileage History", "12/03/2022 45 000 km", "81 500 km",               # mileage over time
                     "Financial Interest", "SAMPLE BANK", "OTHER BANK", "Active",          # JSON rows merged in
                     "Microdot Verification", "PIN MATCHED", "NKOSI",                      # JSON-only sections
                     "Tyre replacement estimate", "205/55 R16", "BrandOne",
                     "Recalls and known issues", "Airbag inflator recall", "Water pump leak",
                     "General guidance, not an official recall check",
                     "confirm recall status with the manufacturer by VIN",
                     "Report limitations", "This report is supplied under licence.", "Liability is limited"):
        assert expected in text, expected
    assert not SOURCE_OR_AI.search(text), SOURCE_OR_AI.search(text)
    assert "Page 1 of 2" not in text and "[HIDDEN]" not in text  # vendor furniture
    assert "Name ID Type Date" not in text  # the vendor's owner-table header: ours replaces it
    assert text.count("Vehicle Confirmation") == 1 and text.count("Financial Interest") == 1
    assert text.count("SAMPLE BANK") == 1  # a JSON row the PDF already carries is not printed twice
    assert "every field" not in text


def test_privacy_canaries_never_in_text_or_metadata():
    sub = {**SUB, "reference": "FB-1 owner@example.test www.kredo.co.za 0821234567"}
    out = render(sub=sub)
    text = pdf_text(out)
    with pdfplumber.open(io.BytesIO(out)) as pdf:
        meta = json.dumps({k: str(v) for k, v in pdf.metadata.items() if k != "Producer"})
    for canary in CANARIES:
        assert canary not in text, canary
        assert canary not in meta, canary
    assert "[hidden]" in text and "SMITH" in text and "NKOSI" in text  # names stay, identifiers go


def test_report_text_is_the_one_cleaner():
    from services.cartrust_ownership import has_fact, report_text
    assert report_text("ID number: 800101 5009 087 Make: VW") == "ID number: [hidden] Make: VW"
    assert report_text("Physical address: Unit 4, The Palms, Sandton") == "Physical address: [hidden]"
    assert report_text("PO Box 1234 Rivonia") == "[hidden] Rivonia"
    assert report_text("Odometer 12/03/2022 145 000 km") == "Odometer 12/03/2022 145 000 km"
    assert report_text("Report by Kredo Mobility (Pty) Ltd, see https://kredo.co.za/x") == "Report, see"
    assert not has_fact(report_text("CarTrust Vehicle Report")) and not has_fact(report_text("Powered by Kredo"))


def test_recalls_guidance_always_and_never_no_recalls_reported():
    sub = {**SUB, "vehicle_insights": {"insights": {"recalls": [], "common_issues": [], "verified": False}}}
    text = pdf_text(render(sub=sub))
    assert "General guidance, not an official recall check" in text
    assert "No recall information on file." in text
    assert "No recalls reported" not in text and "No known issues" not in text


def test_tyre_and_recalls_absent_cleanly_when_not_run():
    sub = {k: v for k, v in SUB.items() if k not in ("tyre_estimate", "vehicle_insights")}
    text = pdf_text(render(sub=sub))
    assert "Ownership History" in text
    assert "Tyre" not in text and "Recall" not in text


def test_a_corrupt_vendor_pdf_gives_the_json_with_a_note_and_nothing_at_all_is_refused():
    from pdf_documents.cartrust import ReportEmpty, render_ownership_report
    from services.cartrust_ownership import UNREADABLE_PDF, _pdf_extract_ownership_summary, _pdf_extract_sections
    assert _pdf_extract_ownership_summary(vendor_pdf())["count"] == 3  # every confirmed owner row, its ID cell dropped (#473)
    assert _pdf_extract_sections(b"%PDF-1.4 not really a pdf") == ([], {UNREADABLE_PDF})
    text = pdf_text(render(pdf=b"%PDF-1.4 not really a pdf"))
    assert "Financial Interest" in text and "SAMPLE BANK" in text and "could not be read" in text
    # A corrupt PDF and no valid JSON, or JSON with only empty or malformed sections: no facts, refused.
    for ct in (None, "{not json", json.dumps({"pdf_sections": {"a": "x", "b": {"columns": ["A"], "rows": []}}})):
        with pytest.raises(ReportEmpty):
            render_ownership_report(SUB, ct, b"%PDF-1.4 not really a pdf")


def test_malformed_json_sections_do_not_raise():
    ct = json.dumps({"pdf_sections": {
        "a": "not a section", "b": {"columns": "not a list", "rows": "one value"},
        "c": {"heading": "Odd rows", "columns": ["A", {"x": 1}], "rows": [None, 5, {"A": {"nested": 1}}, ["y"] * 40]},
        "d": {"heading": "CarTrust", "rows": [["only", "values"]]}}})
    text = pdf_text(render(ct=ct, pdf=b""))
    assert "one value" in text and "Odd rows" in text and "nested: 1" in text and "Further details" in text
    assert "shortened" in text  # 40 columns cut to the limit, and said


def test_reading_limits_are_said(monkeypatch):
    from services import cartrust_ownership as co
    monkeypatch.setattr(co, "MAX_PAGES", 2)
    text = pdf_text(render(pdf=vendor_pdf(pages=4)))
    assert "This report was shortened" in text and "Extra page" not in text
    monkeypatch.setattr(co, "MAX_PAGES", 60)
    text = pdf_text(render(pdf=vendor_pdf(image_page=True)))
    assert "Part of the source report could not be read (1 page(s)" in text
    monkeypatch.setattr(co, "MAX_PAGE_CHARS", 10)  # every page too dense: none read, the JSON still is
    text = pdf_text(render())
    assert "could not be read (2 page(s)" in text and "PIN MATCHED" in text
    long_cell = json.dumps({"pdf_sections": {"x": {"heading": "Long", "columns": ["A"], "rows": [["Z" * 5000]]}}})
    text = pdf_text(render(ct=long_cell))
    assert "Z" * 600 not in text.replace(" ", "") and "This report was shortened" in text


# --- The routes ---------------------------------------------------------------------------------------------------
VENDOR = vendor_pdf()
STORED = {"status": "completed", "pdf_b64": base64.b64encode(VENDOR).decode(), "callback_payload": {"cartrust_json": CT_JSON},
          "pdf_url": "https://vendor.example/report.pdf", "ack": {"client_guid": "guid-1"}, "fetch_error": None,
          "ownership_status": "populated", "ordered_at": "2026-12-01T10:00:00+00:00",
          "ownership_summary": {"count": 2, "last_change": "2026-04-14",
                                "timeline": [{"name": "EXAMPLE HOLDINGS", "kind": "current", "date_iso": "2026-04-14"}]}}


def _stamp(report: dict) -> None:
    """A stored report derived by the current version (#473): the status poll leaves it alone."""
    from services.cartrust_ownership import OWNERSHIP_DERIVATION_VERSION, source_fingerprint
    report["ownership_derivation"] = {"v": OWNERSHIP_DERIVATION_VERSION,  # what verifying it finds: unchanged
                                      "source": source_fingerprint(report["callback_payload"],
                                                                   base64.b64decode(report["pdf_b64"]))}


_stamp(STORED)
ORDER = {"id": "o1", "user_id": "u1", "status": "completed", "report_type": "kredo_cartrust", "vin": SUB["vin"],
         "make": "Testmake", "report_label": "NaTIS Ownership History", "kredo_ack": {"client_guid": "guid-1"},
         "kredo_client_guid": "guid-1", "registration_number": "XYZ123GP", "result_data": STORED}
FORBIDDEN = ("pdf_b64", "callback_payload", "cartrust_json", "pdf_url", "kredo_ack", "kredo_client_guid", "ack",
             "client_guid", "fetch_error")


class _Cursor:
    def __init__(self, docs):
        self.docs = docs

    def sort(self, *_a, **_k):
        return self

    def limit(self, *_a):
        return self

    def __aiter__(self):
        async def gen():
            for d in self.docs:
                yield d
        return gen()


class _Coll:
    def __init__(self, doc):
        self.doc = doc

    async def find_one(self, *_a, **_k):
        return self.doc

    def find(self, *_a, **_k):
        return _Cursor([self.doc] if self.doc else [])


class _Db:
    def __init__(self, sub=None, order=None, user=None):
        self.submissions, self.vin_report_orders, self.users = _Coll(sub), _Coll(order), _Coll(user)


def _routes(monkeypatch, role, sub_extra=None, fresh=True):
    from routes import cartrust_reports, submission_ai, vin_reports
    user = {"id": "u1", "role": role}

    async def owns(*_a):
        return True

    async def current_ai_results(view):  # the app's freshness check: a stale result is dropped
        return view if fresh else {k: v for k, v in view.items() if k != "vehicle_insights"} | {
            "tyre_estimate": {**view["tyre_estimate"], "inputs_unverified": True}}
    async def reload_user(_current):  # the caller read again now (core.auth.reload_user); None: signed out everywhere
        fresh = cartrust_reports.db.users.doc
        if fresh is None:
            raise HTTPException(401, "Please sign in again.")
        return dict(fresh)
    monkeypatch.setattr(cartrust_reports, "owns", owns)
    monkeypatch.setattr(cartrust_reports, "reload_user", reload_user)
    monkeypatch.setattr(submission_ai, "current_ai_results", current_ai_results)
    monkeypatch.setattr(cartrust_reports, "db", _Db(sub={**SUB, "dealership_id": "D1", "reports": {"kredo_cartrust": STORED},
                                                         **(sub_extra or {})}, user=user))
    monkeypatch.setattr(vin_reports, "db", _Db(order=ORDER, user=user))
    return cartrust_reports, vin_reports, user


@pytest.mark.parametrize("role", ["dealer", "admin"])
def test_neither_route_returns_the_vendor_pdf(monkeypatch, role):
    cartrust_reports, vin_reports, user = _routes(monkeypatch, role)
    sub_resp = asyncio.run(cartrust_reports.kredo_cartrust_pdf("S1", original=False, current=user))
    order_resp = asyncio.run(vin_reports.get_order_pdf("o1", original=False, current=user))
    for resp in (sub_resp, order_resp):
        assert resp.body != VENDOR and "Ownership History" in pdf_text(resp.body)
        assert resp.headers["cache-control"] == "private, no-store"
    assert "Airbag inflator recall" in pdf_text(sub_resp.body)    # the car's current recalls on its report
    assert "Recall" not in pdf_text(order_resp.body)               # a VIN order has no submission

    # ?original=1 opens the vendor's PDF for an admin only; a dealer still gets TradeAPP's report.
    sub_orig = asyncio.run(cartrust_reports.kredo_cartrust_pdf("S1", original=True, current=user)).body
    order_orig = asyncio.run(vin_reports.get_order_pdf("o1", original=True, current=user)).body
    assert (sub_orig == VENDOR) == (role == "admin") and (order_orig == VENDOR) == (role == "admin")


@pytest.mark.parametrize("role, stored, printed", [("dealer", [], False), ("dealer", ["tyres"], True),
                                                   ("dealer", None, True), ("admin", [], True)])
def test_the_tyres_and_recalls_print_for_a_dealer_only_when_bought(monkeypatch, role, stored, printed):
    """#1479: their own paid report. None: a car from before the pick list keeps them."""
    cartrust_reports, _, user = _routes(monkeypatch, role, sub_extra={"trust_report_sections": stored})
    text = pdf_text(asyncio.run(cartrust_reports.kredo_cartrust_pdf("S1", original=False, current=user)).body)
    assert "Ownership History" in text
    assert ("Airbag inflator recall" in text) is printed and ("Tyre replacement estimate" in text) is printed


def test_without_finance_history_no_section_row_or_column_names_a_title_holder():
    """#1479: an owner whose own name holds "finance" stays; what names the title holder goes, wherever it is."""
    from pdf_documents.cartrust import ReportEmpty, render_ownership_report
    ct = {"pdf_sections": {
        "owners": {"heading": "Registered Owners", "columns": ["Owner Name", "Type", "Date"],
                   "rows": [["BLUE FINANCE STAFF CC", "OWNER", "2024-01-02"], ["ROWBANK", "TITLE_HOLDER", "2024-01-02"]]},
        "vehicle": {"heading": "Vehicle Check", "columns": ["Description", "Value"],
                    "rows": [["Title Holder", "LABELBANK"], ["Colour", "WHITE"]]},
        "wide": {"heading": "Registration", "columns": ["Province", "Title holder"], "rows": [["GAUTENG", "COLBANK"]]},
        "holders": {"heading": "Title Holders", "columns": ["Name"], "rows": [["HEADBANK"]]}}}
    text = pdf_text(render_ownership_report(SUB, ct, None, False))
    for kept in ("BLUE FINANCE STAFF CC", "WHITE", "GAUTENG"):
        assert kept in text, kept
    for gone in ("ROWBANK", "LABELBANK", "COLBANK", "HEADBANK"):
        assert gone not in text and gone in pdf_text(render_ownership_report(SUB, ct, None)), gone
    with pytest.raises(ReportEmpty):  # nothing but finance history: refused, never an empty-looking report
        render_ownership_report(SUB, {"pdf_sections": {"f": {"heading": "Financial Interest", "columns": ["Bank"],
                                                            "rows": [["ONLYBANK"]]}}}, None, False)


FINANCE_FORMS = {"pdf_sections": {
    "vehicle": {"heading": "Vehicle Check", "columns": ["Description", "Value"], "rows": [
        ["Financial Interest", "SAMPLE BANK"], ["Financed by", "SAMPLE CREDIT ONE"], ["Finance house", "SAMPLE CREDIT TWO"],
        ["Settlement amount", "SAMPLE CREDIT THREE"], ["Note", "Vehicle financed by SAMPLE CREDIT FOUR"],
        ["Registered owner", "KEPT FINANCE OWNER CC"], ["Colour", "KEPTWHITE"]]},
    "numbered": {"heading": "Checks", "columns": ["No", "Check", "Result"],
                 "rows": [["1", "Financial interest", "SAMPLE CREDIT FIVE"], ["2", "Province", "KEPTGAUTENG"]]},
    "wide": {"heading": "Registration", "columns": ["Status", "Financial Interest", "Finance Company Name"],
             "rows": [["KEPTACTIVE", "SAMPLE CREDIT SIX", "SAMPLE CREDIT SEVEN"]]},
    "owners": {"heading": "Registered Owners", "columns": ["Owner Name", "Type", "Date"], "rows": [
        ["KEPT FINANCE STAFF CC", "OWNER", "2024-01-02"], ["FINANCE HOUSE KEPT CC", "OWNER", "2024-01-02"],
        ["SAMPLE CREDIT EIGHT", "FINANCIAL INTEREST", "2024-01-02"],
        ["Financial Interest", "SAMPLE CREDIT NINE", "2024-01-02"]]}}}
FINANCE_KEPT = ("KEPT FINANCE OWNER CC", "KEPTWHITE", "KEPTGAUTENG", "KEPTACTIVE", "KEPT FINANCE STAFF CC",
                "FINANCE HOUSE KEPT CC")


def test_without_finance_history_no_label_column_or_line_gives_a_finance_value():
    """#1488 review: the finance rule reads row labels, column headers and the PDF's labelled lines, whatever the
    section is called, and never takes an owner for a finance house because of their name."""
    from pdf_documents.cartrust import render_ownership_report
    from services.cartrust_ownership import without_finance
    whole = pdf_text(render_ownership_report(SUB, FINANCE_FORMS, None))
    text = pdf_text(render_ownership_report(SUB, FINANCE_FORMS, None, False))
    assert whole.count("SAMPLE") == 10 and "SAMPLE" not in text and "inanc" not in text.replace("Reference", "")
    for kept in FINANCE_KEPT:
        assert kept in text, kept

    def left(heading, *lines, legal=False):
        return [ln for s in without_finance([{"heading": heading, "lines": list(lines), "legal": legal}]) for ln in s["lines"]]
    kept = ["Colour: WHITE", "Owner: KEPT FINANCE CC", "Registered owner KEPT FINANCE CC",
            "FINANCE HOUSE KEPT CC [HIDDEN] CURRENT OWNER 14/04/2026"]
    assert left("Vehicle Check", *kept, "Financial Interest: SAMPLE BANK", "Financed by SAMPLE CREDIT", "Finance house: X",
                "Owner: J SMITH Financial Interest: SAMPLE CREDIT", "Interest held by SAMPLE BANK",
                "Financial Interest", "SAMPLE CREDIT ON ITS OWN LINE", "Year: 2020") == [*kept, "Year: 2020"]
    # A label on its own line takes its value with it, and any details of it; the next field stays.
    for label in ("Title Holder:", "Title Holder", "Current title holder name:", "Bank:", "Settlement amount:", "Financed by",
                  "Owner: J SMITH Title Holder:"):
        for section in ("Vehicle Check", "Ownership History"):
            if section == "Ownership History" and label == "Settlement amount:":
                continue  # not a label of a person's section
            assert left(section, label, "SAMPLE CAPITAL", "Colour: WHITE") == ["Colour: WHITE"], (section, label)
            assert left(section, label, "Name: SAMPLE CAPITAL", "Account: 77", "Colour: WHITE") == ["Colour: WHITE"], label
            assert left(section, label, "Colour: WHITE", "Year: 2020") == ["Colour: WHITE", "Year: 2020"], label  # no value
    split = [["Title Holder:", ""], ["SAMPLE CAPITAL", ""], ["Colour", "WHITE"], ["Financial Interest"], ["", "SAMPLE LTD"], ["Year", "2020"]]
    assert without_finance([{"heading": "Vehicle Check", "columns": ["Description", "Value"], "rows": split}])[0]["rows"] == [
        ["Colour", "WHITE"], ["Year", "2020"]]
    # In a section that mentions finance a bare name could be anyone's, so only an owner's complete row or line stays.
    assert left("Ownership History", "SAMPLE ON ITS OWN", "Owner: KEPT FINANCE CC", "Financial Interest: SAMPLE CREDIT",
                "SAMPLE [HIDDEN] CURRENT TITLE_HOLDER 14/04/2026") == ["Owner: KEPT FINANCE CC"]
    assert left("Ownership History", "KEPT WITHOUT ANY MENTION") == ["KEPT WITHOUT ANY MENTION"]
    # Fields printed without a colon stay, but never as the value of an empty finance label.
    assert left("Vehicle Check", "Colour WHITE", "Title Holder SAMPLE CAPITAL", "Year 2020", "No records found") == [
        "Colour WHITE", "Year 2020", "No records found"]
    assert left("Vehicle Check", "Title Holder", "IMPORT SAMPLE CAPITAL", "Colour WHITE") == ["Colour WHITE"]
    # Under a finance heading only complete owner rows and the vehicle's own fields stay: a bold cell of the title holder's
    # row reads as one too. Not the finance house's own details, nor the answer that nothing was found.
    assert left("CURRENT TITLE_HOLDER", "18/09/2024", "A JONES [HIDDEN] PREVIOUS OWNER 05/09/2022", "Year: 2020", "Make: BMW") == [
        "A JONES [HIDDEN] PREVIOUS OWNER 05/09/2022", "Year: 2020", "Make: BMW"]
    assert left("Title Holder", "Name: SAMPLE", "Contact: SAMPLE", "MODEL SAMPLE CAPITAL", "Balance: 5") == []
    assert left("Financial Interest", "No records found") == []
    # The supplier's legal limitations are not about this car's finance.
    assert left("Disclaimer", "No liability to financial institutions.", legal=True) == ["No liability to financial institutions."]


HEAD, PLAIN, BOLD, BIG = ("Helvetica-Bold", 12), ("Helvetica", 10), ("Helvetica-Bold", 10), ("Helvetica", 14)


@pytest.mark.parametrize("holder", [
    [("Title Holder:", PLAIN), ("SAMPLE CAPITAL", PLAIN)],
    [("Title Holder:", PLAIN), ("SAMPLE CAPITAL", BOLD)],
    [("Title Holder:", PLAIN), ("SAMPLE CAPITAL", BIG)],
    [("Title Holder:", PLAIN), ("SAMPLE CAPITAL", HEAD)],
    [("Title Holder:", BOLD), ("SAMPLE CAPITAL", BOLD)],
    [("Title Holder", PLAIN), ("SAMPLE CAPITAL", BOLD)],
    [("Title Holder", BOLD), ("SAMPLE CAPITAL", BOLD)],
    # A value over two lines, in either type.
    [("Title Holder:", PLAIN), ("SAMPLE", BOLD), ("CAPITAL", BOLD)],
    [("Title Holder:", PLAIN), ("SAMPLE", PLAIN), ("CAPITAL", PLAIN)],
    [("Title Holder: SAMPLE", BOLD), ("CAPITAL", BOLD)],
    [("Title Holder: SAMPLE", PLAIN), ("CAPITAL", PLAIN)],
    # A label without a value, then the next section.
    [("Title Holder: SAMPLE CAPITAL", PLAIN), ("Bank:", PLAIN)]], ids=str)
@pytest.mark.parametrize("after", [[], [("Mileage History", HEAD), ("Reading: KEPTKM", PLAIN)]], ids=["same section", "next section"])
def test_a_title_holder_split_from_its_label_in_the_pdf_never_prints_without_finance_history(holder, after):
    """#1488 review: read from the document itself, label and value on lines of their own, whatever type the value is
    set in. A bold or larger value is not the next section's heading."""
    from pdf_documents.cartrust import render_ownership_report
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    # The unrelated fields follow the holder in its own section, or (`after`) come before it with a section after it.
    fields = [("Year: KEPTYEAR", PLAIN), ("Make: KEPTMAKE", PLAIN)]
    page = [("Vehicle Check", HEAD), ("Colour: KEPTWHITE", PLAIN), *(fields + holder + after if after else holder + fields)]
    for n, (text, (font, size)) in enumerate(page):
        c.setFont(font, size)
        c.drawString(40, 780 - 20 * n, text)
    c.save()
    text = pdf_text(render_ownership_report(SUB, None, buf.getvalue(), False))
    assert "SAMPLE" not in text and "CAPITAL" not in text
    # Also under a bold "Title Holder" without a colon, which reads as a section of its own.
    for kept in ("KEPTWHITE", "KEPTYEAR", "KEPTMAKE", *(["Mileage History", "KEPTKM"] if after else [])):
        assert kept in text, kept
    full = " ".join(pdf_text(render_ownership_report(SUB, None, buf.getvalue())).split())
    assert "SAMPLE CAPITAL" in full and "KEPTWHITE" in full and "KEPTYEAR" in full


OWNER_ROW = "KEPTOWNER ONE [HIDDEN] CURRENT OWNER 01/02/2024"
BROKEN_ROWS = {  # the title holder's row in the ownership table, as the PDF may break it
    "whole": ["SAMPLE CAPITAL [HIDDEN] CURRENT TITLE_HOLDER 18/09/2024"],
    "before CURRENT": ["SAMPLE CAPITAL [HIDDEN]", "CURRENT TITLE_HOLDER 18/09/2024"],
    "before TITLE_HOLDER": ["SAMPLE CAPITAL [HIDDEN] CURRENT", "TITLE_HOLDER 18/09/2024"],
    "before the date": ["SAMPLE CAPITAL [HIDDEN] CURRENT TITLE_HOLDER", "18/09/2024"],
    "in the name": ["SAMPLE", "CAPITAL [HIDDEN] CURRENT TITLE_HOLDER 18/09/2024"],
    "name after": ["SAMPLE [HIDDEN] CURRENT TITLE_HOLDER 18/09/2024", "CAPITAL (PTY) LTD"],
    "in the role": ["SAMPLE CAPITAL [HIDDEN] CURRENT TITLE_", "HOLDER 18/09/2024"],
    "every cell": ["SAMPLE CAPITAL", "[HIDDEN]", "CURRENT", "TITLE_HOLDER", "18/09/2024"]}
LONG_VALUES = {  # a finance field over several lines, in a section of fields
    "three plain lines": [("Title Holder", PLAIN), ("FIRST SAMPLE", PLAIN), ("SAMPLE CAPITAL", PLAIN)],
    "plain then bold": [("Title Holder:", PLAIN), ("FIRST SAMPLE", PLAIN), ("SAMPLE CAPITAL", BOLD)],
    "plain then two bold": [("Title Holder:", PLAIN), ("FIRST SAMPLE", PLAIN), ("SAMPLE", BOLD), ("CAPITAL", BOLD)],
    "same line then bold": [("Title Holder: FIRST SAMPLE", PLAIN), ("SAMPLE CAPITAL", BOLD)],
    "a name field then bold": [("Title Holder:", PLAIN), ("Name: FIRST SAMPLE", PLAIN), ("SAMPLE CAPITAL", BOLD)]}


BOLD_ROWS = {  # a bold cell in the middle of the row, which reads like a section's heading (#1488 review)
    "bold status and role": [("SAMPLE CAPITAL [HIDDEN]", PLAIN), ("CURRENT TITLE_HOLDER", BOLD), ("18/09/2024", PLAIN)],
    "bold role": [("SAMPLE CAPITAL [HIDDEN] CURRENT", PLAIN), ("TITLE HOLDER", BOLD), ("18/09/2024", PLAIN)],
    "bold status": [("SAMPLE CAPITAL [HIDDEN]", PLAIN), ("CURRENT", BOLD), ("TITLE_HOLDER 18/09/2024", PLAIN)],
    # Without the [HIDDEN] marker the bold cell does read as a heading; what follows the row still stays.
    "no marker": [("SAMPLE CAPITAL", PLAIN), ("CURRENT TITLE_HOLDER", BOLD), ("18/09/2024", PLAIN)],
    "marker without brackets": [("SAMPLE CAPITAL HIDDEN", PLAIN), ("CURRENT TITLE_HOLDER", BOLD), ("18/09/2024", PLAIN)],
    "no marker, bold role": [("SAMPLE CAPITAL CURRENT", PLAIN), ("TITLE HOLDER", BOLD), ("18/09/2024", PLAIN)]}


@pytest.mark.parametrize("style", [PLAIN, BOLD], ids=["plain", "bold name"])
@pytest.mark.parametrize("layout", [*BROKEN_ROWS, *BOLD_ROWS, *LONG_VALUES])
def test_the_dealers_download_never_names_the_title_holder_however_the_pdf_breaks_it(monkeypatch, layout, style):
    """#1488 re-review: through the dealer's own route. The owner's rows, one of them broken too, and the car's fields stay."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    if layout not in LONG_VALUES:
        (first, _), *rest = BOLD_ROWS.get(layout) or [(ln, PLAIN) for ln in BROKEN_ROWS[layout]]
        page = [("Ownership History", HEAD), ("Name ID Status Type Date", PLAIN), (OWNER_ROW, PLAIN), (first, style), *rest,
                ("KEPTOWNER THREE [HIDDEN] PREVIOUS OWNER 05/09/2022", PLAIN), ("Year: KEPTYEAR", PLAIN), ("Make: KEPTMAKE", PLAIN),
                ("KEPTOWNER TWO [HIDDEN] PREVIOUS", PLAIN), ("OWNER 03/04/2020", PLAIN), ("Vehicle Check", HEAD),
                ("Colour: KEPTWHITE", PLAIN)]
        kept = ("KEPTOWNER ONE", "KEPTOWNER TWO", "KEPTOWNER THREE", "KEPTWHITE", "KEPTYEAR", "KEPTMAKE")
    else:
        page = [("Vehicle Check", HEAD), ("Colour: KEPTWHITE", PLAIN), *LONG_VALUES[layout], ("Year: KEPTYEAR", PLAIN),
                ("Ownership History", HEAD), (OWNER_ROW, PLAIN)]
        kept = ("KEPTWHITE", "KEPTYEAR", "KEPTOWNER ONE")
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    for n, (text, (font, size)) in enumerate(page):
        c.setFont(font, size)
        c.drawString(40, 780 - 20 * n, text)
    c.save()
    report = {**STORED, "pdf_b64": base64.b64encode(buf.getvalue()).decode(), "callback_payload": None}
    _stamp(report)

    def download(bought):
        routes, _, user = _routes(monkeypatch, "dealer", sub_extra={"trust_report_sections": bought,
                                                                    "reports": {"kredo_cartrust": {**report, "sections": bought}}})
        return pdf_text(asyncio.run(routes.kredo_cartrust_pdf("S1", original=False, current=user)).body)
    text, full = download(["ownership"]), download(["ownership", "finance"])
    assert "SAMPLE" not in text and "CAPITAL" not in text
    assert "SAMPLE" in full and "CAPITAL" in full
    for value in kept:
        assert value in text and value in full, value


@pytest.mark.parametrize("cells", [
    ["SAMPLE CAPITAL", "[HIDDEN]", "CURRENT", "TITLE_HOLDER", "18/09/2024"],
    ["SAMPLE CAPITAL", "[HIDDEN]", "PREVIOUS", "TITLE HOLDER", "18/09/2024"],
    ["IMPORT SAMPLE", "BANK", "[HIDDEN]", "CURRENT TITLE_HOLDER", "18/09/2024"],
    ["SAMPLE", "CAPITAL", "CURRENT", "TITLE_HOLDER", "18/09/2024"],
    ["SAMPLE CAPITAL", "HIDDEN", "CURRENT", "TITLE HOLDER", "18/09/2024"]], ids=lambda c: "-".join(c[1:4]))
def test_no_way_of_breaking_and_bolding_the_title_holders_row_prints_the_name(cells):
    """#1488 review: every layout, not the ones seen so far: a line break or none after each cell, each line plain or
    bold. The name never stays, the owners and the car's fields around it do, and the full copy has it all."""
    from itertools import product

    from services.cartrust_ownership import _pdf_extract_sections, without_finance
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    layouts = 0
    for cuts in product(" \n", repeat=len(cells) - 1):
        lines = "".join(c + cut for c, cut in zip(cells, [*cuts, ""])).split("\n")
        for styles in product((PLAIN, BOLD), repeat=len(lines)):
            layouts += 1
            broken = list(zip(lines, styles))
            page = [("Ownership History", HEAD), ("Name ID Status Type Date", PLAIN), (OWNER_ROW, PLAIN), *broken,
                    ("Year KEPTYEAR", PLAIN), ("Make: KEPTMAKE", PLAIN), ("KEPTOWNER TWO [HIDDEN] PREVIOUS OWNER 03/04/2020", PLAIN),
                    ("Vehicle Confirmation", HEAD), ("Colour: KEPTWHITE", PLAIN)]
            buf = io.BytesIO()
            c = canvas.Canvas(buf, pagesize=A4)
            for n, (text, (font, size)) in enumerate(page):
                c.setFont(font, size)
                c.drawString(40, 780 - 20 * n, text)
            c.save()
            full = _pdf_extract_sections(buf.getvalue())[0]
            left = str(without_finance(full))
            name = [w for w in " ".join(cells).split() if w in ("IMPORT", "SAMPLE", "CAPITAL", "BANK")]
            assert not [w for w in name if w in left], broken
            for kept in ("KEPTOWNER ONE", "KEPTOWNER TWO", "KEPTYEAR", "KEPTMAKE", "KEPTWHITE"):
                assert kept in left and kept in str(full), (kept, broken)
            assert all(w in str(full) for w in name), broken
    assert layouts == 162


def test_a_bold_value_stays_with_its_label_and_a_heading_stays_a_heading():
    """#1488 review: a label's value is joined to it before headings are inferred; an empty label before a real heading
    doesn't swallow it, and an owner's section still hides its numbers."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    from services.cartrust_ownership import _pdf_extract_sections
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    for n, (text, (font, size)) in enumerate([
            ("Vehicle Check", HEAD), ("Colour:", PLAIN), ("WHITE", BOLD), ("Title Holder:", PLAIN), ("SAMPLE CAPITAL", BOLD),
            ("Bank:", PLAIN), ("Ownership History", HEAD), ("Reference 778899", PLAIN), ("Bank:", PLAIN),
            ("Owner Extras", HEAD), ("Reference 665544", PLAIN)]):
        c.setFont(font, size)
        c.drawString(40, 780 - 20 * n, text)
    c.save()
    secs = [(s["heading"], s["lines"]) for s in _pdf_extract_sections(buf.getvalue())[0]]
    assert secs[0] == ("Vehicle Check", ["Colour: WHITE", "Title Holder: SAMPLE CAPITAL", "Bank:"])
    assert secs[1][0] == "Ownership History"
    assert "778899" not in str(secs) and "665544" not in str(secs)


def test_stale_or_unverified_tyre_and_recalls_are_left_out(monkeypatch):
    cartrust_reports, _, user = _routes(monkeypatch, "dealer", fresh=False)
    text = pdf_text(asyncio.run(cartrust_reports.kredo_cartrust_pdf("S1", original=False, current=user)).body)
    assert "Ownership History" in text and "Recall" not in text and "Tyre" not in text


def _while_rendering(monkeypatch, cr, change):
    """Run ``change`` in the middle of the render, as if it happened while the report was being built."""
    real = cr.render_ownership_report

    def render(*a):
        out = real(*a)
        change()
        return out
    monkeypatch.setattr(cr, "render_ownership_report", render)


@pytest.mark.parametrize("case, role, status", [
    ("signed out everywhere", "dealer", 401), ("removed from the group", "dealer", 403),
    ("admin demoted", "admin", 403), ("report replaced", "dealer", 409), ("report replaced", "admin", 409)])
def test_access_and_the_report_are_checked_again_after_the_render(monkeypatch, case, role, status):
    """#404 review: after the render the caller is read again through every session check (admins too), the car must
    still be theirs and the report must be the one that was rendered."""
    cr, vr, user = _routes(monkeypatch, role)

    async def owns(fresh, _record):  # tenancy's check against the caller's dealerships as read again
        return "D1" in fresh.get("dealership_ids", ["D1"])
    monkeypatch.setattr(cr, "owns", owns)

    def change():
        if case == "signed out everywhere":
            cr.db.users.doc = None
        elif case == "removed from the group":
            cr.db.users.doc = {**user, "dealership_ids": []}
        elif case == "admin demoted":
            cr.db.users.doc = {**user, "role": "dealer"}
        else:
            replaced = {**STORED, "completed_at": "2026-12-07T09:00:00+00:00"}
            cr.db.submissions.doc = {**cr.db.submissions.doc, "reports": {"kredo_cartrust": replaced}}
            vr.db.vin_report_orders.doc = {**ORDER, "result_data": replaced}
    calls = [lambda: cr.kredo_cartrust_pdf("S1", original=False, current=user)]
    if case != "removed from the group":  # a VIN order belongs to its user, not a dealership
        calls.append(lambda: vr.get_order_pdf("o1", original=False, current=user))
    _while_rendering(monkeypatch, cr, change)
    for call in calls:
        cr.db.users.doc = dict(user)
        cr.db.submissions.doc = {**SUB, "dealership_id": "D1", "reports": {"kredo_cartrust": STORED}}
        vr.db.vin_report_orders.doc = ORDER
        with pytest.raises(HTTPException) as e:
            asyncio.run(call())
        assert e.value.status_code == status, case


def _order_route(monkeypatch, stored_report, matched):
    from types import SimpleNamespace

    from routes import cartrust
    sub = {**SUB, "vin": "WVWZZZ1KZ6W612345", "dealership_id": "D1", "mileage": 1000,
           **({"reports": {"kredo_cartrust": stored_report}} if stored_report else {})}

    class Subs:
        async def find_one(self, *_a, **_k):
            return sub

        async def update_one(self, *_a, **_k):
            return SimpleNamespace(matched_count=matched, modified_count=matched)

    class Kredo:
        async def order_cartrust_pdf(self, **_k):
            return {"client_guid": "guid-1", "pdf_url": "https://vendor.example/report.pdf"}

    async def owns(*_a):
        return True
    monkeypatch.setattr(cartrust, "db", SimpleNamespace(submissions=Subs(), operations_settings=Subs()))
    monkeypatch.setattr(cartrust, "owns", owns)
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    monkeypatch.setattr(cartrust, "_extract_plate_from_license_disk", lambda _s, _vin: "XYZ123GP")
    user = {"id": "u1", "role": "dealer", "email": "jane@example-dealer.test"}
    return asyncio.run(cartrust.kredo_cartrust_order(cartrust.KredoCartrustOrderRequest(submission_id="S1"),
                                                     current=user))


@pytest.mark.parametrize("stored, matched", [(STORED, 0), (None, 1)])
def test_ordering_returns_no_vendor_acknowledgement_or_payload(monkeypatch, stored, matched):
    """#404 review: the order route itself, both when another order completed meanwhile and on a new order."""
    blob = json.dumps(_order_route(monkeypatch, stored, matched))
    leaked = [k for k in FORBIDDEN if f'"{k}"' in blob] + [m for m in ("vendor.example", "guid-1", "jane@") if m in blob]
    assert not leaked, leaked
    assert ('"completed"' if stored else '"pending"') in blob


def test_a_stored_error_reaches_a_dealer_only_as_a_fixed_message():
    from core.cover_view import REPORT_FAILED, failed_message, ownership_report_view, vin_order_view
    view = ownership_report_view({"status": "failed", "error": "Kredo upstream said: boom at 10.0.0.1"})
    stored = {**ORDER, "status": "failed", "error": "CarTrust: boom"}
    order = vin_order_view(stored)
    assert view["error"] == REPORT_FAILED
    assert order["error"] == failed_message(stored) and "boom" not in order["error"] and "CarTrust" not in order["error"]


def test_identifiers_of_any_shape_are_hidden_and_vehicle_ones_kept():
    """#404 review: fail closed on identifiers the patterns can't know (a bare foreign ID in its own cell), while a
    vehicle's own identifiers stay."""
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import HIDDEN, _json_sections, person_text, report_text
    assert report_text("Policy 9876543210 Engine number: CZE1234567") == f"Policy {HIDDEN} Engine number: CZE1234567"
    assert report_text("VIN WVWZZZ1KZ6W612345 on 14/04/2026, price R1,250,000") == \
        "VIN WVWZZZ1KZ6W612345 on 14/04/2026, price R1,250,000"
    assert person_text("DOE X12345 PREVIOUS OWNER 25/11/2020") == f"DOE {HIDDEN} PREVIOUS OWNER 25/11/2020"
    ct = {"pdf_sections": {"owners": {"heading": "Previous Owners", "columns": ["Surname", "Reference", "Date"],
                                      "rows": [["DOE", "X99887", "2020-11-25"], ["SMITH", "AB12", "2018-02-02", "QQ5"]]}}}
    rows = _json_sections(ct, set())[0]["rows"]
    assert rows == [["DOE", HIDDEN, "2020-11-25"], ["SMITH", HIDDEN, "2018-02-02", HIDDEN]]  # unknown columns hidden
    summary = ownership_report_view({"ownership_summary": {"timeline": [{"name": "SMITH X1234567", "kind": "previous"}]}})
    assert summary["ownership_summary"]["timeline"][0]["name"] == f"SMITH {HIDDEN}"


def test_nested_cuts_malformed_sections_and_the_cell_total_are_said(monkeypatch):
    from services import cartrust_ownership as co
    notes = set()
    co.cell(list(range(50)), notes)
    assert co.SHORTENED in notes
    notes = set()
    assert co._json_sections({"pdf_sections": ["not", "sections"]}, notes) == [] and co.UNREADABLE_JSON in notes
    monkeypatch.setattr(co, "MAX_CELLS", 3)
    notes = set()
    many = {"pdf_sections": {"a": {"heading": "Mileage", "columns": ["Km"], "rows": [[n] for n in range(10)]}}}
    assert len(co._json_sections(many, notes)[0]["rows"]) == 3 and co.SHORTENED in notes


@pytest.mark.parametrize("role", ["dealer", "admin"])
def test_dealer_json_never_carries_the_vendor_pdf_or_payload(monkeypatch, role):
    from core.cover_view import without_vendor_report
    cartrust_reports, vin_reports, user = _routes(monkeypatch, role)
    responses = [
        asyncio.run(cartrust_reports.kredo_cartrust_status("S1", current=user)),
        asyncio.run(vin_reports.get_order("o1", current=user)),
        asyncio.run(vin_reports.my_orders(current=user)),
        asyncio.run(vin_reports.order_by_request("r1", current=user)),
    ]
    if role == "dealer":
        responses.append(without_vendor_report({"id": "S1", "reports": {"kredo_cartrust": dict(STORED)}}))
    blob = json.dumps(responses)
    leaked = [k for k in FORBIDDEN if f'"{k}"' in blob] + [m for m in ("vendor.example", STORED["pdf_b64"][:40]) if m in blob]
    if role == "dealer":
        assert not leaked, leaked
        # What the app shows is still there.
        assert '"ownership_status": "populated"' in blob and "EXAMPLE HOLDINGS" in blob and '"report_label"' in blob
    else:
        assert "pdf_b64" in leaked  # admins may see the stored record


def test_no_stored_data_is_a_plain_404_and_no_facts_a_422():
    from routes.cartrust_reports import ownership_report_pdf
    with pytest.raises(HTTPException) as e:
        asyncio.run(ownership_report_pdf({"status": "completed"}, {}))
    assert e.value.status_code == 404
    corrupt = {"pdf_b64": base64.b64encode(b"%PDF-1.4 broken").decode(), "callback_payload": {"cartrust_json": "{bad"}}
    with pytest.raises(HTTPException) as e:
        asyncio.run(ownership_report_pdf(corrupt, {}))
    assert e.value.status_code == 422 and "TradeApp" in e.value.detail and e.value.headers["Cache-Control"]
    not_base64 = {"pdf_b64": "@@@not base64@@@", "callback_payload": {"cartrust_json": "{bad"}}
    with pytest.raises(HTTPException) as e:
        asyncio.run(ownership_report_pdf(not_base64, {}))
    assert e.value.status_code == 422


def test_an_oversized_stored_pdf_is_not_decoded(monkeypatch):
    from routes import cartrust_reports
    monkeypatch.setattr(cartrust_reports, "MAX_PDF_B64", 100)
    out = asyncio.run(cartrust_reports.ownership_report_pdf(STORED, {}))
    text = pdf_text(out)
    assert "document could not be read" in text and "PIN MATCHED" in text and "Mileage History" not in text
    with pytest.raises(HTTPException) as e:  # an admin's original is never decoded past the limit either
        asyncio.run(cartrust_reports.ownership_report_pdf(STORED, {}, original=True))
    assert e.value.status_code == 404


def test_overload_is_refused_and_a_slot_is_held_until_its_worker_ends(monkeypatch):
    from routes import cartrust_reports as cr
    # Both slots busy: refused at once, never queued.
    assert cr._render_slots.acquire(blocking=False) and cr._render_slots.acquire(blocking=False)
    try:
        with pytest.raises(HTTPException) as e:
            asyncio.run(cr.ownership_report_pdf(STORED, {}))
        assert e.value.status_code == 503 and e.value.headers["Retry-After"]
    finally:
        cr._render_slots.release()
        cr._render_slots.release()

    # A render past the timeout: the caller gets 503 while the worker keeps its slot until it really ends.
    gate = threading.Event()

    def slow(*_a):
        gate.wait(5)
        return b"%PDF-late"
    monkeypatch.setattr(cr, "render_ownership_report", slow)
    monkeypatch.setattr(cr, "RENDER_TIMEOUT_S", 0.2)

    async def scenario():
        with pytest.raises(HTTPException) as e:
            await cr.ownership_report_pdf(STORED, {})
        assert e.value.status_code == 503
        assert cr._render_slots._value == cr.RENDER_SLOTS - 1  # still held by the running worker
        gate.set()
        for _ in range(100):
            if cr._render_slots._value == cr.RENDER_SLOTS:
                return True
            await asyncio.sleep(0.02)
        return False
    assert asyncio.run(scenario())
