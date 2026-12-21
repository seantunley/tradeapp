"""#1114 (owner, 15 Dec 2026): a car's report delivered without its ownership section is held 15 minutes from its
delivery, re-ordered once by the system (free to the dealer), held 15 more minutes, and then opens with staff alerted.
The system orders through this one path only, never more than the hourly limit, never blindly twice, and every step
(the hold, the claim, the dispatch, the alert) is a durable conditional write that a crash cannot lose."""
import asyncio
import pathlib
import re
from datetime import datetime, timedelta, timezone

import pytest

from test_cartrust_callback import OWNERS, VIN, pytestmark, run  # noqa: F401  (pytestmark: needs a database)

from core import notify_outbox
from routes import cartrust, cartrust_reorder
from services.cartrust_ownership import history_arriving
from services.ownership_calendar import Calendar, WAIT

P = "reports.kredo_cartrust"


@pytest.fixture(autouse=True)
def _in_service_hours(monkeypatch):
    """Exercise the legacy hold and dispatch rules regardless of when CI runs."""
    monkeypatch.setattr(Calendar, "is_open", lambda self, at: True)
    monkeypatch.setattr(Calendar, "schedule", lambda self, since, key="": (since + WAIT, None))


def _ago(minutes):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()


def _car(sid, guid="g1", ownership="not_included", ordered=20, due=1, hold=True, **extra):
    """A car whose report was delivered without its ownership section; its hold was due `due` minutes ago."""
    report = {"status": "completed", "ownership_status": ownership, "ordered_at": _ago(ordered),
              "completed_at": _ago(due + 15), "ack": {"client_guid": guid}, "ordered_by_id": "u1",
              "ordered_by_role": "dealer", "vin": VIN, **extra}
    if hold:
        report["hold"] = {"open": True, "phase": 1, "since": _ago(due + 15), "due_at": _ago(due)}
    return {"id": sid, "reference": f"TA-{sid}", "dealership_id": "D1", "dealer_id": "u1", "vin": VIN,
            "license_plate": "CA123456", "reports": {"kredo_cartrust": report}}


def _claimed(guid="g1", **extra):
    """A claimed re-order, with what the claim pinned: its token, the first guid, the VIN and the dealership."""
    return {"state": "claimed", "token": "t1", "at": _ago(3), "first_client_guid": guid, "pinned_vin": VIN,
            "pinned_report_vin": VIN, "pinned_dealership_id": "D1", **extra}


class Supplier:
    """The supplier, simulated: nothing here reaches a real one."""
    def __init__(self):
        self.orders, self.fail = [], None

    async def order_cartrust_pdf(self, **kw):
        self.orders.append(kw["vin"])
        if self.fail:
            raise self.fail
        return {"client_guid": f"re-{len(self.orders)}"}


def _setup(monkeypatch, limit="20"):
    supplier, charged = Supplier(), []

    async def charge(*a, **k):
        charged.append(a)

    # The legacy state-machine fixtures contain synthetic status, not documents. Exercise the
    # real PDF/callback verification in the dedicated evidence tests below.
    async def verify(sub_id):
        row = await cartrust_reorder.db.submissions.find_one({"id": sub_id}, {"_id": 0})
        report = cartrust_reorder._report(row)
        status = report.get("ownership_status")
        return (status, cartrust_reorder._evidence_stamp(report)) if status else None

    monkeypatch.setattr(cartrust_reorder, "_verify_latest", verify)
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: supplier)
    monkeypatch.setattr(cartrust.billing_capture, "report", charge)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    monkeypatch.setenv("KREDO_AUTO_REORDER_PER_HOUR", limit)
    return supplier, charged


async def _dealer(db, **extra):
    await db.users.insert_one({"id": "u1", "email": "u1@example.com", "role": "dealer", "dealership_id": "D1",
                               "active": True, **extra})


async def _report(db, sid):
    return (await db.submissions.find_one({"id": sid}, {"_id": 0}))["reports"]["kredo_cartrust"]


async def _held(db, sid):
    r = await _report(db, sid)
    return history_arriving(r["status"], r["ordered_at"], r["ownership_status"], hold=r.get("hold"))


async def _emails(db):
    return await db.notify_outbox.find({"id": {"$regex": "^ownership"}}, {"_id": 0, "id": 1, "payload": 1}).to_list(None)


def test_reordered_once_free_and_held_through_it_and_the_owners_from_either_order_are_taken(monkeypatch):
    supplier, charged = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("S1"))
        await cartrust_reorder.check("S1")
        await cartrust_reorder.check("S1")  # again (a restart's sweep, a second timer): no second order
        held, arriving = await _report(db, "S1"), await _held(db, "S1")
        res = await callback(client_guid="re-1", download_url="https://k/re.pdf", status="completed", **OWNERS)
        late = await callback(client_guid="g1", download_url="https://k/late.pdf", status="completed", **OWNERS)
        await cartrust_reorder.check("S1")  # owners in: nothing more
        return held, arriving, res, late, await _report(db, "S1"), await _emails(db)

    held, arriving, res, late, report, emails = run(monkeypatch, scenario)
    assert supplier.orders == [VIN]                                   # one automatic re-order, as the ordering dealer
    assert held["ack"] == {"client_guid": "re-1"} and held["status"] == "completed"   # the first report stays
    assert held["auto_reorder"]["first_client_guid"] == "g1" and held["auto_reorder"]["state"] == "accepted"
    assert held["ordered_at"] and held["auto_reorder"]["ordered_at"] != held["ordered_at"]  # the order time is kept
    assert held["hold"]["open"] and held["hold"]["phase"] == 2 and arriving   # held again for 15 minutes, no gap
    assert res["matched"] and report["ownership_status"] == "populated"
    assert late["matched"] and not late.get("quarantined")           # the first order's late part still lands
    assert charged == [] and emails == []                             # nothing charged, no alert
    assert not report["hold"]["open"]


def test_no_owners_after_the_reorder_alerts_staff_once_and_releases_the_report(monkeypatch):
    _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("S1"))
        await cartrust_reorder.check("S1")
        await cartrust_reorder.check("S1")  # the re-order's 15 minutes haven't passed: no alert yet
        early = len(await _emails(db))
        await db.submissions.update_one({"id": "S1"}, {"$set": {f"{P}.hold.due_at": _ago(1)}})
        for _ in range(3):
            await cartrust_reorder.check("S1")
        findings = await db.audit_findings.find({"rule": "ownership_missing"}, {"_id": 0}).to_list(None)
        return early, await _emails(db), findings, await _report(db, "S1"), await _held(db, "S1")

    early, emails, findings, report, held = run(monkeypatch, scenario)
    assert early == 0 and not held                                    # released the moment the alert is committed
    assert [e["id"] for e in emails] == ["ownership-missing:S1"]
    body = emails[0]["payload"]["html"]
    assert "g1" in body and "re-1" in body and VIN in body and "SAST" in body   # both orders, for the supplier query
    assert len(findings) == 1 and findings[0]["count"] == 1
    assert report["hold"]["alerted_at"] and not report["hold"]["open"]


