"""The operations store against real PostgreSQL: a restarted server retires the one it replaced, a server that
stopped reporting elsewhere raises a P3, and an operator can retire it (but never one that is still reporting)."""
import asyncio
import json
import os
from datetime import datetime, timedelta, timezone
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


def _snap(ops, incidents=(), cleared=()):
    return {"instance": ops.IDENTITY, "services": [], "cleared": list(cleared),
            "incidents": [{"severity": sev, "service": svc, "message": "m"} for sev, svc in incidents]}


async def _events(conn, incident_id=None):
    rows = await conn.fetch("SELECT incident_id, kind, severity FROM ops.alert_events ORDER BY id")
    return [(r["kind"], r["severity"]) for r in rows if incident_id in (None, r["incident_id"])]


def test_replaced_servers_hand_over_and_only_an_operator_retires(monkeypatch):
    """A server replaced on the same machine hands its open incidents over (closing them would hide an outage); a
    server that stopped elsewhere raises a P3 that stays until retired; retiring is all or nothing."""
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
            for instance, payload in (("old", same_host), ("far", elsewhere)):
                await conn.execute("INSERT INTO ops.snapshots VALUES($1,$2,$3::jsonb)", instance, gone, json.dumps(payload))
            await conn.execute("""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                VALUES('old-api','old','api','P2','m',$1,$1)""", gone)
            await store.publish(_snap(ops))
            out = {"handed": await conn.fetchval("SELECT handed_over_at IS NOT NULL AND resolved_at IS NULL "
                                                 "FROM ops.incidents WHERE id='old-api'"),
                   "far heartbeat": await conn.fetchval("SELECT severity FROM ops.incidents WHERE instance='far' "
                                                        "AND service='heartbeat' AND resolved_at IS NULL")}
            await conn.execute("UPDATE ops.snapshots SET observed_at=now()-interval '3 hours' WHERE instance='far'")
            await store.publish(_snap(ops))
            out["still there after hours"] = await conn.fetchval("SELECT count(*) FROM ops.incidents WHERE instance='far' "
                                                                 "AND resolved_at IS NULL")
            out["mixed list refused"] = await store.retire_servers(["far", ops.INSTANCE], "admin-1", "release")
            out["retired"] = await store.retire_servers(["far"], "admin-1", "Container replaced in the 14:00 release")
            out["retired event"] = (await _events(conn))[-1]
            out["again"] = await store.retire_servers(["far"], "admin-1", "again")
            return out
        finally:
            await store.close()
            await conn.close()

    out = asyncio.run(run())
    assert out["handed"] and out["far heartbeat"] == "P3" and out["still there after hours"] == 1
    assert out["mixed list refused"] is None and out["retired"] == 1 and out["retired event"] == ("retired", "P3")
    assert out["again"] is None


def test_job_recovery_is_scoped_and_legacy_groups_require_every_named_job(monkeypatch):
    import asyncpg
    from core import operations_store as ops, ops_lifecycle as lifecycle

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        try:
            # A pass finishes after sampling but before the failing snapshot gets the lock.
            sample = datetime.now(timezone.utc) - timedelta(seconds=10)
            success = (sample + timedelta(seconds=2)).isoformat()
            failing = _snap(ops, [("P2", "job:billing"), ("P2", "job:other")])
            await store.publish({**failing, "observed_at": sample.isoformat()})
            await store.publish({**failing, "observed_at": (sample + timedelta(seconds=1)).isoformat()})
            message = "Worker failed or last check incomplete: billing (LagoError: HTTP 404), other (Timeout)"
            await lifecycle.raise_(conn, ops.INSTANCE, {"service": "background_jobs", "severity": "P2", "message": message})
            snap = _snap(ops, cleared=["job:billing"])
            snap["jobs"] = [{"id": "billing", "health": "healthy", "last_success": success}]
            await store.publish(snap)
            remaining = await conn.fetch("SELECT service FROM ops.incidents WHERE resolved_at IS NULL")
            assert {r["service"] for r in remaining} == {"job:other", "background_jobs"}
            snap["cleared"].append("job:other")
            snap["jobs"][0]["last_success"] = datetime.now(timezone.utc).isoformat()
            snap["jobs"].append({"id": "other", "health": "healthy", "last_success": datetime.now(timezone.utc).isoformat()})
            await store.publish(snap)
            assert not await conn.fetchval("SELECT count(*) FROM ops.incidents WHERE resolved_at IS NULL")
            assert not lifecycle._job_names("background_jobs", message + ", incomplete")
        finally:
            await store.close()
            await conn.close()

    asyncio.run(run())


