"""#549: nested exclusions are trimmed in Postgres (#-), and whether a row must be read whole is worked out once per
write by a trigger (`raw_only`) instead of a regex over the whole row on every read. Results are unchanged, whoever
writes the row (this code, an older release, plain SQL) and however a write and the backfill interleave."""
import asyncio
import os
import uuid

import pytest

import docstore
from docstore import _RAW_ONLY, _read_col
from docstore.query import NUL_ROWS

URL = os.environ.get("DATABASE_URL")
db_only = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

PDF = "SEALEDPDF" * 400
LIST_EXCLUDE = {"_id": 0, "photos": 0, "reports.kredo_cartrust.pdf_b64": 0,
                "reports.kredo_cartrust.certificate_b64": 0, "market_values.pdf_base64": 0}
DOCS = [
    {"id": "a", "photos": {"front": PDF}, "reports": {"kredo_cartrust": {"pdf_b64": PDF, "certificate_b64": PDF,
                                                                         "status": "done", "owner": "X"}},
     "market_values": {"pdf_base64": PDF, "retail": 100}},
    {"id": "b", "reports": {"kredo_cartrust": "not an object"}, "market_values": None},      # a scalar on the path
    {"id": "c", "reports": [{"kredo_cartrust": {"pdf_b64": PDF, "status": "x"}}]},           # through an array
    {"id": "d", "reports": {"kredo_cartrust": {"pdf_b64": PDF, "note": "a\x00b"}}},           # NUL: read whole
    {"id": "e", "reports": {"kredo_cartrust": {"pdf_b64": PDF}}, "big": 1e20, "small": 5e-05},  # exponent: whole
    {"id": "f"},
]
FLAGS = {"a": False, "b": False, "c": False, "d": True, "e": True, "f": False}


def test_nested_exclusions_become_path_deletes():
    assert NUL_ROWS in _RAW_ONLY
    args: list = []
    col = _read_col(LIST_EXCLUDE, {"dealership_id": "x"}, [("created_at", -1)], args)
    assert col.count("#-") == 3 and "coalesce(raw_only," in col
    assert args == [["photos"], ["market_values", "pdf_base64"], ["reports", "kredo_cartrust", "certificate_b64"],
                    ["reports", "kredo_cartrust", "pdf_b64"]]
    # a number would be an array index to #-, a field name to Mongo: left to _project
    args = []
    assert "#-" not in _read_col({"deal.0.price": 0, "a.-1": 0, "b.$": 0}, {}, None, args) and args == []
    # a path the filter reads is kept, with everything above and below it; its siblings still go
    args = []
    _read_col(LIST_EXCLUDE, {"reports.kredo_cartrust.status": "done"}, None, args)
    assert ["reports", "kredo_cartrust", "pdf_b64"] in args
    args = []
    _read_col(LIST_EXCLUDE, {"reports.kredo_cartrust": {"$exists": True}}, [("photos.front", 1)], args)
    assert args == [["market_values", "pdf_base64"]]


async def _drop(client, db):
    pool = await client._pool.get()
    async with pool.acquire() as c:
        await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
    await client._pool.close()
    await docstore.close_loop_pools()


async def _flags(db, coll):
    """{id: raw_only}, and the ids whose stored flag differs from the check run on the row's text now."""
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        rows = await c.fetch(f"SELECT doc->>'id' AS id, raw_only, ({_RAW_ONLY}) AS now FROM {db[coll]._tbl}")
    return {r["id"]: r["raw_only"] for r in rows}, [r["id"] for r in rows if r["raw_only"] is not r["now"]]


