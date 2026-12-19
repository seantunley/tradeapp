"""#467 and its reviews (#473): a completed ownership report's owners. From the PDF's confirmed owner rows when the
callback JSON's block is all "No Record Found" (TA-000001's real shape), else from recognised owner fields in the
JSON. "no_record" only on explicit, authoritative absence; anything unreadable, empty or unrecognised is "unknown".
One bounded read, a partial flag, counts from the same rows as the timeline. Stored data is sealed at rest (#472):
it is read through its accessors and the owner summary is written sealed. A stamp of the content read (and a cheap
digest of the stored form) so a report is parsed once; writes only if the stored report is still the one read
(content identity); every derivation is bounded; the status poll reads the caller and the record again. Names are
shown to dealers (#404), never an ID number. All data is synthetic."""
import base64
import io
import json

import pytest
from test_api_core import URL, auth, run

EMPTY = {"OwnerID": "No Record Found", "OwnerInitials": "No Record Found", "OwnerNationality": "No Record Found",
         "OwnerSurname": "No Record Found", "PreviousOwnerDate": "No Record Found", "PreviousOwnerID": "No Record Found"}
REAL_SHAPE = {"cartrust_json": json.dumps({"ownership": EMPTY})}
ROWS = ["Ownership History", "Name ID Type Date", "EXAMPLE HOLDINGS (PTY) LTD [HIDDEN] CURRENT OWNER 14/04/2026",
        "DOE 8001015009087 PREVIOUS OWNER 25/11/2020"]
NINE = ["Ownership History", "Name ID Type Date", "OWNER ONE [HIDDEN] CURRENT OWNER 14/04/2026",
        *[f"OWNER {w} [HIDDEN] PREVIOUS OWNER 0{n}/02/20{10 + n}" for n, w in
          enumerate(("TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE"), start=1)]]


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


def sealed_report(content: dict, pdf_bytes: bytes, **more) -> dict:
    """A completed report as #472 stores it: the callback content and the PDF sealed at rest."""
    from core import field_crypto
    from services.cartrust_store import seal_payload, seal_pdf
    return {"status": "completed", "callback_payload": seal_payload(content),
            "pdf_b64": seal_pdf(base64.b64encode(pdf_bytes).decode(), field_crypto.CARTRUST_PDF), **more}


def test_one_bounded_read_with_confirmed_rows_and_an_outcome(monkeypatch):
    from services import cartrust_ownership as co
    read = co.read_pdf_owners
    assert read(None) == {"outcome": "absent", "rows": [], "section": False}
    headings = read(pdf(["Ownership History", "Ownership Type", "Ownership Status", "CURRENT OWNER PREVIOUS OWNER"]))
    assert headings == {"outcome": "complete", "rows": [], "section": True}  # headings alone are not owners
    rows = read(pdf(ROWS))
    assert rows["outcome"] == "complete"
    assert rows["rows"] == [{"name": "EXAMPLE HOLDINGS (PTY) LTD", "kind": "current", "role": "owner",
                             "date_iso": "2026-04-14"},
                            {"name": "DOE", "kind": "previous", "role": "owner", "date_iso": "2020-11-25"}]  # ID dropped
    assert len(read(pdf(ROWS + ROWS[2:]))["rows"]) == 2  # the same owner twice is one owner
    late = read(pdf(*([["Filler page"]] * 11), ROWS))  # owners on page 12: past the old ten-page limit
    assert late["outcome"] == "complete" and len(late["rows"]) == 2
    assert read(pdf([], image_pages={0})) == {"outcome": "unreadable", "rows": [], "section": False}  # scanned: no text at all
    assert read(b"%PDF-1.4 not really a pdf") == {"outcome": "unreadable", "rows": [], "section": False}
    assert read(pdf(ROWS, ["Second page"])[:300]) == {"outcome": "unreadable", "rows": [], "section": False}  # truncated
    part = read(pdf([], ROWS, image_pages={0}))  # a scanned page, then the owners
    assert part["outcome"] == "partial" and len(part["rows"]) == 2
    monkeypatch.setattr(co, "MAX_OWNERS", 3)  # more owners than kept: partial, "at least"
    many = read(pdf(NINE))
    assert many["outcome"] == "partial" and len(many["rows"]) == 3
    monkeypatch.setattr(co, "MAX_PAGES", 1)
    assert read(pdf(["Cover page"], ROWS)) == {"outcome": "partial", "rows": [], "section": False}  # past the page limit


def test_ta_000001_empty_json_and_nine_owners_in_the_pdf():
    """The acceptance case: TA-000001's real shape, six "No Record Found" markers, with nine owners in the PDF."""
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import derive_ownership
    status, summary = derive_ownership(REAL_SHAPE, pdf(NINE))
    assert status == "populated" and summary["count"] == 9 and len(summary["timeline"]) == 9 and summary["complete"]
    assert summary["last_change"] == "2026-04-14"
    view = ownership_report_view({"status": "completed", "ownership_status": status, "ownership_summary": summary})
    assert view["ownership_summary"]["count"] == 9 and view["ownership_summary"]["complete"] is True
    assert "OWNER NINE" in [e.get("name") for e in view["ownership_summary"]["timeline"]]  # names shown (#404)


def test_title_holders_are_listed_by_date_newest_first_and_only_owners_are_counted():
    """#1087: the report's title holders (the bank or finance house) are kept beside the owners, newest first."""
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import derive_ownership
    lines = ["Ownership History", "Name ID Status Type Date",
             "DOE [HIDDEN] PREVIOUS OWNER 25/11/2020",
             "EXAMPLE BANK [HIDDEN] CURRENT TITLE_HOLDER 14/04/2026",
             "SMITH [HIDDEN] CURRENT OWNER 14/04/2026",
             "OTHER FINANCE [HIDDEN] PREVIOUS TITLE HOLDER 01/03/2018"]
    status, summary = derive_ownership(REAL_SHAPE, pdf(lines))
    assert status == "populated" and summary["count"] == 2 and summary["last_change"] == "2026-04-14"
    assert [(r["name"], r["kind"], r["role"]) for r in summary["timeline"]] == [
        ("EXAMPLE BANK", "current", "title_holder"),  # same date as SMITH: the report's order is kept
        ("SMITH", "current", "owner"),
        ("DOE", "previous", "owner"),
        ("OTHER FINANCE", "previous", "title_holder")]
    view = ownership_report_view({"status": "completed", "ownership_status": status, "ownership_summary": summary})
    assert [e["role"] for e in view["ownership_summary"]["timeline"]] == ["title_holder", "owner", "owner",
                                                                          "title_holder"]