def test_job_handover_recovers_on_the_only_replacement_without_clearing_live_peers(monkeypatch):
    import asyncpg
    from core import operations_store as ops, ops_lifecycle as lifecycle

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()

        async def report():
            snap = _snap(ops, cleared=["job:billing"])
            snap["jobs"] = [{"id": "billing", "health": "healthy", "last_success": success},
                            {"id": "other", "health": "unknown"}]
            await store.publish(snap)

        async def unresolved():
            return set(await conn.fetchval("SELECT array_agg(service) FROM ops.incidents WHERE resolved_at IS NULL"))

        try:
            old = "Worker failed or last check incomplete: billing (LagoError: HTTP 404)"
            for key in ("background_jobs", "job:billing", "job:other", "disk"):
                await lifecycle.raise_(conn, "previous", {"severity": "P2", "service": key, "message": old}, "old-host")
            await conn.execute("UPDATE ops.incidents SET acknowledged_at=now() WHERE service='background_jobs'")
            success = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
            await lifecycle.hand_over(conn, ["previous"], "system", "release")
            await report()
            assert len(await unresolved()) == 4  # pre-handover success
            await conn.execute("INSERT INTO ops.snapshots(instance, observed_at, payload) VALUES('peer',now(),'{}')")
            success = datetime.now(timezone.utc).isoformat()
            await report()
            assert len(await unresolved()) == 4  # ambiguous ownership
            await conn.execute("DELETE FROM ops.snapshots WHERE instance='peer'")
            await report()
            await report()
            assert await unresolved() == {"job:other", "disk"}
            assert await conn.fetchval("SELECT acknowledged_at IS NOT NULL FROM ops.incidents WHERE service='background_jobs'")
            assert (await _events(conn)).count(("resolved", "P2")) == 2
            await lifecycle.raise_(conn, "live", {"severity": "P2", "service": "job:billing", "message": "failed"}, "other")
            success = datetime.now(timezone.utc).isoformat()
            await report()
            assert "job:billing" in await unresolved()  # no handover
            await lifecycle.hand_over(conn, ["live"], "system", "replaced", successor="named")
            success = datetime.now(timezone.utc).isoformat()
            await report()
            assert "job:billing" in await unresolved()  # a different server owns recovery
        finally:
            await store.close()
            await conn.close()

    asyncio.run(run())


def test_a_release_on_another_machine_closes_or_continues_what_was_handed_over(monkeypatch):
    """M40 of #1499: every release moves the server to another machine, and a slow-API, disk or connections incident
    that was open then never closed. The only server left may now close it on good readings taken after the hand-over,
    or go on with it if it still fails. Not with another server reporting, nor after a crash."""
    import asyncpg
    from core import operations_store as ops, ops_lifecycle as lifecycle

    async def go():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        rest = ["api", "disk", "database_pool"]

        async def left(ago, *services, handed=True):
            for service in services:
                await lifecycle.raise_(conn, "old", {"service": service, "severity": "P2", "message": "slow"}, "machine-a",
                                       datetime.now(timezone.utc) - timedelta(hours=1))
            if handed:
                await lifecycle.hand_over(conn, ["old"], "system", "Server shut down (restart or release)")
                await conn.execute("UPDATE ops.incidents SET handed_over_at=now()-$1::interval WHERE instance='old'",
                                   timedelta(minutes=ago))

        async def still_open():
            return sorted(r["service"] for r in await conn.fetch("SELECT service FROM ops.incidents WHERE resolved_at IS NULL"))
        try:
            await left(1, *rest)
            await store.publish(_snap(ops, cleared=rest))
            assert await still_open() == sorted(rest)  # just released: these readings may be from before
            await conn.execute("UPDATE ops.incidents SET handed_over_at=now()-interval '6 minutes'")
            await conn.execute("INSERT INTO ops.snapshots VALUES('other',now(),$1::jsonb)",
                               json.dumps({"instance": {"id": "other", "host": "machine-c"}}))
            await store.publish(_snap(ops, cleared=rest))
            assert await still_open() == sorted(rest)  # another server reports: whose successor is this?
            await conn.execute("DELETE FROM ops.snapshots WHERE instance='other'")
            await store.publish(_snap(ops, cleared=["api"]))
            assert await still_open() == ["database_pool", "disk"]  # only what was read as good
            await store.publish(_snap(ops, cleared=rest))
            assert await still_open() == []
            assert (await _events(conn))[-1] == ("resolved", "P2")
            # Still failing after the release: the same incident goes on, with no second alert.
            await conn.execute("UPDATE ops.incidents SET resolved_at=now()-interval '1 hour'")
            await left(1, "api")
            before = len(await _events(conn))
            await store.publish(_snap(ops, [("P2", "api")]))
            row = await conn.fetchrow("SELECT count(*) AS n, min(instance) AS instance FROM ops.incidents WHERE resolved_at IS NULL")
            assert (row["n"], row["instance"]) == (1, ops.INSTANCE) and len(await _events(conn)) == before
            # A crash: nothing was handed over, so good readings elsewhere close nothing.
            await conn.execute("UPDATE ops.incidents SET resolved_at=now()-interval '1 hour' WHERE resolved_at IS NULL")
            await left(9, "api", handed=False)
            await store.publish(_snap(ops, cleared=["api"]))
            assert await still_open() == ["api"]
        finally:
            await store.close()
            await conn.close()
    asyncio.run(go())


