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


async def _note(db, coll):
    """The mark on the table's raw_only column ('backfilled <xmin>', #596)."""
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        return await c.fetchval("SELECT col_description($1::text::regclass, (SELECT attnum FROM pg_attribute "
                                "WHERE attrelid = $1::text::regclass AND attname = 'raw_only'))", db[coll]._tbl)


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
            note = await _note(db, "subs")
            return got, before, n, after, bad, again, got_after, note, db.subs._has_raw_only
        finally:
            await _drop(client, db)

    got, before, n, after, bad, again, got_after, note, trusted = asyncio.run(go())
    expected = [_project(dict(d), LIST_EXCLUDE) for d in DOCS]
    assert got == expected and got_after == expected
    assert set(before.values()) == {None}
    assert n == len(DOCS) and bad == [] and again == 0 and note.startswith("backfilled ")
    assert after == FLAGS
    assert trusted is True  # this process's reads use the flags once the backfill has marked the table (#596)


@db_only
def test_a_busy_old_table_is_used_at_once_without_the_column_and_the_next_start_adds_it(monkeypatch, caplog):
    """#594: a long transaction holds a table made before #549. First use gives up on raw_only's column and trigger
    within COMMIT_ORDER_LOCK_TIMEOUT_MS (logged), instead of waiting for ever with every query queued behind it;
    reads (a NUL and an exponent row still read whole) and writes work without the column, which no SQL names; the
    next start, with nothing in the way, adds both, and reads use them once backfill_raw_only has set them (#596)."""
    import logging
    from docstore import AsyncIOMotorClient, _project, backfill_raw_only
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
            with_it = later._has_raw_only
            await backfill_raw_only(db)
            backfilled = await later.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            return got, waited, written, without, with_it, again, flags, later._has_raw_only, backfilled
        finally:
            await _drop(client, db)

    with caplog.at_level(logging.ERROR, logger="docstore"):
        got, waited, written, without, with_it, again, flags, trusted, backfilled = asyncio.run(go())
    expected = [_project(dict(d), LIST_EXCLUDE) for d in DOCS]
    assert waited < 3 and got == expected                              # gave up on the lock; same results
    assert any("could not add the raw_only column" in r.getMessage() for r in caplog.records)
    assert without is False
    assert written == [{"id": "f", "note": "x\x00y"}, {"id": "g", "big": 2e30}]  # NUL and exponent kept exactly
    assert set(flags.values()) == {None}                                # the next start added column and trigger
    assert with_it is False and again == expected[:5] + written         # not marked yet: worked out from `raw`
    assert trusted is True and backfilled == again                      # read through coalesce(raw_only, ...) now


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


@db_only
def test_flags_written_while_the_trigger_was_off_are_not_trusted_until_the_backfill(caplog):
    """#596: the trigger is disabled, rows change (a NUL and an exponent arrive, a NUL leaves: their flags go stale)
    and one is added, then it is enabled again. Reads stay right throughout: a start while it is off, or after it is
    back but before the backfill, works the check out from `raw` (re-enabling gave the trigger a new xmin, so the mark
    no longer matches); a backfill while it is off skips the table; the next one recomputes the flags, and reads use
    them again."""
    import logging
    from docstore import AsyncIOMotorClient, _project, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs
        trusted, right = [], []

        async def start():  # as a new start sees the table: flags looked up again, a projected read checked
            c._ready = False
            whole = await c.find({}).sort("id", 1).to_list(None)
            got = await c.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            trusted.append(c._has_raw_only)
            right.append(got == [_project(dict(d), LIST_EXCLUDE) for d in whole])

        try:
            await c.insert_many([{"_id": i, **d} for i, d in enumerate(DOCS)])
            await start()                                                     # a new table: marked, trusted
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                await conn.execute(f"ALTER TABLE {c._tbl} DISABLE TRIGGER docstore_raw_only")
            await c.update_one({"id": "a"}, {"$set": {"note": "x\x00y"}})      # stays False, should be True
            await c.update_one({"id": "b"}, {"$set": {"big": 7e33}})           # stays False, should be True
            await c.update_one({"id": "d"}, {"$set": {"reports": {}}})         # stays True, should be False
            await c.insert_one({"_id": 9, "id": "g", "s": "\x00"})             # NULL: worked out from `raw`
            await start()                                                     # a start while it is off
            skipped = await backfill_raw_only(db)
            async with pool.acquire() as conn:
                await conn.execute(f"ALTER TABLE {c._tbl} ENABLE TRIGGER docstore_raw_only")
            await start()                                                     # back on, not backfilled yet
            _, stale = await _flags(db, "subs")
            c._has_raw_only = True                                            # what trusting them would read
            wrong = await c.find({"id": {"$in": ["a", "b"]}}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            n = await backfill_raw_only(db)
            trusted.append(c._has_raw_only)                                   # this process trusts them again
            await start()
            flags, bad = await _flags(db, "subs")
            return trusted, right, skipped, stale, wrong, n, flags, bad
        finally:
            await _drop(client, db)

    with caplog.at_level(logging.WARNING, logger="docstore"):
        trusted, right, skipped, stale, wrong, n, flags, bad = asyncio.run(go())
    assert right == [True] * 4
    assert trusted == [True, False, False, True, True]
    assert skipped == 0 and any("is disabled or not docstore's" in r.getMessage() for r in caplog.records)
    assert sorted(stale) == ["a", "b", "d", "g"]
    assert wrong[0]["note"] != "x\x00y" and not isinstance(wrong[1]["big"], float)  # stale flags would be wrong
    assert n == 4 and bad == [] and flags == {**FLAGS, "a": True, "b": True, "d": False, "g": True}
