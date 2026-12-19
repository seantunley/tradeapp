"""#838: no report opens while the vehicle history is still arriving. The ownership report comes in parts, the owner
details often last; the reports wait for them, at most 90 minutes after ordering (owner, 11 Dec 2026)."""
from datetime import datetime, timedelta, timezone

from core.cover_view import ownership_report_view, vin_order_view
from services.cartrust_ownership import history_arriving

NOW = datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc)


def ago(minutes: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()


def test_the_history_is_arriving_until_the_owners_are_in_or_90_minutes_have_passed():
    at = (NOW - timedelta(minutes=5)).isoformat()
    assert history_arriving("ordering", at, None, NOW)
    assert history_arriving("pending", at, None, NOW)
    assert history_arriving("completed", at, "no_record", NOW)       # the first part: owners still to come
    assert history_arriving("completed", at, "unknown", NOW)
    assert not history_arriving("completed", at, "populated", NOW)   # the owners are in
    assert not history_arriving("failed", at, None, NOW)             # a failure is final
    late = (NOW - timedelta(minutes=91)).isoformat()
    assert not history_arriving("completed", late, "no_record", NOW)  # 90 minutes on: opens with what arrived
    assert not history_arriving("pending", late, None, NOW)
    assert not history_arriving("completed", None, "no_record", NOW)  # no order time: never held
    assert history_arriving("pending", NOW - timedelta(minutes=1), None, NOW)  # a datetime as stored by some paths


def test_a_report_without_an_ownership_section_is_held_by_its_hold_and_never_past_90_minutes():
    # #1114 (owner, 15 Dec 2026, review): a car's report delivered with no ownership section has a hold (written with
    # its delivery). It stays held while the hold is open, however long the 15-minute waits and the re-order took, and is
    # final once closed or 90 minutes after the ORIGINAL order. No hold (a standalone VIN order, an older report): 90.
    at = (NOW - timedelta(minutes=20)).isoformat()
    assert history_arriving("completed", at, "not_included", NOW, hold={"open": True})   # past 15 minutes: still held
    assert not history_arriving("completed", at, "not_included", NOW, hold={"open": False})  # the check closed it
    assert not history_arriving("completed", (NOW - timedelta(minutes=91)).isoformat(), "not_included", NOW,
                                hold={"open": True})                                      # the 90-minute ceiling
    assert not history_arriving("completed", at, "populated", NOW, hold={"open": True})   # owners in
    for status, ownership in (("pending", None), ("completed", "no_record"), ("completed", "unknown"),
                              ("completed", "not_included")):
        assert history_arriving(status, at, ownership, NOW)                               # no hold: the 90 minutes


def test_a_dealer_sees_completed_report_while_ownership_is_enriched():
    first_part = {"status": "completed", "ordered_at": ago(5), "completed_at": ago(4), "ownership_status": "no_record"}
    view = ownership_report_view(first_part)
    assert view["status"] == "completed" and view["ownership_status"] == "pending" and view.get("completed_at")
    held = {**first_part, "ownership_status": "not_included", "hold": {"open": True}}
    assert ownership_report_view(held)["status"] == "completed"
    assert ownership_report_view(held)["ownership_status"] == "pending"
    closed = {**held, "hold": {"open": False}}
    assert ownership_report_view(closed)["ownership_status"] == "not_included"
    done = {**first_part, "ownership_status": "populated"}
    assert ownership_report_view(done)["status"] == "completed"
    late = {**first_part, "ordered_at": ago(100)}
    assert ownership_report_view(late)["status"] == "completed"


def test_a_vin_ownership_order_is_in_progress_while_its_history_arrives():
    row = {"id": "o1", "report_type": "kredo_cartrust", "status": "completed", "ordered_at": ago(5),
           "result_data": {"ownership_status": "no_record"}}
    out = vin_order_view(row)
    assert out["status"] == "pending" and out["result_data"] is None
    assert vin_order_view({**row, "ordered_at": ago(95)})["status"] == "completed"
    other = {**row, "report_type": "vin_history"}
    assert vin_order_view(other)["status"] == "completed"  # only the ownership report is held


def test_a_dealer_cannot_open_a_vin_ownership_pdf_while_its_history_arrives(monkeypatch):
    """#839 review: the PDF route holds it like the order view; an admin is not held."""
    from test_api_core import auth, run

    async def scenario(api, tokens, db):
        await db.vin_report_orders.insert_one({"id": "vo-hold", "user_id": "ub", "report_type": "kredo_cartrust",
                                               "status": "completed", "ordered_at": ago(5), "vin": "AHTKB3CD702614573",
                                               "result_data": {"ownership_status": "no_record"}})
        dealer = await api.get("/api/vin-reports/vo-hold/pdf", headers=auth(tokens["b"]))
        admin = await api.get("/api/vin-reports/vo-hold/pdf", headers=auth(tokens["admin"]))
        return dealer.status_code, dealer.json().get("detail"), admin.status_code

    dealer, detail, admin = run(monkeypatch, scenario)
    assert dealer == 409 and "still arriving" in detail
    assert admin != 409


def test_give_cover_checks_only_whether_the_history_is_still_arriving(monkeypatch):
    """#839 re-review: the small read an open Give cover page repeats; the car's own dealership is refused."""
    from test_api_core import auth, run

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "created_at": datetime.now(timezone.utc).isoformat(),
            "reports.kredo_cartrust": {"status": "completed", "ordered_at": ago(5), "ownership_status": "no_record"}}})
        path = "/api/cover/submissions/sub-b/history-arriving"
        held = (await api.get(path, headers=auth(tokens["a"]))).json()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.ownership_status": "populated"}})
        ready = (await api.get(path, headers=auth(tokens["a"]))).json()
        own = (await api.get(path, headers=auth(tokens["b"]))).status_code
        return held, ready, own

    held, ready, own = run(monkeypatch, scenario)
    assert held == {"history_arriving": False} and ready == {"history_arriving": False}
    assert own == 403



def test_dealer_status_releases_completed_report_even_after_ownership_hold_closes(monkeypatch):
    from test_api_core import auth, run
    from services.cartrust_ownership import OWNERSHIP_DERIVATION_VERSION

    async def scenario(api, tokens, db):
        report = {"status": "completed", "ordered_at": ago(35), "completed_at": ago(34),
                  "ownership_status": "not_included", "hold": {"open": True},
                  "ownership_derivation": {"v": OWNERSHIP_DERIVATION_VERSION}}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": report}})
        path = "/api/kredo/cartrust/status/sub-b"
        headers = auth(tokens["b"])
        pending = (await api.get(path, headers=headers)).json()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.hold.open": False}})
        released = (await api.get(path, headers=headers)).json()
        return pending, released

    pending, released = run(monkeypatch, scenario)
    assert pending["status"] == "completed" and not pending["arriving"]
    assert pending["ownership_arriving"] is True and pending["report"]["ownership_status"] == "pending"
    assert released["status"] == "completed" and not released["arriving"]
    assert not released.get("ownership_arriving") and released["report"]["ownership_status"] == "not_included"
