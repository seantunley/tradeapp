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
    col = _read_col(LIST_EXCLUDE, {"dealership_id": "x"}, [("created_at", -1)], args, '"s"."t"')
    assert col.count("#-") == 3 and "coalesce(raw_only," in col
    assert args == [["photos"], ["market_values", "pdf_base64"], ["reports", "kredo_cartrust", "certificate_b64"],
                    ["reports", "kredo_cartrust", "pdf_b64"], '"s"."t"']  # the table, for the statement's own check
    assert "raw_only" not in _read_col(LIST_EXCLUDE, {}, None, [])  # no column yet (#594): never named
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
    """The mark on the table's raw_only column ('backfilled <trigger xmin> <function xmin>', #596)."""
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        return await c.fetchval("SELECT col_description($1::text::regclass, (SELECT attnum FROM pg_attribute "
                                "WHERE attrelid = $1::text::regclass AND attname = 'raw_only'))", db[coll]._tbl)


async def _trusted(db, coll):
    """Would a read use the table's flags now (the check every projected read makes, #596)?"""
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        return await c.fetchval(f"SELECT {docstore._trusted_sql('$1::text::regclass')}", db[coll]._tbl)


async def _sql(db, *statements):
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        for s in statements:
            await c.execute(s)


def _right(whole, got):
    """`got` (read under LIST_EXCLUDE) is what projecting the whole documents gives."""
    from docstore import _project
    return got == [_project(dict(d), LIST_EXCLUDE) for d in whole]


