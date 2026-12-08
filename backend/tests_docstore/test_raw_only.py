"""#549: nested exclusions are trimmed in Postgres (#-), and whether a row must be read whole is worked out once at
write time (`raw_only`) instead of a regex over the whole row on every read. Results are unchanged."""
import asyncio
import os
import uuid

import pytest

import docstore
from docstore import _RAW_ONLY, _raw_only, _read_col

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


def test_raw_only_matches_the_sql_check():
    from docstore.values import _dump
    for doc, whole in [({"a": 1.5}, False), ({"a": 1e20}, True), ({"a": [5e-05]}, True), ({"s": "a\x00b"}, True),
                       ({"s": "ab1e5"}, False), ({"s": "x: 1e5"}, True), ({"n": 10 ** 30}, False)]:
        assert _raw_only(_dump(doc)) is whole, doc


def test_nested_exclusions_become_path_deletes():
    args: list = []
    col = _read_col(LIST_EXCLUDE, {"dealership_id": "x"}, [("created_at", -1)], args)
    assert col.count("#-") == 3 and "coalesce(raw_only," in col
    assert args == [["photos"], ["market_values", "pdf_base64"], ["reports", "kredo_cartrust", "certificate_b64"],
                    ["reports", "kredo_cartrust", "pdf_b64"]]
    # a number would be an array index to #-, a field name to Mongo: left to _project
    args = []
    assert "#-" not in _read_col({"deal.0.price": 0, "a.-1": 0, "b.$": 0}, {}, None, args) and args == []
    # a field the filter reads stays whole, so the Python re-check sees it
    args = []
    col = _read_col(LIST_EXCLUDE, {"reports.kredo_cartrust.status": "done"}, None, args)
    assert ["reports", "kredo_cartrust", "pdf_b64"] not in args and ["market_values", "pdf_base64"] in args


async def _drop(client, db):
    pool = await client._pool.get()
    async with pool.acquire() as c:
        await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
    await client._pool.close()
    await docstore.close_loop_pools()


async def _flags(db, coll) -> dict:
    """{id: raw_only} plus the ids whose stored flag differs from the SQL check on the same row."""
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        rows = await c.fetch(f"SELECT doc->>'id' AS id, raw_only, ({_RAW_ONLY}) AS sql FROM {db[coll]._tbl}")
    return {r["id"]: r["raw_only"] for r in rows}, [r["id"] for r in rows if r["raw_only"] is not r["sql"]]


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
    # Only the array, NUL and exponent rows bring the PDF out; a filter on the report keeps that report whole
    assert out["{}"][1] == {"c", "d", "e"}
    assert "a" in out[repr({"reports.kredo_cartrust.status": "done"})][1]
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
def test_rows_from_before_the_column_read_correctly_and_are_backfilled(monkeypatch):
    """A table created before #549 (no raw_only): reads work at once (the flag is NULL, the check falls back to the
    row's text), the column is added without a rewrite, and backfill_raw_only fills it in batches, once."""
    from docstore import AsyncIOMotorClient, _project, backfill_raw_only
    from docstore.values import _dump, _jsonb_text, _key

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            pool = await client._pool.get()
            tbl = db.subs._tbl
            async with pool.acquire() as conn:
                await conn.execute(f'CREATE SCHEMA "{db._schema}"')
                await conn.execute(f"CREATE TABLE {tbl} (seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, "
                                   "doc jsonb NOT NULL)")  # the table as docstore made it before #549
                for i, d in enumerate(DOCS):
                    raw = _dump({"_id": i, **d})
                    await conn.execute(f"INSERT INTO {tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                                       _key(i), raw, _jsonb_text(raw))
            got = await db.subs.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)  # adds the column, all NULL
            before, _ = await _flags(db, "subs")
            n = await backfill_raw_only(db, batch=4)
            after, bad = await _flags(db, "subs")
            again = await backfill_raw_only(db, batch=4)
            got_after = await db.subs.find({}, LIST_EXCLUDE).sort("id", 1).to_list(None)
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
    assert after == {"a": False, "b": False, "c": False, "d": True, "e": True, "f": False}