def test_incident_lifecycle_and_alert_events(monkeypatch):
    """Every change becomes an event; a problem back worse within 15 minutes is sent; unknown closes nothing; a
    shutdown during an outage hands over and the next server adopts it without a second page."""
    import asyncpg
    from core import operations_store as ops

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        out = {}
        try:
            await store.publish(_snap(ops, [("P2", "database")]))
            db_id = await conn.fetchval("SELECT id FROM ops.incidents WHERE service='database'")
            await store.publish(_snap(ops))                                       # no reading: unknown
            out["unknown keeps it open"] = await conn.fetchval("SELECT resolved_at IS NULL AND unconfirmed_since IS NOT NULL "
                                                               "FROM ops.incidents WHERE id=$1", db_id)
            await store.publish(_snap(ops, [("P1", "database")]))                 # worse while open
            await store.publish(_snap(ops, cleared=["database"]))                 # confirmed recovered
            await store.publish(_snap(ops, [("P1", "database")]))                 # back, worse than P2, within 15 min
            out["database events"] = await _events(conn, db_id)

            # A shutdown during an outage: handed over; the next server's same problem adopts it, no new page.
            await store.publish(_snap(ops, [("P2", "api")]))
            api_id = await conn.fetchval("SELECT id FROM ops.incidents WHERE service='api' AND resolved_at IS NULL")
            await store.retire()
            out["handed over"] = await conn.fetchval("SELECT handed_over_at IS NOT NULL FROM ops.incidents WHERE id=$1", api_id)
            monkeypatch.setattr(ops, "INSTANCE", "next-server")               # its successor on the same machine
            monkeypatch.setattr(ops, "STARTED", datetime.now(timezone.utc) + timedelta(seconds=1))  # starts after it
            await store.publish(_snap(ops, [("P2", "api")]))
            out["adopted"] = await conn.fetchval("SELECT instance FROM ops.incidents WHERE id=$1 AND resolved_at IS NULL", api_id)
            out["api events"] = await _events(conn, api_id)
            await store.publish(_snap(ops, cleared=["api"]))
            out["api closed"] = (await _events(conn, api_id))[-1]
        finally:
            await store.close()
            await conn.close()
        return out

    out = asyncio.run(run())
    assert out["unknown keeps it open"]
    assert out["database events"] == [("opened", "P2"), ("escalated", "P1"), ("resolved", "P1"), ("reopened", "P1")]
    assert out["handed over"] and out["adopted"] == "next-server"
    assert out["api events"] == [("opened", "P2")] and out["api closed"] == ("resolved", "P2")