def test_a_second_attempt_that_reads_as_unknown_still_alerts(monkeypatch):
    """Review P2: the re-order's callback was derived as unreadable, not 'not included'. It must not strand the report."""
    _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("S1"))
        await cartrust_reorder.check("S1")
        await db.submissions.update_one({"id": "S1"}, {"$set": {f"{P}.ownership_status": "unknown",
                                                                 f"{P}.hold.due_at": _ago(1)}})
        await cartrust_reorder.check("S1")
        return await _emails(db), await _held(db, "S1")

    emails, held = run(monkeypatch, scenario)
    assert [e["id"] for e in emails] == ["ownership-missing:S1"] and not held


def test_a_first_report_that_turns_unreadable_goes_back_to_the_30_minute_rule_with_no_reorder(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car("S1", ownership="unknown"), _car("S2", ownership="no_record"),
                                          _car("S3", ownership="populated")])
        for sid in ("S1", "S2", "S3"):
            await cartrust_reorder.check(sid)
        return [(await _report(db, s)).get("hold") for s in ("S1", "S2", "S3")], [await _held(db, s) for s in ("S1", "S2", "S3")]

    holds, held = run(monkeypatch, scenario)
    assert supplier.orders == [] and holds[0] is None and holds[1] is None and holds[2]["open"] is False
    assert held == [True, True, False]    # no hold: #838's 30 minutes from the order, as before


def test_the_hourly_limit_is_durable_across_restarts_and_workers_and_the_off_switch_works(monkeypatch):
    supplier, _ = _setup(monkeypatch, limit="2")

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car(f"S{i}", f"g{i}") for i in range(1, 6)])
        # two "workers" at once, on different reports: the limit holds, nothing is counted in memory
        await asyncio.gather(*(cartrust_reorder.check(f"S{i}") for i in (1, 2, 3)))
        # a restart is nothing to the count: it is in the database, so a fresh process still sees it
        await cartrust_reorder.check("S4")
        monkeypatch.setenv("KREDO_AUTO_REORDER_PER_HOUR", "0")
        await cartrust_reorder.check("S5")                                  # switched off
        states = [((await _report(db, f"S{i}"))["auto_reorder"]["state"],
                   (await _report(db, f"S{i}"))["auto_reorder"].get("skipped")) for i in range(1, 6)]
        limit_findings = await db.audit_findings.count_documents({"rule": "ownership_reorder_limit"})
        limit_emails = await db.notify_outbox.count_documents({"id": {"$regex": "^ownership-reorder-limit"}})
        held = [await _held(db, f"S{i}") for i in range(1, 6)]
        return states, limit_findings, limit_emails, held

    states, limit_findings, limit_emails, held = run(monkeypatch, scenario)
    assert len(supplier.orders) == 2
    assert sum(1 for s, _ in states if s == "accepted") == 2
    assert sorted(w for s, w in states if s == "skipped") == ["hourly limit", "hourly limit", "off"]
    assert limit_findings == 1 and limit_emails == 1                         # one alert for the hour, kept with the claim
    assert held.count(True) == 2                                              # the over-limit reports were released


def test_an_hour_later_the_quota_frees_up(monkeypatch):
    supplier, _ = _setup(monkeypatch, limit="1")

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car("S1", "g1"), _car("S2", "g2")])
        await cartrust_reorder.check("S1")
        await db.operations_settings.update_one(
            {"id": cartrust_reorder.QUOTA_ID}, {"$set": {"slots": [{"sub": "S1", "at": _ago(61)}]}})
        await cartrust_reorder.check("S2")

    run(monkeypatch, scenario)
    assert len(supplier.orders) == 2


def test_the_dealer_and_the_car_are_checked_again_before_the_paid_call(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await db.submissions.insert_many([_car("GONE", "g1"), _car("MOVED", "g2"), _car("VIN", "g3"),
                                          _car("OFF", "g4")])
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "role": "dealer", "dealership_id": "D1",
                                   "active": True})
        await db.submissions.update_one({"id": "MOVED"}, {"$set": {"dealership_id": "D2"}})   # the car moved away
        await db.submissions.update_one({"id": "VIN"}, {"$set": {"vin": "WVWZZZ1KZAW000002"}})  # not the ordered VIN
        await db.users.update_one({"id": "u1"}, {"$set": {"active": False}})
        await cartrust_reorder.check("OFF")                      # the account was disabled
        await db.users.update_one({"id": "u1"}, {"$set": {"active": True}})
        for sid in ("MOVED", "VIN"):
            await cartrust_reorder.check(sid)
        await db.users.delete_one({"id": "u1"})                 # the account is gone
        await cartrust_reorder.check("GONE")
        return [(await _report(db, s))["auto_reorder"] for s in ("GONE", "MOVED", "VIN", "OFF")], [
            await _held(db, s) for s in ("GONE", "MOVED", "VIN", "OFF")], await db.operations_settings.find_one(
            {"id": cartrust_reorder.QUOTA_ID})

    autos, held, quota = run(monkeypatch, scenario)
    assert supplier.orders == []                                  # the supplier was never called
    assert all(a["state"] == "skipped" and a["skipped"] for a in autos) and not any(held)
    assert quota is None                                          # and nothing was counted against the limit


def test_a_report_past_30_minutes_is_never_ordered_and_a_late_delivery_gets_no_hold(monkeypatch):
    supplier, _ = _setup(monkeypatch)
    assert cartrust_reorder.open_hold(_ago(35), datetime.now(timezone.utc)) is None   # delivered after the ceiling
    near = cartrust_reorder.open_hold(_ago(25), datetime.now(timezone.utc))
    assert near["open"] and datetime.fromisoformat(near["due_at"]) < datetime.now(timezone.utc) + timedelta(minutes=6)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("S1", ordered=31))
        await cartrust_reorder.check("S1")
        return await _emails(db), await _held(db, "S1")

    emails, held = run(monkeypatch, scenario)
    assert supplier.orders == [] and [e["id"] for e in emails] == ["ownership-missing:S1"] and not held


