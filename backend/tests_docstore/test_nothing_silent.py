"""Nothing fails silently (#294): refusals outside the audit layer are counted (#280), server and early log
records reach the system log (#281), a failed audit write is kept and written again (#286), a sign-in lock is
recorded even when its notice row can't be stored (#287), a collection drop is audited (#296) and the console
gets the system log's masking (#299)."""
import asyncio
import logging
import uuid
from datetime import datetime, timezone


from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness


# ----------------------------------------------------------------------------- #280 refusals before the audit layer

def _sent():
    out = []

    async def send(message):
        out.append(message)
    return out, send


async def _never(*_a):
    raise AssertionError("the app must not be reached")


def test_each_outer_check_counts_what_it_refuses(caplog):
    import server
    from core import edge_refusals, session_cookie
    from core.origin_guard import OriginGuardMiddleware, OriginGuardSettings

    edge_refusals.reset()
    caplog.set_level(logging.WARNING, logger="edge")

    async def go():
        out, send = _sent()
        big = [(b"content-length", str(server.MAX_REQUEST_BYTES + 1).encode())]
        await server._BodyLimit(_never)({"type": "http", "headers": big}, None, send)
        await session_cookie._refuse(send, "no")
        gate = OriginGuardMiddleware(_never, OriginGuardSettings("enforce", b"s" * 40))
        for _ in range(3):
            await gate({"type": "http", "method": "GET", "path": "/api/x", "headers": []}, None, send)
        return [m["status"] for m in out if m["type"] == "http.response.start"]

    assert asyncio.run(go()) == [413, 403, 403, 403, 403]
    counts = edge_refusals.snapshot()
    assert {k: v["count"] for k, v in counts.items()} == {"size_limit": 1, "session_cookie": 1, "origin_gate": 3}
    warned = [r.getMessage() for r in caplog.records if r.name == "edge"]
    assert len(warned) == 3  # one line per check, not one per refusal: a flood can't fill the log
    assert all("secret" not in m and "cookie=" not in m for m in warned)


# ----------------------------------------------------------------------------- #281 the system log misses nothing

def test_records_logged_before_start_and_by_uvicorn_reach_the_system_log(monkeypatch):
    import governance
    uv = logging.getLogger("uvicorn")
    monkeypatch.setattr(uv, "propagate", False)  # as uvicorn's own logging configuration leaves it
    monkeypatch.setattr(governance._handler, "queue", None)
    monkeypatch.setattr(governance._handler, "early", [])
    governance.attach_log_handlers()
    logging.getLogger("startup.check").warning("logged before the system log started")

    async def scenario(db, governance):
        logging.getLogger("uvicorn.error").error("Exception in ASGI application")
        await asyncio.sleep(0)
        await governance.flush()
        return [(e["scope"], e["message"]) for e in await db.system_logs.find({}, {"_id": 0}).to_list(None)]

    try:
        stored = run(monkeypatch, scenario, keep_early=True)
    finally:
        uv.removeHandler(governance._handler)
    assert ("startup.check", "logged before the system log started") in stored
    assert ("uvicorn.error", "Exception in ASGI application") in stored


def test_the_console_masks_what_the_system_log_masks():
    import governance
    record = logging.LogRecord("x", logging.WARNING, __file__, 1, "Resend send to %s failed for user %s",
                               ("dealer@example.com", "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"), None)
    assert governance.ConsoleRedaction().filter(record) is True
    assert record.getMessage() == "Resend send to d***@example.com failed for user 3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"


# ----------------------------------------------------------------------------- #286 a failed audit write is not lost

