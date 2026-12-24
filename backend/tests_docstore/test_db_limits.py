"""#105: no database wait is unbounded. Statements, lock waits and pool waits have limits, each answered with a 503
the app can retry; a burst of requests beyond the server's limit is told to retry instead of queueing; and every
table a transaction writes is created at start-up, not under load."""
import asyncio

import asyncpg
import pytest
from test_api_core import URL, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from tx_inventory import collections_in_transactions


def test_start_up_creates_every_table_a_transaction_writes():
    from core.startup import TX_COLLECTIONS
    missing = set(collections_in_transactions()) - set(TX_COLLECTIONS)
    assert not missing, f"add to core.startup.TX_COLLECTIONS: {sorted(missing)}"


def test_statement_lock_and_pool_waits_are_bounded(monkeypatch):
    import docstore
    from core import ops_telemetry
    meter = ops_telemetry.DatabaseMeter()
    monkeypatch.setattr(ops_telemetry, "database", meter)
    monkeypatch.setenv("DB_POOL_SIZE", "2")
    monkeypatch.setenv("DB_STATEMENT_TIMEOUT_MS", "300")
    monkeypatch.setenv("DB_LOCK_TIMEOUT_MS", "100")  # under the statement limit, so the lock limit is what fires
    monkeypatch.setattr(docstore, "ACQUIRE_TIMEOUT", 0.2)

    async def scenario():
        client = docstore.AsyncIOMotorClient(URL)
        pool = await client._pool.get()
        out = {}
        try:
            async with docstore._pooled(pool) as a, docstore._pooled(pool) as b:
                try:
                    await a.execute("SELECT pg_sleep(2)")
                except asyncpg.exceptions.QueryCanceledError:
                    out["statement"] = "cancelled"
                await a.execute("SELECT pg_advisory_lock(42)")
                try:
                    await b.execute("SELECT pg_advisory_lock(42)")
                except asyncpg.exceptions.LockNotAvailableError:
                    out["lock"] = "refused"
                try:  # both connections are held: the third wait is bounded too
                    async with docstore._pooled(pool):
                        pass
                except docstore.PoolTimeout:
                    out["pool"] = "busy"
                with pytest.raises(docstore.PoolTimeout):
                    await docstore._checkout(pool, table=True)
                async with a.transaction():  # DDL lifts the limits for itself
                    await a.execute(docstore.UNBOUNDED)
                    await a.execute("SELECT pg_sleep(0.4)")
                    out["unbounded"] = "ran"
        finally:
            await pool.close()
        return out

    assert asyncio.run(scenario()) == {"statement": "cancelled", "lock": "refused", "pool": "busy", "unbounded": "ran"}
    rows = {r["call"]: r for r in meter.summary()["rows"]}
    assert rows["connect"]["attempts"] == 2
    assert rows["acquire"]["attempts"] == 3 and rows["acquire"]["timeouts"] == 1
    assert rows["table_acquire"]["timeouts"] == 1
    assert rows["query"]["query_cancelled"] == rows["query"]["lock_unavailable"] == 1
    assert rows["query"]["max_ms"] >= 300


def test_busy_database_and_request_bursts_get_a_503(monkeypatch):
    import docstore
    import server

    async def slow():
        await asyncio.sleep(0.5)
        return {"ok": True}

    async def busy():
        raise docstore.PoolTimeout("test")

    server.app.add_api_route("/api/test-only/slow-105", slow)
    server.app.add_api_route("/api/test-only/busy-105", busy)
    monkeypatch.setattr(server, "MAX_CONCURRENT_REQUESTS", 1)
    monkeypatch.setattr(server, "ADMISSION_WAIT", 0.1)
    monkeypatch.setattr(server, "_ADMISSION", {})

    async def scenario(api, tokens, db):
        db_busy = await api.get("/api/test-only/busy-105")
        burst = await asyncio.gather(*(api.get("/api/test-only/slow-105") for _ in range(3)))
        ready = await api.get("/api/operations/live")
        refused = [r.json().get("code") for r in burst if r.status_code == 503]
        return db_busy, sorted(r.status_code for r in burst), ready.status_code, refused

    db_busy, burst, live, refused = run(monkeypatch, scenario)
    assert db_busy.status_code == 503 and db_busy.headers["retry-after"] == "5"
    # #1023 review: only a request turned away before any handler ran says so; a timeout mid-request may have stored
    # something, so the app never sends that again on its own.
    assert "code" not in db_busy.json() and refused == ["NOT_ADMITTED", "NOT_ADMITTED"]
    assert burst == [200, 503, 503]  # one at a time; the others told to retry
    assert live == 200  # liveness is never held back


def test_a_kept_statement_is_planned_for_its_own_values(monkeypatch):
    import docstore

    async def scenario():
        client = docstore.AsyncIOMotorClient(URL)
        try:
            async with docstore._pooled(await client._pool.get()) as conn:
                sql = "SELECT count(*) FROM pg_class WHERE relname = $1::text"
                for i in range(9):  # Postgres considers one plan for all values from the sixth call
                    await conn.fetchval(sql, f"t{i}")
                return {**await conn.fetchrow(
                    "SELECT custom_plans, generic_plans FROM pg_prepared_statements WHERE statement = $1", sql),
                    "page_cost": await conn.fetchval("SHOW random_page_cost")}
        finally:
            await docstore.close_loop_pools()

    assert asyncio.run(scenario()) == {"custom_plans": 9, "generic_plans": 0, "page_cost": "1.1"}
    for name in ("DB_STATEMENT_TIMEOUT_MS", "DB_LOCK_TIMEOUT_MS", "DB_IDLE_TX_TIMEOUT_MS"):
        monkeypatch.setenv(name, "")
    assert docstore._limits() == {"server_settings": {}}  # a pooler that refuses start-up settings gets none


@pytest.mark.parametrize("value, sent", [("", None), ("0", "0"), ("1500", "1500")])
def test_limits_can_be_off_or_left_to_the_role(monkeypatch, value, sent):
    import docstore
    monkeypatch.setenv("DB_STATEMENT_TIMEOUT_MS", value)
    assert docstore._limits()["server_settings"].get("statement_timeout") == sent