async def _old_table(db, docs):
    """The table as docstore made it before #549 (no raw_only, no trigger), with `docs` in it."""
    from docstore.values import _dump, _jsonb_text, _key
    pool = await db.client._pool.get()
    tbl = db.subs._tbl
    async with pool.acquire() as conn:
        await conn.execute(f'CREATE SCHEMA "{db._schema}"')
        await conn.execute(f"CREATE TABLE {tbl} (seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, "
                           "doc jsonb NOT NULL)")
        for i, d in enumerate(docs):
            raw = _dump({"_id": i, **d})
            await conn.execute(f"INSERT INTO {tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                               _key(i), raw, _jsonb_text(raw))


@db_only
def test_nested_exclusions_stay_in_postgres_with_the_same_values(monkeypatch):
    from docstore import AsyncIOMotorClient, _match, _project
    loaded: list[str] = []
    real_load = docstore._load
    monkeypatch.setattr(docstore, "_load", lambda raw: (loaded.append(raw), real_load(raw))[1])

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await db.subs.insert_many([dict(d) for d in DOCS])
            everything = await db.subs.find({}).to_list(None)
            out = {}
            for flt in ({}, {"reports.kredo_cartrust.status": "done"}, {"id": {"$in": ["c", "d", "e"]}}):
                loaded.clear()
                got = await db.subs.find(flt, LIST_EXCLUDE).sort("id", 1).to_list(None)
                expected = [_project(dict(d), LIST_EXCLUDE) for d in sorted(everything, key=lambda d: d["id"])
                            if _match(d, flt)]
                out[repr(flt)] = (got == expected, {real_load(r).get("id") for r in loaded if PDF in r})
            return out
        finally:
            await _drop(client, db)

    out = asyncio.run(go())
    assert all(same for same, _ in out.values()), out
    # Only the array, NUL and exponent rows bring a PDF out, even when the filter reads the report's status
    assert out["{}"][1] == {"c", "d", "e"}
    assert out[repr({"reports.kredo_cartrust.status": "done"})][1] <= {"c", "d", "e"}
    assert out[repr({"id": {"$in": ["c", "d", "e"]}})][1] == {"c", "d", "e"}


@db_only
def test_every_write_path_sets_raw_only():
    from docstore import AsyncIOMotorClient
    from pymongo.errors import DuplicateKeyError

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.things
        try:
            await c.insert_one({"_id": 1, "id": "one", "x": 1.5})                              # insert_one
            await c.insert_many([{"_id": 2, "id": "two", "x": 1e20}, {"_id": 3, "id": "three"}])  # bulk
            with pytest.raises(DuplicateKeyError):                                              # one-by-one fallback
                await c.insert_many([{"_id": 4, "id": "four", "s": "a\x00b"}, {"_id": 1, "id": "dup"}], ordered=False)
            seen = [await _flags(db, "things")]
            await c.update_one({"id": "one"}, {"$set": {"x": 2e30}})                            # update
            await c.update_many({"id": {"$in": ["two", "three"]}}, {"$set": {"x": 7}})          # update_many
            await c.replace_one({"id": "four"}, {"id": "four", "s": "plain"})                   # replace
            await c.update_one({"id": "five"}, {"$set": {"x": 1e-07}}, upsert=True)             # upsert
            await c.find_one_and_update({"id": "three"}, {"$set": {"y": 3e40}})                 # find_one_and_update
            await c.find_one_and_replace({"id": "two"}, {"id": "two", "s": "b\x00"})            # find_one_and_replace
            seen.append(await _flags(db, "things"))
            return seen
        finally:
            await _drop(client, db)

    (first, bad1), (second, bad2) = asyncio.run(go())
    assert bad1 == [] and bad2 == []
    assert first == {"one": False, "two": True, "three": False, "four": True}
    assert second == {"one": True, "two": True, "three": True, "four": False, "five": True}


@db_only
def test_an_older_writer_keeps_the_flag_right():
    """Review of #568: during a rolling deploy or after a rollback, code that knows nothing of raw_only writes raw and
    doc only. A row it changes to hold a NUL or an exponent number must still be read whole, and back again."""
    from docstore import AsyncIOMotorClient
    from docstore.values import _dump, _jsonb_text, _key

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await db.subs.insert_many([{"_id": i, **d} for i, d in enumerate(DOCS)])
            pool = await client._pool.get()
            got = []
            async with pool.acquire() as conn:
                for i, doc in [(0, {"id": "a", "note": "x\x00y", "photos": PDF}), (4, {"id": "e", "n": 1.5}),
                               (1, {"id": "b", "big": 7e33})]:
                    raw = _dump({"_id": i, **doc})  # the statement every release before #549 sends
                    await conn.execute(f"UPDATE {db.subs._tbl} SET raw = $2, doc = $3::jsonb WHERE _id = $1",
                                       _key(i), raw, _jsonb_text(raw))
                raw = _dump({"_id": 9, "id": "g", "s": "\x00"})
                await conn.execute(f"INSERT INTO {db.subs._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                                   _key(9), raw, _jsonb_text(raw))
            for i in ("a", "b", "e", "g"):
                got.append(await db.subs.find_one({"id": i}, {"_id": 0, "photos": 0}))
            return got, await _flags(db, "subs")
        finally:
            await _drop(client, db)

    got, (flags, bad) = asyncio.run(go())
    assert got == [{"id": "a", "note": "x\x00y"}, {"id": "b", "big": 7e33}, {"id": "e", "n": 1.5}, {"id": "g", "s": "\x00"}]
    assert isinstance(got[1]["big"], float)
    assert bad == [] and (flags["a"], flags["b"], flags["e"], flags["g"]) == (True, True, False, True)


@db_only
def test_rows_from_before_the_column_read_correctly_and_are_backfilled():
    """A table created before #549: reads work at once (the flag is NULL, the check falls back to the row's text),
    the column and trigger are added without a rewrite, and backfill_raw_only fills it in batches, once."""
    from docstore import AsyncIOMotorClient, _project, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await _old_table(db, DOCS)
            got = await db.subs.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)  # adds the column, all NULL
            before, _ = await _flags(db, "subs")
            n = await backfill_raw_only(db, batch=4)
            after, bad = await _flags(db, "subs")
            again = await backfill_raw_only(db, batch=4)
            got_after = await db.subs.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            tbl = db.subs._tbl
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                note = await conn.fetchval(f"SELECT col_description('{tbl}'::regclass, "
                                           f"(SELECT attnum FROM pg_attribute WHERE attrelid = '{tbl}'::regclass "
                                           "AND attname = 'raw_only'))")
            return got, before, n, after, bad, again, got_after, note
        finally:
            await _drop(client, db)

    got, before, n, after, bad, again, got_after, note = asyncio.run(go())
    expected = [_project(dict(d), LIST_EXCLUDE) for d in DOCS]
    assert got == expected and got_after == expected
    assert set(before.values()) == {None}
    assert n == len(DOCS) and bad == [] and again == 0 and note == "backfilled"
    assert after == FLAGS


@db_only
def test_a_busy_old_table_is_used_at_once_without_the_column_and_the_next_start_adds_it(monkeypatch, caplog):
    """#594: a long transaction holds a table made before #549. First use gives up on raw_only's column and trigger
    within COMMIT_ORDER_LOCK_TIMEOUT_MS (logged), instead of waiting for ever with every query queued behind it;
    reads (a NUL and an exponent row still read whole) and writes work without the column, which no SQL names; the
    next start, with nothing in the way, adds both and reads use them."""
    import logging
    from docstore import AsyncIOMotorClient, _project
    monkeypatch.setattr(docstore, "COMMIT_ORDER_LOCK_TIMEOUT_MS", 300)

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await _old_table(db, DOCS)
            pool = await client._pool.get()
            reader = await pool.acquire()
            tx = reader.transaction()
            await tx.start()
            try:
                await reader.execute(f"SELECT count(*) FROM {db.subs._tbl}")  # a long transaction holding the table
                started = asyncio.get_running_loop().time()
                got = await asyncio.wait_for(db.subs.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None), 5)
                waited = asyncio.get_running_loop().time() - started
                await db.subs.insert_one({"id": "g", "big": 2e30})
                await db.subs.update_one({"id": "f"}, {"$set": {"note": "x\x00y"}})
                written = await db.subs.find({"id": {"$in": ["f", "g"]}}, {"_id": 0}).sort("id", 1).to_list(None)
                without = db.subs._has_raw_only
            finally:
                await tx.rollback()
                await pool.release(reader)
            later = db.subs
            later._ready = False                          # as the next start sees it, with nothing in the way
            again = await later.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            flags, bad = await _flags(db, "subs")
            return got, waited, written, without, later._has_raw_only, again, flags, bad
        finally:
            await _drop(client, db)

    with caplog.at_level(logging.ERROR, logger="docstore"):
        got, waited, written, without, with_it, again, flags, bad = asyncio.run(go())
    expected = [_project(dict(d), LIST_EXCLUDE) for d in DOCS]
    assert waited < 3 and got == expected                              # gave up on the lock; same results
    assert any("could not add the raw_only column" in r.getMessage() for r in caplog.records)
    assert without is False
    assert written == [{"id": "f", "note": "x\x00y"}, {"id": "g", "big": 2e30}]  # NUL and exponent kept exactly
    assert with_it is True and set(flags.values()) == {None}            # the next start added column and trigger
    assert again == expected[:5] + written                              # read through coalesce(raw_only, ...) now