def test_alert_delivery_is_leased_retried_dead_lettered_and_never_double_marked(monkeypatch):
    import asyncpg
    from core import ops_outbox
    from core import operations_store as ops

    sent, fail = [], {"on": False}

    class Fake:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json, headers):
            sent.append((headers["Idempotency-Key"], json["event"], json["severity"]))
            return type("R", (), {"status_code": 500 if fail["on"] else 200})()

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        out = {}
        try:
            await store.publish(_snap(ops, [("P2", "disk"), ("P1", "database")]))
            await store.connect()
            out["first"] = await ops_outbox.dispatch(store.pool, "https://alerts.example", "t", client=Fake)
            out["order"] = [s[2] for s in sent]
            out["keys unique"] = len({s[0] for s in sent}) == 2
            await store.publish(_snap(ops, cleared=["disk"]))                     # "resolved" is sent too
            fail["on"] = True
            out["failing"] = await ops_outbox.dispatch(store.pool, "https://alerts.example", "t", client=Fake)
            out["backed off"] = await conn.fetchval("SELECT next_attempt > now() + interval '20 seconds' "
                                                    "FROM ops.alert_events WHERE kind='resolved'")
            await conn.execute("UPDATE ops.alert_events SET attempts=12, next_attempt=now() WHERE kind='resolved'")
            await ops_outbox.dispatch(store.pool, "https://alerts.example", "t", client=Fake)
            out["dead"] = await conn.fetchval("SELECT dead_at IS NOT NULL FROM ops.alert_events WHERE kind='resolved'")
            # A worker that claimed an event and died: another can't mark it with a different claim, and it is sent
            # again once the lease ends, with the same key.
            fail["on"] = False
            await store.publish(_snap(ops, [("P2", "certificates")]))
            await conn.execute("""UPDATE ops.alert_events SET claim_token='crashed', attempts=1,
                next_attempt=now()-interval '1 second' WHERE kind='opened' AND service='certificates'""")
            again = await ops_outbox.dispatch(store.pool, "https://alerts.example", "t", client=Fake)
            out["resent after lease"] = again["sent"] == 1
            out["health"] = await ops_outbox.health(conn)
        finally:
            await store.close()
            await conn.close()
        return out

    out = asyncio.run(run())
    assert out["first"] == {"sent": 2, "failed": 0, "untried": 0} and out["order"] == ["P1", "P2"] and out["keys unique"]
    assert out["failing"]["failed"] == 1 and out["backed off"] and out["dead"]
    assert out["resent after lease"] and out["health"]["dead"] == 1 and out["health"]["pending"] == 0


def test_capacity_against_the_expected_number_of_servers(monkeypatch):
    import asyncpg
    from core import operations_store as ops

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        monkeypatch.setenv("OPS_EXPECTED_INSTANCES", "3")
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        try:
            await store.publish(_snap(ops))
            short = await conn.fetchrow("SELECT severity, message FROM ops.incidents WHERE service='capacity'")
            for i in (1, 2):
                await conn.execute("INSERT INTO ops.snapshots VALUES($1, now(), '{}')", f"peer{i}")
            await store.publish(_snap(ops))
            whole = await conn.fetchval("SELECT resolved_at IS NOT NULL FROM ops.incidents WHERE service='capacity'")
            return short, whole
        finally:
            await store.close()
            await conn.close()

    short, whole = asyncio.run(run())
    assert short["severity"] == "P1" and short["message"] == "1 of 3 expected servers are reporting" and whole


def test_alerts_with_nowhere_to_go_are_not_kept_for_ever_or_sent_as_new_later(monkeypatch):
    """L48: without a webhook (it is optional) every opened and resolved event was kept, and the first run with one
    sent the whole history. With a webhook set, an undelivered event is still never dropped."""
    import asyncpg
    from core import operations_store as ops
    kinds = ("old", "recent", "sent", "dead")

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        for name in ("OPS_ALERT_WEBHOOK_URL", "OPS_ALERT_WEBHOOK_TOKEN", "OPS_EXPECTED_INSTANCES"):
            monkeypatch.delenv(name, raising=False)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        out = {}
        try:
            await store.publish(_snap(ops, [("P2", "api")]))
            incident = await conn.fetchval("SELECT id FROM ops.incidents")

            async def left(configured):
                await conn.execute("DELETE FROM ops.alert_events")
                for kind, days in (("old", 3), ("recent", 1), ("sent", 3), ("dead", 3)):
                    await conn.execute("""INSERT INTO ops.alert_events(incident_id,kind,severity,service,instance,message,created_at,sent_at,dead_at)
                        VALUES($1,'opened','P2','api','i',$2,now()-$3*interval '1 day',CASE WHEN $2='sent' THEN now() END,
                               CASE WHEN $2='dead' THEN now() END)""", incident, kind, days)
                if configured:
                    monkeypatch.setenv("OPS_ALERT_WEBHOOK_URL", "https://hooks.example/x")
                    monkeypatch.setenv("OPS_ALERT_WEBHOOK_TOKEN", "test-only")
                store.pruned_at = float("-inf")  # retention runs with the next report
                await store.publish(_snap(ops, [("P2", "api")]))
                return {r["message"] for r in await conn.fetch("SELECT message FROM ops.alert_events") if r["message"] in kinds}
            out["unset"], out["set"] = await left(False), await left(True)
            return out
        finally:
            await store.close()
            await conn.close()

    out = asyncio.run(run())
    assert out["unset"] == {"recent", "sent", "dead"} and out["set"] == set(kinds)


