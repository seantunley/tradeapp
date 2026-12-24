"""The billing sync runs once a day at 15:00 SAST (#1253): a charge or an admin change waits for it, except on the last
day of a UTC month (Lago bills UTC months, #1206), and Sync now always runs a pass. A restart runs a pass only when the
day's slot was missed (#1254 review). Loop tests run against a stand-in pass; the schedule record uses the database."""
import asyncio
from datetime import datetime, timezone

from billing import capture, sync
from core import ops_jobs
from test_api_core import run


def utc(s: str) -> datetime:
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc)


def test_the_last_utc_day_of_a_month_is_month_end():
    assert sync.month_end(utc("2026-12-31T21:59:00"))  # 23:59 SAST on the 31st: before Lago closes December
    assert sync.month_end(utc("2027-02-28T10:00:00")) and sync.month_end(utc("2028-02-29T10:00:00"))
    assert not sync.month_end(utc("2026-12-30T23:59:00")) and not sync.month_end(utc("2028-02-28T10:00:00"))
    assert not sync.month_end(utc("2027-01-01T00:30:00"))  # 02:30 SAST on the 1st: January's first day


def test_the_scheduled_pass_is_at_15_00_sast():
    assert sync.until_scheduled(utc("2026-12-16T12:00:00")) == 3600
    assert sync.until_scheduled(utc("2026-12-16T13:00:00")) == 24 * 3600  # just run: the next is tomorrow
    assert sync.until_scheduled(utc("2026-12-16T14:00:00")) == 23 * 3600
    assert sync.due_slot(utc("2026-12-16T12:59:59")) == utc("2026-12-15T13:00:00")
    assert sync.due_slot(utc("2026-12-16T13:00:00")) == utc("2026-12-16T13:00:00")


def test_retries_are_1_2_4_hours_whatever_economy_mode(monkeypatch):
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    assert [sync.retry_wait(n) for n in (1, 2, 3, 4, 6)] == [3600, 7200, 14400, 14400, 14400]


def test_a_restart_runs_a_pass_only_when_the_slot_was_missed(monkeypatch):
    async def scenario(api, tokens, db):
        st = sync.STATE
        never = await sync.first_wait(utc("2026-12-16T16:00:00"))  # nothing recorded yet: the first start catches up once
        await sync.run_pass(None)  # nothing to send, so Lago is never called; the finished pass is recorded
        row = await db[st].find_one({"id": "schedule"}, {"_id": 0})
        await db[st].update_one({"id": "schedule"}, {"$set": {"last_ok_at": "2026-12-16T13:00:04+00:00"}})
        after = [await sync.first_wait(utc("2026-12-16T16:00:00")), await sync.first_wait(utc("2026-12-16T18:30:00"))]
        await db[st].update_one({"id": "schedule"}, {"$set": {"last_ok_at": "2026-12-15T13:00:04+00:00"}})
        before = await sync.first_wait(utc("2026-12-16T10:00:00"))  # yesterday's ran; today's isn't due yet
        missed = await sync.first_wait(utc("2026-12-16T16:00:00"))  # yesterday's ran, today's didn't
        await db[st].update_one({"id": "schedule"}, {"$set": {"last_ok_at": "2026-12-31T13:00:04+00:00"}})
        month_end = await sync.first_wait(utc("2026-12-31T16:00:00"))
        return never, row, after, before, missed, month_end

    monkeypatch.setattr(ops_jobs, "_readings", {})
    never, row, after, before, missed, month_end = run(monkeypatch, scenario)
    assert never == 0 and row["last_ok_at"]
    assert after == [21 * 3600, 18.5 * 3600]  # two restarts after the day's pass: both wait for tomorrow's
    assert before == 3 * 3600 and missed == 0 and month_end == 0


