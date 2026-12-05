"""The #38 foundation re-review: readiness proves the role can write and doesn't miss a drain that starts while it
checks; the operations store says whether it shares a server with the business database, needs verified TLS in
production, checks schema access and the version it can read, and re-checks them periodically."""
import asyncio
import os

import pytest

from test_api_core import URL, run
from test_operations_store import _fresh_database, _snap

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_ready_proves_a_write_and_rechecks_a_drain(monkeypatch):
    from core import ops_readiness as r
    monkeypatch.setattr(r, "CACHE_S", 0)  # each check asks the database (reuse: test_readiness_shared.py)

    async def scenario(api, tokens, db):
        monkeypatch.setitem(r.STATE, "started", True)
        writable = await r.check()
        real = r._database_state

        async def drain_starts_meanwhile():
            r.STATE["draining"] = True
            return await real()

        monkeypatch.setattr(r, "_database_state", drain_starts_meanwhile)
        drained = await r.check()
        r.STATE["draining"] = False
        return writable, drained

    writable, drained = run(monkeypatch, scenario)
    assert writable["ready"] and writable["checks"]["database"] == "writable"  # the guarded write went through
    assert not drained["ready"] and drained["checks"]["draining"] is True


def test_the_store_reports_sharing_a_server_and_needs_tls_in_production(monkeypatch):
    from core import operations_store as ops

    async def scenario():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        try:
            await store.publish(_snap(ops, [("P2", "disk")]))
            independence = (await store.read())["independence"]
        finally:
            await store.close()
        monkeypatch.setenv("APP_ENV", "production")
        try:
            await ops.OperationsStore().connect()
            tls = None
        except ops.SchemaOutdated as e:
            tls = str(e)
        return independence, tls

    independence, tls = asyncio.run(scenario())
    assert independence == "same_server"  # a separate database, but on the business database's server: reported
    assert tls and "sslmode=verify-full" in tls


def test_schema_access_is_checked_and_rechecked(monkeypatch):
    import asyncpg
    from core import operations_store as ops

    async def scenario():
        dsn = await _fresh_database()
        conn = await asyncpg.connect(dsn)
        await conn.execute("DROP ROLE IF EXISTS ops_nouse")
        await conn.execute("CREATE ROLE ops_nouse LOGIN PASSWORD 'pw'")
        await conn.close()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn.replace("postgres:postgres@", "ops_nouse:pw@"))
        try:
            await ops.OperationsStore().connect()
            no_usage = None
        except ops.SchemaOutdated as e:
            no_usage = str(e)

        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        store = ops.OperationsStore()
        try:
            await store.connect()  # fine now
            conn = await asyncpg.connect(dsn)
            await conn.execute("UPDATE ops.meta SET value='3' WHERE key='schema_version'")  # rolled back
            await conn.close()
            store.schema_checked_at = float("-inf")  # SCHEMA_RECHECK_S later
            try:
                await store.connect()
                rechecked = None
            except ops.SchemaOutdated as e:
                rechecked = str(e)
        finally:
            await store.close()
            conn = await asyncpg.connect(dsn)
            await conn.execute("DROP OWNED BY ops_nouse")
            await conn.execute("DROP ROLE ops_nouse")
            await conn.close()
        return no_usage, rechecked

    no_usage, rechecked = asyncio.run(scenario())
    assert no_usage and "USAGE ON SCHEMA ops" in no_usage
    assert rechecked and "version 3" in rechecked  # not cached forever after the first success
    assert os.environ.get("APP_ENV") != "production"
