"""Data governance: every change is audited in the same transaction, failures reach the system log, and
deleted records go to the trash and come back intact."""
import asyncio
import asyncpg
import docstore
import logging
import os
import uuid

import httpx
import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def run(monkeypatch, scenario, keep_early=False):
    """`keep_early`: keep the records logged before the system log started (governance buffers them, #281). Off by
    default so one test's scenario doesn't receive warnings other tests logged before it."""
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    import governance
    from routes import governance as gov_routes
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        for mod in (server, gov_routes):
            monkeypatch.setattr(mod, "db", db)
        if not keep_early:
            governance._handler.early.clear()
            governance.HEALTH["early_log_records_dropped"] = 0
        tasks = await governance.start(db)
        try:
            return await scenario(db, governance)
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)  # one may still be using a table of this schema (#1527)
            docstore.AUDIT_HOOK = None
            logging.getLogger().removeHandler(governance._handler)
            pool = await client._pool.get()
            async with pool.acquire() as c:
                try:
                    await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
                except asyncpg.LockNotAvailableError as e:  # say who holds it: the bare error never did (#1527)
                    held = await c.fetch(
                        "SELECT DISTINCT a.pid, a.state, a.wait_event, now() - a.xact_start AS open_for, left(a.query, 200) AS query "
                        "FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE a.pid <> pg_backend_pid() AND l.relation IN "
                        "(SELECT oid FROM pg_class WHERE relnamespace = to_regnamespace($1))", f'"{db._schema}"')
                    raise AssertionError(f"The test's schema is still in use by {[dict(r) for r in held]}") from e
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    return asyncio.run(go())


def test_changes_are_audited_with_actor_and_redaction(monkeypatch):
    async def scenario(db, governance):
        ctx = {"request_id": "req-1", "method": "POST", "path": "/api/x", "ip": "1.2.3.4", "user_agent": "t", "actor": None}
        token = governance._request.set(ctx)
        governance.set_actor({"id": "admin-1", "email": "admin@example.com", "role": "admin"})
        try:
            await db.users.insert_one({"id": "u1", "email": "d@example.com", "password_hash": "secret-hash"})
            await db.users.update_one({"id": "u1"}, {"$set": {"phone": "0821234567", "updated_at": "now"}})
            await db.users.update_one({"id": "u1"}, {"$set": {"updated_at": "later"}})  # bookkeeping only
            await db.users.delete_one({"id": "u1"})
            await db.makes.insert_many([{"id": f"m{i}"} for i in range(60)])  # bulk
        finally:
            governance._request.reset(token)
        return await db.audit_events.find({}, {"_id": 0}).sort("at", 1).to_list(None)

    events = run(monkeypatch, scenario)
    assert [e["event"] for e in events] == ["users.insert", "users.update", "users.delete", "makes.bulk_insert"]
    ins, upd, dele, bulk = events
    assert ins["actor_id"] == "admin-1" and ins["request_id"] == "req-1" and ins["ip"] == "1.2.3.4"
    assert ins["document"]["password_hash"] == "[REDACTED]"
    assert upd["changed_fields"] == ["phone"] and upd["changes"]["phone"] == [None, "0821234567"]
    assert dele["document"]["email"] == "d@example.com"
    assert bulk["count"] == 60


def test_a_change_is_not_committed_without_its_audit_entry(monkeypatch):
    async def scenario(db, governance):
        from bson import ObjectId
        same = ObjectId()
        monkeypatch.setattr(docstore, "AUDIT_HOOK", lambda *a: [{"_id": same}, {"_id": same}])  # second insert fails
        with pytest.raises(Exception):
            await db.dealerships.insert_one({"id": "d1"})
        return await db.dealerships.count_documents({}), await db.audit_events.count_documents({})

    assert run(monkeypatch, scenario) == (0, 0)


