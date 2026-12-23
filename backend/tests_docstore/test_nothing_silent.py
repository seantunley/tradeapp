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
    record = logging.LogRecord("x", logging.WARNING, __file__, 1, "Email send to %s failed for user %s",
                               ("dealer@example.com", "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"), None)
    assert governance.ConsoleRedaction().filter(record) is True
    assert record.getMessage() == "Email send to d***@example.com failed for user 3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"


def _console(logger_name="t.console"):
    """A logger printing to a string the way the server console does, with the console masking attached."""
    import io
    import governance
    out = io.StringIO()
    handler = logging.StreamHandler(out)
    handler.addFilter(governance.ConsoleRedaction())
    logger = logging.getLogger(logger_name)
    logger.handlers, logger.propagate = [handler], False
    logger.setLevel(logging.INFO)
    return logger, out


def test_the_console_masks_tracebacks_and_credentials_in_what_is_actually_printed():
    logger, out = _console()
    secret = "sk_live_" + "a1B2c3D4" * 5
    try:
        raise RuntimeError(f"could not reach postgresql://app:hunter2pass@db.internal/x for dealer@example.com with key {secret}")
    except RuntimeError:
        logger.exception("Sync failed for 0821234567, Authorization: Bearer %s", "abc.def.ghi-jkl_mno")
    printed = out.getvalue()
    assert "Traceback (most recent call last)" in printed and "RuntimeError" in printed  # the traceback is still there
    for raw in ("dealer@example.com", "hunter2pass", secret, "0821234567", "abc.def.ghi-jkl_mno"):
        assert raw not in printed, raw
    assert "d***@example.com" in printed and "[token]" in printed and "app:[secret]@db.internal" in printed


def test_the_console_keeps_record_ids_and_masks_a_line_it_cannot_format():
    logger, out = _console("t.console2")
    logger.warning("Submission %s repriced", "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90")
    logger.warning("two args %s %s for dealer@example.com", "only-one")  # a broken format string
    printed = out.getvalue()
    assert "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90" in printed
    assert "log line withheld" in printed and "dealer@example.com" not in printed


def test_only_a_real_anchor_in_its_own_field_gets_past_the_masking():
    logger, out = _console("t.console3")
    anchor = "1234:" + "9f2c" * 16
    logger.info("Audit trail verified: 1234 seals checked", extra={"audit_anchor": anchor})   # how the anchor is logged
    logger.info("the same digest written into a message: %s", anchor)                       # masked like any token
    logger.info("a credential dressed up as an anchor", extra={"audit_anchor": "sk_live_" + "a1B2c3D4" * 7})
    logger.info("not an anchor at all", extra={"audit_anchor": "1234:" + "9f2c" * 16 + " and dealer@example.com"})
    lines = out.getvalue().splitlines()
    assert lines[0] == f"Audit trail verified: 1234 seals checked anchor={anchor}"
    assert anchor not in lines[1] and "[token]" in lines[1]
    assert lines[2] == "a credential dressed up as an anchor" and lines[3] == "not an anchor at all"


def test_the_access_log_prints_no_query_values():
    import governance
    from uvicorn.logging import AccessFormatter
    record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1, '%s - "%s %s HTTP/%s" %d',
                               ("10.0.0.1:5000", "GET", "/api/admin/users?q=dealer%40example.com&page=2", "1.1", 200), None)
    assert governance.ConsoleRedaction().filter(record) is True
    line = AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False).format(record)
    assert "/api/admin/users?q=*&page=*" in line and "example.com" not in line and "200" in line
    assert governance.mask_query("/api/x") == "/api/x" and governance.mask_query("/api/x?flag&a=1") == "/api/x?*&a=*"
    # the access logger's console handler gets the filter when the handlers are attached
    access = logging.getLogger("uvicorn.access")
    handler = logging.StreamHandler()
    access.addHandler(handler)
    try:
        governance.attach_log_handlers()
        assert any(isinstance(f, governance.ConsoleRedaction) for f in handler.filters)
        assert governance._handler not in access.handlers  # requests are not copied into the system log
    finally:
        access.removeHandler(handler)