def test_title_holders_alone_are_not_owner_evidence():
    """#1087 review: a delivery with a title holder but no owner keeps the status it had before title holders were
    read (so the owner-details wait, #838, and billing are unchanged), carries the title holders to show once the
    wait ends, never replaces owners already known, and leaves owners from the JSON in charge."""
    from datetime import datetime, timedelta, timezone

    from services.cartrust_ownership import derive_ownership, history_arriving, ownership_fields
    from services.cartrust_store import open_summary
    title_only = pdf(["Ownership History", "Name ID Status Type Date",
                      "EXAMPLE BANK [HIDDEN] CURRENT TITLE_HOLDER 14/04/2026"])
    status, summary = derive_ownership(REAL_SHAPE, title_only)
    assert status == "no_record" and summary["count"] == 0 and summary["last_change"] is None
    assert [(r["name"], r["role"]) for r in summary["timeline"]] == [("EXAMPLE BANK", "title_holder")]
    now = datetime.now(timezone.utc)
    assert history_arriving("completed", (now - timedelta(minutes=10)).isoformat(), status)  # still waiting
    assert not history_arriving("completed", (now - timedelta(hours=2)).isoformat(), status)  # the wait is over
    written = ownership_fields(status, summary, None, "src")
    assert written["ownership_status"] == "no_record"
    assert open_summary(written["ownership_summary"])["timeline"][0]["name"] == "EXAMPLE BANK"  # shown when final
    # Owners already known are never replaced by a delivery that holds only a title holder.
    status_u, held = derive_ownership(REAL_SHAPE, pdf([], ["Ownership History",  # a scanned page: read in part
                                                           "EXAMPLE BANK [HIDDEN] CURRENT TITLE_HOLDER 14/04/2026"],
                                                      image_pages={0}))
    assert status_u == "unknown" and held["count"] == 0
    assert "ownership_summary" not in ownership_fields(status_u, held, "populated", "src")
    assert "ownership_status" not in ownership_fields(status_u, held, "populated", "src")
    # Owners in the JSON stay the owners: their count, with the title holders listed.
    json_owner = {"cartrust_json": {"ownership": {**EMPTY, "OwnerSurname": "SMITH", "OwnerID": "8001015009087"}}}
    status_j, summary_j = derive_ownership(json_owner, title_only)
    assert status_j == "populated" and summary_j["count"] == 1
    assert [r["role"] for r in summary_j["timeline"]] == ["title_holder"]


def test_no_record_only_on_explicit_absence_and_owners_only_from_owner_fields():
    from services.cartrust_ownership import derive_ownership
    readable_empty = pdf(["Ownership History", "Name ID Type Date"])
    assert derive_ownership(REAL_SHAPE, readable_empty) == ("no_record", None)
    assert derive_ownership(REAL_SHAPE, None) == ("no_record", None)  # no PDF to contradict the JSON
    assert derive_ownership(REAL_SHAPE, b"%PDF-corrupt") == ("unknown", None)  # unreadable: never "no record"
    assert derive_ownership(REAL_SHAPE, pdf([], image_pages={0})) == ("unknown", None)  # scanned
    assert derive_ownership(REAL_SHAPE, pdf([], ["Ownership History"], image_pages={0}))[0] == "unknown"  # partial
    # Missing, empty, unrecognised or merely blank: unknown, never "no record" and never "populated".
    for shape in ({}, {"ownership": {}}, {"ownership": []}, {"ownership": {"OwnerNationality": "SA", "source": "natis"}},
                  {"ownership": {"OwnerSurname": "N/A", "OwnerID": ""}}, {"ownership": [{"checked": "yes"}]}):
        assert derive_ownership({"cartrust_json": json.dumps(shape)}, readable_empty) == ("unknown", None), shape
    # The same in every place the derivation reads: cartrustJson, and a datacard inline at the top level.
    assert derive_ownership({"cartrustJson": {"ownership": EMPTY}}, None) == ("no_record", None)
    assert derive_ownership({"ownership": {**EMPTY, "OwnerSurname": "SMITH"}}, None)[0] == "populated"
    # Counts: one owner per owner, an ID and a surname of the same owner are one.
    keyed = {"cartrust_json": {"ownership": {**EMPTY, "OwnerSurname": "SMITH", "OwnerID": "8001015009087",
                                             "PreviousOwnerSurname": "DOE", "PreviousOwnerID": "7001015009088",
                                             "PreviousOwner2_Surname": "NKOSI", "PreviousOwner2_ID": "6001015009089"}}}
    status, summary = derive_ownership(keyed, None)
    assert status == "populated" and summary["count"] == 3 and summary["timeline"] == [] and summary["complete"] is False
    listed = {"cartrust_json": {"owner_history": [{"Surname": "DOE", "Date": "2020-11-25"},
                                                  {"Surname": "DOE", "Date": "2020-11-25", "ID": "7001015009088"},
                                                  {"ID": "6001015009089"}, {"Surname": "No Record Found"}]}}
    status, summary = derive_ownership(listed, None)
    assert status == "populated" and summary["count"] == 1 and summary["last_change"] == "2020-11-25"
    status, summary = derive_ownership(keyed, pdf(ROWS))  # PDF rows win: the count matches the owners listed
    assert summary["count"] == 2 and [r["name"] for r in summary["timeline"]] == ["EXAMPLE HOLDINGS (PTY) LTD", "DOE"]


