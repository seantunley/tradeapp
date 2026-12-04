"""In economy mode an idle server leaves the database alone, so Neon can suspend: the routine jobs share one wake-up
every six hours, the notice worker sleeps until a notice is queued or a retry falls due, and the cover sweep until
the next cover expires. Outside economy mode nothing changes."""
import asyncio
from datetime import datetime, timedelta, timezone

from core import economy
from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness

SIX_HOURS = 6 * 3600


def test_routine_jobs_share_one_wake_up(monkeypatch):
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")
    assert economy.interval(300) == 300
    monkeypatch.setenv("APP_ECONOMY_MODE", "true")
    midnight = datetime(2026, 12, 4, tzinfo=timezone.utc).timestamp()
    assert economy.interval(300, now=midnight + 60) == SIX_HOURS - 60  # until 06:00 UTC
    assert economy.interval(24 * 3600, now=midnight + 60) == SIX_HOURS - 60  # the daily jobs wake with it
    assert economy.interval(300, now=midnight) == SIX_HOURS  # never zero: no busy loop at the boundary


def test_after_commit_runs_once_committed_and_never_after_a_rollback(monkeypatch):
    async def scenario(db, governance):
        import docstore
        calls = []
        docstore.after_commit(lambda: calls.append("outside"))  # no transaction: now
        async with docstore.transaction(db):
            await db.things.insert_one({"id": "a"})
            docstore.after_commit(lambda: calls.append("committed"))
            assert calls == ["outside"]  # not before the commit
        try:
            async with docstore.transaction(db):
                await db.things.insert_one({"id": "b"})
                docstore.after_commit(lambda: calls.append("rolled back"))
                raise RuntimeError("roll back")
        except RuntimeError:
            pass
        return calls

    assert run(monkeypatch, scenario) == ["outside", "committed"]


def test_the_notice_worker_sleeps_until_there_is_something_to_send(monkeypatch):
    async def scenario(db, governance):
        import docstore
        from core import notify_outbox
        monkeypatch.setattr(notify_outbox, "db", db)
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        await docstore.prepare(db, [notify_outbox.COLL])
        idle = await notify_outbox._next_wait()
        monkeypatch.setattr(notify_outbox, "_wake", asyncio.Event())
        async with docstore.transaction(db):
            await notify_outbox.enqueue("k1", "email", "a@example.com", {})
            woken_in_transaction = notify_outbox._wake.is_set()
        woken_after_commit = notify_outbox._wake.is_set()
        due_now = await notify_outbox._next_wait()
        later = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
        await db[notify_outbox.COLL].update_one({"id": "k1"}, {"$set": {"next_at": later}})  # a retry backing off
        retry = await notify_outbox._next_wait()
        monkeypatch.setenv("APP_ECONOMY_MODE", "false")
        normal = await notify_outbox._next_wait()
        return idle, woken_in_transaction, woken_after_commit, due_now, retry, normal

    idle, in_tx, after, due_now, retry, normal = run(monkeypatch, scenario)
    assert 0 < idle <= SIX_HOURS  # nothing pending: only the shared wake-up
    assert (in_tx, after) == (False, True)  # woken once the notice is committed, not before
    assert due_now == 15  # work waiting: keep sweeping while there is some
    assert 590 <= retry <= 600  # wakes for the retry, not before
    assert normal == 15


def test_the_cover_sweep_sleeps_until_the_next_cover_falls_due(monkeypatch):
    async def scenario(db, governance):
        from core import cover_expiry
        monkeypatch.setattr(cover_expiry, "db", db)
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        now = datetime(2026, 12, 4, 1, 0, tzinfo=timezone.utc)  # five hours before the 06:00 wake-up
        none = await cover_expiry.next_wait(now)
        placed = (now - timedelta(days=13, hours=23)).isoformat()  # due in an hour
        await db.cover_offers.insert_one({"id": "c1", "status": "active", "created_at": placed, "updated_at": placed})
        await db.cover_offers.insert_one({"id": "c2", "status": "expired", "created_at": "2020-01-01T00:00:00+00:00"})
        one_hour = await cover_expiry.next_wait(now)
        await db.cover_offers.update_one({"id": "c1"}, {"$set": {"updated_at": "2020-01-01T00:00:00+00:00"}})  # overdue
        overdue = await cover_expiry.next_wait(now)
        monkeypatch.setenv("APP_ECONOMY_MODE", "false")  # production: the switch off restores the ten-minute sweep
        normal = await cover_expiry.next_wait(now)
        return none, one_hour, overdue, normal

    none, one_hour, overdue, normal = run(monkeypatch, scenario)
    assert none == 5 * 3600
    assert one_hour == 3600
    assert overdue == 600  # its close failed: tried again every ten minutes, not in a busy loop
    assert normal == 600