def test_failures_reach_the_system_log_redacted(monkeypatch):
    async def scenario(db, governance):
        try:
            raise RuntimeError("vendor down")
        except RuntimeError:
            logging.getLogger("kredo").warning("lookup failed for dealer d@example.com on 0821234567", exc_info=True)
        await asyncio.sleep(0.1)
        await governance.flush()
        # this logger's lines only: start-up may log its own warnings (no seal key in a test, say) in the same table
        return await db.system_logs.find({"scope": "kredo"}, {"_id": 0}).to_list(None)

    logs = run(monkeypatch, scenario)
    assert len(logs) == 1
    assert logs[0]["level"] == "WARNING" and logs[0]["scope"] == "kredo"
    assert "d***@example.com" in logs[0]["message"] and "0821234567" not in logs[0]["message"]
    assert "RuntimeError: vendor down" in logs[0]["stack"]


def test_trash_moves_related_records_and_restores_them_exactly(monkeypatch):
    async def scenario(db, governance):
        import trash
        await db.submissions.insert_one({"id": "s1", "reference": "TA-1", "dealership_id": "D1"})
        await db.report_orders.insert_many([{"id": "r1", "submission_id": "s1"}, {"id": "r2", "submission_id": "other"}])
        before = await db.submissions.find_one({"id": "s1"})
        entry = await trash.move_to_trash(db, "submissions", {"id": "s1"}, label="Submission TA-1", reason="test",
                                          related=[("report_orders", {"submission_id": "s1"})])
        gone = (await db.submissions.count_documents({}), await db.report_orders.count_documents({}))
        await db.submissions.insert_one({"id": "s1-clash", "reference": "TA-1b", "_id": before["_id"]})
        with pytest.raises(trash.RestoreConflict):
            await trash.restore(db, entry["id"])
        await db.submissions.delete_one({"id": "s1-clash"})
        await trash.restore(db, entry["id"])
        after = await db.submissions.find_one({"id": "s1"})
        events = [e["event"] async for e in db.audit_events.find({"op": "event"}, {"event": 1})]
        return entry, gone, before, after, await db.report_orders.count_documents({}), await db.trash.count_documents({}), events

    entry, gone, before, after, reports, left, events = run(monkeypatch, scenario)
    assert entry["counts"] == {"submissions": 1, "report_orders": 1}
    assert gone == (0, 1)  # the other submission's report order stayed
    assert after == before  # same document, same internal id
    assert reports == 2 and left == 0
    assert events == ["trash.moved", "trash.restored"]


def test_requests_get_an_id_and_unhandled_errors_are_logged(monkeypatch):
    async def scenario(db, governance):
        import server
        from fastapi import APIRouter

        r = APIRouter()

        @r.post("/api/_test_boom")
        async def boom():
            raise RuntimeError("kaboom")

        server.app.include_router(r)
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app, raise_app_exceptions=False), base_url="http://t")
        res = await api.post("/api/_test_boom")
        await api.aclose()
        await asyncio.sleep(0.1)
        await governance.flush()
        logs = await db.system_logs.find({}, {"_id": 0}).to_list(None)
        audit = await db.audit_events.find({"event": "api.request"}, {"_id": 0}).to_list(None)
        return res, logs, audit

    res, logs, audit = run(monkeypatch, scenario)
    rid = res.headers["x-request-id"]
    assert res.status_code == 500 and rid in res.json()["detail"]
    assert any(l["request_id"] == rid and "kaboom" in (l["stack"] or "") for l in logs)
    assert audit and audit[0]["details"]["status"] == 500 and audit[0]["request_id"] == rid


@pytest.fixture
def refusal_minute(monkeypatch):
    # Each scenario owns a different temporary database and event loop.
    import governance
    monkeypatch.setattr(governance, "_anon", {"minute": -1, "seen": set(), "repeats": 0, "overflow": 0, "timer": None})