def test_fingerprints_stamps_and_sealed_writes():
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import (OWNERSHIP_DERIVATION_VERSION, derive_ownership, needs_ownership,
                                             ownership_fields, source_fingerprint)
    from services.cartrust_store import open_summary, payload_content
    status, summary = derive_ownership(REAL_SHAPE, pdf(ROWS))
    fields = ownership_fields(status, summary, None, "s" * 32)
    assert fields["ownership_derivation"] == {"v": OWNERSHIP_DERIVATION_VERSION, "source": "s" * 32}
    assert isinstance(fields["ownership_summary"], str) and fields["ownership_summary"].startswith("fe1:")  # sealed
    assert open_summary(fields["ownership_summary"])["count"] == 2
    assert set(ownership_fields("unknown", None, "populated", "s")) == {"ownership_derivation"}  # owners kept
    assert ownership_fields("unknown", None, "no_record", "s")["ownership_status"] == "unknown"  # evidence gone
    assert ownership_fields("unknown", None, None, "s")["ownership_status"] == "unknown"
    assert ownership_fields("no_record", None, "populated", "s")["ownership_summary"] is None  # cleared
    assert set(ownership_fields("unchanged", None, "populated", "s")) == {"ownership_derivation"}
    # The fingerprint is the content as opened: sealing it again changes nothing; a same-size PDF change does.
    doc = pdf(ROWS)  # one PDF: ReportLab stamps each build with its own creation time and ID
    one, two = sealed_report(REAL_SHAPE, doc), sealed_report(REAL_SHAPE, doc)
    assert one["pdf_b64"] != two["pdf_b64"]  # sealed twice: different stored form
    content = payload_content(one["callback_payload"])
    assert source_fingerprint(content, doc) == source_fingerprint(payload_content(two["callback_payload"]), doc)
    a, b = pdf(["OWNER A [HIDDEN] CURRENT OWNER 14/04/2026"]), pdf(["OWNER B [HIDDEN] CURRENT OWNER 14/04/2026"])
    assert source_fingerprint(content, a) != source_fingerprint(content, b)  # one owner's name changed
    report = {**one, **ownership_fields(status, summary, None, source_fingerprint(content, doc))}
    assert not needs_ownership(report)  # stamped by this version: verified, not derived in full
    assert needs_ownership({**report, "ownership_derivation": None})  # unstamped by a later callback
    assert needs_ownership({**report, "ownership_derivation": {"v": 1, "source": "x"}})  # an older version
    view = ownership_report_view(report)  # the sealed summary opened for the dealer: names, never an ID number
    assert "DOE" in [e.get("name") for e in view["ownership_summary"]["timeline"]]
    assert "8001015009087" not in json.dumps(view) and "fe1:" not in json.dumps(view)


def test_title_holders_added_to_owners_on_record_never_grow_past_the_cap():
    """#1094 (review): each later delivery adds its title holders, never past MAX_OWNERS rows, and never at the cost of
    a known owner: newer title holders can't evict older owners, so the stored count still matches the rows."""
    from services.cartrust_ownership import MAX_OWNERS, _keep_known_owners
    owners = [{"name": f"O{i}", "role": "owner", "date_iso": f"2001-01-{i % 28 + 1:02d}"} for i in range(MAX_OWNERS - 3)]
    summary = {"count": len(owners), "complete": True, "timeline": owners}
    for delivery in range(4):  # repeated title-only deliveries, each newer than every owner
        holders = [{"name": f"Bank {delivery}-{i}", "role": "title_holder", "date_iso": f"2020-0{delivery + 1}-{i + 1:02d}"}
                   for i in range(2)]
        summary = _keep_known_owners("unknown", {"timeline": holders}, "populated", summary)
        names = [r["name"] for r in summary["timeline"]]
        assert len(names) <= MAX_OWNERS
        assert {r["name"] for r in owners} <= set(names)  # every known owner kept
        assert summary["count"] == len(owners) and summary["complete"] is True
    assert names[:3] == ["Bank 3-1", "Bank 3-0", "Bank 2-1"]  # the room left holds the newest title holders
    assert len(names) == MAX_OWNERS


NEEDS_DB =pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


@NEEDS_DB
def test_a_later_delivery_listing_no_owner_keeps_the_owners_on_record(monkeypatch):
    """#1087 re-review: owners on record are never taken away by a later delivery that lists none (a title holder
    alone, with the JSON block empty or holding owners): the callback leaves it to the worker, which keeps the
    owners and adds the title holders, on cars and on VIN report orders."""
    from routes import cartrust_reports as cr
    from routes.cartrust import _content_refresh
    from services.cartrust_ownership import derive_ownership, lists_owners
    from services.cartrust_store import open_summary, seal_summary
    title_only = pdf(["Ownership History", "EXAMPLE BANK [HIDDEN] CURRENT TITLE_HOLDER 01/12/2026"])
    json_owner = {"cartrust_json": {"ownership": {**EMPTY, "OwnerSurname": "SMITH", "OwnerID": "8001015009087"}}}
    known = derive_ownership(REAL_SHAPE, pdf(ROWS))[1]  # two owners listed before

    for content in (REAL_SHAPE, json_owner):  # the callback never writes it itself: no owner listed
        _, summary = derive_ownership(content, title_only)
        assert not lists_owners(summary)
        refreshed = _content_refresh({"r.ownership_status": "x", "r.ownership_summary": "y", "r.pdf_b64": "z"},
                                     None, "r.")
        assert refreshed == {"r.pdf_b64": "z", "r.ownership_derivation": None}

    def later(content):  # a populated report whose content a later, owner-less delivery replaced (unstamped)
        return {**sealed_report(content, title_only), "ownership_status": "populated",
                "ownership_summary": seal_summary(known), "ownership_derivation": None}

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": "car-empty", "dealership_id": "DB",
                                           "reports": {"kredo_cartrust": later(REAL_SHAPE)}},
                                          {"id": "car-json", "dealership_id": "DB",
                                           "reports": {"kredo_cartrust": later(json_owner)}}])
        await db.vin_report_orders.insert_one({"id": "o-th", "report_type": "kredo_cartrust", "status": "completed",
                                               "result_data": later(REAL_SHAPE)})
        await cr.rederive_stored_ownership()
        cars = {c["id"]: c["reports"]["kredo_cartrust"] for c in await db.submissions.find(
            {"id": {"$in": ["car-empty", "car-json"]}}, {"_id": 0}).to_list(None)}
        order = (await db.vin_report_orders.find_one({"id": "o-th"}, {"_id": 0}))["result_data"]
        return [cars["car-empty"], cars["car-json"], order]

    for report in run(monkeypatch, scenario):
        assert report["ownership_status"] == "populated"
        summary = open_summary(report["ownership_summary"])
        assert summary["count"] == 2  # the owners on record, not the JSON's one, not zero
        assert [(r["name"], r["role"]) for r in summary["timeline"]] == [
            ("EXAMPLE BANK", "title_holder"), ("EXAMPLE HOLDINGS (PTY) LTD", "owner"), ("DOE", "owner")]