def _rule(expr=None):
    """CREATE OR REPLACE of the trigger's function (same OID): docstore's rule, or `expr` in its place."""
    body = docstore._RAW_ONLY_SRC if expr is None else f" BEGIN NEW.raw_only := {expr}; RETURN NEW; END "
    return f"CREATE OR REPLACE FUNCTION {docstore._RAW_ONLY_FN}() RETURNS trigger LANGUAGE plpgsql AS $f${body}$f$"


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
            return got, before, n, after, bad, again, got_after, note, await _trusted(db, "subs")
        finally:
            await _drop(client, db)

    got, before, n, after, bad, again, got_after, note, trusted = asyncio.run(go())
    expected = [_project(dict(d), LIST_EXCLUDE) for d in DOCS]
    assert got == expected and got_after == expected
    assert set(before.values()) == {None}
    assert n == len(DOCS) and bad == [] and again == 0 and note.startswith("backfilled ") and len(note.split()) == 3
    assert after == FLAGS
    assert trusted is True  # reads use the flags once the backfill has marked the table (#596)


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
            with_it, unmarked = later._has_raw_only, await _trusted(db, "subs")
            await backfill_raw_only(db)
            backfilled = await later.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            return got, waited, written, without, (with_it, unmarked), again, flags, await _trusted(db, "subs"), \
                backfilled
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
    assert with_it == (True, False) and again == expected[:5] + written  # not marked yet: worked out from `raw`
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
def test_a_running_server_stops_using_the_flags_the_moment_the_trigger_is_off(monkeypatch, caplog):
    """#596, one process, no restart: the trigger is disabled, rows change (a NUL and an exponent arrive, a NUL leaves:
    their flags go stale) and one is added, then it is enabled again. Every read stays right, because each statement
    checks the trigger and the mark itself; trusting the stale flags would have read lossy values. A backfill while it
    is off skips the table (logged); after it is back, the next one recomputes the flags and reads use them again."""
    import logging
    from docstore import AsyncIOMotorClient, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs
        trusted, right = [], []

        async def read():
            whole = await c.find({}).sort("id", 1).to_list(None)
            right.append(_right(whole, await c.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)))
            trusted.append(await _trusted(db, "subs"))

        try:
            await c.insert_many([{"_id": i, **d} for i, d in enumerate(DOCS)])
            await read()                                                       # a new table: marked, used
            await _sql(db, f"ALTER TABLE {c._tbl} DISABLE TRIGGER docstore_raw_only")
            await c.update_one({"id": "a"}, {"$set": {"note": "x\x00y"}})      # stays False, should be True
            await c.update_one({"id": "b"}, {"$set": {"big": 7e33}})           # stays False, should be True
            await c.update_one({"id": "d"}, {"$set": {"reports": {}}})         # stays True, should be False
            await c.insert_one({"_id": 9, "id": "g", "s": "\x00"})             # NULL: worked out from `raw`
            await read()                                                       # off
            skipped = await backfill_raw_only(db)
            await read()                                                       # skipped: still not used
            await _sql(db, f"ALTER TABLE {c._tbl} ENABLE ALWAYS TRIGGER docstore_raw_only")
            await read()                                                       # back on: new xmin, mark stale
            _, stale = await _flags(db, "subs")
            with monkeypatch.context() as m:                                   # what trusting them would read
                m.setattr(docstore, "_trusted_sql", lambda rel: f"{rel} IS NOT NULL")
                wrong = await c.find({"id": {"$in": ["a", "b"]}}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            n = await backfill_raw_only(db)
            await read()
            flags, bad = await _flags(db, "subs")
            return trusted, right, skipped, stale, wrong, n, flags, bad
        finally:
            await _drop(client, db)

    with caplog.at_level(logging.WARNING, logger="docstore"):
        trusted, right, skipped, stale, wrong, n, flags, bad = asyncio.run(go())
    assert right == [True] * 5
    assert trusted == [True, False, False, False, True]
    assert skipped == 0 and any("not docstore's as it should be" in r.getMessage() for r in caplog.records)
    assert sorted(stale) == ["a", "b", "d", "g"]
    assert wrong[0]["note"] != "x\x00y" and not isinstance(wrong[1]["big"], float)  # stale flags would be lossy
    assert n == 4 and bad == [] and flags == {**FLAGS, "a": True, "b": True, "d": False, "g": True}


@db_only
def test_a_write_in_a_replica_session_still_sets_the_flag():
    """#596: a trigger made before (enabled 'O') is set to ALWAYS at the next start, so a write with
    session_replication_role = replica (a logical replication apply, a restore) still sets raw_only, and reads keep
    using the flags."""
    from docstore import AsyncIOMotorClient, backfill_raw_only
    from docstore.values import _dump, _jsonb_text, _key

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        tbl = db.subs._tbl
        try:
            await db.subs.insert_many([{"_id": i, **d} for i, d in enumerate(DOCS)])
            await _sql(db, f"ALTER TABLE {tbl} ENABLE TRIGGER docstore_raw_only")  # as made before #596
            db.subs._ready = False                                                  # the next start
            await db.subs.find_one({"id": "f"})
            await backfill_raw_only(db)
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                enabled = await conn.fetchval("SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = $1::text::regclass "
                                              "AND tgname = 'docstore_raw_only'", tbl)
                await conn.execute("SET session_replication_role = replica")
                try:
                    raw = _dump({"_id": 0, "id": "a", "s": "x\x00y", "photos": PDF})
                    await conn.execute(f"UPDATE {tbl} SET raw = $2, doc = $3::jsonb WHERE _id = $1",
                                       _key(0), raw, _jsonb_text(raw))
                finally:
                    await conn.execute("RESET session_replication_role")
            read = await db.subs.find_one({"id": "a"}, {"_id": 0, "photos": 0})
            return enabled, read, await _trusted(db, "subs"), await _flags(db, "subs")
        finally:
            await _drop(client, db)

    enabled, read, trusted, (flags, bad) = asyncio.run(go())
    assert enabled == "A" and trusted is True
    assert bad == [] and flags["a"] is True and read == {"id": "a", "s": "x\x00y"}


@db_only
def test_the_function_replaced_in_place_is_caught(monkeypatch, caplog):
    """#596: CREATE OR REPLACE FUNCTION keeps the function's OID, so the trigger's own row doesn't change, but it
    writes a new pg_proc row version. Rows written under a wrong replacement are not trusted (reads stay right). A
    backfill run while the wrong rule is still in place marks nothing (its body isn't docstore's), nor are the flags
    used after the rule is put back, until the backfill recomputes them and marks the table under it."""
    import logging
    from docstore import AsyncIOMotorClient, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs

        async def state():
            whole = await c.find({}).sort("id", 1).to_list(None)
            return await _trusted(db, "subs"), _right(whole, await c.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None))

        try:
            await c.insert_many([{"_id": i, **d} for i, d in enumerate(DOCS)])
            before = await _trusted(db, "subs")
            first_note = await _note(db, "subs")
            try:
                await _sql(db, _rule("false"))                                 # a wrong rule, same OID
                await c.update_one({"id": "a"}, {"$set": {"note": "x\x00y"}})  # flag False: stale
                during = await state()
                n_wrong = await backfill_raw_only(db)                         # the wrong rule still in place
                after_wrong = await state(), await _note(db, "subs") == first_note
                # Were the body check ever to miss one, the backfill's own check of every flag still marks nothing.
                with monkeypatch.context() as m:
                    m.setattr(docstore, "_TRIGGER_OK", docstore._TRIGGER_OK.split(" AND md5(")[0])
                    await backfill_raw_only(db)
                    checked = await state(), await _note(db, "subs") == first_note
            finally:
                await _sql(db, _rule())                                        # the rule put back
            put_back = await _trusted(db, "subs")
            n = await backfill_raw_only(db)
            return (before, during, n_wrong, after_wrong, checked, put_back, n, await _trusted(db, "subs"),
                    await _flags(db, "subs"))
        finally:
            await _drop(client, db)

    with caplog.at_level(logging.WARNING, logger="docstore"):
        before, during, n_wrong, (after_wrong, unmarked), (checked, still_unmarked), put_back, n, trusted, \
            (flags, bad) = asyncio.run(go())
    assert before is True and during == (False, True)
    assert n_wrong == 0 and after_wrong == (False, True) and unmarked  # reads right; the mark left as it was
    assert any("not docstore's as it should be" in r.getMessage() for r in caplog.records)
    assert checked == (False, True) and still_unmarked
    assert any("came out different from the check" in r.getMessage() for r in caplog.records)
    assert put_back is False
    assert n == 1 and trusted is True and bad == [] and flags["a"] is True


