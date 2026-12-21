"""The real supplier calendar with a simulated clock and a local supplier."""
from datetime import date, datetime, timedelta, timezone

import pytest

from routes import cartrust_reorder as worker
from services.ownership_calendar import Calendar, plan
from services.cartrust_ownership import ownership_progress
from test_cartrust_auto_reorder import _car, _dealer, _emails, _report, _setup
from test_cartrust_callback import OWNERS, URL, VIN, run


def utc(day, hour, minute=0):
    return datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)


def test_service_windows_and_closures():
    c = Calendar()
    assert c.is_open(utc(18, 6)) and not c.is_open(utc(18, 15))
    assert c.schedule(utc(18, 14, 44)) == (utc(18, 14, 59), None)
    assert c.schedule(utc(18, 14, 45)) == (utc(19, 6, 15), utc(19, 6))
    assert c.schedule(utc(19, 11)) == (utc(21, 6, 15), utc(21, 6))
    assert c.schedule(utc(20, 9)) == (utc(21, 6, 15), utc(21, 6))
    assert plan(c, 0, utc(18, 14, 40), "", 0)["resumes_at"] == utc(19, 6).isoformat()
    holiday = Calendar(closed_dates=[date(2026, 12, 21)])
    times = {holiday.schedule(utc(19, 11), str(i))[0] for i in range(50)}
    assert len(times) > 30 and min(times) >= utc(22, 6, 15) and max(times) < utc(22, 6, 20)


class Clock(datetime):
    at = None

    @classmethod
    def now(cls, tz=None):
        return cls.at.astimezone(tz)


@pytest.mark.skipif(not URL, reason="needs DATABASE_URL")
def test_weekend_order_checks_once_after_open_and_accepts_early_delivery(monkeypatch):
    supplier, charged = _setup(monkeypatch)
    monkeypatch.setattr(worker, "datetime", Clock)
    monkeypatch.setattr(worker, "now_utc", lambda: Clock.at.isoformat())
    monkeypatch.setattr(worker, "_last_revision", None)
    Clock.at = utc(19, 11)

    async def scenario(db, callback):
        await _dealer(db)
        for sid in ("early", "missing", "empty"):
            car = _car(sid, guid=sid)
            report = worker._report(car)
            report.update(ordered_at=Clock.at.isoformat(), hold=plan(Calendar(), 0, Clock.at, sid, 1))
            if sid == "empty":
                report["ownership_status"] = "no_record"
            await db.submissions.insert_one(car)
        assert await worker.drain() == 0
        await worker.check("missing")
        assert ownership_progress(await _report(db, "missing"), Clock.at)["ownership_stage"] == "scheduled"
        assert not supplier.orders and not await _emails(db)
        for i in range(2):
            await callback(client_guid="early", download_url=f"https://k/{i}.pdf", status="completed", **OWNERS)
        early = await _report(db, "early")
        assert early["ownership_received_at"] and not early["hold"]["open"]
        assert ownership_progress(early, Clock.at) == {"ownership_stage": "received"}
        Clock.at = utc(21, 6, 14)
        assert await worker.drain() == 0 and not supplier.orders
        Clock.at = utc(21, 6, 20)
        await worker.drain()
        await worker.drain()
        assert supplier.orders == [VIN] and not charged and not await _emails(db)
        assert (await _report(db, "missing"))["hold"]["phase"] == 2
        Clock.at += timedelta(minutes=15)
        await worker.drain()
        await worker.drain()
        assert len(await _emails(db)) == 1 and supplier.orders == [VIN]

    run(monkeypatch, scenario)


@pytest.mark.skipif(not URL, reason="needs DATABASE_URL")
def test_calendar_revision_moves_existing_original_and_followup(monkeypatch):
    monkeypatch.setattr(worker, "datetime", Clock)
    monkeypatch.setattr(worker, "now_utc", lambda: Clock.at.isoformat())
    Clock.at = utc(19, 12)

    async def scenario(db, callback):
        for phase in (0, 1, 2):
            row = _car(str(phase))
            report = worker._report(row)
            if not phase:
                report.update(status="pending", ownership_status=None)
            report["hold"] = plan(Calendar(), 0, Clock.at, str(phase), phase)
            await db.submissions.insert_one(row)
        await worker._refresh_calendar(Calendar(closed_dates=[date(2026, 12, 21)]), 1)
        for phase in (0, 1, 2):
            hold = (await _report(db, str(phase)))["hold"]
            assert hold["calendar_revision"] == 1 and hold["resumes_at"] == utc(22, 6).isoformat()
            assert hold["open"] == bool(phase)

    run(monkeypatch, scenario)