@NEEDS_DB
def test_the_worker_derives_sealed_and_legacy_reports_once_and_retries_busy_ones(monkeypatch):
    from routes import cartrust_reports as cr
    from services import cartrust_ownership as co
    monkeypatch.setattr(cr, "REDERIVE_PAGE", 2)  # several pages: none starved behind the first
    monkeypatch.setattr(cr, "REDERIVE_TRIES", 1)
    calls = []
    real = co.derive_ownership
    monkeypatch.setattr(co, "derive_ownership", lambda c, p: calls.append(1) or real(c, p))
    legacy = {"status": "completed", "ownership_status": "pending", "callback_payload": REAL_SHAPE,
              "pdf_b64": base64.b64encode(pdf(ROWS)).decode()}  # stored before #472: plain

    async def scenario(api, tokens, db):
        await db.submissions.insert_many(
            [{"id": f"car-{n}", "dealership_id": "DB", "reports": {"kredo_cartrust": sealed_report(REAL_SHAPE, pdf(NINE))}}
             for n in range(4)] + [{"id": "car-legacy", "dealership_id": "DB", "reports": {"kredo_cartrust": legacy}}])
        await db.vin_report_orders.insert_one({"id": "o-1", "report_type": "kredo_cartrust", "status": "completed",
                                               "result_data": sealed_report(REAL_SHAPE, pdf(ROWS))})
        co._derive_slots.acquire()  # every slot busy: nothing derived, everything left for the next round
        busy = await cr.rederive_stored_ownership()
        co._derive_slots.release()
        first = await cr.rederive_stored_ownership()
        parsed = len(calls)
        again = await cr.rederive_stored_ownership()
        cars = {c["id"]: c["reports"]["kredo_cartrust"] for c in await db.submissions.find(
            {"id": {"$regex": "^car-"}}, {"_id": 0}).to_list(None)}
        order = (await db.vin_report_orders.find_one({"id": "o-1"}, {"_id": 0}))["result_data"]
        return busy, first, parsed, again, cars, order

    busy, first, parsed, again, cars, order = run(monkeypatch, scenario)
    from services.cartrust_store import open_summary
    assert busy == (0, 6) and first == (6, 0) and parsed == 6 and again == (0, 0)
    assert all(c["ownership_status"] == "populated" and c["ownership_summary"].startswith("fe1:") for c in cars.values())
    assert open_summary(cars["car-0"]["ownership_summary"])["count"] == 9
    assert open_summary(cars["car-legacy"]["ownership_summary"])["count"] == 2  # legacy plain data read too
    assert order["ownership_status"] == "populated"


