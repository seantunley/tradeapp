"""The operations store against real PostgreSQL: a restarted server retires the one it replaced, a server that
stopped reporting elsewhere raises a P3, and an operator can retire it (but never one that is still reporting)."""
import asyncio
import json
import os
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest

pytestmark = pytest.mark.skipif(not os.getenv("DATABASE_URL"), reason="needs PostgreSQL (DATABASE_URL)")

SCHEMA = (Path(__file__).resolve().parents[1] / "operations_schema.sql").read_text()


def _dsn(name: str) -> str:
    parts = urlsplit(os.environ["DATABASE_URL"])
    return urlunsplit(parts._replace(path="/" + name))


async def _fresh_database() -> str:
    """A database of its own (named after the test database, so parallel runs never share one), so the test never
    touches a real operations store."""
    import asyncpg
    name = "ops_store_" + "".join(ch for ch in urlsplit(os.environ["DATABASE_URL"]).path.strip("/") if ch.isalnum() or ch == "_")
    admin = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        await admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        await admin.execute(f'CREATE DATABASE "{name}"')
    finally:
        await admin.close()
    dsn = _dsn(name)
    conn = await asyncpg.connect(dsn)
    try:
        await conn.execute(SCHEMA)
    finally:
        await conn.close()
    return dsn


def test_replaced_and_retired_instances(monkeypatch):
    import asyncpg
    from core import operations_store as ops

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        try:
            gone = ops.STARTED - timedelta(minutes=5)
            same_host = {"instance": {"id": "old", "host": ops.IDENTITY["host"], "pid": 1, "started_at": "x"}}
            elsewhere = {"instance": {"id": "far", "host": "another-machine", "pid": 2, "started_at": "x"}}
            for instance, payload in (("old", same_host), ("far", elsewhere), ("legacy", {})):
                await conn.execute("INSERT INTO ops.snapshots VALUES($1,$2,$3::jsonb)", instance, gone, json.dumps(payload))
            for instance, service in (("old", "api"), ("old", "heartbeat"), ("far", "api")):
                await conn.execute("""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                    VALUES($1,$2,$3,'P2','m',$4,$4)""", instance + "-" + service, instance, service, gone)

            await store.publish({"instance": ops.IDENTITY, "incidents": [], "services": []})

            snaps = {r["instance"] for r in await conn.fetch("SELECT instance FROM ops.snapshots")}
            assert snaps == {ops.INSTANCE, "far", "legacy"}  # the replaced one on this machine is retired
            open_ = {(r["instance"], r["service"]): r["severity"] for r in await conn.fetch(
                "SELECT instance, service, severity FROM ops.incidents WHERE resolved_at IS NULL")}
            assert open_ == {("far", "api"): "P2", ("far", "heartbeat"): "P3", ("legacy", "heartbeat"): "P3"}
            actions = await conn.fetch("SELECT incident_id, actor_id, action, reason FROM ops.actions ORDER BY 1")
            assert [(a["incident_id"], a["actor_id"], a["action"]) for a in actions] == [
                ("old-api", "system", "replaced"), ("old-heartbeat", "system", "replaced")]
            assert ops.INSTANCE[:6] in actions[0]["reason"]

            # The operator retires the server that stopped elsewhere: everything it raised closes, with the reason.
            far_heartbeat = await conn.fetchval("SELECT id FROM ops.incidents WHERE instance='far' AND service='heartbeat'")
            assert await store.retire_instance(far_heartbeat, "admin-1", "Container replaced in the 14:00 release") == 2
            assert not await conn.fetchval("SELECT count(*) FROM ops.snapshots WHERE instance='far'")
            assert not await conn.fetchval("SELECT count(*) FROM ops.incidents WHERE instance='far' AND resolved_at IS NULL")
            assert await conn.fetchval("SELECT count(*) FROM ops.actions WHERE action='retire_instance' AND actor_id='admin-1'") == 2
            assert await store.retire_instance(far_heartbeat, "admin-1", "again") == 0  # already closed

            # A server that is still reporting cannot be retired.
            await conn.execute("""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                VALUES('mine',$1,'api','P2','m',now(),now())""", ops.INSTANCE)
            assert await store.retire_instance("mine", "admin-1", "not really gone") == 0
            assert await conn.fetchval("SELECT resolved_at FROM ops.incidents WHERE id='mine'") is None
        finally:
            await store.close()
            await conn.close()

    asyncio.run(run())
