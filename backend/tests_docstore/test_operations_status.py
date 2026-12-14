"""The #38 review's open findings: authoritative readiness, an on-call status that answers while the business
database is down, acknowledging as an operator with a note and its history, paging past 100 incidents, and an
operations store that refuses the business database or a role without its grants. Includes a second, separate
process publishing to the same operations store."""
import asyncio
import os
import subprocess
import sys
from pathlib import Path

import pytest

from test_api_core import URL, auth, run
from test_operations_store import _fresh_database, _snap

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
TOKEN = "s" * 32


def test_ready_means_started_not_draining_writable_and_schema_present(monkeypatch):
    from core import ops_readiness as r
    monkeypatch.setattr(r, "CACHE_S", 0)  # each call asks the database (reuse: test_readiness_shared.py)

    async def scenario(api, tokens, db):
        out = {}
        monkeypatch.setitem(r.STATE, "started", False)
        out["starting"] = await api.get("/api/operations/ready")
        monkeypatch.setitem(r.STATE, "started", True)
        out["ready"] = await api.get("/api/operations/ready")
        monkeypatch.setitem(r.STATE, "draining", True)
        out["draining"] = await api.get("/api/operations/ready")
        monkeypatch.setitem(r.STATE, "draining", False)
        for name, state in (("read_only", ("read_only", "present")), ("no_schema", ("writable", "missing"))):
            async def fake(state=state):
                return state
            monkeypatch.setattr(r, "_database_state", fake)
            out[name] = await api.get("/api/operations/ready")

        async def slow():
            await asyncio.sleep(5)
        monkeypatch.setattr(r, "_database_state", slow)
        monkeypatch.setattr(r, "TIMEOUT", 0.2)
        out["timeout"] = await api.get("/api/operations/ready")
        return out

    out = run(monkeypatch, scenario)
    assert out["ready"].status_code == 200 and out["ready"].json()["checks"] == {
        "started": True, "draining": False, "database": "writable", "schema": "present"}
    for name, check in (("starting", "started"), ("draining", "draining"), ("read_only", "database"),
                        ("no_schema", "schema"), ("timeout", "database")):
        assert out[name].status_code == 503 and out[name].json()["status"] == "not_ready", name
    assert out["timeout"].json()["checks"]["database"] == "timeout"


def test_on_call_status_answers_while_the_business_database_is_down(monkeypatch):
    from core import operations_store as ops

    async def scenario(api, tokens, db):
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        monkeypatch.setattr(ops, "store", store)
        from routes import operations_status
        monkeypatch.setattr(operations_status, "store", store)
        try:
            await store.publish(_snap(ops, [("P1", "database")]))
            off = await api.get("/api/operations/status", headers=auth(TOKEN))
            monkeypatch.setenv("OPS_STATUS_TOKEN", TOKEN)
            wrong = await api.get("/api/operations/status", headers=auth("x" * 32))

            class Down:  # the business database is gone: every collection fails
                def __getattr__(self, name):
                    raise ConnectionError("business database down")

                def __getitem__(self, name):
                    raise ConnectionError("business database down")

            import sys as _sys
            for mod in list(_sys.modules.values()):
                if getattr(mod, "db", None) is db:
                    monkeypatch.setattr(mod, "db", Down())
            up = await api.get("/api/operations/status", headers=auth(TOKEN))
            console = await api.get("/api/operations/snapshot", headers=auth(tokens["admin"]))
            return off, wrong, up, console
        finally:
            await store.close()

    off, wrong, up, console = run(monkeypatch, scenario)
    assert off.status_code == 404 and wrong.status_code == 401
    assert up.status_code == 200 and "no-store" in up.headers["cache-control"]
    body = up.json()
    assert body["open_total"] == 1 and body["open_incidents"][0]["service"] == "database"
    assert body["servers"]["reporting"] == 1 and "alerts" in body
    assert "payload" not in up.text and "host" not in up.text  # no topology
    assert console.status_code >= 500  # the business-database console can't answer; the status path can