@NEEDS_DB
def test_the_status_poll_parses_once_loses_to_a_change_and_reads_the_caller_again(monkeypatch):
    from services import cartrust_ownership as co
    calls, during = [], {}
    real = co.derive_ownership

    def derive(c, p):
        calls.append(1)
        if "hook" in during:
            during.pop("hook")()
        return real(c, p)
    monkeypatch.setattr(co, "derive_ownership", derive)
    stored = sealed_report(REAL_SHAPE, pdf(NINE), ownership_status="pending", completed_at="2026-12-07T13:31:20+00:00",
                           last_callback_at="2026-12-07T13:31:20+00:00")

    async def scenario(api, tokens, db):
        import asyncio
        loop = asyncio.get_running_loop()
        later = lambda coro: lambda: asyncio.run_coroutine_threadsafe(coro, loop).result(10)  # noqa: E731
        put = lambda r: db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": r}}})  # noqa: E731
        poll = lambda who: api.get("/api/kredo/cartrust/status/sub-b", headers=auth(tokens[who]))  # noqa: E731
        await put(stored)
        first = (await poll("b")).json()["report"]
        second = (await poll("b")).json()["report"]
        r = {"first": (first["ownership_status"], first["ownership_summary"]["count"]), "parsed": len(calls),
             "second": second["ownership_status"]}
        # A same-size PDF replaced while the poll derives (content identity): nothing written over it.
        replaced = sealed_report(REAL_SHAPE, pdf(NINE), ownership_status="pending",
                                 completed_at=stored["completed_at"], last_callback_at=stored["last_callback_at"])
        await put(stored)
        during["hook"] = later(db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "reports.kredo_cartrust.pdf_b64": replaced["pdf_b64"]}}))
        await poll("b")
        now = (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]
        r["replaced"] = (now["pdf_b64"] == replaced["pdf_b64"], now.get("ownership_derivation"), now["ownership_status"])
        # The dealer moves dealership, and the admin is demoted, while the poll derives: both refused.
        await put(stored)
        during["hook"] = later(db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DA"}}))
        r["moved"] = (await poll("b")).status_code
        await put(stored)
        during["hook"] = later(db.users.update_one({"id": "adm"}, {"$set": {"role": "dealer", "dealership_id": "DA"}}))
        r["demoted"] = (await poll("admin")).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["first"] == ("populated", 9) and r["parsed"] == 1 and r["second"] == "populated"
    assert r["replaced"] == (True, None, "pending")  # the replacement stands; derived later from it
    assert r["moved"] in (401, 403) and r["demoted"] in (401, 403)


class Reads(list):
    """Row texts read from Postgres, each with the code path and task that read it (#858: a CI-only stray read)."""

    def __init__(self, *items):
        super().__init__(r for r, _ in items)
        self.where = [w for _, w in items]

    def append(self, raw):
        import asyncio
        import traceback
        try:
            task = asyncio.current_task()
        except RuntimeError:
            task = None
        stack = "".join(traceback.format_stack(limit=14)[:-2])
        super().append(raw)
        self.where.append(f"task {task.get_name() if task else None}\n{stack}")

    def clear(self):
        super().clear()
        self.where.clear()

    def snapshot(self) -> "Reads":
        return Reads(*zip(self, self.where))

    def holding(self, needle: str) -> str:
        """Where each read that holds needle came from, for an assertion message."""
        return "\n---\n".join(w for raw, w in zip(self, self.where) if needle in raw)


def loads(monkeypatch) -> Reads:
    """Every row text docstore reads from Postgres, as read."""
    import docstore
    seen = Reads()
    real = docstore._load
    monkeypatch.setattr(docstore, "_load", lambda raw: (seen.append(raw), real(raw))[1])
    return seen


@NEEDS_DB
def test_a_stamped_report_is_polled_without_reading_or_opening_its_pdf(monkeypatch):
    """#550: once derived, a dealer's poll reads only the fields it answers with (never the stored PDF, callback or
    certificate, nor the car's photos), opens nothing and parses nothing, and answers exactly as before. An admin's
    answer is still the whole stored report."""
    from core.cover_view import ownership_report_view
    from routes import cartrust_reports as cr
    from services import cartrust_ownership as co
    seen = loads(monkeypatch)
    derived = []
    real = cr.derive_bounded

    async def counting(*a, **k):
        derived.append(1)  # every open of the stored content goes through here
        return await real(*a, **k)
    monkeypatch.setattr(cr, "derive_bounded", counting)
    stored = sealed_report(REAL_SHAPE, pdf(NINE), ownership_status="pending", certificate_b64="fe1:CERTIFICATE")

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": stored},
                                                                   "photos": {"front": "PHOTO" * 1000}}})
        poll = lambda who: api.get("/api/kredo/cartrust/status/sub-b", headers=auth(tokens[who]))  # noqa: E731
        first = (await poll("b")).json()  # never derived: derived now, and stamped
        derived_first = len(derived)
        seen.clear()
        dealer = (await poll("b")).json()
        dealer_reads = seen.snapshot()
        admin = (await poll("admin")).json()
        whole = (await db.submissions.find_one({"id": "sub-b"}, {"_id": 0}))["reports"]["kredo_cartrust"]
        return first, derived_first, len(derived), dealer, dealer_reads, admin, whole

    first, derived_first, derived_all, dealer, dealer_reads, admin, whole = run(monkeypatch, scenario)
    assert derived_first == 1 and derived_all == 1                     # stamped: never opened again
    assert whole["ownership_derivation"]["v"] == co.OWNERSHIP_DERIVATION_VERSION
    assert dealer == first == {"status": "completed", "report": ownership_report_view(whole), "arriving": False}
    assert dealer["report"]["ownership_summary"]["count"] == 9
    for big in (whole["pdf_b64"], whole["callback_payload"]["sealed"], "fe1:CERTIFICATE", "PHOTO" * 1000):
        assert not any(big in raw for raw in dealer_reads), dealer_reads.holding(big)  # left in Postgres
    assert admin == {"status": "completed", "report": whole, "arriving": False}  # as before #550; arriving: #838


@NEEDS_DB
def test_the_worker_reads_only_reports_that_need_deriving(monkeypatch):
    """#554: the worker's filter runs in Postgres. With every report stamped by this version a pass reads no row at
    all; a report stamped by an older version, or unstamped, is the only one read and derived."""
    from routes import cartrust_reports as cr
    from services import cartrust_ownership as co
    monkeypatch.setattr(cr, "REDERIVE_PAGE", 2)
    seen = loads(monkeypatch)
    reports = {f"car-{n}": sealed_report(REAL_SHAPE, pdf(NINE if n % 2 else ROWS)) for n in range(5)}

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": k, "dealership_id": "DB", "reports": {"kredo_cartrust": r}}
                                          for k, r in reports.items()])
        await db.vin_report_orders.insert_one({"id": "o-1", "report_type": "kredo_cartrust", "status": "completed",
                                               "result_data": sealed_report(REAL_SHAPE, pdf(ROWS))})
        first = await cr.rederive_stored_ownership()
        seen.clear()
        stamped = await cr.rederive_stored_ownership()
        stamped_reads = list(seen)
        await db.submissions.update_one({"id": "car-3"}, {"$set": {
            "reports.kredo_cartrust.ownership_derivation.v": co.OWNERSHIP_DERIVATION_VERSION - 1}})
        await db.submissions.update_one({"id": "car-1"}, {"$set": {"reports.kredo_cartrust.ownership_derivation": None}})
        seen.clear()
        older = await cr.rederive_stored_ownership()
        older_reads = list(seen)
        return first, stamped, stamped_reads, older, older_reads

    first, stamped, stamped_reads, older, older_reads = run(monkeypatch, scenario)
    assert first == (6, 0) and stamped == (0, 0) and stamped_reads == []   # a normal start reads nothing
    assert older == (2, 0)
    read = [k for k, r in reports.items() if any(r["pdf_b64"] in raw for raw in older_reads)]
    assert read == ["car-1", "car-3"]                                     # only the two that needed it


