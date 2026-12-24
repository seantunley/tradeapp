"""Fixing from the Operations console (#96, routes/operations_remediation.py and the address block in
routes/security_ops.py): only an operations operator signed in strongly in the last 10 minutes acts, with a reason,
and every action is in the audit trail."""
import asyncio

import asyncpg

from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_operations_insights import _strong_token
from test_threat import CONFIRM, detection_on, strong, with_governance  # noqa: F401


async def _operator(db):
    """Headers for adm as a current operator session (generation and password version), signed in strongly now."""
    from core import ops_operator
    import governance
    governance._db = db
    await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
    pwv = ops_operator.password_version((await db.users.find_one({"id": "adm"}))["password_hash"])
    return auth(_strong_token(pwv=pwv))


def test_kill_switches_only_move_towards_safe_and_are_audited(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import kill_switches, threat
        from services import live_listings
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(threat, "MODE", "enforce")
        monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "true")
        kill_switches.apply(None)
        url = "/api/operations/switches/live_listings"
        pull = {"engage": True, "reason": "Site is blocking our reads"}
        out = {"not operator": (await api.post(url, json=pull, headers=auth(_strong_token()))).status_code}
        op = await _operator(db)
        out["dealer"] = (await api.post(url, json=pull, headers=auth(tokens["a"]))).status_code
        out["no reason"] = (await api.post(url, json={"engage": True, "reason": "  "}, headers=op)).status_code
        out["unknown"] = (await api.post("/api/operations/switches/nope", json=pull, headers=op)).status_code
        out["pulled"] = (await api.post(url, json=pull, headers=op)).status_code
        out["enabled while pulled"] = live_listings.enabled()
        out["again"] = (await api.post(url, json=pull, headers=op)).status_code
        threat_url = "/api/operations/switches/threat_enforce"
        await api.post(threat_url, json={"engage": True, "reason": "False positives at launch"}, headers=op)
        out["mode while pulled"] = threat.mode()
        listed = (await api.get("/api/operations/remediation", headers=op)).json()
        out["listed"] = {s["name"]: (s["engaged"], s.get("by")) for s in listed["switches"]}
        out["can act"] = listed["can_act"]
        kill_switches.apply(None)  # as a restart does, then read back from the row
        await kill_switches.load(db)
        out["after restart"] = kill_switches.engaged("live_listings")
        out["released"] = (await api.post(url, json={"engage": False, "reason": "Reads work again"}, headers=op)).status_code
        await api.post(threat_url, json={"engage": False, "reason": "Tuned the rules"}, headers=op)
        out["enabled after"] = live_listings.enabled()
        out["mode after"] = threat.mode()
        out["audit"] = [e["details"]["engaged"] for e in await db.audit_events.find(
            {"event": "operations.kill_switch"}, {"details": 1}).sort("at", 1).to_list(10)]
        return out

    out = run(monkeypatch, scenario)
    assert out["not operator"] == 403 and out["dealer"] == 403
    assert out["no reason"] == 422 and out["unknown"] == 404
    assert out["pulled"] == 200 and out["enabled while pulled"] is False and out["again"] == 409
    assert out["mode while pulled"] == "observe"
    assert out["listed"]["live_listings"] == (True, "admin@example.com") and out["can act"] is True
    assert out["after restart"] is True
    assert out["released"] == 200 and out["enabled after"] is True and out["mode after"] == "enforce"
    assert out["audit"] == [True, True, False, False]


def test_stopping_a_query_needs_the_statement_the_operator_saw(monkeypatch):
    async def scenario(api, tokens, db):
        op = await _operator(db)
        conn = await asyncpg.connect(URL)
        try:
            pid = await conn.fetchval("SELECT pg_backend_pid()")
            sleeper = asyncio.create_task(conn.execute("SELECT pg_sleep(30)"))
            seen = None
            for _ in range(50):
                await asyncio.sleep(0.1)
                running = (await api.get("/api/operations/database", headers=op)).json().get("running") or []
                seen = next((q for q in running if q["pid"] == pid and q["query"] and q["execution"]), None)
                if seen:
                    break
            url = f"/api/operations/queries/{pid}/stop"
            out = {"seen": bool(seen),
                   "not operator": (await api.post(url, headers=auth(_strong_token()), json={
                       "mode": "cancel", "execution_id": seen["execution"], "reason": "Runaway report"})).status_code,
                   "other statement": (await api.post(url, headers=op, json={
                       "mode": "cancel", "execution_id": "0000000000000000", "reason": "Runaway report"})).status_code,
                   "cancelled": (await api.post(url, headers=op, json={
                       "mode": "cancel", "execution_id": seen["execution"], "reason": "Runaway report"})).status_code}
            try:
                await asyncio.wait_for(sleeper, 5)
                out["sleep"] = "finished"
            except asyncpg.QueryCanceledError:
                out["sleep"] = "cancelled"
            out["gone"] = (await api.post(url, headers=op, json={
                "mode": "cancel", "execution_id": seen["execution"], "reason": "Runaway report"})).status_code
            out["audit"] = await db.audit_events.count_documents({"event": "operations.query_stopped"})
            return out
        finally:
            await conn.close()

    out = run(monkeypatch, scenario)
    assert out["seen"] and out["not operator"] in (401, 403) and out["other statement"] == 409
    assert out["cancelled"] == 200 and out["sleep"] == "cancelled" and out["gone"] == 409 and out["audit"] == 1


