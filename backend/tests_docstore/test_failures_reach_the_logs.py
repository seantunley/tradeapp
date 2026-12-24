"""Every failure reaches the logs (#294): background jobs record each pass and name themselves on the audit trail
(#288, #298), a script's writes are audited under its name (#297), the app's error reports land in the system log
(#290), and the handlers that used to hide a failure now say so, once an hour (#289)."""
import asyncio
import json
import logging


from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness


def test_a_job_records_each_pass_and_writes_under_its_own_name(monkeypatch, caplog):
    from core import job_loop, ops_jobs

    async def scenario(db, governance):
        passes = []

        async def once():
            passes.append(1)
            if len(passes) == 1:
                raise ConnectionError("database unreachable")
            await db.covers.insert_one({"id": f"c{len(passes)}"})

        task = asyncio.create_task(job_loop.run_tracked("cover_expiry", 0.01, once, logging.getLogger("jobs.test")))
        while len(passes) < 1:
            await asyncio.sleep(0.005)
        await asyncio.sleep(0.005)
        after_failure = ops_jobs.reading("cover_expiry")
        while len(passes) < 3:
            await asyncio.sleep(0.005)
        task.cancel()
        entry = await db.audit_events.find_one({"collection": "covers"}, {"_id": 0})
        return after_failure, ops_jobs.reading("cover_expiry"), entry

    caplog.set_level(logging.ERROR, logger="jobs.test")
    failed, later, entry = run(monkeypatch, scenario)
    assert failed["last_error"] == "ConnectionError" and "last_success" not in failed  # the class only, never the message
    assert later["last_error"] is None and later["last_success"] and later["interval_seconds"] == 0.01
    assert (entry["actor_type"], entry["actor_name"]) == ("system", "cover-expiry")
    assert any("cover-expiry failed; it runs again" in r.getMessage() for r in caplog.records)  # one bad pass is said, not fatal


def _job(monkeypatch, economy_on, **kwargs):
    """Run a tracked job on a fake clock: returns (the waits it chose, what the cockpit was told, the passes run)."""
    from core import economy, job_loop, ops_jobs
    monkeypatch.setattr(economy, "enabled", lambda: economy_on)
    monkeypatch.setattr(economy, "until_shared_wake", lambda now=None: 6 * 3600.0)
    waits, told, passes = [], [], []
    script = kwargs.pop("script", [])

    async def fake_wait(seconds, *events):
        waits.append(seconds)
        step = script.pop(0) if script else "stop"
        if step == "stop":
            raise asyncio.CancelledError
        if callable(step):
            step()
            await asyncio.sleep(0)
            return any(e is not None and e.is_set() for e in events)
        return False
    monkeypatch.setattr(job_loop, "_wait", fake_wait)
    real_finish = ops_jobs.finish
    monkeypatch.setattr(ops_jobs, "finish", lambda name, interval, **kw: (told.append(interval), real_finish(name, interval, **kw))[1])

    async def once():
        passes.append(len(passes))
        if kwargs.get("on_pass"):
            kwargs["on_pass"]()

    async def go():
        try:
            await job_loop.run_tracked("t_job", 300, once, logging.getLogger("t.job"),
                                       **{k: v for k, v in kwargs.items() if k != "on_pass"})
        except asyncio.CancelledError:
            pass
    asyncio.run(go())
    return waits, told, len(passes)


def test_a_routine_job_waits_its_interval_and_in_economy_mode_the_shared_wake_up(monkeypatch):
    assert _job(monkeypatch, False, script=["timeout"]) == ([300, 300], [300, 300], 2)
    waits, told, passes = _job(monkeypatch, True, script=["timeout"])
    assert waits == [6 * 3600.0, 6 * 3600.0] and told == waits and passes == 2  # the cockpit is told the real next run


def test_a_job_that_follows_writes_sleeps_while_nothing_is_written_and_runs_soon_after_something_is(monkeypatch):
    from core import job_loop
    # economy mode, nothing written: it waits for the shared wake-up
    idle = _job(monkeypatch, True, schedule="activity", script=["timeout"])
    assert idle[0] == [6 * 3600.0, 6 * 3600.0]
    # something is written while it sleeps: it runs within a minute, while the database is still awake from that
    # write (not one 300 s interval later, which would keep a suspending database up five more minutes)
    settle = job_loop.ACTIVITY_SETTLE_S
    waits, told, passes = _job(monkeypatch, True, schedule="activity", script=[job_loop.note_activity, "timeout", "timeout"])
    assert waits[:2] == [6 * 3600.0, settle] and told[:2] == [6 * 3600.0, settle] and passes == 3
    # something is written during a pass: the next pass is a minute away too
    busy = _job(monkeypatch, True, schedule="activity", on_pass=job_loop.note_activity, script=["timeout"])
    assert busy[0] == [settle, settle]
    # outside economy mode the schedule changes nothing
    assert _job(monkeypatch, False, schedule="activity", script=["timeout"])[0] == [300, 300]
    assert _job(monkeypatch, True, schedule="always", script=["timeout"])[0] == [300, 300]
    assert not job_loop._listeners  # a stopped job no longer listens