def test_a_failed_audit_event_is_counted_kept_and_written_late(monkeypatch):
    class Flaky:
        """The audit collection, failing while `down`."""
        def __init__(self, real):
            self.real, self.down = real, True

        def __getitem__(self, name):
            return self

        async def insert_one(self, doc):
            if self.down:
                raise ConnectionError("database unreachable")
            return await self.real.audit_events.insert_one(doc)

    async def scenario(db, governance):
        governance._pending.clear()
        before = dict(governance.HEALTH)
        flaky = Flaky(db)
        await governance.record("cover.placed", "Cover placed", entity_id="c1", db=flaky)  # never raises
        waiting = governance.health()["events_waiting"]
        assert await governance.retry_pending() == 0  # still down: it waits
        flaky.down = False
        written = await governance.retry_pending()
        stored = await db.audit_events.find({"event": "cover.placed"}, {"_id": 0}).to_list(None)
        return before, dict(governance.HEALTH), waiting, written, stored, governance.health()["events_waiting"]

    before, after, waiting, written, stored, left = run(monkeypatch, scenario)
    assert after["event_write_failures"] == before["event_write_failures"] + 1
    assert (waiting, written, left) == (1, 1, 0) and after["events_written_late"] == before["events_written_late"] + 1
    assert len(stored) == 1 and stored[0]["entity_id"] == "c1"


def test_a_degraded_entry_is_counted_and_can_be_listed(monkeypatch):
    async def scenario(db, governance):
        from routes import governance as gov_routes
        before = governance.HEALTH["degraded_entries"]
        monkeypatch.setattr(governance, "_changes", lambda *_a: 1 / 0)  # the entry can't be built
        await db.things.insert_one({"id": "t1", "n": 1})
        await db.things.update_one({"id": "t1"}, {"$set": {"n": 2}})  # the business write still succeeds
        listed = await gov_routes.admin_audit(errors_only=True, limit=100, current={})
        everything = await gov_routes.admin_audit(limit=100, current={})
        health = await gov_routes.admin_governance_health(current={})
        return governance.HEALTH["degraded_entries"] - before, listed["items"], len(everything["items"]), health, \
            (await db.things.find_one({"id": "t1"}))["n"]

    degraded, listed, total, health, n = run(monkeypatch, scenario)
    assert degraded == 1 and n == 2
    assert len(listed) == 1 and listed[0]["error"].startswith("audit entry could not be built") and total > 1
    assert health["degraded_entries"] >= 1 and "refused_before_audit" in health


# ----------------------------------------------------------------------------- #296 a drop is on the trail

def test_a_governance_store_cannot_be_dropped(monkeypatch):
    async def scenario(db, governance):
        await db.widgets.insert_many([{"id": "a"}, {"id": "b"}])
        await db.widgets.drop()
        refused = []
        for name in ("audit_events", "system_logs", "trash"):
            try:
                await db[name].drop()
            except RuntimeError:
                refused.append(name)
        return await db.audit_events.find_one({"collection": "widgets", "op": "drop"}, {"_id": 0}), refused

    entry, refused = run(monkeypatch, scenario)
    assert entry["count"] == 2 and entry["event"] == "widgets.drop" and entry["actor_type"] == "system"
    assert refused == ["audit_events", "system_logs", "trash"]


# ----------------------------------------------------------------------------- #287 the sign-in lock is recorded

def test_a_lock_is_recorded_even_when_its_notice_row_cannot_be_stored(monkeypatch, caplog):
    from core import login_guard
    from test_api_core import run as api_run

    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(login_guard, "db", db)
        user = await db.users.find_one({}, {"_id": 0})
        for _ in range(login_guard.MAX_PER_EMAIL):
            await db.login_failures.insert_one({"id": uuid.uuid4().hex, "email": "a@example.com", "ip": "203.0.113.9",
                                                "state": "failed", "at": datetime.now(timezone.utc)})

        async def boom(_doc):
            raise TimeoutError("database slow")
        monkeypatch.setattr(db.login_lock_notices, "insert_one", boom)
        monkeypatch.setattr(governance, "_db", db)
        await login_guard.failed("a@example.com", "203.0.113.9", user)
        return await db.audit_events.find_one({"event": "auth.locked"}, {"_id": 0})

    caplog.set_level(logging.ERROR)
    entry = api_run(monkeypatch, scenario)
    assert entry is not None and entry["collection"] == "users"
    assert any("lock notice row not stored" in r.getMessage() for r in caplog.records)