@db_only
def test_a_write_during_the_backfill_keeps_the_flag_right():
    """Review of #568: an older writer changes a row (to hold a NUL) while the backfill is setting that same row. The
    backfill waits for the writer's lock and the trigger works the flag out from the row as committed."""
    from docstore import AsyncIOMotorClient, backfill_raw_only
    from docstore.values import _dump, _jsonb_text, _key

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await _old_table(db, DOCS)
            await db.subs.find_one({"id": "a"}, {"photos": 0})  # adds the column and trigger; old rows stay NULL
            pool = await client._pool.get()
            async with pool.acquire() as writer:
                tx = writer.transaction()
                await tx.start()
                raw = _dump({"_id": 0, "id": "a", "s": "late\x00"})
                await writer.execute(f"UPDATE {db.subs._tbl} SET raw = $2, doc = $3::jsonb WHERE _id = $1",
                                     _key(0), raw, _jsonb_text(raw))
                backfill = asyncio.create_task(backfill_raw_only(db, batch=50))
                await asyncio.sleep(1)
                waited = not backfill.done()
                await tx.commit()
            n = await backfill
            read = await db.subs.find_one({"id": "a"}, {"_id": 0, "photos": 0})
            return waited, n, read, await _flags(db, "subs")
        finally:
            await _drop(client, db)

    waited, n, read, (flags, bad) = asyncio.run(go())
    assert waited and bad == [] and read == {"id": "a", "s": "late\x00"}
    assert flags == {**FLAGS, "a": True}