def test_the_hold_starts_at_the_delivery_and_a_report_is_not_released_before_its_check(monkeypatch):
    _setup(monkeypatch)

    async def derived(*a, **k):
        return ("not_included", None, "s")
    monkeypatch.setattr(cartrust, "derive_bounded", derived)

    async def scenario(db, callback):
        pending = _car("S1", ownership=None, ordered=10, hold=False)    # ordered 10 minutes ago, delivered now
        pending["reports"]["kredo_cartrust"].update(status="pending", ownership_status=None)
        await db.submissions.insert_one(pending)
        res = await callback(client_guid="g1", download_url="https://k/a.pdf", status="completed")
        r = await _report(db, "S1")
        # 15m02s after delivery the hold is still open: the report does not open and then turn pending again
        await db.submissions.update_one({"id": "S1"}, {"$set": {f"{P}.hold.due_at": _ago(0.03)}})
        return res, r, await _held(db, "S1")

    res, r, held = run(monkeypatch, scenario)
    assert res["matched"] and r["hold"]["open"] and r["hold"]["phase"] == 1
    due = datetime.fromisoformat(r["hold"]["due_at"])
    assert timedelta(minutes=14) < due - datetime.now(timezone.utc) <= timedelta(minutes=15)   # from the delivery
    assert held


def test_a_claim_that_never_reached_the_call_is_dispatched_once_by_the_next_check(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        # the worker was lost between the claim and the call: claimed, no call, no guid
        await db.submissions.insert_one(_car("S1", auto_reorder=_claimed()))
        await cartrust_reorder.check("S1")
        await cartrust_reorder.check("S1")
        return await _report(db, "S1")

    report = run(monkeypatch, scenario)
    assert supplier.orders == [VIN] and report["auto_reorder"]["state"] == "accepted"
    assert report["ack"] == {"client_guid": "re-1"}


def test_an_unknown_outcome_is_reconciled_by_staff_never_sent_again(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car("CANCELLED", "g1"), _car("TIMEOUT", "g2"), _car("DEAD", "g3"),
                                          _car("BUSY", "g4"), _car("NOPLATE", "g5")])
        # the worker is cancelled during the call, after the supplier may have accepted
        supplier.fail = asyncio.CancelledError()
        try:
            await cartrust_reorder.check("CANCELLED")
        except asyncio.CancelledError:
            pass
        supplier.fail = None
        mid = (await _report(db, "CANCELLED"))["auto_reorder"]["state"], await _held(db, "CANCELLED")
        await cartrust_reorder.check("CANCELLED")                       # a second worker: the first may still be in the call
        still = (await _report(db, "CANCELLED"))["auto_reorder"]["state"]
        await db.submissions.update_one({"id": "CANCELLED"}, {"$set": {
            f"{P}.auto_reorder.dispatch_at": _ago(10), f"{P}.hold.due_at": _ago(1)}})
        before = len(supplier.orders)
        await cartrust_reorder.check("CANCELLED")
        await cartrust_reorder.check("CANCELLED")
        # a supplier error that may have reached the supplier
        supplier.fail = RuntimeError("timed out")
        await cartrust_reorder.check("TIMEOUT")
        supplier.fail = None
        # a worker lost after the dispatch marker, found much later (a start-up sweep)
        await db.submissions.update_one({"id": "DEAD"}, {"$set": {f"{P}.auto_reorder": {
            "state": "dispatching", "dispatch_at": _ago(30), "dispatch_token": "x", "first_client_guid": "g3"}}})
        await cartrust_reorder.check("DEAD")
        # one still inside its call elsewhere: left alone, no second call
        await db.submissions.update_one({"id": "BUSY"}, {"$set": {f"{P}.auto_reorder": {
            "state": "dispatching", "dispatch_at": _ago(1), "dispatch_token": "y", "first_client_guid": "g4"}}})
        await cartrust_reorder.check("BUSY")
        # refused for good before anything was sent (no plate): a failure, still alerted
        await db.submissions.update_one({"id": "NOPLATE"}, {"$unset": {"license_plate": ""}})
        await cartrust_reorder.check("NOPLATE")
        states = {s: (await _report(db, s))["auto_reorder"]["state"] for s in ("CANCELLED", "TIMEOUT", "DEAD", "BUSY", "NOPLATE")}
        return mid, still, before, states, {e["id"] for e in await _emails(db)}, await _held(db, "BUSY")

    mid, still, before, states, emails, busy_held = run(monkeypatch, scenario)
    assert mid == ("dispatching", True) and still == "dispatching"       # recoverable, and held meanwhile
    assert states == {"CANCELLED": "unknown", "TIMEOUT": "unknown", "DEAD": "unknown", "BUSY": "dispatching",
                      "NOPLATE": "failed"}
    assert emails == {"ownership-missing:CANCELLED", "ownership-missing:TIMEOUT", "ownership-missing:DEAD",
                      "ownership-missing:NOPLATE"}
    assert len(supplier.orders) == before + 1 and busy_held            # only TIMEOUT called again, once; none re-sent


def test_a_failed_alert_leaves_no_marker_and_the_next_check_alerts(monkeypatch):
    _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("S1", auto_reorder={"state": "accepted", "first_client_guid": "g1",
                                                                  "client_guid": "re-1", "ordered_at": _ago(16)}))
        real = notify_outbox.enqueue

        async def boom(*a, **k):
            raise RuntimeError("the outbox is down")
        monkeypatch.setattr(notify_outbox, "enqueue", boom)
        try:
            await cartrust_reorder.check("S1")
        except RuntimeError:
            pass
        broken = await _report(db, "S1")
        findings = await db.audit_findings.count_documents({"rule": "ownership_missing"})
        monkeypatch.setattr(notify_outbox, "enqueue", real)
        await cartrust_reorder.check("S1")
        return broken, findings, await _emails(db), await _report(db, "S1")

    broken, findings, emails, report = run(monkeypatch, scenario)
    assert "alerted_at" not in broken["hold"] and broken["hold"]["open"] and findings == 0   # all rolled back together
    assert [e["id"] for e in emails] == ["ownership-missing:S1"] and report["hold"]["alerted_at"]