def test_a_stop_aimed_at_an_earlier_run_never_reaches_a_later_one(monkeypatch):
    """#96 review: the same statement run twice on one pooled connection has one fingerprint but two executions.
    A stop the operator aimed at the first run is refused once the second has started, and the second keeps running."""
    async def scenario(api, tokens, db):
        op = await _operator(db)
        conn = await asyncpg.connect(URL)

        async def watch(pid):
            from routes import operations_insights
            for _ in range(50):
                await asyncio.sleep(0.1)
                operations_insights._db_cache = None  # a fresh reading each time, not the shared one
                running = (await api.get("/api/operations/database", headers=op)).json().get("running") or []
                hit = next((q for q in running if q["pid"] == pid and q["query"] and q["execution"]), None)
                if hit:
                    return hit

        try:
            pid = await conn.fetchval("SELECT pg_backend_pid()")
            first_run = asyncio.create_task(conn.execute("SELECT pg_sleep(3)"))
            first = await watch(pid)
            await first_run
            second_run = asyncio.create_task(conn.execute("SELECT pg_sleep(30)"))
            second = await watch(pid)
            while second and second["execution"] == first["execution"]:
                second = await watch(pid)
            url = f"/api/operations/queries/{pid}/stop"
            body = {"mode": "cancel", "reason": "Runaway report"}
            out = {"same statement": first["query"]["id"] == second["query"]["id"],
                   "stale": (await api.post(url, headers=op, json={**body, "execution_id": first["execution"]})).status_code}
            await asyncio.sleep(0.3)
            out["still running"] = not second_run.done()
            out["current"] = (await api.post(url, headers=op, json={**body, "execution_id": second["execution"]})).status_code
            try:
                await asyncio.wait_for(second_run, 5)
                out["second"] = "finished"
            except asyncpg.QueryCanceledError:
                out["second"] = "cancelled"
            out["audit"] = await db.audit_events.count_documents({"event": "operations.query_stopped"})
            return out
        finally:
            await conn.close()

    out = run(monkeypatch, scenario)
    assert out["same statement"] and out["stale"] == 409 and out["still running"]
    assert out["current"] == 200 and out["second"] == "cancelled" and out["audit"] == 1


def test_assigning_an_incident_goes_to_a_usable_operator_and_is_in_its_history(monkeypatch):
    from core import operations_store as ops
    from test_operations_store import _fresh_database, _snap

    async def scenario(api, tokens, db):
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        from routes import operations, operations_status
        monkeypatch.setattr(operations, "store", store)
        monkeypatch.setattr(operations_status, "store", store)
        op = await _operator(db)
        await db.users.insert_one({"id": "sam", "email": "sam@example.com", "role": "admin", "active": True,
                                   "security_operator": True})
        await db.users.insert_one({"id": "lee", "email": "lee@example.com", "role": "admin", "active": True})
        try:
            await store.publish(_snap(ops, [("P2", "disk")]))
            iid = (await store.read())["incidents"][0]["id"]
            body = {"incident_id": iid, "assignee_id": "sam", "note": "Clearing old logs"}
            out = {"not operator": (await api.post("/api/operations/incidents/assign", json=body,
                                                   headers=auth(_strong_token()))).status_code,
                   "not an operator": (await api.post("/api/operations/incidents/assign", headers=op,
                                                      json={**body, "assignee_id": "lee"})).status_code,
                   "missing": (await api.post("/api/operations/incidents/assign", headers=op,
                                              json={**body, "incident_id": "nope"})).status_code,
                   "ok": (await api.post("/api/operations/incidents/assign", json=body, headers=op)).status_code}
            listed = (await api.get("/api/operations/remediation", headers=op)).json()["operators"]
            out["operators"] = [o["email"] for o in listed]
            out["history"] = (await api.get(f"/api/operations/incidents/{iid}/actions", headers=op)).json()["actions"]
            out["still open"] = (await store.read())["incidents"][0]["acknowledged_at"] is None
            return out
        finally:
            await store.close()

    out = run(monkeypatch, scenario)
    assert out["not operator"] in (401, 403) and out["not an operator"] == 409 and out["missing"] == 409
    assert out["ok"] == 200 and out["still open"]
    assert out["operators"] == ["admin@example.com", "sam@example.com"]
    first = out["history"][0]
    assert first["action"] == "assign" and first["reason"] == "to sam@example.com: Clearing old logs"