@db_only
def test_the_trigger_changing_during_a_backfill_leaves_the_table_unmarked(monkeypatch):
    """#596: the backfill takes the mark before its pass. The trigger is disabled, a row changed and the trigger
    enabled again while it runs: the mark it then writes no longer matches, so reads don't use the flags (and stay
    right) until the next backfill, which marks the table."""
    from docstore import AsyncIOMotorClient, _project, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs
        try:
            await _old_table(db, DOCS)
            await c.find_one({"id": "f"})                       # first use: column and trigger, not yet marked
            real_mark = docstore._raw_only_mark

            async def mark_then_change(conn, tbl):
                mark = await real_mark(conn, tbl)
                await _sql(db, f"ALTER TABLE {tbl} DISABLE TRIGGER docstore_raw_only")
                await c.update_one({"id": "a"}, {"$set": {"note": "x\x00y"}})
                await _sql(db, f"ALTER TABLE {tbl} ENABLE ALWAYS TRIGGER docstore_raw_only")
                return mark

            with monkeypatch.context() as m:
                m.setattr(docstore, "_raw_only_mark", mark_then_change)
                await backfill_raw_only(db, batch=2)
            unmarked = await _trusted(db, "subs")
            got = await c.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
            again = await backfill_raw_only(db, batch=2)
            return unmarked, got, again, await _trusted(db, "subs"), await _flags(db, "subs")
        finally:
            await _drop(client, db)

    unmarked, got, again, trusted, (flags, bad) = asyncio.run(go())
    docs = [dict(d) for d in DOCS]
    docs[0]["note"] = "x\x00y"
    assert unmarked is False and got == [_project(d, LIST_EXCLUDE) for d in docs]
    assert again == 0 and trusted is True and bad == [] and flags == {**FLAGS, "a": True}


