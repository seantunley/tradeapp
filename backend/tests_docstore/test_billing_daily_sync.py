"""The billing sync runs once a day at 15:00 SAST (#1253): a charge or an admin change waits for it, except on the last
day of a UTC month (Lago bills UTC months, #1206), and Sync now always runs a pass. No database or Lago: the loop runs
against a stand-in pass."""
import asyncio
from datetime import datetime, timezone

from billing import capture, sync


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


def test_charges_wait_for_the_schedule_except_at_month_end_and_sync_now_runs_at_once(monkeypatch):
    passes = []
    end = {"now": False}

    class NoLago:
        def __init__(self, *_):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return False

    async def fake_pass(_lago):
        sync.STATUS.update(last_pass_ok=True, more=False)
        passes.append(1)

    monkeypatch.setattr(sync, "Lago", NoLago)
    monkeypatch.setattr(sync, "run_pass", fake_pass)
    monkeypatch.setattr(sync, "GATHER_S", 0)
    monkeypatch.setattr(sync, "until_scheduled", lambda _now: 3600)  # 15:00 is an hour away throughout
    monkeypatch.setattr(sync, "month_end", lambda _now: end["now"])
    monkeypatch.setitem(capture.WAKE, "fn", None)
    monkeypatch.setitem(sync.NOW, "fn", None)

    async def scenario():
        task = asyncio.create_task(sync.loop())
        try:
            await asyncio.sleep(0.05)
            started = len(passes)  # the pass at start-up
            capture._wake()  # a charge on an ordinary day: it waits for 15:00
            await asyncio.sleep(0.05)
            ordinary = len(passes)
            sync.request_now()  # the admin's Sync now
            await asyncio.sleep(0.05)
            asked = len(passes)
            end["now"] = True
            capture._wake()  # a charge on the month's last day: sent at once
            await asyncio.sleep(0.05)
            return started, ordinary, asked, len(passes)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    assert asyncio.run(scenario()) == (1, 1, 2, 3)


def test_a_pass_stopped_at_its_limit_is_followed_at_once(monkeypatch):
    passes = []

    class NoLago:
        def __init__(self, *_):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return False

    async def fake_pass(_lago):
        passes.append(1)
        sync.STATUS.update(last_pass_ok=True, more=len(passes) == 1)  # the first pass left charges waiting

    monkeypatch.setattr(sync, "Lago", NoLago)
    monkeypatch.setattr(sync, "run_pass", fake_pass)
    monkeypatch.setattr(sync, "GATHER_S", 0)
    monkeypatch.setattr(sync, "until_scheduled", lambda _now: 3600)
    monkeypatch.setitem(capture.WAKE, "fn", None)
    monkeypatch.setitem(sync.NOW, "fn", None)

    async def scenario():
        task = asyncio.create_task(sync.loop())
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return len(passes)

    assert asyncio.run(scenario()) == 2  # the rest straight after, then nothing until 15:00
