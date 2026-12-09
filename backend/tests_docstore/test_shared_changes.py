"""Two independent replica objects use one isolated database, with no external services."""
import asyncio

import docstore
from core import durable_changes as durable, shared_changes as shared
from tests_docstore.test_governance import pytestmark, run  # noqa: F401


def test_cross_replica_commits_revocation_and_rollback(monkeypatch):
    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")
    monkeypatch.setenv("DURABLE_CHANGE_TRANSPORT_ENABLED", "true")
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")

    async def scenario(db, governance):
        a, b = shared.Replica(), shared.Replica()
        user = {"id": "a", "role": "dealer", "dealership_id": "DA"}
        claims = {"sub": "a"}
        fence = await a.before_auth(db, claims)
        a.remember("session", None, user, fence)
        b.remember("session", None, user, fence)
        start, other = await asyncio.gather(a.version(db, "session", None, claims),
                                             b.version(db, "session", None, claims))
        assert start and start == other
        assert await b.version(db, "other-token", None, claims) is None
        assert await b.version(db, "session", "DB", claims) is None
        await db.submissions.insert_one({"id": "other", "dealership_id": "DB", "status": "declined"})
        assert await b.version(db, "session", None, claims) == start
        try:
            async with docstore.transaction(db):
                await db.submissions.insert_one({"id": "rollback", "dealership_id": "DA"})
                raise RuntimeError("rollback")
        except RuntimeError:
            pass
        assert await b.version(db, "session", None, claims) == start
        pending = asyncio.create_task(b.wait(db, "session", None, claims, start, timeout=3))
        await db.submissions.insert_one({"id": "mine", "dealership_id": "DA"})
        end = await pending
        assert end and end != start
        assert await a.version(db, "session", None, claims) == end
        await db.users.insert_one({"id": "a", "active": False})
        assert await b.version(db, "session", None, claims) is None
        assert await a.version(db, "session", None, claims) is None
        assert not b.waiting
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        assert not shared.enabled()

    run(monkeypatch, scenario)


def test_batch_coalesces_and_fails_closed(monkeypatch):
    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")
    async def scenario(db, governance):
        replica = shared.Replica()
        claims = {"sub": "a"}
        profile = {"id": "a", "role": "dealer", "dealership_id": "DA"}
        fence = await replica.before_auth(db, claims)
        for i in range(10):
            replica.remember(str(i), None, profile, fence)
        versions = await asyncio.gather(*(replica.version(db, str(i), None, claims) for i in range(10)))
        assert versions[0] and len(set(versions)) == 1
        assert replica.health["batches"] == 1
        async def failed(*args):
            raise RuntimeError("offline")
        monkeypatch.setattr(durable, "read_versions", failed)
        assert await replica.version(db, "0", None, claims) is None
        assert replica.health["failed"] == 1
    run(monkeypatch, scenario)



def test_two_independent_api_processes_share_committed_versions(monkeypatch):
    """Real separate interpreters, pools, and API authentication; synthetic schema only."""
    import json
    import os
    import sys
    from pathlib import Path
    from test_api_core import run as api_run

    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")
    monkeypatch.setenv("DURABLE_CHANGE_TRANSPORT_ENABLED", "true")
    monkeypatch.setenv("CHANGE_WAIT_ENABLED", "true")
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")

    # api_run creates fixture users before our scenario prepares the durable table.
    # A prior governance test may have installed the process-global change hook.
    monkeypatch.setattr(docstore, "CHANGE_HOOK", None)

    # The subprocess helper is intentionally not a production route. Its IPC
    # accepts only test commands, signed synthetic sessions and synthetic rows.
    helper = str(Path(__file__).with_name("shared_change_process.py"))

    async def scenario(api, tokens, db):
        await durable.prepare(db)
        monkeypatch.setattr(docstore, "CHANGE_HOOK", durable.record)
        processes = []

        async def launch():
            proc = await asyncio.create_subprocess_exec(
                sys.executable, helper,
                cwd=str(Path(__file__).resolve().parents[1]),
                env={**os.environ, "DB_NAME": db.name, "PYTHONPATH": str(Path(__file__).resolve().parents[1])},
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=None,
            )
            processes.append(proc)
            return proc

        async def command(proc, **payload):
            proc.stdin.write((json.dumps(payload) + "\n").encode())
            await proc.stdin.drain()
            async def response():
                while True:
                    line = await proc.stdout.readline()
                    if not line:
                        raise AssertionError("Test API process stopped before answering")
                    if line.startswith(b"TEST_RESULT "):
                        return json.loads(line[len(b"TEST_RESULT "):])
            result = await asyncio.wait_for(response(), 30)
            assert "error" not in result, result
            return result

        async def version(proc, who="a"):
            result = await command(proc, op="get", path="/api/changes", token=tokens[who])
            assert result["status"] == 200
            return result["body"]["version"]

        try:
            a, b = await launch(), await launch()
            start = await version(a)
            # B has never authenticated this session: canonical profile recovery,
            # rather than alternating between an available signal and null.
            assert start and await version(b) == start
            assert (await command(a, op="write", id="foreign", dealership="DB"))["ok"]
            assert await version(b) == start
            assert (await command(a, op="write", id="rolled-back", dealership="DA", rollback=True))["ok"]
            assert await version(b) == start
            pending = asyncio.create_task(command(b, op="get", path="/api/changes/wait?since=" + start, token=tokens["a"]))
            assert (await command(a, op="write", id="committed", dealership="DA"))["ok"]
            updated = await pending
            end = updated["body"]["version"]
            assert updated["status"] == 200 and end and end != start
            assert await version(a) == end
            # Restart a process: its new memory and pool must recover the same
            # durable epoch and the latest committed digest.
            b.stdin.close()
            await asyncio.wait_for(b.wait(), 15)
            b = await launch()
            assert await version(b) == end
            assert (await command(a, op="revoke", uid="ua"))["ok"]
            assert await version(b) is None
            refused = await command(b, op="get", path="/api/changes", token=tokens["a"])
            assert refused["status"] in (401, 403)
            # No lingering long-poll or recovery task.
            health = await command(b, op="health")
            assert health["waiting"] == health["recovering"] == 0
        finally:
            for proc in processes:
                if proc.returncode is None:
                    proc.terminate()
                    try:
                        await asyncio.wait_for(proc.wait(), 10)
                    except TimeoutError:
                        proc.kill()
                        await proc.wait()

    api_run(monkeypatch, scenario)