def test_acknowledging_needs_an_operator_and_a_note_and_is_recorded(monkeypatch):
    from core import operations_store as ops

    async def scenario(api, tokens, db):
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        from routes import operations, operations_status
        monkeypatch.setattr(operations, "store", store)
        monkeypatch.setattr(operations_status, "store", store)
        from core import ops_operator
        from test_operations_insights import _strong_token
        pwv = ops_operator.password_version((await db.users.find_one({"id": "adm"}))["password_hash"])
        admin = auth(_strong_token(pwv=pwv))  # a current session: generation and password version (#83, #74)
        try:
            await store.publish(_snap(ops, [("P2", "disk")]))
            iid = (await store.read())["incidents"][0]["id"]
            not_operator = await api.post("/api/operations/incidents/acknowledge",
                                          json={"incident_id": iid, "note": "on it"}, headers=admin)
            await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
            no_note = await api.post("/api/operations/incidents/acknowledge", json={"incident_id": iid}, headers=admin)
            blank = await api.post("/api/operations/incidents/acknowledge", json={"incident_id": iid, "note": "     "},
                                   headers=admin)
            stale = await api.post("/api/operations/incidents/acknowledge", json={"incident_id": iid, "note": "on it"},
                                   headers=auth(_strong_token(pwv="not-the-current-password")))
            ok = await api.post("/api/operations/incidents/acknowledge",
                                json={"incident_id": iid, "note": "Sam is clearing logs"}, headers=admin)
            again = await api.post("/api/operations/incidents/acknowledge",
                                   json={"incident_id": iid, "note": "twice"}, headers=admin)
            shown = (await store.read())["incidents"][0]
            history = await api.get(f"/api/operations/incidents/{iid}/actions", headers=admin)
            dealer = await api.get(f"/api/operations/incidents/{iid}/actions", headers=auth(tokens["a"]))
            return not_operator, no_note, blank, stale, ok, again, shown, history, dealer
        finally:
            await store.close()

    not_operator, no_note, blank, stale, ok, again, shown, history, dealer = run(monkeypatch, scenario)
    assert not_operator.status_code == 403 and "operator" in not_operator.json()["detail"]
    assert no_note.status_code == 422 and blank.status_code == 422  # a note of spaces is no note
    assert stale.status_code in (401, 403)  # refused: by the session check (#83) or on the locked row
    assert ok.status_code == 200 and again.status_code == 409
    assert shown["acknowledged_by"] == "admin@example.com" and shown["acknowledged_note"] == "Sam is clearing logs"
    actions = history.json()["actions"]
    assert actions[0]["action"] == "acknowledge" and actions[0]["actor_id"] == "adm" and actions[0]["at"]
    assert dealer.status_code == 403


def test_incidents_page_past_one_hundred(monkeypatch):
    from core import operations_store as ops

    async def scenario(api, tokens, db):
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        from routes import operations_status
        monkeypatch.setattr(operations_status, "store", store)
        try:
            await store.publish(_snap(ops, [("P3", f"provider:P{i}") for i in range(130)]))
            admin = auth(tokens["admin"])
            first = (await api.get("/api/operations/incidents", headers=admin)).json()
            nxt = first["next"]
            second = (await api.get("/api/operations/incidents", headers=admin,
                                    params={"before_seen": nxt["last_seen"], "before_id": nxt["id"]})).json()
            final_id = second["incidents"][-1]["id"]
            # Prior acknowledgements and later actions of a different kind cannot replace the latest note.
            insert = """INSERT INTO ops.actions(incident_id, actor_id, actor_email, action, reason)
                VALUES ($1, 'old', 'old@example.com', $2, 'Other note')"""
            await store.pool.execute(insert, final_id, "acknowledge")
            assert await store.acknowledge(final_id, "adm", "ops@example.com", "Checking the last page")
            await store.pool.execute(insert, final_id, "retire")
            index = await store.pool.fetchval("SELECT pg_get_indexdef('ops.ops_actions_ack'::regclass)")
            assert "(incident_id, id DESC)" in index and "WHERE (action = 'acknowledge'" in index
            reread = (await api.get("/api/operations/incidents", headers=admin,
                                   params={"before_seen": nxt["last_seen"], "before_id": nxt["id"]})).json()
            assert reread["incidents"][-1]["acknowledged_note"] == "Checking the last page"
            assert reread["incidents"][-1]["acknowledged_by"] == "ops@example.com"
            half = await api.get("/api/operations/incidents", headers=admin, params={"before_id": "x"})
            console = await store.read()
            return first, second, half, console
        finally:
            await store.close()

    first, second, half, console = run(monkeypatch, scenario)
    ids = [i["id"] for i in first["incidents"]] + [i["id"] for i in second["incidents"]]
    assert len(first["incidents"]) == 100 and len(second["incidents"]) == 30 and second["next"] is None
    assert len(set(ids)) == 130  # every one, none twice
    assert half.status_code == 422
    assert console["open_total"] == 130 and len(console["incidents"]) == 100  # the console knows it is cut