def test_a_job_with_its_own_deadline_uses_it_and_a_wake_up_cuts_the_wait_short(monkeypatch):
    wake_holder = {}

    async def next_wait():
        return 42.5

    async def scenario():
        from core import job_loop
        wake = asyncio.Event()
        passes = []

        async def once():
            passes.append(1)
            if len(passes) == 3:
                raise asyncio.CancelledError
        task = asyncio.create_task(job_loop.run_tracked("t_wake", 600, once, logging.getLogger("t.job"), next_wait=next_wait, wake=wake))
        await asyncio.sleep(0.05)
        from core import ops_jobs
        first = len(passes)          # one pass, then it sleeps 42.5 s
        told = ops_jobs.reading("t_wake").get("interval_seconds")  # and that is the next run the cockpit is given
        wake.set()                   # a notice was queued
        await asyncio.sleep(0.05)
        second = len(passes)
        wake.set()
        await asyncio.sleep(0.05)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        return first, second, told

    assert asyncio.run(scenario()) == (1, 2, 42.5)

    async def broken():
        raise RuntimeError("database down")
    from core import ops_jobs
    waits, told, _ = _job(monkeypatch, True, next_wait=broken, script=["timeout"])
    assert waits == [300, 300]  # its deadline could not be read: it falls back to its interval
    assert ops_jobs.reading("t_job")["last_error"] == "next run unknown: RuntimeError"  # and is shown as failing, not healthy
    assert wake_holder == {}

    async def none_this_time():
        return None
    waits, _, _ = _job(monkeypatch, True, next_wait=none_this_time, schedule="activity", script=["timeout"])
    assert waits == [6 * 3600.0, 6 * 3600.0]  # no deadline of its own: its schedule decides (economy, nothing written)


def test_an_unknown_schedule_is_refused():
    import pytest
    from core import job_loop

    async def once():
        return None
    with pytest.raises(ValueError):
        asyncio.run(job_loop.run_tracked("t", 1, once, logging.getLogger("t"), schedule="sometimes"))


def test_every_repeating_job_goes_through_the_tracked_loop():
    """A job started with a bare `while True` loop would be invisible when it stops: none may come back."""
    import pathlib
    import re
    root = pathlib.Path(__file__).resolve().parent.parent
    untracked = []
    for path in [*root.glob("core/*.py"), *root.glob("routes/*.py"), root / "server.py", root / "trash.py", root / "governance.py"]:
        text = path.read_text()
        for m in re.finditer(r"asyncio\.create_task\((\w+)\(\), name=\"([a-z-]+)\"\)", text):
            body = re.search(rf"async def {m.group(1)}\(.*?(?=\n(?:async )?def |\Z)", text, re.S)
            if body and "while True" in body.group(0) and "ops_jobs" not in body.group(0) and "job_loop" not in body.group(0):
                untracked.append(f"{path.name}:{m.group(2)}")
    assert untracked == []


def test_a_scripts_writes_are_audited_under_its_name(monkeypatch):
    async def scenario(db, governance):
        import docstore
        docstore.AUDIT_HOOK = None  # as in a script run on its own: nothing installed the hook

        async def main():
            await db.dealers.insert_one({"id": "d1"})
            return 7

        result = await governance.run_script("purge-test-dealers", main)
        return result, await db.audit_events.find_one({"collection": "dealers"}, {"_id": 0})

    result, entry = run(monkeypatch, scenario)
    assert result == 7 and entry["actor_type"] == "system"
    assert entry["actor_name"].startswith("script:purge-test-dealers (run by ")


def test_a_scripts_named_events_are_stored_once_it_names_its_database(monkeypatch):
    async def scenario(db, governance):
        monkeypatch.setattr(governance, "_db", None)  # as in a script run on its own: start() never ran
        lost_before = governance.HEALTH["events_lost"]

        async def main():
            await governance.record("dealers.purged", "before the script named its database")
            governance.use_database(db)
            await governance.record("dealers.purged", "Purged 3 test dealers", details={"count": 3})

        await governance.run_script("purge-test-dealers", main)
        stored = await db.audit_events.find({"event": "dealers.purged"}, {"_id": 0}).to_list(None)
        return governance.HEALTH["events_lost"] - lost_before, stored

    lost, stored = run(monkeypatch, scenario)
    assert lost == 1  # the one recorded with no database is counted and warned about, not dropped quietly
    assert len(stored) == 1 and stored[0]["summary"] == "Purged 3 test dealers"
    assert stored[0]["actor_name"].startswith("script:purge-test-dealers (run by ")