def test_the_check_job_pages_through_every_due_hold_however_old_and_one_failure_stops_nothing(monkeypatch):
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "PAGE", 2)
    real = cartrust_reorder.check
    failed = []

    async def flaky(sub_id):
        if not failed:
            failed.append(sub_id)
            raise RuntimeError("the database blinked")      # any exception, once
        await real(sub_id)
    monkeypatch.setattr(cartrust_reorder, "check", flaky)

    async def scenario(db, callback):
        await _dealer(db)
        cars = [_car(f"S{i}", f"g{i}", ordered=20 + i) for i in range(1, 6)]
        cars.append(_car("OLD", "g9", ordered=200))               # older than any fixed window: still looked at
        cars.append(_car("DONE", "g8", ownership="populated"))
        cars.append(_car("LATER", "g7", due=-10))                 # its hold is not due yet: not read
        await db.submissions.insert_many(cars)
        await db.submissions.update_one({"id": "DONE"}, {"$set": {f"{P}.hold.open": False}})
        first = await cartrust_reorder.drain()
        again = await cartrust_reorder.drain()                    # the next pass takes up what the failure left
        return first, again, [await _report(db, s) for s in ("S1", "S5", "OLD", "LATER")], await _emails(db)

    first, again, reports, emails = run(monkeypatch, scenario)
    assert first == 6 and failed == ["OLD"]                       # five and the old one, over three pages
    assert len(supplier.orders) == 5                              # each re-ordered once; the old one is past 30 minutes
    assert reports[0]["auto_reorder"]["state"] == "accepted" and reports[1]["auto_reorder"]["state"] == "accepted"
    assert reports[2]["hold"]["alerted_at"] and "auto_reorder" not in reports[3]
    assert [e["id"] for e in emails] == ["ownership-missing:OLD"] and again == 1


def test_the_job_wakes_for_the_next_due_hold_and_sleeps_when_none_is_open(monkeypatch):
    _setup(monkeypatch)
    from core import economy
    monkeypatch.setattr(economy, "enabled", lambda: True)
    monkeypatch.setattr(economy, "until_shared_wake", lambda: 7200.0)

    async def scenario(db, callback):
        idle = await cartrust_reorder._next_wait()
        await db.submissions.insert_one(_car("S1", due=-10))     # due in 10 minutes
        return idle, await cartrust_reorder._next_wait()

    idle, soon = run(monkeypatch, scenario)
    assert idle == 7200.0 and 500 < soon < 700


def _during_first_read(monkeypatch, db, change):
    """Run `change(db)` right after the dispatch's first read of the report: the window between what it was told and
    the fenced step."""
    real, seen = cartrust_reorder._read, []

    async def read(sub_id):
        out = await real(sub_id)
        if not seen:
            seen.append(1)
            await change(db)
        return out
    monkeypatch.setattr(cartrust_reorder, "_read", read)


def test_the_paid_call_is_fenced_to_the_vehicle_and_report_as_they_are_at_dispatch(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        changes = {
            "VIN": lambda d: d.submissions.update_one({"id": "VIN"}, {"$set": {"vin": "WVWZZZ1KZAW000002"}}),
            "REPORTVIN": lambda d: d.submissions.update_one({"id": "REPORTVIN"}, {"$set": {f"{P}.vin": "WVWZZZ1KZAW000002"}}),
            "DEALERSHIP": lambda d: d.submissions.update_one({"id": "DEALERSHIP"}, {"$set": {"dealership_id": "D2"}}),
            "RETRACTED": lambda d: d.submissions.update_one({"id": "RETRACTED"}, {"$set": {"retracted": True}}),
            "OWNERS": lambda d: d.submissions.update_one({"id": "OWNERS"}, {"$set": {f"{P}.ownership_status": "populated"}}),
            "GUID": lambda d: d.submissions.update_one({"id": "GUID"}, {"$set": {f"{P}.ack.client_guid": "other"}}),
            "HOLD": lambda d: d.submissions.update_one({"id": "HOLD"}, {"$set": {f"{P}.hold.open": False}}),
            "SOFTDELETED": lambda d: d.submissions.update_one({"id": "SOFTDELETED"}, {"$set": {"deleted_at": _ago(0)}}),
            "DRAFT": lambda d: d.submissions.update_one({"id": "DRAFT"}, {"$set": {"status": "draft"}}),
            "DISABLED": lambda d: d.users.update_one({"id": "u1"}, {"$set": {"active": False}}),
            "DELETED": lambda d: d.submissions.delete_one({"id": "DELETED"}),
        }
        for sid in changes:
            await db.submissions.insert_one(_car(sid, auto_reorder=_claimed()))
        out = {}
        for sid, change in changes.items():
            await db.users.update_one({"id": "u1"}, {"$set": {"active": True}})
            _during_first_read(monkeypatch, db, change)
            await cartrust_reorder._dispatch(sid)
            row = await db.submissions.find_one({"id": sid}, {"_id": 0})
            out[sid] = ((row or {}).get("reports", {}).get("kredo_cartrust", {}).get("auto_reorder") or {}).get("state")
        return out, await db.operations_settings.find_one({"id": cartrust_reorder.QUOTA_ID})

    out, quota = run(monkeypatch, scenario)
    assert supplier.orders == []                                  # not one paid call, for any of the changes
    assert out["DELETED"] is None and all(s in ("skipped", "claimed") for k, s in out.items() if k != "DELETED")
    assert out["DISABLED"] == "skipped" and out["OWNERS"] == "skipped" and out["VIN"] == "skipped"
    assert out["SOFTDELETED"] == "skipped" and out["DRAFT"] == "skipped"
    assert quota is None                                          # nothing was counted against the limit


def test_a_soft_deleted_or_draft_car_is_never_ordered_even_when_nothing_changes_in_between(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        gone, draft = _car("GONE", "g1"), _car("DRAFT", "g2")
        gone["deleted_at"], draft["status"] = _ago(2), "draft"
        await db.submissions.insert_many([gone, draft])
        for sid in ("GONE", "DRAFT"):
            await cartrust_reorder.check(sid)
        return [(await _report(db, s))["auto_reorder"] for s in ("GONE", "DRAFT")]

    autos = run(monkeypatch, scenario)
    assert supplier.orders == [] and all(a["state"] == "skipped" for a in autos)


def test_a_stale_reader_cannot_close_a_newer_dispatch_or_hold(monkeypatch):
    _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car("P1", "g1", ownership="populated"), _car("P2", "g2", ownership="populated"),
                                          _car("P3", "g3", ownership="populated"), _car("P4", "g4", ownership="populated")])
        # a reader of "owners in, no re-order" goes stale: a dispatch begins
        first = cartrust_reorder._report(await cartrust_reorder._read("P1"))
        await db.submissions.update_one({"id": "P1"}, {"$set": {f"{P}.auto_reorder": {
            "state": "dispatching", "token": "t", "dispatch_token": "d", "dispatch_at": _ago(0)}}})
        await cartrust_reorder._close("P1", first)
        # a reader of the first phase goes stale: the re-order was accepted, a new hold began
        second = cartrust_reorder._report(await cartrust_reorder._read("P2"))
        await db.submissions.update_one({"id": "P2"}, {"$set": {
            f"{P}.hold": {"open": True, "phase": 2, "due_at": _ago(-15)}, f"{P}.ack.client_guid": "re-1",
            f"{P}.auto_reorder": {"state": "accepted", "token": "t", "dispatch_token": "d"}}})
        await cartrust_reorder._close("P2", second)
        # a reader of the second phase goes stale: its due time moved
        third = cartrust_reorder._report(await cartrust_reorder._read("P3"))
        await db.submissions.update_one({"id": "P3"}, {"$set": {f"{P}.hold.due_at": _ago(-30)}})
        await cartrust_reorder._close("P3", third)
        # the same read, still current: it closes
        fourth = cartrust_reorder._report(await cartrust_reorder._read("P4"))
        await cartrust_reorder._close("P4", fourth)
        # end to end: check() reads a snapshot that is stale by the time it writes
        await db.submissions.insert_one(_car("P5", "g5", ownership="populated"))
        stale = await cartrust_reorder._read("P5")
        await db.submissions.update_one({"id": "P5"}, {"$set": {f"{P}.auto_reorder": {
            "state": "dispatching", "token": "t", "dispatch_token": "d", "dispatch_at": _ago(0)}}})
        real = cartrust_reorder._read

        async def old(sub_id):
            return stale
        monkeypatch.setattr(cartrust_reorder, "_read", old)
        await cartrust_reorder.check("P5")
        monkeypatch.setattr(cartrust_reorder, "_read", real)
        return [(await _report(db, s))["hold"]["open"] for s in ("P1", "P2", "P3", "P4", "P5")]

    assert run(monkeypatch, scenario) == [True, True, True, False, True]