def test_the_last_resort_stderr_line_is_masked(capsys):
    import governance
    governance.stderr_line("[system-log] could not store ERROR x: mail to dealer@example.com (OSError: postgresql://u:pw123456@h/db)")
    err = capsys.readouterr().err
    assert "dealer@example.com" not in err and "pw123456" not in err and "d***@example.com" in err


# ----------------------------------------------------------------------------- #286 a failed audit write is not lost

class _Slow:
    """The audit collection, with a write that can hang, fail after committing, or work."""
    def __init__(self, real):
        self.real, self.mode, self.started = real, "ok", None

    def __getitem__(self, name):
        return self

    async def insert_one(self, doc):
        if self.mode == "down":
            raise ConnectionError("database unreachable")
        if self.mode == "hang":
            self.started.set()
            await asyncio.sleep(3600)
        result = await self.real.audit_events.insert_one(doc)
        if self.mode == "answer-lost":  # it committed, and then the connection dropped before the answer
            self.mode = "ok"
            raise ConnectionError("connection lost after commit")
        return result


def test_a_retry_cancelled_mid_write_loses_nothing(monkeypatch):
    async def scenario(db, governance):
        governance._pending.clear()
        slow = _Slow(db)
        slow.mode = "down"
        for i in range(3):
            await governance.record("cover.placed", f"Cover {i}", entity_id=f"c{i}", db=slow)
        slow.mode, slow.started = "hang", asyncio.Event()
        task = asyncio.create_task(governance.retry_pending())
        await slow.started.wait()  # the first event's write is in flight
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        after_cancel = [e["entity_id"] for _d, e in governance._pending]
        # the shutdown flush gives up on a hanging write, and still loses nothing
        slow.started = asyncio.Event()
        await governance.flush(timeout=0.2)
        after_flush = [e["entity_id"] for _d, e in governance._pending]
        slow.mode = "ok"
        written = await governance.retry_pending()
        stored = [e["entity_id"] for e in await db.audit_events.find({"event": "cover.placed"}, {"_id": 0}).sort("at", 1).to_list(None)]
        return after_cancel, after_flush, written, stored, len(governance._pending)

    after_cancel, after_flush, written, stored, left = run(monkeypatch, scenario)
    assert after_cancel == ["c0", "c1", "c2"] and after_flush == ["c0", "c1", "c2"]  # in order, none popped
    assert (written, stored, left) == (3, ["c0", "c1", "c2"], 0)


def test_a_write_that_committed_without_an_answer_is_not_stored_twice(monkeypatch):
    async def scenario(db, governance):
        governance._pending.clear()
        slow = _Slow(db)
        slow.mode = "answer-lost"
        await governance.record("cover.placed", "Cover", entity_id="c1", db=slow)  # stored, but reported as failed
        waiting = len(governance._pending)
        written = await governance.retry_pending()
        return waiting, written, len(governance._pending), await db.audit_events.count_documents({"event": "cover.placed"})

    assert run(monkeypatch, scenario) == (1, 1, 0, 1)


def test_two_retry_passes_at_once_write_each_event_once_and_in_order(monkeypatch):
    async def scenario(db, governance):
        governance._pending.clear()
        slow = _Slow(db)
        slow.mode = "down"
        for i in range(5):
            await governance.record("cover.placed", f"Cover {i}", entity_id=f"c{i}", db=slow)
        slow.mode = "ok"
        counts = await asyncio.gather(governance.retry_pending(), governance.retry_pending())
        stored = [e["entity_id"] for e in await db.audit_events.find({"event": "cover.placed"}, {"_id": 0}).sort("at", 1).to_list(None)]
        return sorted(counts), stored

    assert run(monkeypatch, scenario) == ([0, 5], [f"c{i}" for i in range(5)])


def test_the_queue_cap_gives_up_the_oldest_and_counts_it(monkeypatch):
    async def scenario(db, governance):
        governance._pending.clear()
        monkeypatch.setattr(governance, "PENDING_MAX", 3)
        slow = _Slow(db)
        slow.mode = "down"
        before = governance.HEALTH["events_lost"]
        for i in range(5):
            await governance.record("cover.placed", f"Cover {i}", entity_id=f"c{i}", db=slow)
        kept = [e["entity_id"] for _d, e in governance._pending]
        governance._pending.clear()
        return kept, governance.HEALTH["events_lost"] - before

    assert run(monkeypatch, scenario) == (["c2", "c3", "c4"], 2)