def test_every_script_that_runs_under_run_script_names_its_database():
    import pathlib
    scripts = pathlib.Path(__file__).resolve().parent.parent / "scripts"
    missing = [p.name for p in sorted(scripts.glob("*.py"))
               if "governance.run_script(" in p.read_text() and "governance.use_database(" not in p.read_text()]
    assert missing == []


class _FlakyLogs:
    """The system log collection, refusing writes while `down`."""
    def __init__(self, real):
        self.real, self.down = real, True

    def __getitem__(self, name):
        return self if name == "system_logs" else self.real[name]

    def __getattr__(self, name):
        return getattr(self.real, name)

    async def insert_one(self, doc):
        if self.down:
            raise ConnectionError("could not connect to postgresql://app:hunter2pass@db.internal/x")
        return await self.real.system_logs.insert_one(doc)

    async def delete_many(self, query):  # the retention sweep: nothing to prune in a test
        return None


def test_a_log_line_the_database_refuses_is_kept_shown_as_failing_and_stored_later(monkeypatch, capsys):
    async def scenario(db, governance):
        from core import ops_jobs
        monkeypatch.setattr(governance, "WRITER_RETRY_S", 0.05)
        governance._log_backlog.clear()
        flaky = _FlakyLogs(db)
        monkeypatch.setattr(governance, "_db", flaky)
        before = dict(governance.HEALTH)
        log = logging.getLogger("t.writer")
        async def until(done, seconds=10.0):  # wait for the writer, however slow the machine
            for _ in range(int(seconds / 0.05)):
                if done():
                    return
                await asyncio.sleep(0.05)

        log.warning("first line for dealer@example.com")
        log.error("second line")
        await until(lambda: governance.health()["system_log_lines_waiting"] == 2
                    and ops_jobs.reading("system_log_writer").get("last_error") == "ConnectionError"
                    and ops_jobs.reading("system_log_writer").get("backlog") == 2)
        await asyncio.sleep(0.2)  # and a few more passes while the database is still down
        down = (ops_jobs.reading("system_log_writer"), governance.health()["system_log_lines_waiting"],
                await db.system_logs.count_documents({"scope": "t.writer"}))
        flaky.down = False
        await until(lambda: governance.health()["system_log_lines_waiting"] == 0
                    and ops_jobs.reading("system_log_writer").get("last_error") is None)
        await governance.flush()
        up = (ops_jobs.reading("system_log_writer"), governance.health()["system_log_lines_waiting"],
              [e["message"] for e in await db.system_logs.find({"scope": "t.writer"}, {"_id": 0}).sort("at", 1).to_list(None)])
        said = await db.system_logs.find_one({"message": {"$regex": "taking lines again"}}, {"_id": 0})
        return before, dict(governance.HEALTH), down, up, said

    before, after, down, up, said = run(monkeypatch, scenario)
    assert down[0]["last_error"] == "ConnectionError" and down[0]["backlog"] == 2  # the cockpit shows it failing
    assert down[1] == 2 and down[2] == 0
    assert up[0]["last_error"] is None and up[1] == 0
    assert up[2] == ["first line for d***@example.com", "second line"]  # both stored, in order
    assert after["system_log_write_failures"] > before["system_log_write_failures"] and said
    err = capsys.readouterr().err
    assert "held" in err and "first line for d***@example.com" in err
    assert "hunter2pass" not in err and "dealer@example.com" not in err  # the last resort is masked too


def test_the_log_backlog_cap_gives_up_the_oldest_and_counts_it(monkeypatch):
    import governance
    monkeypatch.setattr(governance, "LOG_BACKLOG_MAX", 2)
    governance._log_backlog.clear()
    before = governance.HEALTH["system_log_lines_lost"]
    for i in range(3):
        governance._hold_log_line({"id": str(i), "level": "ERROR", "scope": "x", "message": f"m{i}"}, None)
    kept = [e["id"] for e in governance._log_backlog]
    governance._log_backlog.clear()
    assert kept == ["1", "2"] and governance.HEALTH["system_log_lines_lost"] - before == 1