def test_the_running_job_survives_a_cancelled_dispatch_and_still_stops_on_shutdown(monkeypatch):
    """Review: a cancellation under a dispatch must not end the job (no restart to bring it back), while the job's own
    cancellation, the server shutting down, still ends it, and takes an in-flight check with it."""
    import logging
    from core import job_loop
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "EVERY_S", 0.2)
    inside, cancelled = asyncio.Event(), []

    async def until(check, seconds=15):
        for _ in range(int(seconds / 0.1)):
            if await check():
                return True
            await asyncio.sleep(0.1)
        return False

    async def scenario(db, callback):
        await _dealer(db)
        supplier.fail = asyncio.CancelledError()               # the first dispatch is cancelled under its worker
        await db.submissions.insert_one(_car("A", "ga"))
        loop = asyncio.create_task(job_loop.run_tracked(
            "cartrust_reorder_test", 0.2, cartrust_reorder.drain, logging.getLogger("t"),
            next_wait=cartrust_reorder._next_wait, wake=asyncio.Event()))

        async def a_called():
            return len(supplier.orders) == 1
        assert await until(a_called)
        await asyncio.sleep(0.5)                               # more passes run
        supplier.fail = None
        alive = not loop.done()
        await db.submissions.insert_one(_car("B", "gb"))       # a later report: another pass picks it up, no restart

        async def b_done():
            return ((await _report(db, "B")).get("auto_reorder") or {}).get("state") == "accepted"
        picked = await until(b_done)
        # shutdown while a check is in the supplier call: the loop ends, and so does the call
        order = supplier.order_cartrust_pdf

        async def slow(**kw):
            inside.set()
            try:
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                cancelled.append(1)
                raise
        supplier.order_cartrust_pdf = slow
        await db.submissions.insert_one(_car("C", "gc"))
        await asyncio.wait_for(inside.wait(), 15)
        loop.cancel()
        await asyncio.wait({loop}, timeout=10)
        await asyncio.sleep(0.3)                               # the child sees its cancellation
        supplier.order_cartrust_pdf = order
        return alive, picked, loop.cancelled(), (await _report(db, "A"))["auto_reorder"]["state"]

    alive, picked, stopped, a_state = run(monkeypatch, scenario)
    assert alive and picked and stopped and cancelled == [1]
    assert a_state == "dispatching"          # left for recovery: unknown once its call is stale


def test_a_stale_recovery_cannot_undo_an_acceptance_and_a_late_acceptance_is_kept_never_resent(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car("LATE", "g1", auto_reorder=_claimed()),
                                          _car("STALE", "g2", auto_reorder=_claimed("g2"))])
        # 1: while the call is out, a recovery pass calls it unknown (as if the call took too long); the supplier then
        # accepts. The acceptance finds the record moved on: it is stored for reconciliation.
        order = supplier.order_cartrust_pdf

        async def slow(**kw):
            await db.submissions.update_one({"id": "LATE"}, {"$set": {f"{P}.auto_reorder.dispatch_at": _ago(10)}})
            await cartrust_reorder.check("LATE")
            return await order(**kw)
        supplier.order_cartrust_pdf = slow
        await cartrust_reorder.check("LATE")
        supplier.order_cartrust_pdf = order
        for _ in range(3):
            await cartrust_reorder.check("LATE")
            await cartrust_reorder.drain()
        late = await _report(db, "LATE")
        # 2: a recovery that read `dispatching` before the acceptance landed finds the state moved: it does nothing
        await cartrust_reorder.check("STALE")
        accepted = await _report(db, "STALE")
        await cartrust_reorder._alert(
            "STALE", "stale", state="unknown", force=True,
            expect={f"{P}.auto_reorder.state": "dispatching", f"{P}.auto_reorder.dispatch_token": "the-old-one"})
        return late, accepted, await _report(db, "STALE"), await _emails(db), await db.audit_findings.find(
            {"rule": "ownership_reorder_late_ack"}, {"_id": 0}).to_list(None)

    late, accepted, stale, emails, findings = run(monkeypatch, scenario)
    assert late["auto_reorder"]["state"] == "unknown" and late["auto_reorder"]["late_ack"]["client_guid"] == "re-1"
    assert len(supplier.orders) == 2                              # one call each, never a second for either
    assert {e["id"] for e in emails} == {"ownership-missing:LATE", "ownership-reorder-late-ack:LATE"}
    assert len(findings) == 1 and not late["hold"]["open"]
    assert accepted["auto_reorder"]["state"] == "accepted" and stale["auto_reorder"]["state"] == "accepted"
    assert stale["hold"]["open"] and "alerted_at" not in stale["hold"]