def test_an_entry_postgres_refuses_never_holds_up_the_ones_behind_it(monkeypatch, capsys):
    """#1499: half a character (a cut emoji), or anything else that can't be written, was tried again for ever, and
    nothing after it was stored until a restart. It is stored mended, else as a short entry that says so."""
    async def scenario(db, governance):
        governance._pending.clear()
        governance._log_backlog.clear()
        monkeypatch.setattr(governance, "_db", db)
        slow = _Slow(db)
        slow.mode = "down"  # all three wait in the queue
        await governance.record("cover.placed", "Cut \ud83d", entity_id="c0", details={"note": ["x \ude00", {"\ud83d": 1}]}, db=slow)
        await governance.record("cover.placed", object(), entity_id="c" * 900, db=slow)  # no text at all
        await governance.record("cover.placed", "Fine \ud83d\ude00", entity_id="c2", db=slow)
        slow.mode = "ok"
        degraded = governance.HEALTH["degraded_entries"]
        written = await governance.retry_pending()
        events = await db.audit_events.find({"event": "cover.placed"}, {"_id": 0}).sort("at", 1).to_list(None)
        await governance.record("cover.placed", "Cut again \ud83d", entity_id="c3", db=db)  # stored at once, never queued
        # Through the queue, as every line goes: the writer is the only one that stores them.
        base = {"at": governance.now_iso(), "level": "WARNING", "scope": "t.poison", "stack": None}
        governance._handler.queue.put_nowait({**base, "id": "bad", "message": "bad \ud83d"})
        governance._handler.queue.put_nowait({**base, "id": "good", "message": "good"})
        await governance.flush()
        lines = await db.system_logs.find({"scope": "t.poison"}, {"_id": 0}).sort("message", 1).to_list(None)
        return (written, len(governance._pending), events, governance.HEALTH["degraded_entries"] - degraded,
                len(governance._log_backlog), [r["message"] for r in lines],
                await db.audit_events.count_documents({"entity_id": "c3"}))

    written, left, events, degraded, waiting, lines, again = run(monkeypatch, scenario)
    assert (written, left, len(events)) == (3, 0, 3)
    assert events[0]["summary"] == "Cut \ufffd" and events[0]["details"] == {"note": ["x \ufffd", {"\ufffd": 1}]}
    assert events[1]["entity_id"] == "c" * 200 and "summary" not in events[1]
    assert "could not be stored in full" in events[1]["error"] and degraded == 1 and events[1]["at"] and events[1]["id"]
    assert events[2]["summary"] == "Fine \U0001f600" and "error" not in events[2]
    assert waiting == 0 and lines == ["bad \ufffd", "good"] and again == 1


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


def test_a_drop_counts_what_actually_went_even_with_a_write_in_flight(monkeypatch):
    async def scenario(db, governance):
        await db.widgets.insert_many([{"id": "a"}, {"id": "b"}])
        pool = await db.client._pool.get()
        async with pool.acquire() as other:  # another session with an insert not yet committed
            tx = other.transaction()
            await tx.start()
            await other.execute(f"INSERT INTO {db.widgets._tbl} SELECT * FROM {db.widgets._tbl} LIMIT 0")
            await other.execute(f"LOCK TABLE {db.widgets._tbl} IN ROW EXCLUSIVE MODE")
            dropping = asyncio.create_task(db.widgets.drop())
            await asyncio.sleep(0.3)
            waited = not dropping.done()  # the drop waits for the writer instead of counting past it
            await tx.commit()
        await dropping
        await db.widgets.insert_one({"id": "c"})  # the collection can be used again afterwards
        return waited, await db.audit_events.find_one({"collection": "widgets", "op": "drop"}, {"_id": 0})

    waited, entry = run(monkeypatch, scenario)
    assert waited and entry["count"] == 2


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