@db_only
def test_a_write_in_flight_under_a_replaced_function_is_waited_for():
    """#596: a transaction inserts a row under a wrong function (its flag stale) and is still open when the rule is put
    back and the backfill starts. Nothing locks the table against that, so the backfill waits for writes already in
    flight before its pass: the row is checked, and the table is marked only with every flag right."""
    from docstore import AsyncIOMotorClient, backfill_raw_only
    from docstore.values import _dump, _jsonb_text, _key

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs
        restored = False
        try:
            await c.insert_many([{"_id": i, **d} for i, d in enumerate(DOCS)])
            pool = await client._pool.get()
            try:
                await _sql(db, _rule("false"))
                async with pool.acquire() as writer:
                    tx = writer.transaction()
                    await tx.start()
                    raw = _dump({"_id": 9, "id": "g", "s": "\x00"})
                    await writer.execute(f"INSERT INTO {c._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                                         _key(9), raw, _jsonb_text(raw))
                    await _sql(db, _rule())
                    restored = True
                    backfill = asyncio.create_task(backfill_raw_only(db))
                    await asyncio.sleep(1)
                    waited = not backfill.done()
                    await tx.commit()
                await backfill
            finally:
                if not restored:
                    await _sql(db, _rule())
            read = await c.find_one({"id": "g"}, {"_id": 0, "photos": 0})
            return waited, read, await _trusted(db, "subs"), await _flags(db, "subs")
        finally:
            await _drop(client, db)

    waited, read, trusted, (flags, bad) = asyncio.run(go())
    assert waited and read == {"id": "g", "s": "\x00"}
    assert trusted is True and bad == [] and flags == {**FLAGS, "g": True}


SEALED_LIKE = [  # #858: exponent-looking text inside strings, with and without JSON punctuation around it
    {"id": "s1", "pdf_b64": PDF, "sealed": "fe1:3e5a0c:9e7Zq+/=", "note": "ratio 1:2E3x"},
    {"id": "s2", "pdf_b64": PDF, "seal": ["fe1:12e4:", "a:-4e+1b"]},
    {"id": "s3", "pdf_b64": PDF, "note": "range [3e5]", "t": "a, 1e5 ,b", "q": 'say "x": 2e9}', "4e4": "key"},
]
REAL_EXPONENTS = [  # still read whole: closed by ',', '}' or ']', with or without spaces
    {"id": "r1", "pdf_b64": PDF, "v": [1, 2e30]},
    {"id": "r2", "pdf_b64": PDF, "v": {"x": 5e-05}},
]


@db_only
def test_exponent_like_text_in_a_string_keeps_the_projection(monkeypatch):
    """#858: a sealed value is "fe1:<key id>:<base64>". When what follows a ':' started like "3e5", the old rule read
    the whole row (PDF and photos) on every projected read. Numbers in exponent form are still read whole."""
    from docstore import AsyncIOMotorClient
    loaded: list[str] = []
    real_load = docstore._load
    monkeypatch.setattr(docstore, "_load", lambda raw: (loaded.append(raw), real_load(raw))[1])

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await db.subs.insert_many([dict(d) for d in SEALED_LIKE + REAL_EXPONENTS])
            loaded.clear()
            got = await db.subs.find({}, {"_id": 0, "pdf_b64": 0}).sort("id", 1).to_list(None)
            whole = {real_load(r).get("id") for r in loaded if PDF in r}
            return got, whole, await _flags(db, "subs"), await _trusted(db, "subs")
        finally:
            await _drop(client, db)

    got, whole, (flags, bad), trusted = asyncio.run(go())
    assert whole == {"r1", "r2"} and trusted is True and bad == []
    assert flags == {"s1": False, "s2": False, "s3": False, "r1": True, "r2": True}
    assert [g["id"] for g in got] == ["r1", "r2", "s1", "s2", "s3"] and all("pdf_b64" not in g for g in got)
    assert got[0]["v"] == [1, 2e30] and isinstance(got[0]["v"][1], float) and got[1]["v"] == {"x": 5e-05}
    assert got[4]["q"] == 'say "x": 2e9}' and got[4]["4e4"] == "key"


V1_SRC = (r" BEGIN NEW.raw_only := position(chr(92) || 'u0000' in NEW.raw) > 0 OR NEW.raw ~ "
          r"'[,:[][[:space:]]*-?[0-9]+(\.[0-9]+)?[eE][-+]?[0-9]'; RETURN NEW; END ")


@db_only
@pytest.mark.parametrize("search_path", [None, "docstore_internal, public"])
def test_a_table_on_the_earlier_rule_moves_to_this_one(search_path):
    """#858: a table whose trigger still calls raw_only_v1 (made by an earlier release) is moved to this rule at the
    next start, its flags are not used until the backfill has recomputed them, and then the sealed-looking row keeps
    its projection again. Also when docstore_internal is on the search path (review: the function's name then reads
    without its schema)."""
    from docstore import AsyncIOMotorClient, _add_raw_only, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs
        try:
            await c.insert_many([dict(d) for d in SEALED_LIKE + REAL_EXPONENTS])
            await _sql(db, "CREATE SCHEMA IF NOT EXISTS docstore_internal",
                       f"CREATE OR REPLACE FUNCTION docstore_internal.raw_only_v1() RETURNS trigger LANGUAGE plpgsql "
                       f"AS $f${V1_SRC}$f$",
                       f"CREATE OR REPLACE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON {c._tbl} "
                       "FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()",
                       f"ALTER TABLE {c._tbl} ENABLE ALWAYS TRIGGER docstore_raw_only",
                       f"UPDATE {c._tbl} SET raw = raw")                    # the old rule sets every flag
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                old = {r["id"]: r["raw_only"] for r in await conn.fetch(
                    f"SELECT doc->>'id' AS id, raw_only FROM {c._tbl}")}
            on_old = await _trusted(db, "subs")
            if search_path:
                async with pool.acquire() as conn, conn.transaction():
                    await conn.execute(f"SET LOCAL search_path TO {search_path}")
                    await _add_raw_only(conn, c._tbl)
            else:
                c._ready = False                                              # the next start
                await c.find_one({"id": "s1"}, {"pdf_b64": 0})
            async with pool.acquire() as conn:
                fn = await conn.fetchval("SELECT tgfoid::regprocedure::text FROM pg_trigger WHERE tgrelid = "
                                         "$1::text::regclass AND tgname = 'docstore_raw_only'", c._tbl)
            moved = await _trusted(db, "subs")
            n = await backfill_raw_only(db)
            return old, on_old, fn, moved, n, await _trusted(db, "subs"), await _flags(db, "subs")
        finally:
            await _drop(client, db)

    old, on_old, fn, moved, n, trusted, (flags, bad) = asyncio.run(go())
    assert old["s1"] is True and old["s2"] is True and old["s3"] is True  # what the earlier rule did
    assert on_old is False                              # an earlier rule's flags are never trusted
    assert fn == f"{docstore._RAW_ONLY_FN}()" and moved is False
    assert n == 3 and trusted is True and bad == []
    assert flags == {"s1": False, "s2": False, "s3": False, "r1": True, "r2": True}


@db_only
def test_a_table_that_refuses_updates_does_not_stop_the_others(caplog):
    """#937: the audit table is append-only, so the backfill can't set its old rows. It used to end there, at every
    start, and leave every table after it (cars, covers, specs) unfinished. The guard is not opened for this."""
    from docstore import AsyncIOMotorClient, backfill_raw_only

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            for name in ("audit", "subs", "zlast"):  # the backfill goes in name order
                await db[name].insert_many([dict(d) for d in DOCS])
                await _sql(db, f"ALTER TABLE {db[name]._tbl} DISABLE TRIGGER docstore_raw_only",
                           f"UPDATE {db[name]._tbl} SET raw_only = NULL",  # as rows from before the column
                           f"ALTER TABLE {db[name]._tbl} ENABLE ALWAYS TRIGGER docstore_raw_only")
            await _sql(db, f'CREATE FUNCTION "{db._schema}".refuse() RETURNS trigger LANGUAGE plpgsql AS '
                           "$f$ BEGIN RAISE EXCEPTION 'append-only' USING ERRCODE = '42501'; END $f$",
                       f"CREATE TRIGGER refuse BEFORE UPDATE ON {db.audit._tbl} FOR EACH ROW EXECUTE FUNCTION "
                       f'"{db._schema}".refuse()')
            n = await backfill_raw_only(db)
            again = await backfill_raw_only(db)
            got = {name: (await _trusted(db, name), (await _flags(db, name))[0]) for name in ("audit", "subs", "zlast")}
            whole = await db.audit.find({}).sort("id", 1).to_list(None)
            read = await db.audit.find({}, dict(LIST_EXCLUDE)).sort("id", 1).to_list(None)
            return n, again, got, whole, read
        finally:
            await _drop(client, db)

    n, again, got, whole, read = asyncio.run(go())
    assert n == 2 * len(DOCS) and again == 0
    assert got["subs"] == got["zlast"] == (True, FLAGS)
    assert got["audit"] == (False, dict.fromkeys(FLAGS))      # untouched, and its flags are not used
    assert len(whole) == len(DOCS) and _right(whole, read)    # reads stay right
    said = [r.getMessage() for r in caplog.records if "not backfilled" in r.getMessage()]
    assert len(said) == 2 and all("audit" in s and "append-only" in s for s in said)  # one warning per start


@db_only
def test_the_wait_for_writes_in_flight_is_bounded(monkeypatch, caplog):
    """#596 review: a write transaction left open doesn't hold the backfill, or its connection, for ever. After
    RAW_ONLY_WAIT_S it leaves the tables unmarked (logged) for the next start, and reads stay right meanwhile."""
    import logging
    from docstore import AsyncIOMotorClient, _project, backfill_raw_only
    monkeypatch.setattr(docstore, "RAW_ONLY_WAIT_S", 0.5)

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        c = db.subs
        try:
            await _old_table(db, DOCS)
            await c.find_one({"id": "f"})                       # first use: column and trigger, not yet marked
            pool = await client._pool.get()
            async with pool.acquire() as writer:
                tx = writer.transaction()
                await tx.start()
                await writer.execute("SELECT txid_current()")   # a transaction that writes, left open
                started = asyncio.get_running_loop().time()
                n = await asyncio.wait_for(backfill_raw_only(db), 10)
                took = asyncio.get_running_loop().time() - started
                unmarked = await _trusted(db, "subs")
                got = await c.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
                await tx.rollback()
            n2 = await backfill_raw_only(db)                     # the next start
            return n, took, unmarked, got, n2, await _trusted(db, "subs")
        finally:
            await _drop(client, db)

    with caplog.at_level(logging.WARNING, logger="docstore"):
        n, took, unmarked, got, n2, trusted = asyncio.run(go())
    assert n == 0 and took < 5 and unmarked is False
    assert got == [_project(dict(d), LIST_EXCLUDE) for d in DOCS]
    assert any("still open after" in r.getMessage() for r in caplog.records)
    assert n2 == len(DOCS) and trusted is True
