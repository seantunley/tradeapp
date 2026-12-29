"""Real PostgreSQL snapshot reads and shared dispatch, using synthetic observations only."""
import asyncio
import json
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest

import docstore
from core import scale_store
from services import live_listings as ll, market_listings as history, market_queue as queue
from services import market_snapshots as index

pytestmark = pytest.mark.skipif(not os.getenv("DATABASE_URL"), reason="Requires disposable PostgreSQL")
SITE = "autotrader"
CAR = ll.Criteria(2019, 2021, "Petrol", "Manual")


def observation(at, price=150000):
    return {"listings": [{"url": "https://www.autotrader.co.za/car-for-sale/toyota/corolla/123?private=yes",
                          "seller": "private", "note": "private", "photo": "private", "year": 2020,
                          "price": price, "variant": "Corolla 1.8", "fuel": "Petrol", "transmission": "Manual",
                          "verified": True, "mileage_km": 85000}], "total_on_site": 1, "read": 1,
            "left_out": {"duplicate": 0, "other_vehicle": 0, "year": 0, "fuel_or_gearbox": 0}, "fetched_at": at}


def configure(monkeypatch):
    for setting in ("MARKET_QUEUE_ENABLED", "MARKET_LOCAL_READS", "MARKET_LISTINGS_STORE", "LIVE_LISTINGS_ENABLED"):
        monkeypatch.setenv(setting, "1")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-market-" + uuid.uuid4().hex)
    if os.getenv("TEST_SCALE_REDIS_URL"):
        monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", os.environ["TEST_SCALE_REDIS_URL"])


def exercise(monkeypatch, scenario):
    configure(monkeypatch)

    async def run():
        client = docstore.AsyncIOMotorClient(os.environ["DATABASE_URL"])
        db = client["t_" + uuid.uuid4().hex[:12]]
        monkeypatch.setattr(index, "db", db)
        monkeypatch.setattr(history, "db", db)
        pool = await client._pool.get()
        try:
            await scenario(db)
        finally:
            await history.drain()
            await scale_store.close()
            async with pool.acquire() as conn:
                await conn.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
    asyncio.run(run())


def test_a_saved_advert_that_gains_a_field_needs_a_new_version():
    """Results saved before a release are served for hours after it. Without a new version the new field is missing on
    every one of them, as WeBuyCars' condition was on 25 December 2026 (#1540)."""
    data = observation(time.time())
    data["listings"][0].update(photo="https://img.autotrader.co.za/1/Fit420x315", condition={"grade": 3}, advert={"note": "One owner"},
                               seller="A Motors")
    saved = queue._public(data, SITE)["listings"][0]
    assert (index.FEATURE_VERSION, sorted(saved)) == (4, [
        "advert", "body", "colour", "condition", "fuel", "location", "mileage_km", "photo", "price", "seller", "transmission", "url",
        "variant", "verified", "year"]), "A field was added or removed: raise market_queue.FEATURE_VERSION, then update this list."