def test_anonymous_refusals_get_one_row_a_minute(monkeypatch, refusal_minute):
    """#311: a refused request with no signed-in user is recorded once per address, method and status a minute; the
    repeats are counted and said in one system log line, so an open endpoint can't grow the permanent trail."""
    async def scenario(db, governance):
        import server
        import time as real_time
        from fastapi import APIRouter, HTTPException

        # All six requests model one minute, even on a slow CI runner. Only
        # freeze this module's wall clock. Its timer still uses the real loop.
        fixed = (real_time.time() // 60) * 60 + 10

        class Clock:
            time = staticmethod(lambda: fixed)
            monotonic = staticmethod(real_time.monotonic)

        monkeypatch.setattr(governance, "time", Clock)
        r = APIRouter()

        @r.post("/api/_test_refuse/{code}")
        async def refuse(code: int):
            raise HTTPException(code, "no")

        monkeypatch.setattr(server.app.router, "routes", list(server.app.router.routes))  # gone again after this test
        server.app.include_router(r)
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app, raise_app_exceptions=False), base_url="http://t")
        codes = [(await api.post(f"/api/_test_refuse/{c}")).status_code for c in (401, 401, 401, 429, 429, 400)]
        await api.aclose()
        scheduled = governance._anon["timer"] is not None  # a minute that counted something says it at its end
        await governance.flush()  # shutdown with no further request: the count is still said, naming its minute
        await governance.flush()  # and only once
        rows = await db.audit_events.find({"event": "api.request"}, {"_id": 0}).to_list(None)
        logs = await db.system_logs.find({}, {"_id": 0}).to_list(None)
        return codes, scheduled, rows, logs

    codes, scheduled, rows, logs = run(monkeypatch, scenario)
    assert codes == [401, 401, 401, 429, 429, 400]
    assert sorted(e["details"]["status"] for e in rows) == [400, 401, 429]
    said = [l["message"] for l in logs if "Refused requests without sign-in" in (l.get("message") or "")]
    assert scheduled and len(said) == 1
    assert "3 repeat(s)" in said[0] and "0 over the limit" in said[0] and "SAST" in said[0]


def test_flush_waits_for_lines_still_on_their_way_to_the_queue(monkeypatch):
    """#1499: the last lines before a shutdown are stored: one logged in this very turn of the event loop, one from
    another thread, and the one the writer logs itself when the database takes lines again."""
    async def scenario(db, governance):
        log = logging.getLogger("t")
        found = []
        for _ in range(5):  # the line and the flush in one turn: nothing else can have queued it
            log.warning("last words")
            await governance.flush()
            found.append(await db.system_logs.count_documents({"message": "last words"}))
        await asyncio.to_thread(log.warning, "from a thread")
        await governance.flush()
        thread = await db.system_logs.count_documents({"message": "from a thread"})

        real, down = governance._store, [True]

        async def store(*a):
            if down[0]:
                raise OSError("database away")
            return await real(*a)
        monkeypatch.setattr(governance, "_store", store)
        log.warning("while away")
        await governance.flush()
        down[0] = False
        log.warning("back")
        await governance.flush()
        return found, thread, [e["message"] async for e in db.system_logs.find({}, {"message": 1}).sort("at", 1)]

    found, thread, messages = run(monkeypatch, scenario)
    assert found == [1, 2, 3, 4, 5] and thread == 1
    assert messages[-3:-1] == ["while away", "back"] and "taking lines again" in messages[-1]


