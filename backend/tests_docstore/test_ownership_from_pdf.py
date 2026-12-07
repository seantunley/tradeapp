"""#467 and its review (#473): a completed ownership report's owners, from the PDF's confirmed owner rows when the
callback JSON's block is all "No Record Found" (TA-000001's real shape), else from the JSON. "no_record" only when
that is authoritative; a PDF that couldn't be read in full never makes one. One bounded read; counts from the same
rows as the timeline; a stamp so a report is parsed once; derivations written only if the report is still the one
read; a paginated start-up worker. Names are shown to dealers (#404), never an ID number. All data is synthetic."""
import base64
import io
import json

import pytest
from test_api_core import URL, auth, run
from test_ownership_report import vendor_pdf

EMPTY = {"OwnerID": "No Record Found", "OwnerInitials": "No Record Found", "OwnerNationality": "No Record Found",
         "OwnerSurname": "No Record Found", "PreviousOwnerDate": "No Record Found", "PreviousOwnerID": "No Record Found"}
REAL_SHAPE = {"cartrust_json": json.dumps({"ownership": EMPTY})}
ROWS = ["Ownership History", "Name ID Type Date", "EXAMPLE HOLDINGS (PTY) LTD [HIDDEN] CURRENT OWNER 14/04/2026",
        "DOE 8001015009087 PREVIOUS OWNER 25/11/2020"]