@pytest.mark.skipif(not os.getenv("TEST_SCALE_REDIS_URL"), reason="Requires disposable Redis")
@pytest.mark.parametrize("old", ["", '"v":1,'])
def test_results_kept_in_an_older_format_are_read_again_once(monkeypatch, old):
    """Both stores hold a result from before the release. Everyone who opens the car gets the new one, from one read."""
    site, reads = "webuycars", []
    url = "https://www.webuycars.co.za/car-for-sale/Toyota/Corolla/123"

    async def provider(make, model, criteria):
        reads.append(model)
        return [{**observation(0)["listings"][0], "url": url, "photo": None, "condition": {"grade": 3}}], 1, True

    async def permitted():
        return True

    async def scenario(db):
        monkeypatch.setitem(ll._FETCH, site, provider)
        monkeypatch.setattr(queue, "_permitted", permitted)
        args = (site, "Toyota", "Corolla", CAR)
        before = observation(time.time() - 60)
        before["listings"][0]["url"] = url
        await index.save(*args, before)
        await db.market_snapshots.update_many({}, {"$set": {"version": 1}})
        redis = scale_store.redis_client()
        state = queue._key("state:" + queue._digest(*args))
        kept = "D" + queue.encode_result(before).replace("{", "{" + old, 1)
        await redis.set(state, kept, px=60_000)

        # No read may start now: the older result is still shown, and nothing is spent.
        await redis.set(queue._key("pause:" + site), "1", px=60_000)
        assert (await index.read_or_enqueue(*args, "a", "d"))[1]["listings"][0]["price"] == 150000
        await redis.delete(queue._key("pause:" + site))
        assert await redis.get(state) == kept and await redis.zcard(queue._key("ready:" + site)) == 0

        answers = await asyncio.gather(*(index.read_or_enqueue(*args, f"u{i}", f"d{i}") for i in range(10)))
        assert answers == [("pending", None)] * 10 and await redis.zcard(queue._key("ready:" + site)) == 1
        spent = [await redis.zcard(queue._key("user:" + queue._hash(["user", f"u{i}"]))) for i in range(10)]
        assert sum(spent) == 1  # the others joined
        assert await queue.process_one(site) and not await queue.process_one(site) and len(reads) == 1
        for i in range(3):
            status, result = await index.read_or_enqueue(*args, f"u{i}", f"d{i}")
            assert status == "ok" and result["listings"][0]["condition"] == {"grade": 3}
        await db.market_snapshots.delete_many({})  # the shared result alone serves too, without another read
        status, result = await queue.dispatch(*args, "z", "z", defer=True)
        assert status == "ok" and result["listings"][0]["condition"] == {"grade": 3} and len(reads) == 1

    exercise(monkeypatch, scenario)


def test_exact_results_late_writes_expiry_and_switches(monkeypatch):
    async def scenario(db):
        now = time.time()
        args = (SITE, "Toyota", "Corolla", CAR)
        await index.save(*args, observation(now))
        await index.save(*args, observation(now - 20, 100000))
        row = await db.market_snapshots.find_one({})
        assert "private" not in str(row)
        assert (await index.lookup(SITE, "TOYOTA", "corolla", CAR))["listings"][0]["price"] == 150000
        assert not await index.lookup(*args[:-1], CAR._replace(fuel=None))
        assert not await index.lookup("carscoza", *args[1:])
        assert not await index.lookup("webuycars", *args[1:])
        for setting in ("MARKET_LOCAL_READS", "MARKET_LISTINGS_STORE", "LIVE_LISTINGS_ENABLED", "MARKET_QUEUE_ENABLED"):
            monkeypatch.setenv(setting, "0")
            assert not await index.lookup(*args)
            monkeypatch.setenv(setting, "1")
        monkeypatch.setattr(index, "time", type("Clock", (), {"time": lambda: now + index.MAX_AGE}))
        assert await index.lookup(*args) is None
        monkeypatch.setattr(index, "time", type("Clock", (), {"time": lambda: now + index.RETENTION + 1}))
        await index.expire()
        assert not await db.market_snapshots.find_one({})

    exercise(monkeypatch, scenario)


@pytest.mark.parametrize("hour,age,refreshes", [(4, 7300, 0), (5, 7300, 1), (10, 1900, 0),
                                               (19, 7300, 1), (20, 7300, 0)])
def test_old_nonempty_answer_survives_refresh_failure_but_empty_does_not(monkeypatch, hour, age, refreshes):
    async def scenario(db):
        class Clock(datetime):
            @classmethod
            def now(cls, tz):
                return datetime(2026, 12, 17, hour - 2, tzinfo=timezone.utc).astimezone(tz)
        monkeypatch.setattr(index, "datetime", Clock)
        old = observation(time.time() - age)
        await index.save(SITE, "Toyota", "Corolla", CAR, old)
        await index.save(SITE, "Toyota", "Auris", CAR, {**old, "listings": []})
        assert not await index.lookup(SITE, "Toyota", "Auris", CAR)
        dispatch = AsyncMock(side_effect=TimeoutError)
        monkeypatch.setattr(queue, "dispatch", dispatch)
        result = await ll.search(SITE, "Toyota", "Corolla", CAR, defer=True)
        assert result["older_observation"] and result["fetched_at"] == old["fetched_at"]
        assert dispatch.await_count == refreshes
        assert (await ll.search(SITE, "Toyota", "Corolla", CAR, poll=True))["status"] == "unavailable"

    exercise(monkeypatch, scenario)