def test_anonymous_refusal_count_is_said_when_the_minute_goes_quiet(monkeypatch, refusal_minute):
    """#311 review: a burst followed by silence is still said at the minute's end, without another request; addresses
    over the per-minute limit are counted apart from repeats."""
    import time as real_time

    async def scenario(db, governance):
        boundary = (real_time.time() // 60 + 1) * 60

        class Clock:  # 0.3 s before a minute ends; monotonic stays real
            time = staticmethod(lambda: boundary - 0.3)
            monotonic = staticmethod(real_time.monotonic)

        monkeypatch.setattr(governance, "time", Clock)
        monkeypatch.setattr(governance, "ANON_REFUSAL_KEYS", 1)
        first = [governance._first_anonymous_refusal(ip, "POST", 401)
                 for ip in ("198.51.100.1", "198.51.100.1", "198.51.100.2")]  # recorded, repeat, over the limit
        # The minute ends and nothing else arrives. Wait for the summary line instead of a fixed 1.3 s, which a busy
        # CI machine overran (#1321); 10 s is the ceiling, not the expected wait (about 0.3 s).
        deadline = real_time.monotonic() + 10
        while True:
            await asyncio.sleep(0.1)
            logs = await db.system_logs.find({}, {"_id": 0}).to_list(None)
            if any("Refused requests without sign-in" in (l.get("message") or "") for l in logs):
                break
            if real_time.monotonic() > deadline:
                break
        await asyncio.sleep(0.2)  # a duplicate line, if the code wrongly wrote two, has time to land and fail the count
        logs = await db.system_logs.find({}, {"_id": 0}).to_list(None)
        return first, logs

    first, logs = run(monkeypatch, scenario)
    assert first == [True, False, False]
    said = [l["message"] for l in logs if "Refused requests without sign-in" in (l.get("message") or "")]
    assert len(said) == 1 and "1 repeat(s)" in said[0] and "1 over the limit of 1" in said[0]


def test_trash_move_and_restore_are_all_or_nothing(monkeypatch):
    async def scenario(db, governance):
        import trash
        await db.submissions.insert_one({"id": "s1", "dealership_id": "D"})
        await db.report_orders.insert_many([{"id": "r1", "submission_id": "s1"}, {"id": "r2", "submission_id": "s1"}])
        real_delete = type(db.report_orders).delete_many

        async def failing_delete(self, flt, *a, **k):
            if self.name == "report_orders":
                raise RuntimeError("connection lost mid-cascade")
            return await real_delete(self, flt, *a, **k)
        monkeypatch.setattr(type(db.report_orders), "delete_many", failing_delete)
        with pytest.raises(RuntimeError):
            await trash.move_to_trash(db, "submissions", {"id": "s1"}, label="TA-1", reason="test",
                                      related=[("report_orders", {"submission_id": "s1"})])
        monkeypatch.setattr(type(db.report_orders), "delete_many", real_delete)
        after_failed_move = (await db.submissions.count_documents({}), await db.report_orders.count_documents({}),
                             await db.trash.count_documents({}))

        entry = await trash.move_to_trash(db, "submissions", {"id": "s1"}, label="TA-1", reason="test",
                                          related=[("report_orders", {"submission_id": "s1"})])
        real_insert = type(db.report_orders).insert_many

        async def failing_insert(self, docs, *a, **k):
            if self.name == "report_orders":
                raise RuntimeError("connection lost mid-restore")
            return await real_insert(self, docs, *a, **k)
        monkeypatch.setattr(type(db.report_orders), "insert_many", failing_insert)
        with pytest.raises(RuntimeError):
            await trash.restore(db, entry["id"])
        monkeypatch.setattr(type(db.report_orders), "insert_many", real_insert)
        after_failed_restore = (await db.submissions.count_documents({}), await db.trash.count_documents({}))

        both = await asyncio.gather(trash.restore(db, entry["id"]), trash.restore(db, entry["id"]))
        final = (await db.submissions.count_documents({}), await db.report_orders.count_documents({}),
                 await db.trash.count_documents({}))
        return after_failed_move, after_failed_restore, both, final

    after_failed_move, after_failed_restore, both, final = run(monkeypatch, scenario)
    assert after_failed_move == (1, 2, 0)          # the failed move changed nothing
    assert after_failed_restore == (0, 1)          # the failed restore put nothing back; the entry is still there
    assert sum(r is not None for r in both) == 1   # two restores at once: exactly one happens
    assert final == (1, 2, 0)