def test_an_accepted_reorder_that_cannot_be_stored_keeps_its_guid_and_is_never_resent(monkeypatch):
    """#326 review 3: the supplier accepts, then storing the acceptance fails (a thrown write or commit, not a moved
    record). The returned guid is kept on the record under this dispatch's own token and staff are told; later
    checks, and the recovery that calls it unknown, never send it again."""
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("NOSAVE", auto_reorder=_claimed()))
        subs = db.submissions
        real = subs.update_one
        refused = []

        async def refuse_the_acceptance(query, update, *a, **k):
            if (update.get("$set") or {}).get(f"{P}.auto_reorder.state") == "accepted" and not refused:
                refused.append(1)
                raise ConnectionError("database connection lost")
            return await real(query, update, *a, **k)
        monkeypatch.setattr(subs, "update_one", refuse_the_acceptance)
        await cartrust_reorder.check("NOSAVE")
        monkeypatch.setattr(subs, "update_one", real)
        kept = (await _report(db, "NOSAVE"))["auto_reorder"]
        # much later: the recovery calls it unknown, and further checks send nothing
        await subs.update_one({"id": "NOSAVE"}, {"$set": {f"{P}.auto_reorder.dispatch_at": _ago(30),
                                                          f"{P}.hold.due_at": _ago(1)}})
        for _ in range(3):
            await cartrust_reorder.check("NOSAVE")
            await cartrust_reorder.drain()
        return refused, kept, (await _report(db, "NOSAVE"))["auto_reorder"], {e["id"] for e in await _emails(db)}, \
            await db.audit_findings.count_documents({"rule": "ownership_reorder_late_ack"})

    refused, kept, later, emails, findings = run(monkeypatch, scenario)
    assert refused == [1] and supplier.orders == [VIN]          # one paid call, never a second
    assert kept["state"] == "dispatching" and kept["late_ack"]["client_guid"] == "re-1"
    assert later["state"] == "unknown" and later["late_ack"]["client_guid"] == "re-1"
    assert "ownership-reorder-late-ack:NOSAVE" in emails and findings == 1


def test_an_accepted_reorder_recovers_its_guid_even_when_the_first_recovery_read_fails_too(monkeypatch, caplog):
    """#326 review 4: the accepted write fails and the same outage fails the first read of the recovery as well. The
    guid is logged at once, the recovery tries again, and it is kept on the record; nothing is sent again."""
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("OUTAGE", auto_reorder=_claimed()))
        subs = db.submissions
        real_update, real_read = subs.update_one, cartrust_reorder._read
        broken = []

        async def refuse_the_acceptance(query, update, *a, **k):
            if (update.get("$set") or {}).get(f"{P}.auto_reorder.state") == "accepted" and not broken:
                broken.append("write")
                raise ConnectionError("database connection lost")
            return await real_update(query, update, *a, **k)

        async def read(sub_id):
            if broken == ["write"]:  # the first read after the failed write: still down
                broken.append("read")
                raise ConnectionError("database connection lost")
            return await real_read(sub_id)
        monkeypatch.setattr(subs, "update_one", refuse_the_acceptance)
        monkeypatch.setattr(cartrust_reorder, "_read", read)
        await cartrust_reorder.check("OUTAGE")
        monkeypatch.setattr(subs, "update_one", real_update)
        monkeypatch.setattr(cartrust_reorder, "_read", real_read)
        await cartrust_reorder.check("OUTAGE")
        return broken, (await _report(db, "OUTAGE"))["auto_reorder"]

    broken, auto = run(monkeypatch, scenario)
    assert broken == ["write", "read"] and supplier.orders == [VIN]
    assert auto["late_ack"]["client_guid"] == "re-1"
    assert any("re-1" in r.getMessage() and "recovering" in r.getMessage() for r in caplog.records)


def test_a_cancellation_after_the_acceptance_keeps_its_guid_and_still_cancels(monkeypatch):
    """#326 review 4: the worker is cancelled while the acceptance is being stored (a shutdown). The guid is kept on
    the record before the cancellation goes on, and later checks send nothing."""
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("STOP", auto_reorder=_claimed()))
        subs = db.submissions
        real = subs.update_one
        cancelled = []

        async def cancel_the_acceptance(query, update, *a, **k):
            if (update.get("$set") or {}).get(f"{P}.auto_reorder.state") == "accepted" and not cancelled:
                cancelled.append(1)
                raise asyncio.CancelledError()
            return await real(query, update, *a, **k)
        monkeypatch.setattr(subs, "update_one", cancel_the_acceptance)
        went_on = False
        try:
            await cartrust_reorder.check("STOP")
        except asyncio.CancelledError:
            went_on = True
        monkeypatch.setattr(subs, "update_one", real)
        kept = (await _report(db, "STOP"))["auto_reorder"]
        await subs.update_one({"id": "STOP"}, {"$set": {f"{P}.auto_reorder.dispatch_at": _ago(30),
                                                        f"{P}.hold.due_at": _ago(1)}})
        for _ in range(2):
            await cartrust_reorder.check("STOP")
        return went_on, kept, (await _report(db, "STOP"))["auto_reorder"]

    went_on, kept, later = run(monkeypatch, scenario)
    assert went_on and supplier.orders == [VIN]
    assert kept["late_ack"]["client_guid"] == "re-1"
    assert later["state"] == "unknown" and later["late_ack"]["client_guid"] == "re-1"


def test_an_accepted_reorder_whose_commit_answer_is_lost_is_kept_as_accepted_once(monkeypatch):
    """The acceptance and its event commit, then the answer is lost: the dispatch's own token shows it was stored, so
    nothing more is written, no reconciliation is raised and there is one named event."""
    from core import business_events
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        import contextlib
        await _dealer(db)
        await db.submissions.insert_one(_car("LOST", auto_reorder=_claimed()))
        real = business_events.change
        lost = []

        @contextlib.asynccontextmanager
        async def commit_then_lose_the_answer(*cols):
            async with real(*cols):
                yield
            if not lost:
                lost.append(1)
                raise ConnectionError("connection lost after COMMIT")
        monkeypatch.setattr(business_events, "change", commit_then_lose_the_answer)
        await cartrust_reorder.check("LOST")
        monkeypatch.setattr(business_events, "change", real)
        await cartrust_reorder.check("LOST")
        return lost, (await _report(db, "LOST"))["auto_reorder"], \
            await db.audit_events.count_documents({"event": "report.ordered", "entity_id": "LOST"}), \
            await db.audit_findings.count_documents({"rule": "ownership_reorder_late_ack"})

    lost, auto, events, findings = run(monkeypatch, scenario)
    assert lost == [1] and supplier.orders == [VIN]
    assert auto["state"] == "accepted" and auto["client_guid"] == "re-1" and "late_ack" not in auto
    assert events == 1 and findings == 0