@NEEDS_DB
def test_the_weekly_check_flags_damaged_reports_in_capped_batches_reading_only_its_batch(monkeypatch):
    """PR #572 (owner, 8 Dec): stamped reports are re-verified weekly. A report whose PDF can't be opened, or whose
    content no longer matches its fingerprint, is flagged (an error in the System Log); a run opens at most
    VERIFY_BATCH reports and reads only those; a sweep resumes from its checkpoint and the next one starts a week
    after the last one started. Nothing is written to the reports."""
    from core import field_crypto
    from routes import cartrust_reports as cr
    from services.cartrust_store import seal_pdf
    monkeypatch.setattr(cr, "VERIFY_BATCH", 2)
    errors = []
    monkeypatch.setattr(cr.logger, "error", lambda msg, *a, **k: errors.append(a[:2]))
    seen = loads(monkeypatch)
    reports = {f"car-{n}": sealed_report(REAL_SHAPE, pdf(ROWS)) for n in range(5)}

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": k, "dealership_id": "DB", "reports": {"kredo_cartrust": r}}
                                          for k, r in reports.items()])
        await db.submissions.insert_one({"id": "car-new", "reports": {"kredo_cartrust": sealed_report(REAL_SHAPE, pdf(ROWS))}})
        await cr.rederive_stored_ownership()  # all stamped
        await db.submissions.update_one({"id": "car-new"}, {"$set": {"reports.kredo_cartrust.ownership_derivation": None}})
        # car-1: its PDF no longer opens; car-3: another PDF in its place, so its fingerprint doesn't match
        await db.submissions.update_one({"id": "car-1"}, {"$set": {"reports.kredo_cartrust.pdf_b64": "fe1:" + "x" * 80}})
        await db.submissions.update_one({"id": "car-3"}, {"$set": {"reports.kredo_cartrust.pdf_b64": seal_pdf(
            base64.b64encode(pdf(NINE)).decode(), field_crypto.CARTRUST_PDF)}})
        before = await db.submissions.find({}, {"_id": 0}).sort("id", 1).to_list(None)
        runs, reads, t = [], [], 1_000_000.0
        for _ in range(4):
            seen.clear()
            runs.append(await cr.verify_stored_reports(now=t))
            reads.append([k for k, r in reports.items() if any(r["pdf_b64"] in raw for raw in seen)])
        later = await cr.verify_stored_reports(now=t + cr.VERIFY_SWEEP_S + 1)  # a week on: a new sweep
        after = await db.submissions.find({}, {"_id": 0}).sort("id", 1).to_list(None)
        return runs, reads, later, before == after

    runs, reads, later, untouched = run(monkeypatch, scenario)
    assert [r["checked"] for r in runs] == [2, 2, 1, 0]                   # capped; the last checks nothing
    assert [r["done"] for r in runs] == [False, False, True, True]        # resumed, then idle until the week is up
    assert reads == [["car-0"], ["car-2"], ["car-4"], []]                 # only its batch (car-1 and 3 replaced)
    flagged = [d for r in runs for d in r["damaged"]]
    assert [(c, i) for c, i, _ in flagged] == [("submissions", "car-1"), ("submissions", "car-3")]
    assert "PDF can't be opened" in flagged[0][2] and "fingerprint" in flagged[1][2]
    # each logged once per sweep; the next sweep (a week later) finds car-1 again in its first batch
    assert [a for a in errors if a and a[0] == "submissions"] == [("submissions", "car-1"), ("submissions", "car-3"),
                                                                  ("submissions", "car-1")]
    assert later["checked"] == 2 and not later["done"]                    # a week later the next sweep starts
    assert [d[1] for d in later["damaged"]] == ["car-1"]
    assert untouched                                                      # nothing written to any report


@NEEDS_DB
def test_the_weekly_check_is_bounded_by_reports_looked_at_and_time_however_many_are_unstamped(monkeypatch):
    """#572 review: many completed reports not yet derived (passed over by the check) still count towards a run's
    bound, VERIFY_SCAN, and a run stops at VERIFY_BUDGET_S; each run carries on from the last report it looked at,
    reads only ids and stamps for the ones it passes over, and the sweep still reaches the stamped report at the end."""
    from routes import cartrust_reports as cr
    monkeypatch.setattr(cr, "VERIFY_BATCH", 2)
    monkeypatch.setattr(cr, "VERIFY_SCAN", 3)
    seen = loads(monkeypatch)
    unstamped = {f"car-{n}": sealed_report(REAL_SHAPE, pdf(ROWS)) for n in range(8)}  # car-0 .. car-7: never derived
    stamped = sealed_report(REAL_SHAPE, pdf(ROWS))

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "car-9", "reports": {"kredo_cartrust": stamped}})
        await cr.rederive_stored_ownership()  # car-9 stamped
        await db.submissions.insert_many([{"id": k, "reports": {"kredo_cartrust": r}} for k, r in unstamped.items()])
        monkeypatch.setattr(cr, "VERIFY_BUDGET_S", 0)
        out_of_time = await cr.verify_stored_reports(now=1_000_000.0)    # no time: looks at nothing, keeps its place
        monkeypatch.setattr(cr, "VERIFY_BUDGET_S", 30.0)
        runs, opened, where = [], [], []
        for _ in range(5):
            seen.clear()
            runs.append(await cr.verify_stored_reports(now=1_000_000.0))
            opened.append([k for k, r in {**unstamped, "car-9": stamped}.items()
                           if any(r["pdf_b64"] in raw for raw in seen)])
            where += [f"run {len(runs)}, {k}:\n{seen.holding(r['pdf_b64'])}"
                      for k, r in {**unstamped, "car-9": stamped}.items()
                      if k in opened[-1] and not (k == "car-9" and len(runs) == 3)]  # car-9 is expected in run 3 only
        return out_of_time, runs, opened, where

    out_of_time, runs, opened, where = run(monkeypatch, scenario)
    assert (out_of_time["examined"], out_of_time["done"]) == (0, False)
    assert [r["examined"] for r in runs] == [3, 3, 3, 0, 0]               # never more than VERIFY_SCAN a run
    assert [r["checked"] for r in runs] == [0, 0, 1, 0, 0]
    assert [r["done"] for r in runs] == [False, False, False, True, True]  # the 4th finds nothing after car-9
    assert opened == [[], [], ["car-9"], [], []], "\n===\n".join(where)  # passed-over reports' PDFs never read


