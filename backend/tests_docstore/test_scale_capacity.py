"""Deployment guards and a reproducible 20k-car query regression, using disposable data only."""
import asyncio
import os
import time
import uuid

import pytest

import docstore
from core import cover_picks, scale_store
from core.capacity import validate_capacity
from docstore.query import _for_recheck, _match
from query_indexes import ensure_query_indexes


def test_process_totals_and_roles(monkeypatch):
    for name in list(os.environ):
        if name.startswith("TRADEAPP_") or name in ("DB_POOL_SIZE", "MARKET_QUEUE_ENABLED", "LIVE_LISTINGS_ENABLED"):
            monkeypatch.delenv(name)
    monkeypatch.setenv("APP_ENV", "test")
    assert validate_capacity()["planned"] == 15
    monkeypatch.setenv("TRADEAPP_API_PROCESSES", "2")
    with pytest.raises(RuntimeError, match="REDIS_URL"):
        validate_capacity()
    monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", "redis://127.0.0.1")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-guard")
    with pytest.raises(RuntimeError, match="market"):
        validate_capacity()
    monkeypatch.setenv("MARKET_QUEUE_ENABLED", "1")
    monkeypatch.setenv("TRADEAPP_NOTIFY_MODE", "external")
    monkeypatch.setenv("TRADEAPP_WORKER_PROCESSES", "1")
    with pytest.raises(RuntimeError, match="WORKER_PROCESSES"):
        validate_capacity()
    monkeypatch.setenv("TRADEAPP_WORKER_PROCESSES", "2")
    with pytest.raises(RuntimeError, match="DB_BUDGET"):
        validate_capacity()
    monkeypatch.setenv("TRADEAPP_DB_BUDGET", "44")
    with pytest.raises(RuntimeError, match="exceeds"):
        validate_capacity()
    monkeypatch.setenv("TRADEAPP_DB_BUDGET", "45")
    with pytest.raises(RuntimeError, match="SCHEDULES"):
        validate_capacity()
    monkeypatch.setenv("TRADEAPP_SCHEDULES", "replica")
    assert validate_capacity()["planned"] == 45


def test_redis_settings_never_expose_credentials(monkeypatch):
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "invalid:name")
    with pytest.raises(RuntimeError, match="NAMESPACE"):
        scale_store.key("key")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "local")
    for url in ["redis://:example@store.invalid", "rediss://store.invalid", "rediss://:example@store.invalid/?ssl=0"]:
        monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", url)
        with pytest.raises(RuntimeError, match="TLS") as exc:
            scale_store._options()
        assert "example" not in str(exc.value)


def test_shared_readiness(monkeypatch):
    if not os.getenv("TEST_SCALE_REDIS_URL"):
        pytest.skip("Requires disposable Redis")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "probe-" + uuid.uuid4().hex)
    monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", os.environ["TEST_SCALE_REDIS_URL"])

    async def run():
        try:
            assert all(await asyncio.gather(*(scale_store.available() for _ in range(200))))
            assert 0 < await scale_store.redis_client().ttl(scale_store.key("health")) <= 10
            task = asyncio.create_task(scale_store.heartbeat("market"))
            try:
                async with asyncio.timeout(2):
                    while not (await scale_store.workers())["recent"]["market"]:
                        await asyncio.sleep(0.01)
                assert 0 < await scale_store.redis_client().ttl(scale_store.key("worker:market")) <= 30
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        finally:
            await scale_store.close()
        monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", "redis://remote.invalid")
        assert not await scale_store.available()
        await scale_store.close()

    asyncio.run(run())


def test_membership_is_lossless():
    ids = [str(i) for i in range(200)]
    for op in ("$in", "$nin"):
        for choices in (ids, ids + [None, 100]):
            query = {"$and": [{"$or": [{"id": {op: choices}}, {"other": 1}]}]}
            prepared = _for_recheck(query)
            assert query["$and"][0]["$or"][0]["id"][op] is choices
            for row in [{}, {"other": 1}, *({"id": v} for v in ["199", 100, None, "a", ["2", 6], ["a"], {}])]:
                assert _match(row, prepared) == _match(row, query)


@pytest.mark.skipif(not os.getenv("DATABASE_URL"), reason="Requires disposable PostgreSQL")
def test_indexed_page_and_full_offer_membership():
    async def run():
        client = docstore.AsyncIOMotorClient(os.environ["DATABASE_URL"])
        db = client["t_" + uuid.uuid4().hex[:12]]
        pool = await client._pool.get()
        try:
            await docstore.prepare(db, ["submissions", "cover_offers", "cover_declines"])
            await ensure_query_indexes(db, only={"cover_offers", "submissions"})
            async with pool.acquire() as conn:
                for coll, count in [(db.submissions, 20000), (db.cover_offers, 40000)]:
                    await conn.execute(f"""INSERT INTO {coll._tbl} (_id, raw, doc)
                        SELECT 's:'||i, rec::text, rec FROM generate_series(1,{count}) i
                        CROSS JOIN LATERAL (SELECT jsonb_build_object('_id', i::text, 'id', i::text,
                            'created_at', lpad(i::text, 6, '0'), 'submission_id', (i%20000+1)::text,
                            'agent_user_id', 'agent-'||(i%200)::text, 'status', 'pending') AS rec) a""")
                    await conn.execute(f"ANALYZE {coll._tbl}")
                w = db.cover_offers._where()
                where = w.filter({"submission_id": {"$in": [str(i) for i in range(1, 41)]}})
                plan = await conn.fetchval(f"EXPLAIN (FORMAT JSON) SELECT raw FROM {db.cover_offers._tbl} "
                                           f"WHERE {where}", *w.args)
                assert "cover_offers__s_submission_id" in plan, plan
            start = time.monotonic()
            first = await cover_picks.page_ids(db, {"status": "pending"}, "other", "waiting", 0, 40)
            second = await cover_picks.page_ids(db, {"status": "pending"}, "other", "waiting", 40, 40)
            assert first == [str(i) for i in range(20000, 19959, -1)]
            assert second[0] == first[-1] and not set(first[:-1]).intersection(second)
            pages = time.monotonic() - start
            await db.submissions.insert_many([
                {"id": "mine", "dealership_id": "me"}, {"id": "closed", "dealership_id": "them", "retracted": True},
                {"id": "open", "dealership_id": "them"}])
            eligible = {"dealership_id": {"$nin": ["me"]}, "retracted": {"$ne": True}}
            assert await cover_picks.page_ids(db, eligible, "other", "waiting", 0, 1) == ["open"]
            ids = [str(i) for i in range(1, 20001)]
            flt = {"submission_id": {"$in": ids}}
            assert isinstance(_for_recheck(flt)["submission_id"]["$in"], frozenset)
            rows = await db.cover_offers.find(flt, {"submission_id": 1, "_id": 0}).to_list(None)
            assert len(rows) == 40000 and {r["submission_id"] for r in rows} == set(ids)
            print(f"20k cars, two pages {pages:.3f}s, 40k projected offers {time.monotonic()-start-pages:.3f}s")
        finally:
            async with pool.acquire() as conn:
                await conn.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    asyncio.run(run())