def _another_server(threat):
    """What a restart or a second server starts with: nothing in memory."""
    threat._blocked.clear()
    threat._seen.clear()
    threat._unshared.clear()


def test_a_block_by_hand_outlives_a_restart_until_it_is_released(monkeypatch):
    """M41 of #1499: the block was only in this process's memory, so the next release of the server ended it."""
    async def scenario(api, tokens, db):
        import docstore
        from core import threat
        url, page = "/api/operations/security/addresses/{}/{}", "/api/app-config"
        there = {"X-Forwarded-For": "41.0.0.7", "User-Agent": "Mozilla/5.0"}
        assert (await api.post(url.format("41.0.0.7", "block"), headers=strong(),
                               json={**CONFIRM, "hours": 24})).status_code == 200
        _another_server(threat)
        await threat.load_blocks(db)  # as start-up does
        assert (await api.get(page, headers=there)).status_code == 429
        listed = (await api.get("/api/operations/security", headers=strong())).json()["blocked_addresses"]
        assert [a["ip"] for a in listed] == ["41.0.0.7"]
        assert (await api.post(url.format("41.0.0.7", "release"), headers=strong(), json=CONFIRM)).status_code == 200
        assert (await api.get(page, headers=there)).status_code != 429
        _another_server(threat)
        await threat.load_blocks(db)
        assert (await api.get(page, headers=there)).status_code != 429  # released for good
        async with docstore.transaction(db):
            await threat.keep_block(db, "41.0.0.8", 1.0, 0.0)  # its day is over
        await threat.load_blocks(db)
        assert not threat._blocked

    with_governance(monkeypatch, scenario)