def test_a_restart_shows_the_last_good_pass_instead_of_unknown(monkeypatch):
    """The consoles read worker times from this process. The daily pass hands back its own durable record, so a restart
    after 15:00 doesn't leave the worker "unknown" for a day (#1465). A missed slot shows nothing until its pass ran."""
    async def scenario(api, tokens, db):
        async def health(at):
            monkeypatch.setattr(ops_jobs, "_readings", {})
            await db[sync.STATE].update_one({"id": "schedule"}, {"$set": {"id": "schedule", "last_ok_at": at}}, upsert=True)
            await sync.first_wait(utc("2026-12-16T16:00:00"))
            row = ops_jobs.reading(sync.JOB)
            return row.get("last_success"), ops_jobs.assess({"id": sync.JOB, "status": "running", **row})[0]

        done, missed = await health("2026-12-16T13:00:04+00:00"), await health("2026-12-15T13:00:04+00:00")
        ops_jobs.start(sync.JOB)  # a pass that already ran here is newer than the stored one
        ops_jobs.restored(sync.JOB, "2026-12-01T13:00:00+00:00", 60)
        return done, missed, ops_jobs.reading(sync.JOB)

    done, missed, kept = run(monkeypatch, scenario)
    assert done == ("2026-12-16T13:00:04+00:00", "healthy") and missed == (None, "unknown")
    assert kept["in_progress"] and "last_success" not in kept


def test_the_billing_screen_shows_the_last_good_pass_after_a_release(monkeypatch):
    async def scenario(api, tokens, db):
        async def shown(row, status):
            monkeypatch.setattr(sync, "STATUS", {**sync.STATUS, "last_pass_at": None, "last_done_at": None, "last_pass_ok": None, **status})
            if row:
                await db[sync.STATE].update_one({"id": "schedule"}, {"$set": {"id": "schedule", "last_ok_at": row}}, upsert=True)
            await sync.first_wait(utc("2026-12-16T16:00:00"))
            return tuple(sync.STATUS[k] for k in ("last_pass_at", "last_done_at", "last_pass_ok"))

        failed = {"last_pass_at": "2026-12-16T15:00:00+00:00", "last_done_at": "2026-12-16T15:00:01+00:00", "last_pass_ok": False}
        return await shown(None, {}), await shown("2026-12-16T13:00:04+00:00", {}), await shown("2026-12-16T13:00:04+00:00", failed)

    monkeypatch.setattr(ops_jobs, "_readings", {})
    never, after, failed = run(monkeypatch, scenario)
    assert never == (None, None, None)  # it really hasn't run
    assert after == ("2026-12-16T13:00:04+00:00", "2026-12-16T13:00:04+00:00", True)
    assert failed == ("2026-12-16T15:00:00+00:00", "2026-12-16T15:00:01+00:00", False)  # a pass here is newer


def test_a_restart_between_a_pass_at_its_limit_and_the_rest_still_sends_the_rest(monkeypatch):
    """2 charges, 1 a pass: the first pass stops at its limit after the day's slot. A restart before the follow-on pass
    runs a pass at once; once the rest is sent, a restart waits for tomorrow again."""
    from test_billing_core import FakeLago, _on, _pass, _seed_prices, bill

    _on(monkeypatch)
    monkeypatch.setattr(sync, "MAX_PAGES", 1)
    monkeypatch.setattr(sync, "BATCH_MAX", 1)
    fake = FakeLago()
    after_slot = utc("2026-12-16T16:00:00")

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=[], sync_pending=True)
        await _pass(fake)
        await capture.record("report:one", "vin_report", "DA", {"id": "ua"})
        await capture.record("report:two", "vin_report", "DA", {"id": "ua"})
        await _pass(fake)  # one sent, one left: stopped at its limit
        await db[sync.STATE].update_one({"id": "schedule"}, {"$set": {"last_ok_at": "2026-12-16T15:00:00+00:00"}})
        cut = await sync.first_wait(after_slot)  # the process replaced before the follow-on pass
        await _pass(fake)  # the rest: a full batch again, so it can't know nothing is left
        await _pass(fake)  # finds nothing: the backlog is drained and the flag cleared
        await db[sync.STATE].update_one({"id": "schedule"}, {"$set": {"last_ok_at": "2026-12-16T15:00:05+00:00"}})
        return cut, await sync.first_wait(after_slot), sorted(fake.events)

    cut, done, sent = run(monkeypatch, scenario)
    assert cut == 0 and done == 21 * 3600 and sent == ["report:one", "report:two"]