@NEEDS_DB
def test_a_report_replaced_while_the_weekly_check_runs_is_not_called_damaged(monkeypatch):
    """Review of #572: a callback that replaces a report's content between the check's page and its read of that
    report clears the stamp; the check then leaves it to the deriver instead of calling it damaged."""
    from core import field_crypto
    from routes import cartrust_reports as cr
    from services.cartrust_store import seal_pdf

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([{"id": f"car-{n}", "reports": {"kredo_cartrust": sealed_report(
            REAL_SHAPE, pdf(ROWS))}} for n in range(2)])
        await cr.rederive_stored_ownership()
        coll, real = db.submissions, db.submissions.find_one
        replaced = []

        async def find_one(flt=None, projection=None, *a, **k):
            if flt and flt.get("id") == "car-0" and "reports.kredo_cartrust.pdf_b64" in (projection or {}) \
                    and not replaced:
                replaced.append(1)  # a later delivery lands just now: new content, stamp cleared (_content_refresh)
                await coll.update_one({"id": "car-0"}, {"$set": {
                    "reports.kredo_cartrust.pdf_b64": seal_pdf(base64.b64encode(pdf(NINE)).decode(),
                                                               field_crypto.CARTRUST_PDF),
                    "reports.kredo_cartrust.ownership_derivation": None}})
            return await real(flt, projection, *a, **k)
        monkeypatch.setattr(coll, "find_one", find_one)
        return replaced, await cr.verify_stored_reports(now=1_000_000.0)

    replaced, out = run(monkeypatch, scenario)
    assert replaced == [1] and out["done"] and out["damaged"] == []


def test_status_and_count_use_one_evidence_rule():
    """#473 re-review: an ID number alone, nested or unrecognised metadata never makes an owner, so "populated"
    always comes with a count of at least one, by the same rule."""
    from services.cartrust_ownership import _derive_ownership_status, _derive_ownership_summary, derive_ownership
    shapes = [{"ownership": {"OwnerID": "8001015009087"}},                      # an ID alone
              {"ownership": {"PreviousOwnerID": "7001015009088", "OwnerNationality": "SA"}},
              {"ownership": {"details": {"OwnerSurname": "SMITH"}}},            # nested deeper: not read
              {"ownership": [{"ID": "6001015009089"}, {"meta": {"Surname": "DOE"}}]},
              {"ownership": {"Surname": "DOE"}}, {"ownership": [{"Name": "DOE", "Date": "2020-11-25"}]},
              {"ownership": {**EMPTY, "PreviousOwnerDate": "2020-11-25"}}]
    for shape in shapes:
        cb = {"cartrust_json": json.dumps(shape)}
        status, count = _derive_ownership_status(cb), _derive_ownership_summary(cb)["count"]
        assert (status == "populated") == bool(count), (shape, status, count)  # never populated with no owners
    for shape in shapes[:4]:
        assert derive_ownership({"cartrust_json": json.dumps(shape)}, None) == ("unknown", None), shape


def test_a_report_without_its_ownership_section_is_not_included_not_no_record():
    """#527: TA-000002's real report: the JSON all "No Record Found" (as TA-000001's, which had nine owners) and a
    PDF read in full with no ownership section. Its owners were left out, not found absent."""
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import derive_ownership, ownership_fields
    no_section = pdf(["VEHICLE CONFIRMATION", "Financial interest", "No financial interest found"])
    assert derive_ownership(REAL_SHAPE, no_section) == ("not_included", None)
    assert derive_ownership(REAL_SHAPE, pdf(["Ownership History Only", "Name ID Type Date"])) == ("no_record", None)
    # Prose that mentions ownership history (a disclaimer) is not the section (#528 review): still not included.
    disclaimer = pdf(["VEHICLE CONFIRMATION", "Owner details are taken from the vehicle's ownership history where held."])
    assert derive_ownership(REAL_SHAPE, disclaimer) == ("not_included", None)
    fields = ownership_fields("not_included", None, "no_record", "s")
    assert fields["ownership_status"] == "not_included"
    assert ownership_fields("not_included", None, "populated", "s").get("ownership_status") is None  # owners kept
    assert ownership_report_view({"status": "completed", "ownership_status": "not_included"})["ownership_status"] == "not_included"


def test_absent_unreadable_and_present_pdfs_are_different_sources():
    """#473 re-review: no PDF, an unreadable one and its bytes fingerprint apart, so a "no record" made without a PDF
    is derived again (and becomes "unknown") when the PDF turns out unreadable, and back again."""
    import asyncio
    from services.cartrust_ownership import derive_bounded, ownership_fields, source_fingerprint
    content = json.loads(json.dumps(REAL_SHAPE))
    fps = {source_fingerprint(content, None), source_fingerprint(content, b""), source_fingerprint(content, pdf(ROWS))}
    assert len(fps) == 3

    async def derive(pdf_bytes, known):
        return await derive_bounded("t", lambda: (content, pdf_bytes), known)
    absent = asyncio.run(derive(None, None))
    assert absent[0] == "no_record"
    unreadable = asyncio.run(derive(b"", absent[2]))  # the known source no longer matches: derived again
    assert unreadable[0] == "unknown"
    assert ownership_fields(unreadable[0], unreadable[1], "no_record", unreadable[2])["ownership_status"] == "unknown"
    back = asyncio.run(derive(None, unreadable[2]))
    assert back[0] == "no_record" and ownership_fields(back[0], back[1], "unknown", back[2])["ownership_status"] == "no_record"
    assert asyncio.run(derive(None, back[2]))[0] == "unchanged"  # the same source: not parsed again