def test_the_store_refuses_the_business_database_and_a_role_without_grants(monkeypatch):
    import asyncpg
    from core import operations_store as ops

    async def scenario():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", os.environ["DATABASE_URL"])
        try:
            await ops.OperationsStore().publish(_snap(ops, [("P2", "disk")]))
            same = None
        except ops.SchemaOutdated as e:
            same = str(e)
        conn = await asyncpg.connect(dsn)
        await conn.execute("DROP ROLE IF EXISTS ops_reader")
        await conn.execute("CREATE ROLE ops_reader LOGIN PASSWORD 'pw'")
        await conn.execute("GRANT USAGE ON SCHEMA ops TO ops_reader")
        await conn.execute("GRANT SELECT ON ALL TABLES IN SCHEMA ops TO ops_reader")
        await conn.close()
        reader = dsn.replace("postgres:postgres@", "ops_reader:pw@")
        monkeypatch.setenv("OPS_DATABASE_URL", reader)
        store = ops.OperationsStore()
        try:
            await store.publish(_snap(ops, [("P2", "disk")]))
            ungranted = None
        except ops.SchemaOutdated as e:
            ungranted = str(e)
        finally:
            await store.close()
            conn = await asyncpg.connect(dsn)
            await conn.execute("REASSIGN OWNED BY ops_reader TO postgres")
            await conn.execute("DROP OWNED BY ops_reader")
            await conn.execute("DROP ROLE ops_reader")
            await conn.close()
        return same, ungranted

    same, ungranted = asyncio.run(scenario())
    assert same and "business database" in same
    assert ungranted and "can't read and write" in ungranted and "ops.incidents" in ungranted


def test_a_second_process_publishes_to_the_same_store(monkeypatch):
    """Two real server processes: another process publishes its own incident; this one sees both servers and both
    incidents, and the other's identity carries its host, region and version."""
    from core import operations_store as ops

    async def scenario():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        try:
            await store.publish(_snap(ops, [("P2", "disk")]))
            env = {**os.environ, "OPS_DATABASE_URL": dsn, "RAILWAY_REGION": "eu-west", "APP_VERSION": "abc1234",
                   "APP_ENV": os.environ.get("APP_ENV", "test")}
            script = Path(__file__).with_name("ops_publish_once.py")
            done = subprocess.run([sys.executable, str(script)], env=env, cwd=str(script.parents[1]),
                                  capture_output=True, text=True, timeout=60)
            return done, await store.read()
        finally:
            await store.close()

    done, got = asyncio.run(scenario())
    assert done.returncode == 0, done.stderr[-2000:]
    other = done.stdout.strip()
    assert {i["id"] for i in got["instances"]} == {ops.INSTANCE, other}
    assert {i["service"] for i in got["incidents"]} == {"disk", "api"}
    them = next(i for i in got["instances"] if i["id"] == other)["snapshot"]["instance"]
    assert them["region"] == "eu-west" and them["version"] == "abc1234"