def test_owners_arriving_during_an_ambiguous_dispatch_do_not_close_it_unreconciled(monkeypatch):
    supplier, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        fresh = _car("FRESH", "g1", ownership="populated", auto_reorder=_claimed(
            state="dispatching", dispatch_at=_ago(1), dispatch_token="a"))
        stale = _car("STALE", "g2", ownership="populated", auto_reorder=_claimed(
            "g2", state="dispatching", dispatch_at=_ago(30), dispatch_token="b"))
        done = _car("DONE", "g3", ownership="populated", auto_reorder={"state": "accepted"})
        await db.submissions.insert_many([fresh, stale, done])
        for sid in ("FRESH", "STALE", "DONE"):
            await cartrust_reorder.check(sid)
        return [await _report(db, s) for s in ("FRESH", "STALE", "DONE")], await _emails(db)

    (fresh, stale, done), emails = run(monkeypatch, scenario)
    assert fresh["hold"]["open"] and fresh["auto_reorder"]["state"] == "dispatching"   # a call may be out: waits
    assert stale["auto_reorder"]["state"] == "unknown" and not stale["hold"]["open"]   # reconciled, owners or not
    assert not done["hold"]["open"] and [e["id"] for e in emails] == ["ownership-missing:STALE"]
    assert supplier.orders == []


def test_the_paid_send_is_counted_when_it_is_dispatched_not_when_it_was_claimed(monkeypatch):
    supplier, _ = _setup(monkeypatch, limit="2")

    async def scenario(db, callback):
        await _dealer(db)
        # a synthetic old claim timestamp (its report is still inside its 30 minutes), recovered now while the
        # hour's two sends are already taken by others
        await db.submissions.insert_many([_car(f"A{i}", f"a{i}", auto_reorder=_claimed(f"a{i}", at=_ago(80)))
                                          for i in range(1, 5)])
        await db.operations_settings.insert_one({"id": cartrust_reorder.QUOTA_ID, "slots": [
            {"sub": "x", "at": _ago(5)}, {"sub": "y", "at": _ago(6)}]})
        await cartrust_reorder.check("A1")
        full = (await _report(db, "A1"))["auto_reorder"]
        # the hour frees up: fresh sends from several workers at once are bounded by the limit
        await db.operations_settings.update_one({"id": cartrust_reorder.QUOTA_ID}, {"$set": {"slots": []}})
        await asyncio.gather(*(cartrust_reorder.check(f"A{i}") for i in (2, 3, 4)))
        monkeypatch.setenv("KREDO_AUTO_REORDER_PER_HOUR", "0")
        await db.submissions.insert_one(_car("B", "b", auto_reorder=_claimed("b")))
        await cartrust_reorder.check("B")                         # the off switch is read again for a recovered claim
        return full, [(await _report(db, f"A{i}"))["auto_reorder"]["state"] for i in (2, 3, 4)], (await _report(db, "B"))["auto_reorder"]

    full, states, b = run(monkeypatch, scenario)
    assert full["state"] == "skipped" and full["skipped"] == "hourly limit"
    assert sorted(states) == ["accepted", "accepted", "skipped"] and len(supplier.orders) == 2
    assert b["state"] == "skipped" and b["skipped"] == "off"


def test_callbacks_of_both_orders_are_kept_whichever_interleaving(monkeypatch):
    """Review P1: valid owners are not discarded during or after the GUID change, and one order's later signature never
    blocks the other's."""
    supplier, charged = _setup(monkeypatch)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_many([_car("A", "ga"), _car("B", "gb")])
        # 1: the first order's owners are mid-download while the re-order replaces the order's guid
        entered, release = asyncio.Event(), asyncio.Event()
        fast = cartrust._fetch_and_host_cartrust_pdf

        async def gated(ref, url):
            if "slow" in url:
                entered.set()
                await release.wait()
            return await fast(ref, url)
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", gated)
        late = asyncio.create_task(callback(_ts=1500, client_guid="ga", download_url="https://k/slow.pdf",
                                            status="completed", **OWNERS))
        await asyncio.wait_for(entered.wait(), 10)
        await cartrust_reorder.check("A")                         # the re-order replaces ack while it downloads
        release.set()
        first = await late
        # 2: the re-order's empty delivery (signed later) arrives before the first order's owners (signed earlier)
        await cartrust_reorder.check("B")
        empty = await callback(_ts=2000, client_guid="re-2", download_url="https://k/empty.pdf", status="completed")
        owners = await callback(_ts=1500, client_guid="gb", download_url="https://k/own.pdf", status="completed", **OWNERS)
        return first, empty, owners, await _report(db, "A"), await _report(db, "B")

    first, empty, owners, a, b = run(monkeypatch, scenario)
    assert first["matched"] and not first.get("ignored") and a["ownership_status"] == "populated"
    assert empty["matched"] and owners["matched"] and not owners.get("ignored") and b["ownership_status"] == "populated"
    assert charged == [] and len(supplier.orders) == 2


def test_a_standalone_vin_report_keeps_the_30_minute_hold_it_always_had():
    """Review P2: the system re-orders submissions' reports only. A standalone VIN order has no hold, so it is held 30
    minutes from its order as before #1114, in its view and its PDF."""
    from core.cover_view import vin_order_view
    row = {"id": "o1", "report_type": "kredo_cartrust", "status": "completed", "ordered_at": _ago(20),
           "result_data": {"ownership_status": "not_included"}}
    assert vin_order_view(row)["status"] == "pending" and vin_order_view(row)["result_data"] is None
    assert vin_order_view({**row, "ordered_at": _ago(31)})["status"] == "completed"


def test_the_system_orders_through_one_path_only():
    """The supplier's order call lives in one function, reached only by the dealer's order route and the re-order."""
    root = pathlib.Path(cartrust.__file__).parents[1]
    callers = {}
    for path in root.rglob("*.py"):
        if "tests" in path.parts[len(root.parts)] or ".venv" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        for name in ("order_cartrust_pdf(", "_kredo_order("):
            if name in text:
                callers.setdefault(name, set()).add(path.relative_to(root).as_posix())
    # the dealer's car order (routes/cartrust) and standalone VIN order (routes/vin_reports), both dealer-triggered
    assert callers["order_cartrust_pdf("] == {"routes/cartrust.py", "routes/vin_reports.py", "services/kredo_client.py"}
    assert callers["_kredo_order("] == {"routes/cartrust.py", "routes/cartrust_reorder.py"}
    source = (root / "routes/cartrust.py").read_text(encoding="utf-8")
    assert len(re.findall(r"\.order_cartrust_pdf\(", source)) == 1 and len(re.findall(r"await _kredo_order\(", source)) == 1
    assert "_placed" not in (root / "routes/cartrust_reorder.py").read_text(encoding="utf-8")   # no in-memory count



def test_reorder_revalidates_actual_document_and_does_not_buy_again_when_owners_are_present(monkeypatch):
    from test_ownership_from_pdf import REAL_SHAPE, ROWS, pdf, sealed_report

    verify = cartrust_reorder._verify_latest
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "_verify_latest", verify)

    async def scenario(db, callback):
        await _dealer(db)
        car = _car("FOUND")
        report = car["reports"]["kredo_cartrust"]
        report.update(sealed_report(REAL_SHAPE, pdf(ROWS)))
        await db.submissions.insert_one(car)
        await cartrust_reorder.check("FOUND")
        return await _report(db, "FOUND")

    report = run(monkeypatch, scenario)
    assert supplier.orders == []
    assert report["ownership_status"] == "populated"
    assert not report["hold"]["open"]