def test_history_is_exact_merged_and_marks_partial_buckets(monkeypatch):
    """Two servers' complete minutes: counts add up exactly, p95 is the percentile of the merged requests (not an
    average of minutes), a server that reported half a bucket shows coverage 0.5, and rows in the old format
    (rolling snapshots) are ignored."""
    import time

    import asyncpg
    from core import operations_store as ops
    from core.ops_telemetry import _bucket

    def minute(m, requests, fast, slow_ms, errors):
        return {"minute": m, "started_at": "x", "requests": requests, "errors": errors, "client_errors": 0,
                "hist": {str(_bucket(10)): fast, str(_bucket(slow_ms)): requests - fast}}

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        try:
            m0 = int(time.time() // 60) - 20
            m0 -= m0 % 2  # the start of a two-minute bucket (buckets are aligned to 2000-01-01)
            await store.publish({"instance": ops.IDENTITY, "incidents": [], "services": []},
                                [minute(m0, 50, 45, 1000, 1), minute(m0 + 1, 50, 45, 1000, 1)])
            assert store.written_through == m0 + 1
            await conn.execute("INSERT INTO ops.history VALUES('b', to_timestamp($1::bigint*60), $2::jsonb)",
                               m0, json.dumps(minute(m0, 100, 0, 2000, 0)))
            await conn.execute("INSERT INTO ops.history VALUES('b', to_timestamp($1::bigint*60), $2::jsonb)",
                               m0 + 1, json.dumps({"api": {"requests": 999}}))  # old format
            got = await store.history(12)  # 12 hours: two-minute buckets
        finally:
            await store.close()
            await conn.close()
        assert got["minutes"] == 2 and not got["truncated"] and got["coverage_basis"] == "observed"
        # a bucket in which no server reported at all is absent (unknown), never a point with zero
        mine = next(p for p in got["points"] if p["instance"] == ops.INSTANCE)
        other = next(p for p in got["points"] if p["instance"] == "b")
        assert (mine["requests"], mine["errors"], mine["coverage"]) == (100, 2, 1.0)
        assert abs(mine["api_p95_ms"] - 1000) / 1000 < 0.03     # 90 fast, 10 slow: the 95th is a slow one
        assert (other["requests"], other["coverage"]) == (100, 0.5)  # one of two minutes reported
        [total] = got["totals"]
        assert (total["requests"], total["errors"], total["servers"], total["coverage"]) == (200, 2, 2, 0.75)  # b missed a minute
        assert total["requests_per_minute"] == 100
        assert abs(total["api_p95_ms"] - 2000) / 2000 < 0.03    # merged: 100 of 200 at 2 s

    asyncio.run(run())


def test_local_problems_go_only_to_the_successor_shared_ones_to_anyone(monkeypatch):
    """Servers A and C on one machine, B on another. A raises a local problem (its disk) and a shared one (the
    database), then shuts down. B, healthy and unrelated, can confirm the shared database recovered but says nothing
    about A's disk; C, started after A on A's machine, is A's successor and can close it."""
    import asyncpg
    from core import operations_store as ops

    def be(name, host, started):
        monkeypatch.setattr(ops, "INSTANCE", name)
        monkeypatch.setattr(ops, "IDENTITY", {**ops.IDENTITY, "id": name, "host": host})
        monkeypatch.setattr(ops, "STARTED", started)

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        try:
            be("A", "machine-1", datetime.now(timezone.utc))
            await store.publish(_snap(ops, [("P2", "disk"), ("P1", "database")]))
            await store.retire()
            be("B", "machine-2", datetime.now(timezone.utc))
            await store.publish(_snap(ops, cleared=["disk", "database"]))
            state = {r["service"]: r["open"] for r in await conn.fetch(
                "SELECT service, resolved_at IS NULL AS open FROM ops.incidents WHERE instance='A'")}
            be("C", "machine-1", datetime.now(timezone.utc) + timedelta(seconds=1))  # started after A handed over
            await store.publish(_snap(ops, cleared=["disk"]))
            disk_after_c = await conn.fetchval("SELECT resolved_at IS NOT NULL FROM ops.incidents WHERE service='disk'")
            return state, disk_after_c
        finally:
            await store.close()
            await conn.close()

    state, disk_after_c = asyncio.run(run())
    assert state == {"disk": True, "database": False}          # B closed the shared one only
    assert disk_after_c                                         # A's successor closed A's disk


def test_events_in_order_per_incident_two_workers_and_untried_not_charged(monkeypatch):
    import asyncpg
    from core import ops_outbox
    from core import operations_store as ops

    seen, slow = [], {"s": 0.0}

    class Fake:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json, headers):
            await asyncio.sleep(slow["s"])
            seen.append((json["incident"], json["event"], headers["Idempotency-Key"]))
            return type("R", (), {"status_code": 200})()

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        store = ops.OperationsStore()
        out = {}
        try:
            await store.publish(_snap(ops, [("P2", "disk")]))
            await store.publish(_snap(ops, cleared=["disk"]))                     # opened, then resolved
            for i in range(6):
                await store.publish(_snap(ops, [("P2", f"provider:P{i}")]))
            await store.connect()
            await asyncio.gather(*(ops_outbox.dispatch(store.pool, "https://a.example", "t", client=Fake) for _ in range(2)))
            await asyncio.gather(*(ops_outbox.dispatch(store.pool, "https://a.example", "t", client=Fake) for _ in range(2)))
            disk = [e for inc, e, _ in seen if e in ("opened", "resolved") and inc == seen[0][0]]
            out["disk order"] = disk
            out["each once"] = len(seen) == len({k for _, _, k in seen}) == 8
            # A batch cut off by the deadline: the events it never tried aren't charged an attempt.
            for i in range(4):
                await store.publish(_snap(ops, [("P2", f"provider:Q{i}")]))
            slow["s"] = 0.2
            monkeypatch.setattr(ops_outbox, "DEADLINE", 0.3)
            got = await ops_outbox.dispatch(store.pool, "https://a.example", "t", client=Fake)
            out["cut off"] = got["untried"] > 0
            out["untried uncharged"] = await conn.fetchval("""SELECT count(*) FROM ops.alert_events
                WHERE service LIKE 'provider:Q%' AND sent_at IS NULL AND attempts=0""") == got["untried"]
        finally:
            await store.close()
            await conn.close()
        return out

    out = asyncio.run(run())
    assert out["disk order"] == ["opened", "resolved"] and out["each once"]
    assert out["cut off"] and out["untried uncharged"]


def test_an_older_schema_is_refused_not_written_to(monkeypatch):
    import asyncpg
    from core import operations_store as ops

    async def run():
        dsn = await _fresh_database()
        monkeypatch.setenv("OPS_DATABASE_URL", dsn)
        conn = await asyncpg.connect(dsn)
        await conn.execute("UPDATE ops.meta SET value='3' WHERE key='schema_version'")
        store = ops.OperationsStore()
        try:
            try:
                await store.publish(_snap(ops, [("P2", "disk")]))
                refused = None
            except ops.SchemaOutdated as e:
                refused = str(e)
            written = await conn.fetchval("SELECT count(*) FROM ops.incidents")
            await conn.execute("UPDATE ops.meta SET value='5' WHERE key='schema_version'")
            await store.publish(_snap(ops, [("P2", "disk")]))           # migrated: used again, no restart needed
            after = await conn.fetchval("SELECT count(*) FROM ops.incidents")
            return refused, written, after
        finally:
            await store.close()
            await conn.close()

    refused, written, after = asyncio.run(run())
    assert refused and "version 3" in refused and written == 0 and after == 1