def test_an_app_error_report_lands_in_the_system_log_masked_and_limited(monkeypatch):
    from test_api_core import run as api_run
    from routes import client_errors
    monkeypatch.setitem(client_errors._dropped, "count", 0)
    monkeypatch.setitem(client_errors._dropped, "said_at", float("-inf"))

    async def scenario(api, tokens, db):
        import docstore
        import governance
        client_errors._by_address.clear()
        client_errors._server[:] = [0, 0]
        tasks = await governance.start(db)  # this harness serves the API without the system log: start it here
        try:
            return await reports(api, db, governance)
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            docstore.AUDIT_HOOK = None
            logging.getLogger().removeHandler(governance._handler)
            governance._pending.clear()

    async def reports(api, db, governance):
        good = {"kind": "request", "message": "Network request failed for dealer@example.com", "platform": "android",
                "app_version": "1.0.7", "screen": "/(app)/cover", "action": "GET /api/cover/queue", "status": 0}
        codes = [(await api.post("/api/client-errors", json=good)).status_code]
        codes.append((await api.post("/api/client-errors", json={**good, "extra": "x"})).status_code)  # unknown field
        codes.append((await api.post("/api/client-errors", json={**good, "message": "m" * 501})).status_code)  # too long
        codes.append((await api.post("/api/client-errors", json={**good, "platform": "toaster"})).status_code)
        for _ in range(client_errors.PER_ADDRESS_A_MINUTE - 1):
            await api.post("/api/client-errors", json=good)
        codes.append((await api.post("/api/client-errors", json=good)).status_code)  # one over the limit
        client_errors._by_address.clear()
        client_errors._server[:] = [0, 0]
        await api.post("/api/client-errors", json={**good, "platform": "ios", "message": "boom\nERROR: fake server line",
                                                   "stack": "at screen.tsx:1\n\nCRITICAL fake"})
        await governance.flush()
        return codes, await db.system_logs.find({"scope": "client.android"}, {"_id": 0}).to_list(None), \
            await db.system_logs.find_one({"scope": "client"}, {"_id": 0}), \
            await db.system_logs.find_one({"scope": "client.ios"}, {"_id": 0}), \
            await db.audit_events.count_documents({"path": "/api/client-errors"})

    codes, stored, dropped, forged, on_trail = api_run(monkeypatch, scenario)
    assert codes == [202, 422, 422, 422, 429]
    # a report can't print a line that looks like the server's own: its text is one line, its stack quoted
    assert forged["message"].count("\n") == 2 and "\\nERROR: fake server line" in forged["message"]
    assert forged["message"].splitlines()[1:] == ["    | at screen.tsx:1", "    | CRITICAL fake"]
    assert on_trail == 0  # open and built for volume: not written to the trail that can't be pruned
    assert len(stored) == client_errors.PER_ADDRESS_A_MINUTE
    assert stored[0]["message"] == ("App request on android 1.0.7 at /(app)/cover during GET /api/cover/queue (HTTP 0): "
                                    "Network request failed for d***@example.com")
    assert dropped and "over the limit were refused" in dropped["message"]  # the refusal is said too


def test_a_report_cut_through_an_emoji_is_kept(monkeypatch, caplog):
    """#1499: the app cuts a long message or stack, which can leave half an emoji: the report is kept, with that half
    replaced. Everything else about it is still checked."""
    from test_api_core import run as api_run
    from routes import client_errors
    caplog.set_level(logging.WARNING)

    async def scenario(api, tokens, db):
        client_errors._by_address.clear()
        client_errors._server[:] = [0, 0]
        report = {"kind": "crash", "platform": "ios", "message": "Saved 🚗 for you \ud83d", "stack": "at \ude97 car.tsx:1"}

        async def send(body):  # as the app writes it: JSON with each half escaped
            return (await api.post("/api/client-errors", content=json.dumps(body),
                                   headers={"Content-Type": "application/json"})).status_code
        return [await send(report), await send({**report, "message": "\ud83d" * 501}), await send({**report, "platform": "\ud83d"})]

    assert api_run(monkeypatch, scenario) == [202, 422, 422]
    said = [r.getMessage() for r in caplog.records if r.name == "client.ios"]
    assert len(said) == 1 and said[0].endswith("Saved 🚗 for you \ufffd\n    | at \ufffd car.tsx:1")


def test_hidden_failures_are_said_once_an_hour(caplog):
    from core import deals, util
    util._WARNED.clear()
    caplog.set_level(logging.WARNING)
    sub = {"id": "s1", "status": "priced", "created_at": "not a date"}
    assert [deals.compute_bucket(sub) for _ in range(5)] == ["priced"] * 5  # the list still shows the car
    said = [r.getMessage() for r in caplog.records if "can't be read" in r.getMessage()]
    assert len(said) == 1 and "Submission s1" in said[0]