@NEEDS_DB
def test_a_legacy_plain_callback_changed_or_sealed_meanwhile_is_never_written_over(monkeypatch):
    """#473 re-review: the write compares the stored callback exactly, so a legacy plain one (no "sealed" part)
    changed with the same version fields, or sealed by #472's migration, while the derivation runs, wins."""
    from routes import cartrust_reports as cr
    from services import cartrust_ownership as co
    from services.cartrust_store import seal_payload
    during = {}
    real = co.derive_ownership

    def derive(c, p):
        if "hook" in during:
            during.pop("hook")()
        return real(c, p)
    monkeypatch.setattr(co, "derive_ownership", derive)
    legacy = {"status": "completed", "ownership_status": "pending", "completed_at": "2026-12-01T10:00:00+00:00",
              "callback_payload": dict(REAL_SHAPE), "pdf_b64": base64.b64encode(pdf(ROWS)).decode()}

    async def scenario(api, tokens, db):
        import asyncio
        loop = asyncio.get_running_loop()
        later = lambda coro: lambda: asyncio.run_coroutine_threadsafe(coro, loop).result(10)  # noqa: E731
        out = {}
        changed = {"cartrust_json": json.dumps({"ownership": {**EMPTY, "OwnerSurname": "SMITH"}})}
        for name, replacement in (("changed", changed), ("sealed", seal_payload(dict(REAL_SHAPE)))):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": legacy}}})
            doc = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
            during["hook"] = later(db.submissions.update_one({"id": "sub-b"}, {"$set": {
                "reports.kredo_cartrust.callback_payload": replacement}}))
            written = await cr.rederive_ownership(db.submissions, doc, "reports.kredo_cartrust.", cr.SUB_VERSION)
            now = (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]
            out[name] = (written, now["callback_payload"] == replacement, now.get("ownership_derivation"))
        return out

    out = run(monkeypatch, scenario)
    assert out["changed"] == (False, True, None)  # the equal-version change of a legacy callback stands
    assert out["sealed"] == (False, True, None)   # so does the migration sealing it meanwhile


def test_owner_evidence_is_a_closed_list_of_typed_owner_fields():
    """#473 re-review: only Kredo's owner fields (names, initials, ownership dates, after an Owner/PreviousOwner
    prefix or in an owner list) are evidence, and only with the right type: non-empty text for a name, a valid date
    for a date. Metadata whose key merely contains "name", booleans, numbers and malformed dates never make an owner."""
    from services.cartrust_ownership import _derive_ownership_status, _derive_ownership_summary
    not_owners = [{"ownership": {"sourceName": "Kredo", "reportFileName": "report.pdf"}},
                  {"ownership": {"OwnerSurname": True, "OwnerInitials": 7}},
                  {"ownership": {"PreviousOwnerDate": "not a date", "OwnerName": ""}},
                  {"ownership": [{"fileName": "a.pdf", "Date": "31/31/2020"}, {"Surname": False}]}]
    for shape in not_owners:
        cb = {"cartrust_json": json.dumps(shape)}
        assert _derive_ownership_status(cb) == "unknown" and _derive_ownership_summary(cb)["count"] is None, shape
    owners = [({"ownership": {"OwnerFirstName": "Jane", "sourceName": "Kredo"}}, 1),
              ({"ownership": {"OwnerSurname": "SMITH", "PreviousOwner2_Initials": "J", "TransferDate": "2020-11-25"}}, 2),
              ({"ownership": [{"Surname": "DOE", "Date": "25/11/2020"}, {"Initials": "AB", "reportFileName": "x"}]}, 2)]
    for shape, count in owners:
        cb = {"cartrust_json": json.dumps(shape)}
        assert _derive_ownership_status(cb) == "populated" and _derive_ownership_summary(cb)["count"] == count, shape


def test_corruption_or_a_failed_decryption_is_seen_and_a_no_record_becomes_unknown():
    """#473 re-review: a report is verified by opening and fingerprinting its full content (never a sampled digest).
    A same-length change in the middle of a sealed PDF keeps its head (key, nonce) and tail (tag) but no longer
    decrypts: it reads as unreadable, so a "no record" made from it becomes "unknown"; the intact one is unchanged."""
    import asyncio
    from routes.cartrust_reports import _sources
    from services.cartrust_ownership import derive_bounded, derive_ownership, ownership_fields, source_fingerprint
    intact = sealed_report(REAL_SHAPE, pdf(["Ownership History", "Name ID Type Date"]))
    content, opened = _sources(intact)
    status, _summary = derive_ownership(content, opened)
    assert status == "no_record"
    known = source_fingerprint(content, opened)
    sealed = intact["pdf_b64"]
    mid = len(sealed) // 2
    corrupt = {**intact, "pdf_b64": sealed[:mid] + ("A" if sealed[mid] != "A" else "B") + sealed[mid + 1:]}
    assert len(corrupt["pdf_b64"]) == len(sealed) and corrupt["pdf_b64"][:96] == sealed[:96]
    assert corrupt["pdf_b64"][-48:] == sealed[-48:]  # same head and tag: only decryption tells them apart
    assert _sources(corrupt)[1] == b""  # the decryption fails: unreadable
    again = asyncio.run(derive_bounded("t", lambda: _sources(intact), known))
    assert again[0] == "unchanged"
    seen = asyncio.run(derive_bounded("t", lambda: _sources(corrupt), known))
    assert seen[0] == "unknown"
    assert ownership_fields(seen[0], seen[1], "no_record", seen[2])["ownership_status"] == "unknown"




def test_late_empty_ownership_delivery_cannot_erase_confirmed_owners():
    from services.cartrust_ownership import ownership_fields
    summary = {"count": 1, "timeline": [{"name": "EXAMPLE", "role": "owner"}]}
    fields = ownership_fields("no_record", None, "populated", "new-source", summary)
    assert "ownership_status" not in fields and "ownership_summary" not in fields
    assert fields["ownership_derivation"]["source"] == "new-source"
