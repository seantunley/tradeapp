"""#1459: PostgreSQL keeps a small copy of each car (`light`: the document without its photos, reports and recon lines),
and lists, counts and look-ups read that. Whoever writes the row, the copy matches it; every read gives the same result
with the copy as without it; a table without the copy, or with a column of that name built another way, reads the full
record as before."""
import asyncio
import logging
import os
import uuid

import pytest

import docstore
from docstore import LIGHT, light_sql, runtime

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

PIC = "data:image/jpeg;base64," + "QUJD" * 900
HEAVY = LIGHT["submissions"]


def car(i: int, **more) -> dict:
    return {"id": f"s{i}", "dealership_id": f"D{i % 3}", "status": "priced" if i % 2 else "pending", "make_name": "VW",
            "mileage": 1000 * i, "created_at": f"2026-12-{i + 1:02d}T08:00:00+00:00", "deal": {"done": bool(i % 2)},
            "market_values": {"retail": 100 + i, "note": "kept in the copy"},
            "thumbnail": PIC, "photos": {"front": PIC, "count": i}, "reports": {"factory": {"status": "done", "pdf": PIC}},
            "reconditioning_items": [{"name": "tyre", "cost_zar": i}], **more}


CARS = [*(car(i) for i in range(8)),
        car(8, note="a\x00b"),                      # a NUL: PostgreSQL can't hold it, so this row is read whole
        car(9, big=1e20),                           # exponent form: read whole too
        {"id": "s10", "dealership_id": "D1"},       # nothing heavy, no dates
        {"id": "s11", "thumbnail": None, "reports": "text", "photos": [], "created_at": None},
        {"id": "s12", "created_at": 5, "reports.x": 1, "mileage": "12"}]


