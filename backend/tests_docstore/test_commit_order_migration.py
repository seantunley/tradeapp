"""Adding the commit-order column to an existing audit table (#309): no rewrite, no long lock, never fatal.

The tables hold the whole trail in production, so the migration must be safe on a large, busy table: it adds a
column without rewriting the table, waits for its lock only briefly, builds its index without blocking writes, and
if it can't do any of that, the app keeps working and says so."""
import asyncio
import logging
import uuid

import pytest

from test_api_core import URL, pytestmark  # noqa: F401  (pytestmark: skip without a database)


async def _old_table(db, rows: int):
    """An audit table as it was before #309: the old layout, with rows in it."""
    import docstore
    pool = await db.client._pool.get()
    await db._ensure_schema(pool)
    tbl = db["audit_events"]._tbl
    async with pool.acquire() as c:
        await c.execute(f"CREATE TABLE {tbl} (seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, doc jsonb NOT NULL)")
        for i in range(rows):
            doc = {"id": f"old{i}", "at": f"2026-11-0{1 + i % 9}T10:00:00+00:00", "op": "event", "event": "auth.login_failed"}
            await c.execute(f"INSERT INTO {tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                            docstore.values._key(doc["id"]), docstore.values._dump(doc), docstore.values._jsonb_text(docstore.values._dump(doc)))
    return tbl


async def _with_db(scenario):
    from docstore import AsyncIOMotorClient
    client = AsyncIOMotorClient(URL)
    name = f"t_{uuid.uuid4().hex[:10]}"
    try:
        return await scenario(client, name)
    finally:
        pool = await client._pool.get()
        async with pool.acquire() as c:
            await c.execute(f'DROP SCHEMA IF EXISTS "{client[name]._schema}" CASCADE')
        await client._pool.close()


def test_an_existing_table_gets_the_column_without_a_rewrite_and_old_rows_sort_first():
    import docstore

    async def scenario(client, name):
        db = client[name]
        tbl = await _old_table(db, 30)
        pool = await client._pool.get()
        async with pool.acquire() as c:
            before = await c.fetchval("SELECT relfilenode FROM pg_class WHERE oid = $1::regclass", tbl)
        await db.audit_events.insert_one({"id": "new1", "at": "2026-12-05T08:00:00+00:00", "op": "event", "event": "auth.login_failed"})
        await docstore.index_builds_done()  # built in the background: the insert above did not wait for it
        async with pool.acquire() as c:
            after = await c.fetchval("SELECT relfilenode FROM pg_class WHERE oid = $1::regclass", tbl)
            txids = await c.fetch(f"SELECT doc->>'id' AS id, txid FROM {tbl} ORDER BY seq")
            valid = await c.fetchval("SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid "
                                     "WHERE c.relname LIKE '%audit_events__commit'")
        # Up to the new row's own transaction. The oldest one still running would also wait for other tests' open
        # transactions, in any database on this server.
        rows, _ = await db.audit_events.committed_after({"event": "auth.login_failed"}, (0, -1), txids[-1]["txid"] + 1, 100,
                                                          unstamped_after=-1)
        return before, after, txids, valid, rows

    before, after, txids, valid, rows = asyncio.run(_with_db(scenario))
    assert before == after                                         # not rewritten
    assert all(r["txid"] is None for r in txids[:30]) and txids[30]["txid"] is not None  # old rows untouched, new ones filled
    assert valid is True                                           # the index was built, and is usable
    assert [d["id"] for _, d in rows][:30] == [f"old{i}" for i in range(30)] and rows[-1][1]["id"] == "new1"


def test_a_process_that_finds_the_column_in_place_takes_no_lock_on_a_busy_table():
    async def scenario(client, name):
        db = client[name]
        await db.audit_events.insert_one({"id": "a", "at": "2026-12-05T08:00:00+00:00"})
        pool = await client._pool.get()
        busy = await pool.acquire()
        tx = busy.transaction()
        await tx.start()
        try:
            # a long reader: anything taking ALTER TABLE's exclusive lock would have to wait for it
            await busy.execute(f"SELECT count(*) FROM {db.audit_events._tbl}")
            started = asyncio.get_running_loop().time()
            again = db.audit_events
            again._ready = False                       # as another process starting now sees it
            await asyncio.wait_for(again._conn_pool(), 3)
            return asyncio.get_running_loop().time() - started
        finally:
            await tx.rollback()
            await pool.release(busy)

    assert asyncio.run(_with_db(scenario)) < 2.5  # it did not wait for the lock: nothing to change


def test_a_migration_that_cannot_get_its_lock_gives_up_quickly_and_the_app_keeps_working(monkeypatch, caplog):
    import docstore
    monkeypatch.setattr(docstore, "COMMIT_ORDER_LOCK_TIMEOUT_MS", 300)

    async def scenario(client, name):
        db = client[name]
        tbl = await _old_table(db, 3)
        pool = await client._pool.get()
        reader = await pool.acquire()
        tx = reader.transaction()
        await tx.start()
        try:
            await reader.execute(f"SELECT count(*) FROM {tbl}")  # a long transaction holding the table
            started = asyncio.get_running_loop().time()
            await asyncio.wait_for(db.audit_events.insert_one({"id": "during", "at": "2026-12-05T08:00:00+00:00"}), 5)
            waited = asyncio.get_running_loop().time() - started
        finally:
            await tx.rollback()
            await pool.release(reader)
        try:
            await db.audit_events.committed_after({}, (0, -1), 10 ** 12, 10)
            said = None
        except RuntimeError as e:
            said = str(e)
        later = db.audit_events
        later._ready = False                           # as the next start sees it, with nothing in the way
        await later._conn_pool()
        rows, _ = await later.committed_after({}, (0, -1), 10 ** 12, 10, unstamped_after=-1)
        await docstore.index_builds_done()
        return waited, said, len(rows)

    with caplog.at_level(logging.ERROR, logger="docstore"):
        waited, said, rows = asyncio.run(_with_db(scenario))
    assert waited < 3                                     # gave up on the lock instead of holding every query up
    assert said and "not being stamped" in said          # the scans say why, as a rule failure
    assert any("could not add the txid column" in r.getMessage() for r in caplog.records)
    assert rows == 4                                      # the next start added it; nothing written meanwhile was lost


def test_every_new_row_is_stamped_and_the_reader_refuses_while_stamping_is_off():
    """A writer can't leave txid empty or set it, and with the trigger gone the reader stops instead of moving on;
    rows written meanwhile are read, by row number, once it is back."""
    import docstore

    async def scenario(client, name):
        db = client[name]
        coll = db.audit_events
        await coll.insert_one({"id": "first", "at": "2026-12-05T08:00:00+00:00"})
        pool = await client._pool.get()
        async with pool.acquire() as c:
            await c.execute(f"INSERT INTO {coll._tbl} (_id, raw, doc, txid) VALUES ('x0', '{{\"id\": \"zero\"}}', "
                            "'{\"id\": \"zero\"}', 0)")
            zero = await c.fetchval(f"SELECT txid FROM {coll._tbl} WHERE _id = 'x0'")
        rows, high = await coll.committed_after({}, (0, -1), 10 ** 12, 10)  # a reader that has read everything so far
        place = (max(p for p, _ in rows), high)
        async with pool.acquire() as c:
            await c.execute(f"ALTER TABLE {coll._tbl} DISABLE TRIGGER {docstore.TXID_TRIGGER}")
            await c.execute(f"ALTER TABLE {coll._tbl} ALTER COLUMN txid DROP DEFAULT")
        await coll.insert_one({"id": "unstamped", "at": "2026-12-05T08:01:00+00:00"})
        try:
            await coll.committed_after({}, place[0], 10 ** 12, 10, unstamped_after=place[1])
            refused = None
        except RuntimeError as e:
            refused = str(e)
        coll._ready = False                              # the next start puts stamping back
        await coll._conn_pool()
        await coll.insert_one({"id": "after", "at": "2026-12-05T08:02:00+00:00"})
        rows, _ = await coll.committed_after({}, place[0], 10 ** 12, 10, unstamped_after=place[1])
        await docstore.index_builds_done()
        return zero, refused, [d["id"] for _, d in rows]

    zero, refused, read = asyncio.run(_with_db(scenario))
    assert zero and zero > 0                             # a writer sending 0 is stamped anyway
    assert refused and "not being stamped" in refused    # no reading past rows it can't place
    assert read == ["unstamped", "after"]                # the row written meanwhile is not passed over
