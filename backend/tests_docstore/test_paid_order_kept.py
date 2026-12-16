"""#326 review: once the supplier has accepted an ownership order, nothing that fails afterwards may make it orderable
(and payable) again. A failed event write keeps the order and writes the event after the commit; a failed write of
the order itself keeps it as pending with a `reconcile` mark, which the 24-hour re-order never passes. The supplier is
a fake: no paid or live call is made."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_business_events import _with_trail

RECENT = datetime.now(timezone.utc).isoformat()
DAY_AND_MORE_AGO = (datetime.now(timezone.utc) - timedelta(hours=25)).isoformat()


def _supplier(monkeypatch, calls: list):
    from routes import cartrust

    class Supplier:
        async def order_cartrust_pdf(self, **kw):
            calls.append(kw["vin"])
            return {"client_guid": f"guid-{len(calls)}"}

    monkeypatch.setattr(cartrust, "get_kredo_client", Supplier)


async def _car(db, sub_id: str):
    await db.submissions.insert_one({"id": sub_id, "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                     "vin": "WVWZZZ6RZEY000321", "make_name": "VW", "license_plate": "CA123456",
                                     "created_at": RECENT})


async def _report(db, sub_id: str) -> dict:
    return ((await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reports": 1}) or {}).get("reports") or {}).get("kredo_cartrust") or {}


def test_a_failed_event_after_the_supplier_accepted_keeps_the_order_and_never_pays_twice(monkeypatch):
    import governance
    calls: list = []
    _supplier(monkeypatch, calls)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        governance._pending.clear()  # only this scenario's events
        await _car(db, "ct-event")
        audit = db["audit_events"]
        real = audit.insert_one

        async def refuse(doc, *args, **kw):
            if doc.get("op") == "event" and doc.get("event") == "report.ordered":
                raise ConnectionError("audit table unreachable")
            return await real(doc, *args, **kw)
        monkeypatch.setattr(audit, "insert_one", refuse)
        first = await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": "ct-event"})
        again = await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": "ct-event"})
        monkeypatch.setattr(audit, "insert_one", real)
        kept = await _report(db, "ct-event")
        waiting = [e for _, e in governance._pending if e.get("event") == "report.ordered" and e.get("entity_id") == "ct-event"]
        await governance.retry_pending()  # the audit table is back: the queued event lands
        written = await db.audit_events.find({"event": "report.ordered", "entity_id": "ct-event"}, {"_id": 0}).to_list(None)
        return first.status_code, first.json().get("status"), again.status_code, kept, waiting, written

    first, status, again, kept, waiting, written = run(monkeypatch, _with_trail(scenario))
    assert (first, status, again) == (200, "pending", 200)
    assert calls == ["WVWZZZ6RZEY000321"]  # one supplier call, never a second
    assert kept["status"] == "pending" and kept["ack"]["client_guid"] == "guid-1" and "reconcile" not in kept
    assert len(waiting) == 1 and waiting[0]["details"]["written_after_commit"] is True
    assert len(written) == 1 and written[0]["details"]["written_after_commit"] is True


def test_a_failed_order_write_after_the_supplier_accepted_is_kept_to_reconcile_and_never_sent_again(monkeypatch):
    calls: list = []
    _supplier(monkeypatch, calls)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "ct-write")
        subs = db.submissions
        real = subs.update_one
        failed = []

        async def refuse_first_store(query, update, *args, **kw):
            stored = (update.get("$set") or {}).get("reports.kredo_cartrust")
            if isinstance(stored, dict) and stored.get("status") == "pending" and "reconcile" not in stored and not failed:
                failed.append(1)
                raise ConnectionError("database connection lost")
            return await real(query, update, *args, **kw)
        monkeypatch.setattr(subs, "update_one", refuse_first_store)
        first = await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": "ct-write"})
        monkeypatch.setattr(subs, "update_one", real)
        kept = await _report(db, "ct-write")
        # A day later the supplier still hasn't called back: an ordinary pending order may be re-ordered, this one not.
        await subs.update_one({"id": "ct-write"}, {"$set": {"reports.kredo_cartrust.ordered_at": DAY_AND_MORE_AGO}})
        later = await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": "ct-write"})
        paid_before_control = list(calls)
        events = await db.audit_events.find({"event": "report.ordered", "entity_id": "ct-write"}, {"_id": 0}).to_list(None)
        # The control: the same aged pending order without the mark is ordered again (Kredo never called back).
        await subs.update_one({"id": "ct-write"}, {"$unset": {"reports.kredo_cartrust.reconcile": ""}})
        control = await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": "ct-write"})
        return failed, first.status_code, first.json(), kept, later.status_code, paid_before_control, events, control.status_code

    failed, code, body, kept, later, calls_before_control, events, control = run(monkeypatch, _with_trail(scenario))
    assert failed == [1] and code == 200 and body["status"] == "pending"
    assert "reconcile" not in body["report"]  # the dealer's view stays the allowlisted one
    assert kept["status"] == "pending" and kept["ack"]["client_guid"] == "guid-1"
    assert kept["reconcile"]["error"] == "ConnectionError"
    assert later == 200 and calls_before_control == ["WVWZZZ6RZEY000321"]  # the retry pays nothing
    assert len(events) == 1 and events[0]["details"]["reconcile"] is True
    assert control == 200 and len(calls) == 2
