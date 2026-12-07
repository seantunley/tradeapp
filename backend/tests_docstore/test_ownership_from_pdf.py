"""#467: a completed ownership report reads its owners from the PDF when the callback JSON's ownership block is all
"No Record Found" (TA-000001's real shape: six empty-marker keys, nine owners in the PDF). Never "pending" on a
finished report: "no_record" when neither has owners, "unknown" with no ownership block. Stored reports are derived
again at start-up (and by the status poll), once. The dealer's timeline shows owners' names (#404), never an ID number. All data is synthetic."""
import base64

import pytest
from test_api_core import URL, run
from test_ownership_report import vendor_pdf

REAL_SHAPE = {"ownership": {"OwnerID": "No Record Found", "OwnerInitials": "No Record Found",
                            "OwnerNationality": "No Record Found", "OwnerSurname": "No Record Found",
                            "PreviousOwnerDate": "No Record Found", "PreviousOwnerID": "No Record Found"}}
PDF = vendor_pdf()


def test_owners_come_from_the_pdf_when_the_json_is_empty():
    import json
    from core.cover_view import ownership_report_view
    from services.cartrust_ownership import derive_ownership
    payload = {"cartrust_json": json.dumps(REAL_SHAPE)}
    status, summary = derive_ownership(payload, PDF)
    assert status == "populated" and summary["count"] == 2 and len(summary["timeline"]) == 2
    assert derive_ownership(payload, None) == ("no_record", None)       # no owners anywhere: never "pending"
    assert derive_ownership({"cartrust_json": "{}"}, None) == ("unknown", None)
    assert derive_ownership({"cartrust_json": "{}"}, PDF)[0] == "populated"
    with_owner = {"cartrust_json": {"ownership": {**REAL_SHAPE["ownership"], "OwnerSurname": "SMITH"}}}
    assert derive_ownership(with_owner, None)[0] == "populated"
    view = ownership_report_view({"status": "completed", "ownership_status": status, "ownership_summary": summary})
    assert view["ownership_status"] == "populated" and len(view["ownership_summary"]["timeline"]) == 2
    names = [e.get("name") or "" for e in view["ownership_summary"]["timeline"]]  # names shown as #404
    assert any("DOE" in n for n in names) and "8001015009087" not in json.dumps(view)  # ID numbers hidden
    assert ownership_report_view({"ownership_status": "no_record"})["ownership_status"] == "no_record"


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_stored_reports_are_derived_again_once(monkeypatch):
    import json
    stored = {"status": "completed", "ownership_status": "pending", "pdf_b64": base64.b64encode(PDF).decode(),
              "callback_payload": {"cartrust_json": json.dumps(REAL_SHAPE)}}

    async def scenario(api, tokens, db):
        from core.startup import _rederive_ownership
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports": {"kredo_cartrust": stored}}})
        await db.submissions.insert_one({"id": "sub-empty", "dealership_id": "DB", "reports": {"kredo_cartrust": {
            **stored, "pdf_b64": None}}})
        await db.vin_report_orders.insert_one({"id": "o1", "report_type": "kredo_cartrust", "status": "completed",
                                               "result_data": dict(stored)})
        await _rederive_ownership()
        await _rederive_ownership()  # nothing left: a no-op
        get = lambda sid: db.submissions.find_one({"id": sid}, {"_id": 0})  # noqa: E731
        b = (await get("sub-b"))["reports"]["kredo_cartrust"]
        empty = (await get("sub-empty"))["reports"]["kredo_cartrust"]
        order = (await db.vin_report_orders.find_one({"id": "o1"}, {"_id": 0}))["result_data"]
        polled = (await api.get("/api/kredo/cartrust/status/sub-b", headers={"Authorization": f"Bearer {tokens['b']}"})).json()
        return b, empty, order, polled

    b, empty, order, polled = run(monkeypatch, scenario)
    assert b["ownership_status"] == "populated" and len(b["ownership_summary"]["timeline"]) == 2
    assert empty["ownership_status"] == "no_record"
    assert order["ownership_status"] == "populated"
    assert polled["report"]["ownership_status"] == "populated"
    assert any("DOE" in (e.get("name") or "") for e in polled["report"]["ownership_summary"]["timeline"])