@pytest.mark.skipif(not os.getenv("TEST_SCALE_REDIS_URL"), reason="Requires disposable Redis")
def test_refresh_slot_budget_restart_and_idle_economy(monkeypatch):
    async def scenario(db):
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        start = datetime.now(timezone.utc).replace(hour=3, minute=0, second=0, microsecond=0)
        slot, following = index.schedule(start)
        assert slot.hour == 5 and following.hour == 7
        assert index.schedule(start + timedelta(minutes=40)) == (None, following)
        assert await index.claim_slot(slot) == (True, False)
        assert await index.claim_slot(slot) == (False, False)
        assert await index.claim_slot(following) == (False, False)
        dispatch = AsyncMock(return_value=("pending", None))
        monkeypatch.setattr(queue, "dispatch", dispatch)
        for i in range(20):
            await db.submissions.insert_one({"id": str(i), "status": "pending"})
            await history.remember_search(str(i), SITE, "Toyota", f"Model {i}", CAR)
        await db.market_searches.update_one({"submission_id": "0"}, {"$set": {"opened_at": "2000-01-01"}})
        current = following + timedelta(hours=2)
        assert (await history._indexed_pass(current))["searched"] == 2
        assert await history._indexed_pass(current) == {}
        assert dispatch.await_count == 2
        assert all(call.args[2] != "Model 0" for call in dispatch.await_args_list)
        assert 8 * index.PASS_LIMIT == 16

    exercise(monkeypatch, scenario)


