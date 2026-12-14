"""Synthetic #926 replay, including two genuine late commits, in a throwaway test schema."""
import json
import statistics
import sys
from datetime import datetime, timedelta, timezone

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - disposable database harness


def test_busy_idle_and_late_audit_scans(monkeypatch):
    from core import audit_integrity as audit, ops_telemetry

    meter = ops_telemetry.DatabaseMeter()
    monkeypatch.setattr(ops_telemetry, "database", meter)
    monkeypatch.setenv("AUDIT_SEAL_KEY", "t" * 40)
    monkeypatch.delenv("AUDIT_SEAL_KEY_PREVIOUS", raising=False)
    monkeypatch.setenv("DB_POOL_SIZE", "5")
    now = datetime.now(timezone.utc)
    horizon = (now - timedelta(seconds=audit.SEAL_AFTER_S)).isoformat()
    at = (now - timedelta(minutes=2)).isoformat()

    def entry(i):
        return {"_id": str(i), "id": str(i), "at": at, "details": "x" * 256}

    async def scenario(db, governance):
        events = db.audit_events
        pool = await db.client._pool.get()
        sql = audit._seal_scan(events, db.audit_seals)
        samples = {}

        async def measure(label, floor):
            # Never persist the plan, identifiers, parameters or statement text. Warm the query first.
            args = (floor, horizon, audit.BATCH, audit._KEY_PREFIX)
            async with pool.acquire() as conn:
                await conn.fetch(sql, *args)
                plans = [json.loads(await conn.fetchval(
                    "EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) " + sql, *args))[0] for _ in range(3)]
            top = plans[-1]["Plan"]
            samples[label] = {"ms": statistics.median(p["Execution Time"] for p in plans),
                              "returned": top["Actual Rows"], "hits": top["Shared Hit Blocks"],
                              "reads": top["Shared Read Blocks"], "node": top["Plans"][0]["Node Type"]}
            return top["Actual Rows"]

        # Two separate open transactions span the pass. One commits inside the normal lookback
        # but beyond a proposed 256-entry shortcut. The oldest requires full reconciliation.
        async with pool.acquire() as old, old.transaction():
            await events._insert(old, entry("old"))
            await events.insert_many([entry(i) for i in range(audit.LOOKBACK + 1)])
            async with pool.acquire() as recent, recent.transaction():
                await events._insert(recent, entry("recent"))
                await events.insert_many([entry(f"tail{i}") for i in range(500)])
                assert await measure("busy", 0) == audit.BATCH
                total = 0
                while True:
                    n = await audit.seal(db, now)
                    total += n
                    if n < audit.BATCH:
                        break
                assert total == audit.LOOKBACK + 501
                head = await db.audit_seal_checkpoint.find_one({"_id": "head"})
                floor = head["entry_seq"] - audit.LOOKBACK
                assert await measure("idle", floor) == 0
            assert await measure("shorter_window", head["entry_seq"] - 256) == 0
            assert await measure("lookback", floor) == 1
            assert await audit.seal(db, now) == 1
        assert await audit.seal(db, now) == 0
        assert await measure("reconcile", 0) == 1
        assert await audit.seal(db, now, reconcile=True) == 1
        assert (await audit.verify(db))["chain_breaks"] == 0
        assert await db.audit_seals.count_documents({"late": True}) == 2
        return samples

    samples = run(monkeypatch, scenario)
    rows = {r["call"]: r for r in meter.summary()["rows"]}
    assert rows["lookback"]["returned_rows"] == audit.LOOKBACK + 502
    assert rows["reconcile"]["returned_rows"] == 1
    print("Synthetic seal scan (median of 3 warm runs)", samples, file=sys.__stderr__)