def pdf(*pages, image_pages=()):
    """A PDF whose pages hold these lines; image_pages hold only an image (like a scanned page)."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    for n, lines in enumerate(pages):
        if n in image_pages:
            from PIL import Image
            from reportlab.lib.utils import ImageReader
            c.drawImage(ImageReader(Image.new("RGB", (20, 20), "white")), 40, 600, 100, 100)
        y = 800
        for line in lines:
            c.drawString(40, y, line)
            y -= 18
        c.showPage()
    c.save()
    return buf.getvalue()


def test_one_bounded_read_with_confirmed_rows_and_an_outcome(monkeypatch):
    from services import cartrust_ownership as co
    read = co.read_pdf_owners
    assert read(None) == {"outcome": "absent", "rows": []}
    headings = read(pdf(["Ownership History", "Ownership Type", "Ownership Status", "CURRENT OWNER PREVIOUS OWNER"]))
    assert headings == {"outcome": "complete", "rows": []}  # headings alone are not owners
    rows = read(pdf(ROWS))
    assert rows["outcome"] == "complete"
    assert rows["rows"] == [{"name": "EXAMPLE HOLDINGS (PTY) LTD", "kind": "current", "date_iso": "2026-04-14"},
                            {"name": "DOE", "kind": "previous", "date_iso": "2020-11-25"}]  # the ID cell dropped
    assert len(read(pdf(ROWS + ROWS[2:]))["rows"]) == 2  # the same owner twice is one owner
    late = read(pdf(*([["Filler page"]] * 11), ROWS))  # owners on page 12: past the old ten-page limit
    assert late["outcome"] == "complete" and len(late["rows"]) == 2
    assert read(pdf([], image_pages={0})) == {"outcome": "unreadable", "rows": []}  # scanned: no text at all
    assert read(b"%PDF-1.4 not really a pdf") == {"outcome": "unreadable", "rows": []}
    assert read(pdf(ROWS, ["Second page"])[:300]) == {"outcome": "unreadable", "rows": []}  # truncated: nothing invented
    part = read(pdf([], ROWS, image_pages={0}))  # a scanned page, then the owners
    assert part["outcome"] == "partial" and len(part["rows"]) == 2
    monkeypatch.setattr(co, "MAX_PAGES", 1)
    assert read(pdf(["Cover page"], ROWS)) == {"outcome": "partial", "rows": []}  # past the page limit


def test_no_record_only_when_authoritative_and_counts_from_rows():
    from services.cartrust_ownership import derive_ownership
    assert derive_ownership(REAL_SHAPE, pdf(["Ownership History", "Name ID Type Date"])) == ("no_record", None)
    assert derive_ownership(REAL_SHAPE, None) == ("no_record", None)  # no PDF to contradict the JSON
    assert derive_ownership(REAL_SHAPE, b"%PDF-corrupt") == ("unknown", None)  # unreadable: never "no record"
    assert derive_ownership(REAL_SHAPE, pdf([], image_pages={0})) == ("unknown", None)  # scanned
    assert derive_ownership(REAL_SHAPE, pdf([], ["Ownership History"], image_pages={0}))[0] == "unknown"  # partial
    assert derive_ownership({"cartrust_json": "{}"}, None) == ("unknown", None)  # no ownership block
    status, summary = derive_ownership(REAL_SHAPE, pdf(ROWS))
    assert status == "populated" and summary["count"] == 2 and len(summary["timeline"]) == 2 and summary["complete"]
    assert summary["last_change"] == "2026-04-14"
    # The JSON's own counts: one owner per owner, never one per key (an ID and a surname are the same owner).
    keyed = {"cartrust_json": {"ownership": {**EMPTY, "OwnerSurname": "SMITH", "OwnerID": "8001015009087",
                                             "PreviousOwnerSurname": "DOE", "PreviousOwnerID": "7001015009088",
                                             "PreviousOwner2_Surname": "NKOSI", "PreviousOwner2_ID": "6001015009089"}}}
    assert derive_ownership(keyed, None) == ("populated", {"count": 3, "last_change": None, "timeline": [],
                                                            "complete": False})
    listed = {"cartrust_json": {"owner_history": [{"Surname": "DOE", "Date": "2020-11-25"},
                                                  {"Surname": "DOE", "Date": "2020-11-25", "ID": "7001015009088"},
                                                  {"ID": "6001015009089"}, {"Surname": "No Record Found"}]}}
    status, summary = derive_ownership(listed, None)
    assert status == "populated" and summary["count"] == 1 and summary["last_change"] == "2020-11-25"
    # PDF rows win, so the count and the owners listed always agree.
    status, summary = derive_ownership(keyed, pdf(ROWS))
    assert summary["count"] == 2 and [r["name"] for r in summary["timeline"]] == ["EXAMPLE HOLDINGS (PTY) LTD", "DOE"]


def test_writes_keep_known_data_and_a_report_is_derived_once():
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import (OWNERSHIP_DERIVATION_VERSION, derive_ownership, needs_ownership,
                                             ownership_fields, source_fingerprint)
    fp = "f" * 32
    assert ownership_fields("unknown", None, "populated", fp) == {
        "ownership_derivation": {"v": OWNERSHIP_DERIVATION_VERSION, "source": fp}}  # unreadable: populated kept
    assert ownership_fields("unknown", None, None, fp)["ownership_status"] == "unknown"
    assert ownership_fields("no_record", None, "populated", fp)["ownership_summary"] is None  # authoritative: cleared
    b64 = base64.b64encode(pdf(ROWS)).decode()
    stored = {"status": "completed", "callback_payload": REAL_SHAPE, "pdf_b64": b64}
    assert needs_ownership(stored)
    stored.update(ownership_fields(*derive_ownership(REAL_SHAPE, pdf(ROWS)), None, source_fingerprint(REAL_SHAPE, b64)))
    assert not needs_ownership(stored)  # stamped: not read again
    assert needs_ownership({**stored, "pdf_b64": base64.b64encode(pdf(ROWS[:2])).decode()})  # new PDF: read again
    assert needs_ownership({**stored, "ownership_derivation": {**stored["ownership_derivation"], "v": 1}})
    view = ownership_report_view(stored)
    names = [e.get("name") or "" for e in view["ownership_summary"]["timeline"]]
    assert "DOE" in names and "8001015009087" not in json.dumps(view)  # names shown (#404), ID numbers never


NEEDS_DB = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


@NEEDS_DB
def test_the_start_up_worker_pages_through_every_report_once(monkeypatch):
    from routes import cartrust_reports as cr
    monkeypatch.setattr(cr, "REDERIVE_PAGE", 2)  # five cars and two orders: several pages, none starved
    b64 = base64.b64encode(pdf(ROWS)).decode()
    report = {"status": "completed", "ownership_status": "pending", "pdf_b64": b64, "callback_payload": REAL_SHAPE}
    calls = []
    real = cr.derive_ownership
    monkeypatch.setattr(cr, "derive_ownership", lambda cb, b: calls.append(1) or real(cb, b))

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": f"car-{n}", "dealership_id": "DB", "reports": {"kredo_cartrust": report}}
                                          for n in range(5)])
        await db.vin_report_orders.insert_many([{"id": f"o-{n}", "report_type": "kredo_cartrust", "status": "completed",
                                                 "result_data": report} for n in range(2)])
        first = await cr.rederive_stored_ownership()
        parsed = len(calls)
        again = await cr.rederive_stored_ownership()  # stamped: nothing parsed again
        cars = await db.submissions.find({"id": {"$regex": "^car-"}}, {"_id": 0}).to_list(None)
        orders = await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)
        return first, parsed, again, len(calls), cars, orders

    first, parsed, again, total, cars, orders = run(monkeypatch, scenario)
    assert first == 7 and parsed == 7 and again == 0 and total == 7
    assert all(c["reports"]["kredo_cartrust"]["ownership_status"] == "populated" for c in cars)
    assert all(o["result_data"]["ownership_summary"]["count"] == 2 for o in orders)


@NEEDS_DB
def test_the_status_poll_derives_once_never_over_a_newer_report_and_rechecks_access(monkeypatch):
    from routes import cartrust_reports as cr
    b64 = base64.b64encode(pdf(ROWS)).decode()
    report = {"status": "completed", "ownership_status": "pending", "pdf_b64": b64, "callback_payload": REAL_SHAPE,
              "completed_at": "2026-12-07T13:31:20+00:00", "last_callback_at": "2026-12-07T13:31:20+00:00"}
    calls, during = [], {}
    real = cr.derive_ownership

    def derive(cb, b):
        calls.append(1)
        if "hook" in during:
            during["hook"]()
        return real(cb, b)
    monkeypatch.setattr(cr, "derive_ownership", derive)

    async def scenario(api, tokens, db):
        import asyncio
        b = auth(tokens["b"])
        poll = lambda: api.get("/api/kredo/cartrust/status/sub-b", headers=b)  # noqa: E731
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": report}}})
        first = (await poll()).json()["report"]
        second = (await poll()).json()["report"]
        r = {"first": first["ownership_status"], "names": [e.get("name") for e in first["ownership_summary"]["timeline"]],
             "parsed": len(calls), "second": second["ownership_status"]}

        # A callback lands while the poll derives: the poll writes nothing over it and answers with it.
        loop = asyncio.get_running_loop()
        newer = {**report, "last_callback_at": "2026-12-07T13:34:29+00:00", "ownership_status": "no_record"}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": report}}})
        during["hook"] = lambda: asyncio.run_coroutine_threadsafe(db.submissions.update_one(
            {"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": newer}}), loop).result(10)
        raced = (await poll()).json()["report"]
        await asyncio.sleep(0.2)
        stored = (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]
        r["raced"] = (raced["ownership_status"], stored["ownership_status"], stored.get("ownership_derivation"))

        # The dealer moves to another dealership while the poll derives: refused.
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": report}}})
        during["hook"] = lambda: asyncio.run_coroutine_threadsafe(db.users.update_one(
            {"id": "ub"}, {"$set": {"dealership_id": "DA"}}), loop).result(10)
        r["moved"] = (await poll()).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["first"] == "populated" and "DOE" in r["names"]
    assert r["parsed"] == 1 and r["second"] == "populated"  # stamped: the second poll parses nothing
    assert r["raced"] == ("no_record", "no_record", None)  # the newer callback stands; nothing written over it
    assert r["moved"] == 403