def test_release_unlock_and_block_reach_every_server_through_the_shared_list(monkeypatch):
    """M41 of #1499: with the shared list on, a release cleared this server's memory only, so the person or address
    stayed refused while the console said ok and no longer listed it."""
    async def scenario(api, tokens, db):
        import time
        from fastapi import HTTPException
        from core import scale_store, shared_limits, threat
        shared, released, answers = {}, {}, [True]

        async def block(key, seconds):
            if not answers[0]:
                raise HTTPException(503, "Temporarily unavailable. Please try again.")
            shared[key] = max(shared.get(key, 0), seconds)

        async def unblock(key):
            shared.pop(key, None)
            released[key] = time.monotonic()

        async def take_over(held):
            if not answers[0]:
                raise HTTPException(503, "Temporarily unavailable. Please try again.")
            for key, (left, age) in held.items():
                if time.monotonic() - age > released.get(key, 0):
                    await block(key, left)
            return await blocks_left(held)

        async def blocks_left(keys):
            return {k: shared.get(k, 0) for k in keys}

        async def quiet(*args):
            return [], False

        async def allow(*args):
            return True
        for name, fake in (("block", block), ("unblock", unblock), ("blocks_left", blocks_left), ("signals", quiet),
                           ("allow_event", allow), ("take_over", take_over)):
            monkeypatch.setattr(shared_limits, name, fake)
        monkeypatch.setattr(scale_store, "enabled", lambda: True)
        url = "/api/operations/security/addresses/41.0.0.7/{}"
        ctx = {"ip": "41.0.0.9", "path": "/api/internal/x"}

        def listed(body):
            return sorted(a["ip"] for a in body["blocked_addresses"])
        assert (await api.post(url.format("block"), headers=strong(), json=CONFIRM)).status_code == 200
        await threat.act(db, ctx, "ip:41.0.0.9", "honeypot")
        await threat.refuse("ua", 300, time.time())
        assert set(shared) == {"ip:41.0.0.7", "ip:41.0.0.9", "ua"}
        _another_server(threat)  # which knows none of them, and still lists and refuses them
        assert await threat.refused(time.time(), "ip:41.0.0.7", "ua", "ub") == [True, True, False]
        overview = (await api.get("/api/operations/security", headers=strong())).json()
        assert listed(overview) == ["41.0.0.7", "41.0.0.9"]
        threat.block("ip:41.0.0.7", 3600, time.time())  # still in the memory of the server that made it
        shared.pop("ip:41.0.0.7")  # released on another one
        assert await threat.refused(time.time(), "ip:41.0.0.7") == [False]
        for path in (url.format("release"), "/api/operations/security/addresses/41.0.0.9/release",
                     "/api/operations/security/users/ua/unlock"):
            assert (await api.post(path, headers=strong(), json=CONFIRM)).status_code == 200
        assert shared == {}
        assert listed((await api.get("/api/operations/security", headers=strong())).json()) == []
        # A block the shared list didn't take is still enforced here, and is never lost.
        answers[0] = False
        assert (await api.post(url.format("block"), headers=strong(), json=CONFIRM)).status_code == 503
        assert await threat.refused(time.time(), "ip:41.0.0.7") == [True]
        # The operator tries again and reaches another server, which has its own memory, and releases it there too
        # (#1521 review). Both servers and the console say it is free.
        async def other(path):
            with monkeypatch.context() as m:
                for name in ("_blocked", "_unshared"):
                    m.setattr(threat, name, {})
                answer = await api.post(path, headers=strong(), json=CONFIRM)
                return (answer.status_code, await threat.refused(time.time(), "ip:41.0.0.7"),
                        listed((await api.get("/api/operations/security", headers=strong())).json()))
        answers[0] = True
        assert await other(url.format("block")) == (200, [True], ["41.0.0.7"])
        assert await other(url.format("release")) == (200, [False], [])
        assert "ip:41.0.0.7" in threat._unshared  # this server doesn't know yet: its next request asks
        assert listed((await api.get("/api/operations/security", headers=strong())).json()) == []
        assert await threat.refused(time.time(), "ip:41.0.0.7") == [False] and not threat._unshared
        # Not released: the list takes it once it answers, so the other server and the console show it as well.
        answers[0] = False
        assert (await api.post(url.format("block"), headers=strong(), json=CONFIRM)).status_code == 503
        answers[0] = True
        assert listed((await api.get("/api/operations/security", headers=strong())).json()) == ["41.0.0.7"]
        assert set(shared) == {"ip:41.0.0.7"} and not threat._unshared
        # More wait than one request hands over: the console still shows every one.
        monkeypatch.setattr(threat, "HAND_OVER", 1)
        answers[0] = False
        for n in (10, 11, 12):
            assert (await api.post(url.format("block").replace("41.0.0.7", f"41.0.0.{n}"), headers=strong(),
                                   json=CONFIRM)).status_code == 503
        answers[0] = True
        assert listed((await api.get("/api/operations/security", headers=strong())).json()) == [
            "41.0.0.10", "41.0.0.11", "41.0.0.12", "41.0.0.7"]

    with_governance(monkeypatch, scenario)


def test_blocking_an_address_refuses_private_and_own_and_lapses(monkeypatch):
    async def scenario(api, tokens, db):
        from core import threat
        url = "/api/operations/security/addresses/{}/block"
        out = {"weak": (await api.post(url.format("41.0.0.7"), headers=strong(age=3600), json=CONFIRM)).status_code,
               "private": (await api.post(url.format("10.0.0.5"), headers=strong(), json=CONFIRM)).status_code,
               "not an address": (await api.post(url.format("nope"), headers=strong(), json=CONFIRM)).status_code,
               "too long": (await api.post(url.format("41.0.0.7"), headers=strong(),
                                           json={**CONFIRM, "hours": 48})).status_code,
               "ok": (await api.post(url.format("41.0.0.7"), headers=strong(), json={**CONFIRM, "hours": 2})).json()}
        out["blocked"] = threat.blocked("ip:41.0.0.7", __import__("time").time())
        listed = (await api.get("/api/operations/security", headers=strong())).json()["blocked_addresses"]
        out["listed"] = [a["ip"] for a in listed]
        out["audit"] = await db.audit_events.count_documents({"event": "security.address_blocked"})
        threat._blocked.pop("ip:41.0.0.7", None)
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["weak"] == 403 and out["private"] == 422 and out["not an address"] == 422 and out["too long"] == 422
    assert out["ok"] == {"ok": True, "ip": "41.0.0.7", "hours": 2}
    assert out["blocked"] and "41.0.0.7" in out["listed"] and out["audit"] == 1
