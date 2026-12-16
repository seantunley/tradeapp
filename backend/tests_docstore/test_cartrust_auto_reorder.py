"""#1114 (owner, 15 Dec 2026): a car's report delivered without its ownership section is held 15 minutes from its
delivery, re-ordered once by the system (free to the dealer), held 15 more minutes, and then opens with staff alerted.
The system orders through this one path only, never more than the hourly limit, never blindly twice, and every step
(the hold, the claim, the dispatch, the alert) is a durable conditional write that a crash cannot lose."""
import asyncio
import pathlib
import re
from datetime import datetime, timedelta, timezone

from test_cartrust_callback import OWNERS, VIN, pytestmark, run  # noqa: F401  (pytestmark: needs a database)

from core import notify_outbox
from routes import cartrust, cartrust_reorder
from services.cartrust_ownership import history_arriving

P = "reports.kredo_cartrust"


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


def test_a_first_report_that_turns_unreadable_goes_back_to_the_90_minute_rule_with_no_reorder(monkeypatch):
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
    assert held == [True, True, False]    # no hold: #838's 90 minutes from the order, as before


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


def test_a_report_past_90_minutes_is_never_ordered_and_a_late_delivery_gets_no_hold(monkeypatch):
    supplier, _ = _setup(monkeypatch)
    assert cartrust_reorder.open_hold(_ago(95), datetime.now(timezone.utc)) is None   # delivered after the ceiling
    near = cartrust_reorder.open_hold(_ago(85), datetime.now(timezone.utc))
    assert near["open"] and datetime.fromisoformat(near["due_at"]) < datetime.now(timezone.utc) + timedelta(minutes=6)

    async def scenario(db, callback):
        await _dealer(db)
        await db.submissions.insert_one(_car("S1", ordered=91))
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
        pending = _car("S1", ownership=None, ordered=20, hold=False)    # ordered 20 minutes ago, delivered now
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
        await db.submissions.insert_one(_car("S1", auto_reorder={"state": "claimed", "at": _ago(3), "first_client_guid": "g1"}))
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
            "state": "dispatching", "dispatch_at": _ago(30), "first_client_guid": "g3"}}})
        await cartrust_reorder.check("DEAD")
        # one still inside its call elsewhere: left alone, no second call
        await db.submissions.update_one({"id": "BUSY"}, {"$set": {f"{P}.auto_reorder": {
            "state": "dispatching", "dispatch_at": _ago(1), "first_client_guid": "g4"}}})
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


def test_the_sweep_pages_through_every_open_hold_however_old_and_a_real_timer_fires(monkeypatch):
    supplier, _ = _setup(monkeypatch)
    monkeypatch.setattr(cartrust_reorder, "_timers_on", lambda: True)
    monkeypatch.setattr(cartrust_reorder, "CHECK_MARGIN_S", 0)
    monkeypatch.setattr(cartrust_reorder, "SWEEP_PAGE", 2)

    async def scenario(db, callback):
        await _dealer(db)
        cars = [_car(f"S{i}", f"g{i}", ordered=30 + i) for i in range(1, 6)]
        cars.append(_car("OLD", "g9", ordered=200))               # older than any fixed window: still looked at
        cars.append(_car("DONE", "g8", ownership="populated"))    # nothing open here
        await db.submissions.insert_many(cars)
        await db.submissions.update_one({"id": "DONE"}, {"$set": {f"{P}.hold.open": False}})
        scheduled = await cartrust_reorder.resume()
        await asyncio.gather(*list(cartrust_reorder._TASKS))
        return scheduled, [await _report(db, s) for s in ("S1", "S5", "OLD")], await _emails(db)

    scheduled, reports, emails = run(monkeypatch, scenario)
    assert scheduled == 6                                         # five and the old one, over three pages
    assert len(supplier.orders) == 5                              # each re-ordered once; the old one is past 90 minutes
    assert reports[0]["auto_reorder"]["state"] == "accepted" and reports[2]["hold"]["alerted_at"]
    assert [e["id"] for e in emails] == ["ownership-missing:OLD"]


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


def test_a_standalone_vin_report_keeps_the_90_minute_hold_it_always_had():
    """Review P2: the system re-orders submissions' reports only. A standalone VIN order has no hold, so it is held 90
    minutes from its order as before #1114, in its view and its PDF."""
    from core.cover_view import vin_order_view
    row = {"id": "o1", "report_type": "kredo_cartrust", "status": "completed", "ordered_at": _ago(20),
           "result_data": {"ownership_status": "not_included"}}
    assert vin_order_view(row)["status"] == "pending" and vin_order_view(row)["result_data"] is None
    assert vin_order_view({**row, "ordered_at": _ago(100)})["status"] == "completed"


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