class NoLago:
    def __init__(self, *_):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False


def _stub(monkeypatch, fake_pass, first=3600.0, end=False):
    monkeypatch.setattr(sync, "Lago", NoLago)
    monkeypatch.setattr(sync, "run_pass", fake_pass)
    monkeypatch.setattr(sync, "GATHER_S", 0)
    monkeypatch.setattr(sync, "until_scheduled", lambda _now: 3600)  # 15:00 is an hour away throughout

    async def first_wait(_now):
        return first

    monkeypatch.setattr(sync, "first_wait", first_wait)
    monkeypatch.setitem(capture.WAKE, "fn", None)
    monkeypatch.setitem(sync.NOW, "fn", None)
    flag = {"end": end}
    monkeypatch.setattr(sync, "month_end", lambda _now: flag["end"])
    return flag


async def _settle():
    await asyncio.sleep(0.05)


def _in_loop(steps):
    async def go():
        task = asyncio.create_task(sync.loop())
        try:
            return await steps()
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    return asyncio.run(go())


def test_charges_wait_for_the_schedule_except_at_month_end_and_sync_now_runs_at_once(monkeypatch):
    passes = []

    async def fake_pass(_lago):
        sync.STATUS.update(last_pass_ok=True, more=False)
        passes.append(1)

    flag = _stub(monkeypatch, fake_pass)

    async def steps():
        await _settle()
        started = len(passes)  # a restart with the day's pass done: nothing at start-up
        capture._wake()  # a charge on an ordinary day: it waits for 15:00
        await _settle()
        ordinary = len(passes)
        sync.request_now()  # the admin's Sync now
        await _settle()
        asked = len(passes)
        flag["end"] = True
        capture._wake()  # a charge on the month's last day: sent at once
        await _settle()
        return started, ordinary, asked, len(passes)

    assert _in_loop(steps) == (0, 0, 1, 2)


def test_a_pass_stopped_at_its_limit_is_followed_at_once(monkeypatch):
    passes = []

    async def fake_pass(_lago):
        passes.append(1)
        sync.STATUS.update(last_pass_ok=True, more=len(passes) == 1)  # the first pass left charges waiting

    _stub(monkeypatch, fake_pass, first=0.0)  # the slot was missed: a pass at start-up

    async def steps():
        await _settle()
        return len(passes)

    assert _in_loop(steps) == 2  # the rest straight after, then nothing until 15:00


def test_a_failing_month_end_pass_waits_its_retry_even_with_a_charge_queued_but_sync_now_cuts_in(monkeypatch):
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    passes, waits = [], []

    async def fake_pass(_lago):
        passes.append(1)
        capture._wake()  # a month-end charge arrives while the pass is in flight
        sync.STATUS.update(last_pass_ok=False, last_error="LagoError: 503", more=False)

    _stub(monkeypatch, fake_pass, first=0.0, end=True)
    monkeypatch.setattr(ops_jobs, "finish", lambda _job, wait, **_k: waits.append(wait))

    async def steps():
        await _settle()
        failed = len(passes)  # the queued charge did not cut the retry wait short
        capture._wake()  # nor does a new one while Lago is failing
        await _settle()
        still = len(passes)
        sync.request_now()  # the admin can still try at once
        await _settle()
        return failed, still, len(passes), waits[:2]

    assert _in_loop(steps) == (1, 1, 2, [3600, 7200])
