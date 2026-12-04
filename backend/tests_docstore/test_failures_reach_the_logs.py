"""Every failure reaches the logs (#294): background jobs record each pass and name themselves on the audit trail
(#288, #298), a script's writes are audited under its name (#297), the app's error reports land in the system log
(#290), and the handlers that used to hide a failure now say so, once an hour (#289)."""
import asyncio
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


def test_an_app_error_report_lands_in_the_system_log_masked_and_limited(monkeypatch):
    from test_api_core import run as api_run
    from routes import client_errors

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
        await governance.flush()
        return codes, await db.system_logs.find({"scope": "client.android"}, {"_id": 0}).to_list(None), \
            await db.system_logs.find_one({"scope": "client"}, {"_id": 0})

    codes, stored, dropped = api_run(monkeypatch, scenario)
    assert codes == [202, 422, 422, 422, 429]
    assert len(stored) == client_errors.PER_ADDRESS_A_MINUTE
    assert stored[0]["message"] == ("App request on android 1.0.7 at /(app)/cover during GET /api/cover/queue (HTTP 0): "
                                    "Network request failed for d***@example.com")
    assert dropped and "over the limit were refused" in dropped["message"]  # the refusal is said too


def test_hidden_failures_are_said_once_an_hour(caplog):
    from core import deals, util
    util._WARNED.clear()
    caplog.set_level(logging.WARNING)
    sub = {"id": "s1", "status": "priced", "created_at": "not a date"}
    assert [deals.compute_bucket(sub) for _ in range(5)] == ["priced"] * 5  # the list still shows the car
    said = [r.getMessage() for r in caplog.records if "can't be read" in r.getMessage()]
    assert len(said) == 1 and "Submission s1" in said[0]