def test_storage_pressure_does_not_start_provider_work(monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(index, "_point", AsyncMock(side_effect=TimeoutError))
        dispatch = AsyncMock(return_value=("unavailable", None))
        monkeypatch.setattr(queue, "dispatch", dispatch)
        result = await ll.search(SITE, "Toyota", "Corolla", CAR, user_id="a", defer=True)
        assert result["status"] == "unavailable"
        dispatch.assert_awaited_once_with(SITE, "Toyota", "Corolla", CAR, "a", None, poll=True)

    exercise(monkeypatch, scenario)


@pytest.mark.skipif(not os.getenv("TEST_SCALE_REDIS_URL"), reason="Requires disposable Redis")
def test_scheduled_recheck_populates_index_without_viewers(monkeypatch):
    async def scenario(db):
        await db.submissions.insert_one({"id": "car", "status": "pending"})
        await history.remember_search("car", SITE, "Toyota", "Corolla", CAR)
        listings = observation(time.time())["listings"]
        photo = "https://img.autotrader.co.za/example/Fit420x315"
        listings[0]["photo"] = photo + "?private=1#private"
        provider = AsyncMock(return_value=(listings, 1, True))
        monkeypatch.setitem(ll._FETCH, SITE, provider)
        assert (await history.run_pass())["searched"] == 1
        assert (await history.recheck_pass())["searched"] == 0
        assert await queue.process_one(SITE)
        assert provider.await_count == 1
        result = await ll.search(SITE, "Toyota", "Corolla", CAR, defer=True, user_id="account")
        assert result["local_observation"] and result["listings"][0]["photo"] == photo
        assert "private" not in str(await db.market_snapshots.find_one({}))
        await history.drain()
        archived = await db[history.COLL].find_one({})
        assert archived and "photo" not in archived and photo not in str(archived)
        assert not await queue.process_one(SITE)

    exercise(monkeypatch, scenario)


def test_200_independent_indexed_market_reads(monkeypatch):
    async def scenario(db):
        dispatch = AsyncMock(side_effect=AssertionError("A warm comparison attempted an upstream read"))
        monkeypatch.setattr(queue, "dispatch", dispatch)
        for i in range(200):
            data = observation(time.time())
            data["listings"] = [{**data["listings"][0], "price": 150000 + i + j,
                                 "url": f"https://www.autotrader.co.za/car-for-sale/toyota/corolla/{1000 + i * 25 + j}"}
                                for j in range(25)]
            data.update(read=25, total_on_site=25)
            await index.save(SITE, "Toyota", f"Model {i}", CAR, data)
        # Keep the table large enough to exercise indexed lookups. Padding keys are never served.
        coll = db.market_snapshots
        async with docstore._acquire(await coll._conn_pool()) as conn:
            await conn.execute(f"""INSERT INTO {coll._tbl} (_id, raw, doc)
                SELECT 's:'||i, rec::text, rec FROM generate_series(1,19800) i
                CROSS JOIN LATERAL (SELECT jsonb_build_object('_id', i::text, 'version', 0) AS rec) a""")
            await conn.execute(f"ANALYZE {coll._tbl}")

        async def read(i, start):
            data = await ll.search(SITE, "Toyota", f"Model {i}", CAR, derivative="Corolla 1.8",
                                   defer=True, user_id=f"account-{i}")
            assert data["status"] == "ok" and data["local_observation"] and not data["older_observation"]
            assert len(data["listings"]) == 25 and data["listings"][0]["price"] == 150000 + i
            return (time.perf_counter() - start) * 1000

        for _ in range(2):
            start = time.perf_counter()
            times = sorted(await asyncio.gather(*(read(i, start) for i in range(200))))
            assert not dispatch.await_count
            print(f"200 local results, p50={times[99]:.1f} ms, p95={times[189]:.1f} ms, last={times[-1]:.1f} ms")
            if times[189] < 300:
                break
        assert times[189] < 300

    exercise(monkeypatch, scenario)


def test_a_cars_co_za_note_is_kept_without_the_sellers_contact_details(monkeypatch):
    """Kept like the other two sites (owner, 29 Dec 2026, #1607), but never a phone number, email address or link: from
    the site's own page to the saved row."""
    private = "Tel.0821234567 or 082\u2013123\u20134567, 083 123 4567, jane@example.com, example.co.za/stock or www.janescars.co.za."
    adverts = [{"attributes": {"make": "Toyota", "model": "Corolla", "year": 2020, "variant": "1.8 Prestige", "price": 219900, "mileage": 85000,
                               "website_url": f"https://www.cars.co.za/for-sale/used/2020-Toyota-Corolla-1.8/{n}/", "seller_type": "private",
                               "agent_name": "Jane Private", "condition": "Good", "roadworthy": "1", "description": note}}
               for n, note in enumerate(("Full history. " + private, "Call 082, 123, 4567 for a viewing"), 1)]
    page = {"props": {"initialState": {"searchCarReducer": {"searchResults": {"meta": {"total": 2}, "data": adverts}}}}}

    async def scenario(db):
        rows, total = ll.parse_carscoza(f'<script id="__NEXT_DATA__">{json.dumps(page)}</script>', "Toyota", "Corolla")
        answer = {**observation(time.time()), "listings": rows, "total_on_site": total, "read": 2}
        await index.save("carscoza", "Toyota", "Corolla", CAR, answer)
        stored = str(await db.market_snapshots.find_one({}))
        assert not [word for word in ("4567", "0821", "example", "jane", "Jane", "co.za/stock", "viewing") if word in stored]
        first, second = (await index.lookup("carscoza", "Toyota", "Corolla", CAR))["listings"]
        assert first["advert"]["condition"] == "Good" and first["advert"]["note"].startswith("Full history. Tel.[see the advert] or [see")
        assert (first["price"], first["mileage_km"], second["advert"]["note"]) == (219900, 85000, None)
        assert rows[0]["advert"]["note"] == "Full history. " + private  # the live answer is not changed

    exercise(monkeypatch, scenario)