def test_reorder_requires_fresh_confirmed_missing_evidence_and_records_it(monkeypatch):
    from test_ownership_from_pdf import REAL_SHAPE, pdf, sealed_report

    verify = cartrust_reorder._verify_latest
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "_verify_latest", verify)

    async def scenario(db, callback):
        await _dealer(db)
        car = _car("MISSING")
        car["reports"]["kredo_cartrust"].update(sealed_report(REAL_SHAPE, pdf(["Vehicle details"])))
        await db.submissions.insert_one(car)
        await cartrust_reorder.check("MISSING")
        await cartrust_reorder.check("MISSING")
        return await _report(db, "MISSING")

    report = run(monkeypatch, scenario)
    assert supplier.orders == [VIN]
    auto = report["auto_reorder"]
    assert auto["state"] == "accepted" and auto["verified_status"] == "not_included"
    assert auto["verified_at"] and auto["verified_source"] == report["ownership_derivation"]["source"]


def test_reorder_does_not_send_when_document_is_unreadable(monkeypatch):
    from test_ownership_from_pdf import REAL_SHAPE, sealed_report

    verify = cartrust_reorder._verify_latest
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "_verify_latest", verify)

    async def scenario(db, callback):
        await _dealer(db)
        car = _car("UNREADABLE")
        car["reports"]["kredo_cartrust"].update(sealed_report(REAL_SHAPE, b"unreadable"))
        await db.submissions.insert_one(car)
        await cartrust_reorder.check("UNREADABLE")
        await db.submissions.update_one({"id": "UNREADABLE"}, {"$set": {
            f"{P}.ordered_at": _ago(31), f"{P}.hold.due_at": _ago(1)}})
        await cartrust_reorder.check("UNREADABLE")
        return await _report(db, "UNREADABLE"), await _emails(db)

    report, emails = run(monkeypatch, scenario)
    assert supplier.orders == []
    assert report["ownership_status"] == "unknown"
    assert report["auto_reorder"]["state"] == "skipped" and not report["hold"]["open"]
    assert len(emails) == 1


def test_reorder_does_not_send_on_evidence_change_after_verification(monkeypatch):
    from test_ownership_from_pdf import REAL_SHAPE, ROWS, pdf, sealed_report

    verify = cartrust_reorder._verify_latest
    supplier, _ = _setup(monkeypatch)

    async def change_after_verify(sub_id):
        result = await verify(sub_id)
        replacement = sealed_report(REAL_SHAPE, pdf(ROWS))
        await cartrust_reorder.db.submissions.update_one({"id": sub_id}, {"$set": {
            f"{P}.pdf_b64": replacement["pdf_b64"], f"{P}.last_callback_at": _ago(0),
            f"{P}.ownership_derivation": None}})
        return result

    monkeypatch.setattr(cartrust_reorder, "_verify_latest", change_after_verify)

    async def scenario(db, callback):
        await _dealer(db)
        car = _car("RACE")
        car["reports"]["kredo_cartrust"].update(sealed_report(REAL_SHAPE, pdf(["Vehicle details"])))
        await db.submissions.insert_one(car)
        await cartrust_reorder.check("RACE")
        return await _report(db, "RACE")

    report = run(monkeypatch, scenario)
    assert supplier.orders == []
    assert report["auto_reorder"]["state"] == "claimed"
    assert report["hold"]["open"]


def test_document_replaced_after_quota_reservation_is_rechecked_before_send(monkeypatch):
    from test_ownership_from_pdf import REAL_SHAPE, ROWS, pdf, sealed_report

    verify = cartrust_reorder._verify_latest
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "_verify_latest", verify)
    order = cartrust_reorder._kredo_order

    async def scenario(db, callback):
        await _dealer(db)
        car = _car("LATE")
        car["reports"]["kredo_cartrust"].update(sealed_report(REAL_SHAPE, pdf(["Vehicle details"])))
        await db.submissions.insert_one(car)

        async def replace_during_order(*args, **kwargs):
            # Only the document changes. The callback timestamp and derivation still look current.
            replacement = sealed_report(REAL_SHAPE, pdf(ROWS))
            await db.submissions.update_one({"id": "LATE"}, {"$set": {f"{P}.pdf_b64": replacement["pdf_b64"]}})
            return await order(*args, **kwargs)

        monkeypatch.setattr(cartrust_reorder, "_kredo_order", replace_during_order)
        await cartrust_reorder.check("LATE")
        claimed = await _report(db, "LATE")
        await cartrust_reorder.check("LATE")
        return claimed, await _report(db, "LATE")

    claimed, report = run(monkeypatch, scenario)
    assert supplier.orders == []
    assert claimed["auto_reorder"]["state"] == "claimed"
    assert report["ownership_status"] == "populated" and not report["hold"]["open"]


def test_local_verification_backoff_is_bounded_and_persisted(monkeypatch):
    from datetime import datetime, timedelta, timezone
    from unittest.mock import AsyncMock

    async def scenario(db, callback):
        now = datetime.now(timezone.utc)
        row = _car("S1")
        report = cartrust_reorder._report(row)
        report["ordered_at"] = (now - timedelta(minutes=15)).isoformat()
        report["hold"]["due_at"] = now.isoformat()
        await db.submissions.insert_one(row)
        monkeypatch.setattr(cartrust_reorder, "_alert", AsyncMock())
        for retry, expected in enumerate((1, 2, 4, 8)):
            fresh = await _report(db, "S1")
            before = datetime.now(timezone.utc)
            await cartrust_reorder._defer_verification("S1", fresh)
            updated = await _report(db, "S1")
            due = datetime.fromisoformat(updated["hold"]["due_at"])
            assert updated["hold"]["verification_retries"] == min(3, retry + 1)
            assert before + timedelta(minutes=expected) <= due <= before + timedelta(minutes=expected, seconds=2)
            assert due <= cartrust_reorder._ceiling(updated)
        await db.submissions.update_one({"id": "S1"}, {"$set": {
            "reports.kredo_cartrust.ordered_at": (now - timedelta(minutes=29)).isoformat()}})
        fresh = await _report(db, "S1")
        await cartrust_reorder._defer_verification("S1", fresh)
        updated = await _report(db, "S1")
        assert datetime.fromisoformat(updated["hold"]["due_at"]) == cartrust_reorder._ceiling(updated)
        cartrust_reorder._alert.assert_not_awaited()

    run(monkeypatch, scenario)
