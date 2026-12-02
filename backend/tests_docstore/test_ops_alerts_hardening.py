"""#111: alert replay is ordered (sequence numbers), capped and recorded with who and why; an attempt counts even when
the worker dies mid-send; keys use the operations database's own namespace; every dead-lettered alert is shown; the
schema upgrade is locked, all-or-nothing and checked column by column; and an operator action with an unknown outcome
can be looked up, and repeating it returns its result."""
import asyncio

from test_operations_store import SCHEMA, _fresh_database, _snap, pytestmark  # noqa: F401


class Fake:
    sent: list = []
    fail = False

    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, json, headers):
        Fake.sent.append((headers["Idempotency-Key"], json))
        return type("R", (), {"status_code": 500 if Fake.fail else 200})()


async def _as_schema_4(conn):
    await conn.execute("""ALTER TABLE ops.alert_events DROP COLUMN replayed_at; DROP TABLE ops.operator_actions;
        DELETE FROM ops.meta WHERE key='namespace'; UPDATE ops.meta SET value='4' WHERE key='schema_version'""")


def test_schema_upgrade_is_locked_all_or_nothing_and_checked_by_column(monkeypatch):
    import asyncpg
    from core import operations_store as ops

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        a, b = await asyncpg.connect(dsn), await asyncpg.connect(dsn)
        store, out = ops.OperationsStore(), {}
        try:
            await _as_schema_4(a)
            try:
                await store.connect()
                out["v4 refused"] = False
            except ops.SchemaOutdated as e:
                out["v4 refused"] = "version 4" in str(e)
            try:  # a failure part-way through the upgrade leaves version 4 exactly as it was
                await a.execute(SCHEMA.replace("COMMIT;", "SELECT 1/0;\nCOMMIT;"))
            except asyncpg.DivisionByZeroError:
                await a.execute("ROLLBACK")
            out["rolled back"] = (await a.fetchval("SELECT value FROM ops.meta WHERE key='schema_version'") == "4"
                                  and not await a.fetchval("""SELECT count(*) FROM information_schema.columns
                                      WHERE table_schema='ops' AND column_name='replayed_at'"""))
            await asyncio.gather(a.execute(SCHEMA), b.execute(SCHEMA))  # two upgrades at once: the lock serialises
            namespace = await a.fetchval("SELECT value FROM ops.meta WHERE key='namespace'")
            await a.execute(SCHEMA)  # again: nothing changes, the namespace stays
            out["upgraded"] = (await a.fetchval("SELECT value FROM ops.meta WHERE key='schema_version'") == "5"
                               and await a.fetchval("SELECT value FROM ops.meta WHERE key='namespace'") == namespace)
            await store.publish(_snap(ops, [("P2", "disk")]))
            out["used"] = await a.fetchval("SELECT count(*) FROM ops.incidents") == 1
            await a.execute("ALTER TABLE ops.alert_events DROP COLUMN replayed_at")  # says 5, isn't
            out["column checked"] = "ops.alert_events.replayed_at" in (await ops._schema_problem(a) or "")
        finally:
            await store.close()
            await a.close()
            await b.close()
        return out

    assert asyncio.run(run()) == {"v4 refused": True, "rolled back": True, "upgraded": True, "used": True,
                                  "column checked": True}


def test_replay_is_ordered_capped_recorded_and_attempts_count_at_claim(monkeypatch):
    import asyncpg
    from core import operations_store as ops
    from core import ops_outbox

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store, out = ops.OperationsStore(), {}
        Fake.sent.clear()
        try:
            for i in range(3):
                await store.publish(_snap(ops, [("P2", f"provider:R{i}")]))
            await store.connect()
            namespace = await conn.fetchval("SELECT value FROM ops.meta WHERE key='namespace'")
            # A worker claims and dies mid-send: the attempt still counts, and enough of them dead-letter the event.
            await conn.execute(f"""UPDATE ops.alert_events SET claim_token='crashed', attempts={ops_outbox.MAX_ATTEMPTS},
                next_attempt=now()-interval '1 second'""")
            got = await ops_outbox.dispatch(store.pool, "https://a.example", "t", client=Fake)
            out["crashes dead-letter"] = got == {"sent": 0, "failed": 0, "untried": 0} and not Fake.sent
            health = await ops_outbox.health(conn)
            out["all dead shown"] = health["dead"] == 3 and health["oldest_dead_seconds"] is not None
            # Replay: capped, oldest first, recorded with who and why, marked replayed; the same action again
            # returns its result instead of replaying more.
            queued = await store.replay_failed_alerts("op-1", "Webhook fixed at 10:00", 2, "act-replay-1")
            again = await store.replay_failed_alerts("op-1", "Webhook fixed at 10:00", 2, "act-replay-1")
            out["capped and idempotent"] = (queued, again) == (2, 2)
            out["recorded"] = await store.operator_action("act-replay-1")
            await ops_outbox.dispatch(store.pool, "https://a.example", "t", client=Fake)
            out["claimed counts"] = await conn.fetchval("SELECT max(attempts) FROM ops.alert_events WHERE sent_at IS NOT NULL")
            key, body = Fake.sent[0]
            out["payload"] = (body["replayed"], isinstance(body["sequence"], int), "occurred_at" in body,
                              key.startswith(f"ops-{namespace}-"))
            out["oldest first"] = [b["sequence"] for _, b in Fake.sent] == sorted(b["sequence"] for _, b in Fake.sent)
        finally:
            await store.close()
            await conn.close()
        return out

    out = asyncio.run(run())
    assert out["crashes dead-letter"] and out["all dead shown"] and out["capped and idempotent"]
    assert out["recorded"]["kind"] == "replay_alerts" and out["recorded"]["result"] == {"queued": 2, "limit": 2}
    assert out["claimed counts"] == 1  # replay reset it; the successful send's claim is the one attempt
    assert out["payload"] == (True, True, True, True) and out["oldest first"]


def test_a_retirement_repeated_with_its_action_id_returns_its_result(monkeypatch):
    import json
    from datetime import timedelta

    import asyncpg
    from core import operations_store as ops

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        try:
            gone = ops.STARTED - timedelta(minutes=5)
            await conn.execute("INSERT INTO ops.snapshots VALUES('far',$1,$2::jsonb)", gone,
                               json.dumps({"instance": {"id": "far", "host": "elsewhere", "pid": 2, "started_at": "x"}}))
            await conn.execute("""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                VALUES('far-api','far','api','P2','m',$1,$1)""", gone)
            unknown = await store.operator_action("act-retire-1")
            first = await store.retire_servers(["far"], "op-1", "Replaced in the release", action_id="act-retire-1")
            repeat = await store.retire_servers(["far"], "op-1", "Replaced in the release", action_id="act-retire-1")
            other = await store.retire_servers(["far"], "op-1", "Replaced in the release", action_id="act-retire-2")
            looked_up = await store.operator_action("act-retire-1")
        finally:
            await store.close()
            await conn.close()
        return unknown, first, repeat, other, looked_up

    unknown, first, repeat, other, looked_up = asyncio.run(run())
    assert unknown is None and first == repeat == 1  # the repeat answers with the recorded result
    assert other is None  # a new action on a server with nothing open is still refused
    assert looked_up["kind"] == "retire" and looked_up["result"] == {"closed": 1, "instances": ["far"]}