def db_test(scenario):
    async def go():
        client = docstore.AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            return await scenario(db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                await conn.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()
    return asyncio.run(go())


async def _run(db, sql: str, *args):
    pool = await db.client._pool.get()
    async with pool.acquire() as conn:
        return await conn.fetch(sql, *args)


async def _wrong(db) -> list:
    """The rows whose copy isn't the document without its heavy fields, worked out here and not by the column's rule."""
    rows = await _run(db, f"SELECT _id, doc::text AS doc, light::text AS light FROM {db.submissions._tbl}")
    import json
    return [r["_id"] for r in rows
            if json.loads(r["light"]) != {k: v for k, v in json.loads(r["doc"]).items() if k not in HEAVY}]


def test_every_writer_keeps_the_copy_right():
    async def scenario(db):
        cars = db.submissions
        await cars.insert_many(CARS)
        await cars.insert_one(car(20))
        await cars.update_one({"id": "s1"}, {"$set": {"status": "declined", "thumbnail": "new", "photos.front": "x"}})
        await cars.update_many({"dealership_id": "D2"}, {"$set": {"feed_days": 7}, "$unset": {"make_name": ""}})
        await cars.replace_one({"id": "s2"}, {"id": "s2", "reports": {"a": PIC}, "status": "draft"})
        await cars.update_one({"id": "s30"}, {"$set": {"thumbnail": PIC, "status": "draft"}}, upsert=True)
        await cars.find_one_and_update({"id": "s3"}, {"$set": {"ad_blurb": "long text", "colour": "Red"}})
        await cars.delete_one({"id": "s4"})
        # An older release, or a person at a prompt: neither knows the column.
        await _run(db, f"INSERT INTO {cars._tbl} (_id, raw, doc) VALUES ('s:old', $1::text, $1::text::jsonb)",
                   '{"_id": "old", "id": "old", "photos": {"front": "x"}, "status": "priced"}')
        await _run(db, f"""UPDATE {cars._tbl} SET raw = replace(raw, 'VW', 'Audi'),
                           doc = jsonb_set(doc, '{{make_name}}', '"Audi"') WHERE doc->>'id' = 's5'""")
        assert await _wrong(db) == []
        assert cars._light == HEAVY
        listed = await cars.find({"make_name": "Audi"}, {"_id": 0, "id": 1, "thumbnail": 1}).to_list(5)
        assert listed == [{"id": "s5", "thumbnail": PIC}]
        assert (await cars.find_one({"id": "old"}))["photos"] == {"front": "x"}
    db_test(scenario)


FILTERS = [{}, {"id": "s3"}, {"id": {"$in": ["s1", "s8", "s9", "s12", "none"]}}, {"dealership_id": "D1", "status": "priced"},
           {"deal.done": True}, {"mileage": {"$gte": 3000}}, {"note": "a\x00b"}, {"big": 1e20},
           {"thumbnail": {"$exists": True}}, {"thumbnail": None}, {"photos.count": 3}, {"reports.factory.status": "done"},
           {"reconditioning_items.name": "tyre"}, {"$or": [{"status": "pending"}, {"photos.count": 5}]},
           {"$and": [{"dealership_id": "D0"}, {"reports": {"$ne": "text"}}]}, {"market_values.retail": {"$gt": 103}}]
SORTS = [None, [("created_at", -1)], [("mileage", 1)], [("status", 1), ("created_at", -1)], [("photos.count", -1)]]
FIELDS = [None, {"_id": 0}, {"_id": 0, "id": 1, "status": 1}, {"_id": 0, "id": 1, "thumbnail": 1},
          {"_id": 0, "id": 1, "reports.factory.status": 1}, {"_id": 0, "photos": 0, "thumbnail": 0},
          {"_id": 0, **dict.fromkeys(HEAVY, 0)}, {"_id": 0, "reports.factory.pdf": 0, "photos.front": 0},
          {"_id": 0, "deal.done": 1, "market_values.retail": 1}]


def test_every_read_gives_the_same_result_with_the_copy_as_without_it():
    async def scenario(db):
        cars = db.submissions
        await cars.insert_many(CARS)
        from query_indexes import ensure_query_indexes
        await ensure_query_indexes(db, only={"submissions"})

        async def reads():
            out = []
            for flt in FILTERS:
                out.append(await cars.count_documents(flt))
                for fields in FIELDS:
                    out.append(await cars.find_one(flt, fields))
                    for sort in SORTS:
                        for limit in (None, 4):
                            cursor = cars.find(flt, fields)
                            cursor = cursor.sort(sort) if sort else cursor
                            out.append(await (cursor.limit(limit) if limit else cursor).to_list(None))
                out.append(await docstore.read_together(db, [("submissions", flt), ("submissions", {"id": "s1"})],
                                                        projections=[{"_id": 0, "id": 1, "thumbnail": 1}, None]))
            out.append(await cars.distinct_rows(["dealership_id", "status"], {}))
            out.append(await cars.distinct_rows(["dealership_id", "thumbnail"], {}))
            return out

        with_copy = await reads()
        assert cars._light == HEAVY
        cars._light = ()
        without = await reads()
        cars._light = HEAVY
        assert len(with_copy) == len(without) > 1400
        assert [i for i, pair in enumerate(zip(with_copy, without)) if pair[0] != pair[1]] == []
    db_test(scenario)


def test_a_date_postgres_cannot_hold_is_found_whether_or_not_its_flag_can_be_trusted():
    """Ranges and orders told such a row by reading every car's whole text, a hundred times the copy (#1444)."""
    async def scenario(db):
        cars, odd = db.submissions, "2026-12-0\x005"
        await cars.insert_many([car(1), car(2, created_at=odd), car(3)])

        async def found():
            sort = [("created_at", -1), ("id", 1)]
            rows = await cars.find({"created_at": {"$gte": "2026-12-0"}}, {"_id": 0, "id": 1}).sort(sort).limit(3).to_list(3)
            [page] = await docstore.read_together(db, [("submissions", {"created_at": {"$gte": "2026-12-0"}})],
                                                  projections=[{"_id": 0, "id": 1}], pages={0: (sort, 3)})
            assert rows == page
            return [r["id"] for r in rows]
        assert cars._nul != docstore.NUL_ROWS and await found() == ["s3", "s1", "s2"]
        await _run(db, f"ALTER TABLE {cars._tbl} DISABLE TRIGGER docstore_raw_only")
        await _run(db, f"UPDATE {cars._tbl} SET raw_only = false")  # stale, as a write with the trigger off leaves it
        assert await found() == ["s3", "s1", "s2"]
    db_test(scenario)


def test_a_read_uses_the_copy_unless_its_filter_or_order_needs_a_heavy_field():
    async def scenario(db):
        cars = db.submissions
        await cars.insert_one(car(1))
        copy, left_out = cars._source({"dealership_id": "D1", "$or": [{"status": "x"}, {"deal.done": True}]}, [("created_at", -1)])
        assert copy == cars._light_tbl and "light AS doc" in copy and left_out == HEAVY
        for flt, sort in [({"photos.count": 1}, None), ({"$or": [{"id": "a"}, {"reports": None}]}, None),
                          ({}, [("thumbnail", 1)])]:
            assert cars._source(flt, sort) == (cars._tbl, ())
        assert db.users._light_tbl == db.users._tbl
        # A field the caller asks for comes from the full record. What it leaves out needs no full record.
        args: list = []
        assert "whole" in docstore._read_col({"_id": 0, "id": 1, "thumbnail": 1}, {}, None, args, left_out=HEAVY)
        assert "whole" not in docstore._read_col({"_id": 0, "id": 1, "status": 1}, {}, None, args, left_out=HEAVY)
        assert "whole" not in docstore._read_col({"_id": 0, **dict.fromkeys(HEAVY, 0)}, {}, None, args, left_out=HEAVY)
        assert "whole" in docstore._read_col({"_id": 0, "photos": 0}, {}, None, args, left_out=HEAVY)
    db_test(scenario)


def test_opening_a_car_by_its_id_is_one_look_up():
    async def scenario(db):
        from query_indexes import ensure_query_indexes
        cars = db.submissions
        await cars.insert_many([{"id": f"s{i}", "status": "priced", "thumbnail": PIC} for i in range(400)])
        built = await ensure_query_indexes(db, only={"submissions"})
        assert {"submissions__light", "submissions__l_s_id", "submissions__l_id_text", "submissions__l_s_created_at"} <= set(built)
        w = cars._where()
        where = cars._filter_sql(w, {"id": "s7"})
        plan = "\n".join(r[0] for r in await _run(db, f"EXPLAIN SELECT raw FROM {cars._source({'id': 's7'})[0]} WHERE {where}",
                                                  *w.args))
        assert "submissions__l_s_id" in plan and "Seq Scan" not in plan
    db_test(scenario)


async def _old_table(db, extra: str = "") -> None:
    """The table as the release before this one made it, with three cars in it."""
    from docstore.values import _dump, _jsonb_text, _key
    tbl = db.submissions._tbl
    await _run(db, f'CREATE SCHEMA "{db._schema}"')
    await _run(db, f"CREATE TABLE {tbl} (seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, doc jsonb NOT NULL{extra})")
    for i in (1, 8, 9):
        raw = _dump({"_id": i, **CARS[i]})
        await _run(db, f"INSERT INTO {tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)", _key(i), raw, _jsonb_text(raw))


LISTED = [{"id": f"s{i}", "status": CARS[i]["status"]} for i in (1, 8, 9)]


def test_an_existing_table_gets_the_copy_and_a_busy_one_gets_it_at_the_next_start(monkeypatch, caplog):
    monkeypatch.setattr(docstore, "COMMIT_ORDER_LOCK_TIMEOUT_MS", 300)

    async def scenario(db):
        await _old_table(db)
        cars, pool = db.submissions, await db.client._pool.get()
        async with pool.acquire() as reader, reader.transaction():
            await reader.execute(f"SELECT count(*) FROM {cars._tbl}")  # a long transaction holding the table
            busy = await asyncio.wait_for(cars.find({}, {"_id": 0, "id": 1, "status": 1}).to_list(None), 5)
            assert cars._light == () and busy == LISTED
        assert any("could not add the light copy" in r.getMessage() for r in caplog.records)
        cars._ready = False  # as the next start sees it, with nothing in the way
        assert await cars.find({}, {"_id": 0, "id": 1, "status": 1}).to_list(None) == LISTED
        assert cars._light == HEAVY and await _wrong(db) == []
    with caplog.at_level(logging.ERROR, logger="docstore"):
        db_test(scenario)


@pytest.mark.parametrize("built", ["light jsonb", "light jsonb GENERATED ALWAYS AS (doc - 'photos') STORED"])
def test_a_column_of_that_name_built_another_way_is_never_read(built):
    async def scenario(db):
        await _old_table(db, ", " + built)
        cars = db.submissions
        assert await cars.find({}, {"_id": 0, "id": 1, "status": 1}).to_list(None) == LISTED
        assert await cars.count_documents({"thumbnail": PIC}) == 3
        assert cars._light == () and cars._light_tbl == cars._tbl
        pool = await db.client._pool.get()
        async with pool.acquire() as conn:
            assert not await docstore._light_ready(conn, "submissions", cars._tbl)
    db_test(scenario)


def test_the_owner_job_adds_the_copy_and_the_server_will_not_start_without_it(monkeypatch):
    from scripts import database_roles
    from tests_docstore.test_database_roles import drop_roles

    async def scenario(db):
        role = "rt_" + uuid.uuid4().hex
        await _run(db, f'CREATE ROLE "{role}" LOGIN')
        monkeypatch.setenv("AUDIT_APP_ROLE", role)
        monkeypatch.setenv("AUDIT_SEAL_KEY", "fixture" * 7)
        try:
            await db.migrations.insert_one({"_id": "billing_removed_v1"})
            await _old_table_in_place(db)
            await database_roles.prepare(db)
            assert await _wrong(db) == []
            item = next(i for i in database_roles.shape() if i.startswith("column:submissions.light:"))
            assert item in (await db.migrations.find_one({"_id": "owner_job"}))["shape"]

            pool = await db.client._pool.get()
            async with pool.acquire() as conn:
                await conn.execute(f'SET SESSION AUTHORIZATION "{role}"')  # as the server signs in
                try:
                    await runtime.inspect_schema(db, conn)
                    await _run(db, f"ALTER TABLE {db.submissions._tbl} DROP COLUMN light")
                    await _run(db, f"ALTER TABLE {db.submissions._tbl} ADD COLUMN light jsonb")
                    with pytest.raises(runtime.MigrationNeeded, match="light copy.*submissions"):
                        await runtime.inspect_schema(db, conn)
                finally:
                    await conn.execute("RESET SESSION AUTHORIZATION")
            db.submissions._ready = False
            before = await db.migrations.find_one({"_id": "owner_job"})
            with pytest.raises(runtime.MigrationNeeded, match="light copy.*submissions.*Nothing was recorded"):
                await database_roles.prepare(db)
            assert await db.migrations.find_one({"_id": "owner_job"}) == before
        finally:
            async with (await db.client._pool.get()).acquire() as conn:
                await drop_roles(conn, role)

    async def _old_table_in_place(db):
        """The rest of the schema is ready; only the cars' table is the older one."""
        from docstore.values import _dump, _jsonb_text, _key
        tbl = db.submissions._tbl
        await _run(db, f"CREATE TABLE {tbl} (seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, doc jsonb NOT NULL)")
        raw = _dump({"_id": 1, **CARS[1]})
        await _run(db, f"INSERT INTO {tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)", _key(1), raw, _jsonb_text(raw))

    db_test(scenario)


def test_the_definition_is_written_as_postgres_prints_it():
    """_light_ready compares text, so a list PostgreSQL would print differently would never be found ready."""
    assert list(HEAVY) == sorted(set(HEAVY)) and all(f.isidentifier() and f == f.lower() for f in HEAVY)

    async def scenario(db):
        await db.submissions.insert_one(car(1))
        got = await _run(db, "SELECT pg_get_expr(adbin, adrelid) AS e FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid "
                             "= d.adrelid AND a.attnum = d.adnum WHERE adrelid = $1::text::regclass AND attname = 'light'",
                         db.submissions._tbl)
        assert [r["e"] for r in got] == [light_sql("submissions")]
    db_test(scenario)
