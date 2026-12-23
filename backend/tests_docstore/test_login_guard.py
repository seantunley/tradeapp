"""Sign-in admission (PR #74 re-review): in-flight attempts kept apart from failures, the per-process cap, the bounded
wait for a hashing turn, and the per-key limit holding across separate server processes."""
import asyncio
import os
import subprocess
import sys

from test_api_core import URL, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_security_phase1 import GOOD, login

for _k in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):  # as run() sets them, so core modules import here
    os.environ.setdefault(_k, "unused" if _k == "DB_NAME" else "test-only")
BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_ip_limit_across_accounts_and_release(monkeypatch):
    import pytest
    from fastapi import HTTPException
    from core import login_guard
    monkeypatch.setattr(login_guard, "MAX_PER_IP", 2)

    async def scenario(api, tokens, db):
        ip = "203.0.113.9"
        a = await login_guard.reserve("a@example.com", ip)
        await login_guard.reserve("b@example.com", ip)
        with pytest.raises(HTTPException) as exc:
            await login_guard.reserve("c@example.com", ip)
        assert exc.value.status_code == 429
        assert await db.login_failures.count_documents({}) == 2
        await login_guard.reserve("c@example.com", "203.0.113.10")
        await login_guard.done(a)
        await login_guard.reserve("c@example.com", ip)
        assert await db.login_failures.count_documents({}) == 3

    run(monkeypatch, scenario)


def test_a_success_keeps_other_attempts_in_flight(monkeypatch):
    from core import login_guard

    async def scenario(api, tokens, db):
        ids = [await login_guard.reserve("a@example.com", "203.0.113.9") for _ in range(3)]
        await login_guard.failed("a@example.com", "203.0.113.9", None, ids[1])
        await login_guard.clear("a@example.com", ids[0])  # the first attempt succeeded
        return {r["id"]: r["state"] for r in await db.login_failures.find({}).to_list(None)}, ids

    left, ids = run(monkeypatch, scenario)
    assert left == {ids[2]: "pending"}  # its own row and the failure gone; the attempt still in flight still counts


def test_issued_session_only_clears_its_completed_failures(monkeypatch):
    from core import login_guard

    async def scenario(api, tokens, db):
        keys = ["a@example.com", "mfa:ua", "b@example.com", "mfa:ub"]
        await db.login_failures.insert_many([
            {"email": key, "state": state, "id": key + state} for key in keys for state in ("failed", "pending")
        ])
        await login_guard.clear_sign_in(keys[0], "ua")
        return {r["id"] for r in await db.login_failures.find({}).to_list(None)}, keys

    left, keys = run(monkeypatch, scenario)
    assert left == {key + "pending" for key in keys} | {key + "failed" for key in keys[2:]}


def test_each_process_admits_a_bounded_number_a_minute(monkeypatch):
    from core import login_guard
    monkeypatch.setattr(login_guard, "MAX_ADMISSIONS", 3)

    async def scenario(api, tokens, db):
        codes = [(await login(api, "a@example.com", f"guess-{i}", ip=f"203.0.113.{i}")).status_code for i in range(4)]
        last = await login(api, "b@example.com", GOOD)
        return codes, last.json()["detail"], await db.login_failures.count_documents({})

    codes, detail, rows = run(monkeypatch, scenario)
    assert codes == [401, 401, 401, 429] and detail == login_guard.BUSY
    assert rows == 3  # the refused ones never reached the database


def test_waiting_for_a_hashing_turn_is_bounded(monkeypatch):
    from core import login_guard
    monkeypatch.setattr(login_guard, "MAX_HASHING", 1)
    monkeypatch.setattr(login_guard, "HASHING_WAIT", 0.2)

    async def scenario(api, tokens, db):
        async with login_guard.hashing():  # every turn taken
            busy = await login(api, "a@example.com", GOOD)
        after = await login(api, "a@example.com", GOOD)
        return busy, after.status_code, await db.login_failures.count_documents({})

    busy, after, rows = run(monkeypatch, scenario)
    assert busy.status_code == 429 and busy.json()["detail"] == login_guard.BUSY
    assert after == 200 and rows == 0  # the busy attempt tried no password, so it didn't count


def test_a_busy_step_up_is_not_a_wrong_password(monkeypatch):
    """Confirming your password for a settings change while the server is too busy to check it: nothing was tried, so
    nothing counts. Wrong passwords before it still count, and lock as before."""
    from core import login_guard
    monkeypatch.setattr(login_guard, "MAX_HASHING", 1)
    monkeypatch.setattr(login_guard, "HASHING_WAIT", 0.05)

    async def scenario(api, tokens, db):
        me = {"Authorization": "Bearer " + (await login(api, "a@example.com", GOOD)).json()["token"]}

        async def step_up(password, n=1):
            return [(await api.post("/api/auth/step-up", headers=me, json={"password": password})).status_code for _ in range(n)]
        wrong = await step_up("not-it-at-all", login_guard.MAX_PER_EMAIL - 1)
        async with login_guard.hashing():  # every turn taken
            busy = await step_up(GOOD, 3)
        counted = await db.login_failures.count_documents({"email": "mfa:ua"})
        last = await step_up("not-it-at-all", 2)
        return wrong, busy, counted, last, await step_up(GOOD)

    wrong, busy, counted, last, after = run(monkeypatch, scenario)
    limit = login_guard.MAX_PER_EMAIL
    assert wrong == [400] * (limit - 1) and busy == [429] * 3 and counted == limit - 1
    assert last == [400, 429] and after == [429]  # the next wrong one reaches the limit; the right one waits too


_WORKER = """
import asyncio, sys
import docstore
from fastapi import HTTPException
from core import login_guard

docstore.allow_unaudited("test worker process: an isolated test database")  # #324: no server, no audit hook

async def one():
    try:
        await login_guard.reserve("a@example.com", sys.argv[1])
        return 1
    except HTTPException:
        return 0

async def main():
    print(sum(await asyncio.gather(*[one() for _ in range(6)])))

asyncio.run(main())
"""


def test_the_limit_holds_across_server_processes(monkeypatch):
    async def scenario(api, tokens, db):
        env = {**os.environ, "DATABASE_URL": URL, "DB_NAME": db.name}
        procs = [await asyncio.create_subprocess_exec(sys.executable, "-c", _WORKER, f"198.51.100.{i}", cwd=BACKEND,
                                                      env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                 for i in range(2)]
        outs = [await p.communicate() for p in procs]
        return outs, await db.login_failures.count_documents({"email": "a@example.com"})

    outs, rows = run(monkeypatch, scenario)
    admitted = [int((out.decode().strip().splitlines() or ["-100"])[-1]) for out, err in outs]  # -100: worker crashed
    assert sum(admitted) == 5 and rows == 5, [err.decode()[-500:] for _, err in outs]
