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
        # Savepoints: a rolled-back inner block's callbacks never run, even when the outer one catches it and commits.
        async with docstore.transaction(db):
            try:
                async with docstore.transaction(db):
                    docstore.after_commit(lambda: calls.append("inner rolled back"))
                    raise RuntimeError("inner")
            except RuntimeError:
                pass
            async with docstore.transaction(db):
                docstore.after_commit(lambda: calls.append("inner released"))
            assert "inner released" not in calls  # released, but the outer transaction hasn't committed yet
        try:
            async with docstore.transaction(db):
                async with docstore.transaction(db):
                    docstore.after_commit(lambda: calls.append("inner released, outer rolled back"))
                raise RuntimeError("outer")
        except RuntimeError:
            pass
        return calls

    assert run(monkeypatch, scenario) == ["outside", "committed", "inner released"]


def test_the_notice_worker_sleeps_until_there_is_something_to_send(monkeypatch):
    async def scenario(db, governance):
        import docstore
        from core import notify_outbox
        monkeypatch.setattr(notify_outbox, "db", db)
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        # A whole six hours to the shared wake-up, whatever the clock says: run minutes before 00:00, 06:00, 12:00
        # or 18:00 UTC, the real one would cap every wait below the 10-minute retry this test checks.
        monkeypatch.setattr(economy, "until_shared_wake", lambda now=None: SIX_HOURS)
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
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "s1", "status": "active", "created_at": placed, "updated_at": placed})
        await db.cover_offers.insert_one({"id": "c2", "status": "expired", "created_at": "2020-01-01T00:00:00+00:00"})
        one_hour = await cover_expiry.next_wait(now)
        soon = (now - timedelta(days=14) + timedelta(seconds=30)).isoformat()
        await db.cover_offers.update_one({"id": "c1"}, {"$set": {"updated_at": soon}})  # due in 30 seconds
        thirty_seconds = await cover_expiry.next_wait(now)
        await db.cover_offers.update_one({"id": "c1"}, {"$set": {"updated_at": "2020-01-01T00:00:00+00:00"}})  # overdue
        overdue = await cover_expiry.next_wait(now)
        monkeypatch.setenv("APP_ECONOMY_MODE", "false")  # production: the switch off restores the ten-minute sweep
        normal = await cover_expiry.next_wait(now)
        # Woken at the deadline itself, the sweep closes the cover (the boundary is inclusive, as is_expired is).
        exact = (now - timedelta(days=14)).isoformat()
        await db.cover_offers.insert_one({"id": "c3", "submission_id": "s3", "status": "active", "created_at": exact,
                                          "updated_at": exact})
        await cover_expiry.expire_covers(now)
        closed_at_deadline = (await db.cover_offers.find_one({"id": "c3"}))["status"]
        return none, one_hour, thirty_seconds, overdue, normal, closed_at_deadline

    none, one_hour, thirty_seconds, overdue, normal, closed_at_deadline = run(monkeypatch, scenario)
    assert none == 5 * 3600
    assert one_hour == 3601 and thirty_seconds == 31  # a second past the deadline, not ten minutes
    assert overdue == 600  # its close failed: tried again every ten minutes, not in a busy loop
    assert normal == 600
    assert closed_at_deadline == "expired"


def _worker(monkeypatch, db, every_s: float):
    """The real notice worker with a counting drain, so its wake-ups can be watched."""
    from core import notify_outbox
    drains = []

    async def drain(limit: int = notify_outbox.BATCH) -> int:
        drains.append(asyncio.get_running_loop().time())
        return 0
    monkeypatch.setattr(notify_outbox, "db", db)
    monkeypatch.setattr(notify_outbox, "drain", drain)
    monkeypatch.setattr(notify_outbox, "EVERY_S", every_s)
    monkeypatch.setattr(notify_outbox, "_wake", None)  # restored after the test, so no other test sees this loop's
    return notify_outbox, drains, asyncio.create_task(notify_outbox.run_forever())


async def _settle(seconds: float = 0.3) -> None:
    await asyncio.sleep(seconds)


def test_the_worker_itself_sleeps_wakes_on_commit_and_on_a_retry(monkeypatch):
    async def scenario(db, governance):
        import docstore
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        monkeypatch.setattr(economy, "until_shared_wake", lambda now=None: SIX_HOURS)  # whatever the clock says
        outbox, drains, task = _worker(monkeypatch, db, every_s=0.05)
        await docstore.prepare(db, [outbox.COLL])
        try:
            await _settle()
            at_start = len(drains)  # once at start, then asleep: nothing pending
            await _settle()
            idle = len(drains) - at_start
            try:
                async with docstore.transaction(db):
                    await outbox.enqueue("rolled-back", "email", "a@example.com", {})
                    raise RuntimeError("roll back")
            except RuntimeError:
                pass
            await _settle()
            after_rollback = len(drains) - at_start
            later = (datetime.now(timezone.utc) + timedelta(seconds=0.6)).isoformat()
            async with docstore.transaction(db):  # a notice whose first try is due shortly (a retry backing off)
                await outbox.enqueue("k1", "email", "a@example.com", {})
                await db[outbox.COLL].update_one({"id": "k1"}, {"$set": {"next_at": later}})
            await _settle(0.1)
            on_commit = len(drains) - at_start
            await _settle(0.25)
            before_due = len(drains) - at_start
            await _settle(0.6)
            after_due = len(drains) - at_start
        finally:
            task.cancel()
        return at_start, idle, after_rollback, on_commit, before_due, after_due

    at_start, idle, after_rollback, on_commit, before_due, after_due = run(monkeypatch, scenario)
    assert at_start == 1 and idle == 0 and after_rollback == 0  # asleep; a rolled-back notice wakes nothing
    assert on_commit == 1  # woken by the commit
    assert before_due == 1  # then asleep until the retry is due
    assert after_due >= 2  # and woken for it


def test_with_economy_off_the_worker_sweeps_as_before(monkeypatch):
    async def scenario(db, governance):
        monkeypatch.setenv("APP_ECONOMY_MODE", "false")
        outbox, drains, task = _worker(monkeypatch, db, every_s=0.05)
        try:
            await _settle(0.5)
        finally:
            task.cancel()
        return len(drains)

    assert run(monkeypatch, scenario) >= 4  # every EVERY_S, nothing pending or not
