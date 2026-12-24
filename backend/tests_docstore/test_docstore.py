"""
docstore behaves like MongoDB for every pattern TradeAPP's backend uses.

Run: `npm run test:backend` (starts a local Postgres and points DATABASE_URL at a test database).
Each expected value below is MongoDB's documented behaviour, not whatever docstore happens to do.
"""
import asyncio
import contextlib
import contextvars
import docstore
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from docstore import AsyncIOMotorClient

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def run(coro_fn):
    """Each test gets its own database (= Postgres schema), dropped afterwards."""
    async def wrapper():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await coro_fn(db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too
    asyncio.run(wrapper())


def test_insert_adds_id_and_preserves_field_order():
    async def t(db):
        doc = {"id": "u1", "name": "Dave", "role": "dealer"}
        res = await db.users.insert_one(doc)
        assert isinstance(doc["_id"], ObjectId) and res.inserted_id == doc["_id"]
        got = await db.users.find_one({"id": "u1"})
        assert list(got) == ["_id", "id", "name", "role"]  # _id first, rest in insertion order
        assert await db.users.find_one({"id": "u1"}, {"_id": 0}) == {"id": "u1", "name": "Dave", "role": "dealer"}
    run(t)


def test_query_operators():
    async def t(db):
        await db.s.insert_many([
            {"id": "a", "status": "pending", "tags": ["x", "y"], "deal": {"done": True}, "price": 100, "flag": True},
            {"id": "b", "status": "priced", "tags": ["y"], "deal": {"done": False}, "price": 250.5, "dealership_id": None},
            {"id": "c", "status": "draft", "items": [{"sku": "k1"}, {"sku": "k2"}], "price": "n/a", "flag": 1},
        ])
        ids = lambda docs: sorted(d["id"] for d in docs)
        f = lambda q: db.s.find(q, {"_id": 0}).to_list(None)
        assert ids(await f({"tags": "x"})) == ["a"]                      # equality matches array elements
        assert ids(await f({"items.sku": "k2"})) == ["c"]                # dotted path through array of docs
        assert ids(await f({"deal.done": True})) == ["a"]
        assert ids(await f({"dealership_id": None})) == ["a", "b", "c"]  # null matches missing
        assert ids(await f({"dealership_id": {"$in": [None, ""]}})) == ["a", "b", "c"]
        assert ids(await f({"dealership_id": {"$exists": True}})) == ["b"]
        assert ids(await f({"status": {"$ne": "draft"}})) == ["a", "b"]
        assert ids(await f({"status": {"$nin": ["draft", "priced"]}})) == ["a"]
        assert ids(await f({"price": {"$gte": 100}})) == ["a", "b"]      # "n/a" is a string: not comparable
        assert ids(await f({"price": {"$gt": 100, "$lt": 300}})) == ["b"]
        assert ids(await f({"flag": True})) == ["a"]                     # true never equals 1
        assert ids(await f({"status": {"$regex": "^PRI", "$options": "i"}})) == ["b"]
        assert ids(await f({"$or": [{"id": "a"}, {"price": {"$gt": 200}}]})) == ["a", "b"]  # mixed push-down
        assert ids(await f({"$and": [{"tags": "y"}, {"status": {"$in": ["priced", "draft"]}}]})) == ["b"]
        assert ids(await f({"id": {"$in": ["a", "c"]}, "status": {"$ne": "x"}})) == ["a", "c"]
    run(t)


def test_updates_counts_and_upserts():
    async def t(db):
        await db.users.insert_one({"id": "u1", "wallet": {"balance": 10}})
        r = await db.users.update_one({"id": "u1"}, {"$set": {"wallet.limit": 5, "profile.city": "CPT"}, "$inc": {"wallet.balance": 2.5, "visits": 1}})
        assert (r.matched_count, r.modified_count, r.upserted_id) == (1, 1, None)
        u = await db.users.find_one({"id": "u1"}, {"_id": 0})
        assert u == {"id": "u1", "wallet": {"balance": 12.5, "limit": 5}, "profile": {"city": "CPT"}, "visits": 1}
        r = await db.users.update_one({"id": "u1"}, {"$set": {"visits": 1}})  # no change
        assert (r.matched_count, r.modified_count) == (1, 0)
        await db.users.update_one({"id": "u1"}, {"$unset": {"profile": ""}, "$push": {"log": {"$each": ["a", "b"]}}})
        assert await db.users.find_one({"id": "u1"}, {"_id": 0, "log": 1, "profile": 1}) == {"log": ["a", "b"]}
        r = await db.users.update_one({"id": "nobody"}, {"$set": {"x": 1}})
        assert (r.matched_count, r.modified_count) == (0, 0)
        r = await db.settings.update_one({"_id": "catalogue", "scope": "global"}, {"$set": {"v": 1}, "$setOnInsert": {"created": True}}, upsert=True)
        assert r.upserted_id == "catalogue" and r.matched_count == 0
        r = await db.settings.update_one({"_id": "catalogue"}, {"$set": {"v": 2}, "$setOnInsert": {"created": "again"}}, upsert=True)
        assert r.upserted_id is None and r.modified_count == 1
        assert await db.settings.find_one({"_id": "catalogue"}) == {"_id": "catalogue", "scope": "global", "v": 2, "created": True}
        await db.m.insert_many([{"k": 1, "n": 0}, {"k": 1, "n": 0}, {"k": 2, "n": 0}])
        r = await db.m.update_many({"k": 1}, {"$inc": {"n": 1}})
        assert (r.matched_count, r.modified_count) == (2, 2)
        assert (await db.m.delete_many({"k": 1})).deleted_count == 2
        assert (await db.m.delete_one({"k": 99})).deleted_count == 0
        assert await db.m.count_documents({}) == 1
    run(t)


def test_counter_is_atomic_under_concurrency():
    """next_submission_reference() relies on this: 25 parallel requests must get 25 different numbers."""
    async def t(db):
        async def bump():
            r = await db.counters.find_one_and_update({"_id": "submission_ref"}, {"$inc": {"seq": 1}}, upsert=True, return_document=True)
            return r["seq"]
        seqs = await asyncio.gather(*[bump() for _ in range(25)])
        assert sorted(seqs) == list(range(1, 26))
        before = await db.counters.find_one_and_update({"_id": "submission_ref"}, {"$inc": {"seq": 1}}, return_document=ReturnDocument.BEFORE)
        assert before["seq"] == 25
    run(t)


@pytest.mark.parametrize("change", ["update", "delete", "update in a transaction"])
def test_a_write_waiting_for_a_busy_record_holds_up_no_index_and_no_other_write(change):
    """The one-statement write waited for the record with the table's write lock in hand, so an index statement (the
    owner job's) waited for it, and every other write for the index (#1444)."""
    async def t(db):
        await db.s.insert_many([{"id": "busy", "n": 0}, {"id": "free", "n": 0}])
        pool = await db.client._pool.get()
        async with pool.acquire() as holder, pool.acquire() as builder:
            tx = holder.transaction()
            await tx.start()
            await holder.fetch(f"SELECT 1 FROM {db.s._tbl} WHERE doc->>'id' = 'busy' FOR UPDATE")

            async def write():
                if change == "delete":
                    return await db.s.delete_one({"id": "busy"})
                async with docstore.transaction(db) if "transaction" in change else contextlib.nullcontext():
                    return await db.s.update_one({"id": "busy"}, {"$inc": {"n": 1}})
            waiting = asyncio.create_task(write())
            await asyncio.sleep(0.3)
            assert not waiting.done()
            await builder.execute("SET lock_timeout = '400ms'")
            await builder.execute(f"CREATE INDEX extra ON {db.s._tbl} (seq)")
            await builder.execute("RESET lock_timeout")
            assert (await asyncio.wait_for(db.s.update_one({"id": "free"}, {"$inc": {"n": 1}}), 2)).modified_count == 1
            await tx.rollback()
            done = await asyncio.wait_for(waiting, 2)
        assert (done.deleted_count if change == "delete" else done.modified_count) == 1
    run(t)


def test_sort_skip_limit_and_cursor_iteration():
    async def t(db):
        await db.s.insert_many([
            {"id": "a", "created_at": "2026-01-03", "rank": 2},
            {"id": "b", "created_at": "2026-01-01", "rank": 1},
            {"id": "c", "created_at": "2026-01-02", "rank": 2},
            {"id": "d", "rank": 1},  # missing created_at sorts first ascending (as null)
        ])
        got = await db.s.find({}, {"_id": 0, "id": 1}).sort("created_at", -1).to_list(2)
        assert [d["id"] for d in got] == ["a", "c"]
        got = await db.s.find({}, {"_id": 0}).sort([("rank", 1), ("created_at", -1)]).skip(1).limit(2).to_list(None)
        assert [d["id"] for d in got] == ["d", "a"]
        assert [d["id"] async for d in db.s.find({}).sort("created_at", 1)] == ["d", "b", "c", "a"]
        latest = await db.s.find_one({"rank": 2}, sort=[("created_at", -1)])
        assert latest["id"] == "a"
    run(t)


def test_small_pages_bound_transfer_and_refill_after_recheck(monkeypatch):
    async def t(db):
        await db.s.insert_many([{"id": str(i), "rank": i, "parts": [{"x": i, "secret": "omit"}]}
                                for i in range(240)])
        fetch = docstore._MeasuredConnection.fetch
        counts = []

        async def measured(conn, sql, *args, **kwargs):
            rows = await fetch(conn, sql, *args, **kwargs)
            if "ORDER BY" in sql and "LIMIT" in sql:
                counts.append(len(rows))
            return rows

        monkeypatch.setattr(docstore._MeasuredConnection, "fetch", measured)
        fields = {"_id": 0, "id": 1, "parts.x": 1}
        for ordered in (False, True):
            def page():
                cursor = db.s.find({}, fields).skip(1).limit(2)
                return cursor.sort("rank", 1) if ordered else cursor

            counts.clear()
            assert await page().to_list(None) == [{"id": str(i), "parts": [{"x": i}]} for i in (1, 2)]
            # A page sorted by text comes with its check in one statement; numbers show in it and take one more.
            assert counts == ([3, 3] if ordered else [3])
            # Simulate SQL candidates that fail the lossless Python recheck.
            with monkeypatch.context() as patch:
                patch.setattr(docstore, "_match", lambda doc, _: int(doc["id"]) >= 204)
                counts.clear()
                assert await page().to_list(None) == [{"id": str(i), "parts": [{"x": i}]} for i in (205, 206)]
                assert counts == ([3, 3, 3, 200, 37] if ordered else [3, 200, 37])
    run(t)


def test_a_sparse_sorted_read_grows_its_pages(monkeypatch):
    """A filter SQL cannot narrow was read 200 rows at a time, each page past all those before it (#1444)."""
    async def t(db):
        await db.s.insert_many([{"id": f"{i:04}", **({"part": {"x": 1}} if i == 1499 else {})} for i in range(1500)])
        fetch, pages = docstore._MeasuredConnection.fetch, []

        async def measured(conn, sql, *args, **kwargs):
            rows = await fetch(conn, sql, *args, **kwargs)
            if "OFFSET" in sql:
                pages.append(len(rows))
            return rows
        monkeypatch.setattr(docstore._MeasuredConnection, "fetch", measured)
        found = await db.s.find({"part.x": {"$exists": True}}, {"_id": 0, "id": 1}).sort("id", 1).limit(1).to_list(1)
        assert found == [{"id": "1499"}]
        assert pages == [1, 1, 200, 201, 402, 696]
    run(t)


def test_one_of_these_or_not_set_is_judged_by_the_database(sent):
    """It was left to Python, so a page of standing covers read every cover its dealer ever gave, twice (#1444)."""
    odd = [{}, {"status": None}, {"status": "active"}, {"status": "declined"}, {"status": ""}, {"status": 5},
           {"status": ["active"]}, {"status": ["declined"]}, {"status": ["x", None]}, {"status": {"a": 1}},
           {"status": "act\x00ive"}, {"sta\x00tus": "declined"}]
    docs = [{"id": f"{i:03}", **doc} for i, doc in enumerate(odd)]

    async def t(db):
        await db.s.insert_many([dict(d) for d in docs])
        for wanted in (["active", None], [None, ""], [None], ["act\x00ive", None], [None, 5]):
            flt = {"status": {"$in": wanted}}
            right = [d["id"] for d in docs if docstore._match(d, flt)]
            assert [d["id"] for d in await db.s.find(flt).to_list(None)] == right, wanted
            assert await db.s.count_documents(flt) == len(right)
            assert [d["id"] for d in await db.s.find({"$or": [flt, {"id": "003"}]}).to_list(None)] == sorted({*right, "003"})
        await db.t.insert_many([{"id": f"{i}", "status": "active" if i < 103 else "declined"} for i in range(100, 140)])
        sent.clear()
        [page] = await docstore.read_together(db, [("t", {"status": {"$in": ["active", None]}})], pages={0: ([("id", -1)], 3)})
        assert [d["id"] for d in page] == ["102", "101", "100"] and len(sent) == 1
    run(t)


def test_a_write_and_its_audit_entry_are_one_statement(sent, monkeypatch):
    """An insert took four round trips (BEGIN, the row, its audit entry, COMMIT) and an update six (#1444)."""
    def hook(name, op, pairs):
        docstore.after_commit(lambda: told.append(op))
        if any((after or {}).get("refuse") for _, after in pairs):
            raise RuntimeError("no entry, no change")
        return [{"collection": name, "op": op, "before": b and b.get("n"), "after": a and a.get("n")} for b, a in pairs]

    async def trips(n, write):
        sent.clear()
        answer = await write
        assert len(sent) == n, sent
        return answer

    async def trail(db):
        rows = [(d["op"], d["before"], d["after"]) for d in await db.audit_events.find({}).to_list(None)]
        assert told == [op for i, (op, *_) in enumerate(rows) if not i or rows[i - 1][0] != op]
        await db.audit_events.delete_many({})
        told.clear()
        return rows
    told = []

    async def t(db):
        await docstore.prepare(db, ["w", "audit_events"])
        monkeypatch.setattr(docstore, "AUDIT_HOOK", hook)
        await db.w.create_index("id", unique=True)
        await trips(1, db.w.insert_one({"id": "a", "n": 1, "k": 1}))
        assert (await trips(2, db.w.update_one({"id": "a"}, {"$inc": {"n": 1}}))).modified_count == 1
        assert (await trips(1, db.w.update_one({"id": "a"}, {"$set": {"n": 2}}))).matched_count == 1  # nothing to change
        assert (await trips(1, db.w.update_one({"id": "z"}, {"$set": {"n": 2}}))).matched_count == 0
        assert await trail(db) == [("insert", None, 1), ("update", 1, 2)]
        await db.w.insert_one({"id": "b", "n": 5, "k": 1})
        assert (await trips(2, db.w.update_many({"k": 1}, {"$inc": {"n": 1}}))).modified_count == 2
        assert (await trips(2, db.w.delete_many({"k": 1}))).deleted_count == 2
        assert await trail(db) == [("insert", None, 5), ("update", 2, 3), ("update", 5, 6), ("delete", 3, None), ("delete", 6, None)]
        # Neither half without the other, and nothing announced: a duplicate, and an entry that can't be made.
        await db.w.insert_many([{"id": "a", "n": 1}, {"id": "b", "n": 1}])
        assert await trail(db) == [("insert", None, 1)] * 2
        with pytest.raises(DuplicateKeyError):
            await db.w.insert_one({"id": "a", "n": 9})
        with pytest.raises(DuplicateKeyError):
            await db.w.update_one({"id": "a"}, {"$set": {"id": "b"}})
        with pytest.raises(RuntimeError, match="no entry"):
            await db.w.update_one({"id": "a"}, {"$set": {"refuse": True}})
        assert await trail(db) == [] and [d["id"] for d in await db.w.find({}).to_list(None)] == ["a", "b"]
        # More records than one statement takes: one transaction, still all of them.
        await db.w.insert_many([{"id": str(i), "n": i, "k": 2} for i in range(docstore.SWAP_ROWS + 5)])
        assert (await db.w.update_many({"k": 2}, {"$inc": {"n": 1}})).modified_count == docstore.SWAP_ROWS + 5
        assert (await db.w.delete_many({"k": 2})).deleted_count == docstore.SWAP_ROWS + 5
        assert len(await db.audit_events.find({}).to_list(None)) == 3 * (docstore.SWAP_ROWS + 5)
    run(t)


@pytest.mark.parametrize("nested", [False, True])
def test_a_write_never_lands_on_a_version_it_did_not_read(monkeypatch, nested):
    """The read takes no lock: another writer may commit, or still be holding the row, before the change (#1444)."""
    async def t(db):
        await db.w.insert_many([{"id": i, "n": 0, "log": []} for i in range(3)])
        read = docstore.Collection._targets
        between = []

        async def slow(self, *args, **kwargs):
            rows = await read(self, *args, **kwargs)
            if between:
                await between.pop()()
            return rows

        async def scoped(write):
            if not nested:
                return await write()
            async with docstore.transaction(db):
                return await write()

        def as_another(write):  # another request: its own connection
            return lambda: asyncio.create_task(write(), context=contextvars.Context())
        monkeypatch.setattr(docstore.Collection, "_targets", slow)
        between.append(as_another(lambda: db.w.update_one({"id": 1}, {"$push": {"log": "other"}})))
        await scoped(lambda: db.w.update_many({}, {"$push": {"log": "mine"}, "$inc": {"n": 1}}))
        assert [d["log"] for d in await db.w.find({}).to_list(None)] == [["mine"], ["other", "mine"], ["mine"]]
        # It no longer matches, or is gone.
        between.append(as_another(lambda: db.w.update_one({"id": 1}, {"$set": {"n": 7}})))
        assert not (await scoped(lambda: db.w.update_one({"id": 1, "n": 1}, {"$set": {"n": 2}}))).matched_count
        between.append(as_another(lambda: db.w.delete_one({"id": 2})))
        assert not (await scoped(lambda: db.w.update_one({"id": 2}, {"$set": {"n": 2}}))).matched_count
        between.append(as_another(lambda: db.w.update_one({"id": 0}, {"$set": {"n": 7}})))
        assert not (await scoped(lambda: db.w.delete_one({"id": 0, "n": 1}))).deleted_count
        # A writer still in its transaction: this one waits for it, then changes what it left.
        locked, tasks = asyncio.Event(), []

        async def holder():
            async with docstore.transaction(db):
                await db.w.update_one({"id": 1}, {"$inc": {"n": 10}})
                locked.set()
                await asyncio.sleep(0.2)

        async def start():
            tasks.append(as_another(holder)())
            await locked.wait()
        between.append(start)
        await scoped(lambda: db.w.update_one({"id": 1}, {"$inc": {"n": 1}}))
        await tasks[0]
        assert [d["n"] for d in await db.w.find({}).to_list(None)] == [7, 18]
    run(t)


def test_a_transaction_holds_a_record_an_update_left_as_it_was():
    async def t(db):
        await db.w.insert_one({"id": 1, "n": 0})
        order, held = [], asyncio.Event()

        async def first():
            async with docstore.transaction(db):
                assert (await db.w.update_one({"id": 1}, {"$set": {"n": 0}})).matched_count == 1
                held.set()
                await asyncio.sleep(0.2)
                order.append("first")

        async def second():
            await held.wait()
            await db.w.update_one({"id": 1}, {"$set": {"n": 1}})
            order.append("second")
        await asyncio.gather(first(), second())
        assert order == ["first", "second"]
    run(t)


def test_sorted_pages_and_range_counts_are_one_trip(sent):
    """The page, the check that its order can be Mongo's, and the count each took BEGIN, two reads and COMMIT (#1444)."""
    async def t(db):
        await db.s.insert_many([{"id": f"{i:03}", "at": f"2026-01-{1 + i % 9:02}", "who": "me", **({"to": "x"} if i % 2 else {})}
                                for i in range(60)])

        async def one(query):
            sent.clear()
            answer = await query
            assert len(sent) == 1, sent
            return answer
        rows = [d for d in await db.s.find({"who": "me"}).to_list(None)]
        newest = sorted(rows, key=lambda d: d["id"], reverse=True)
        newest.sort(key=lambda d: d["at"], reverse=True)
        page = await one(db.s.find({"who": "me"}).sort([("at", -1), ("id", -1)]).skip(5).limit(20).to_list(None))
        assert page == newest[5:25]
        assert await one(db.s.find_one({"who": "me"}, sort=[("at", -1), ("id", -1)])) == newest[0]
        absent = await one(db.s.find({}).sort("to", 1).limit(31).to_list(None))  # missing first, ties as inserted
        assert absent == [d for d in rows if "to" not in d] + [rows[1]]
        assert await one(db.s.count_documents({"at": {"$gte": "2026-01-05"}})) == sum(d["at"] >= "2026-01-05" for d in rows)
        assert await one(db.s.count_documents({"at": {"$gte": "2027"}})) == 0
        # A row only Python can judge (a list, a NUL) still counts, and still sends a sorted read to the typed order.
        await db.s.insert_many([{"id": "l", "at": ["2025", "2026-01-08"], "who": "me"}, {"id": "n", "at": "2026-01-08\x00", "who": "me"}])
        assert await one(db.s.count_documents({"at": {"$gte": "2026-01-05"}})) == 2 + sum(d["at"] >= "2026-01-05" for d in rows)
        assert len(await db.s.find({"who": "me"}).sort("at", -1).limit(3).to_list(None)) == 3
    run(t)


def test_linked_reads_are_one_trip_and_answer_as_one_after_the_other(sent):
    """A car, its covers, their agents and dealerships took a trip each, every one waiting for the last (#1444)."""
    from docstore import Via

    async def t(db):
        await db.submissions.insert_many([{"id": f"c{i}", "dealership_id": "D1", "at": f"2026-01-{10 + i}", "thumbnail": "x" * 50}
                                          for i in range(6)])
        await db.cover_offers.insert_many([{"id": f"o{i}", "submission_id": f"c{i % 5}", "agent_user_id": f"u{i % 4}", "price_zar": i}
                                           for i in range(20)] + [{"id": "stray", "submission_id": "elsewhere", "agent_user_id": "u9"}])
        await db.users.insert_many([{"id": f"u{i}", "dealership_id": f"D{i % 2}", "name": f"n{i}"} for i in range(10)])
        await db.dealerships.insert_many([{"id": f"D{i}", "branches": [f"D{i + 1}", 7, None]} for i in range(6)])
        reads = [("submissions", {"dealership_id": "D1"}), ("cover_offers", {"submission_id": Via(0, "id")}),
                 ("users", {"id": Via(1, "agent_user_id")}), ("dealerships", {"id": Via(2, "dealership_id")}),
                 ("dealerships", {"id": Via(3, "branches")}), ("users", {"id": "nobody"}), ("cover_offers", {"submission_id": Via(5, "id")})]
        fields = [{"_id": 0, "thumbnail": 1}, {"_id": 0, "price_zar": 1}, {"_id": 0, "name": 1}, {"_id": 0, "id": 1},
                  {"_id": 0, "branches": 0}, None, None]
        pages = {0: ([("at", -1), ("id", -1)], 4), 1: (None, 9)}

        async def in_turn():
            found = []
            for i, (name, flt) in enumerate(reads):
                sort, limit = pages.get(i, (None, 0))
                flt = {k: {"$in": v.strings(found[v.part])} if isinstance(v, Via) else v for k, v in flt.items()}
                found.append(await db[name].find(flt, sort=sort, limit=limit).to_list(None))
            return [docstore._project_many(docs, f) for docs, f in zip(found, fields)]

        async def same(trips):
            expected = await in_turn()
            sent.clear()
            assert await docstore.read_together(db, reads, projections=fields, pages=pages) == expected
            assert len(sent) == trips, sent
            return expected
        found = await same(1)
        assert [len(rows) for rows in found] == [4, 9, 4, 2, 2, 0, 0]
        # Values SQL can't place or link exactly: a list of ids, a number, a NUL, and a date that is not text.
        await db.cover_offers.insert_one({"id": "many", "submission_id": ["c5", "zz"], "agent_user_id": ["u7", 5]})
        await db.users.insert_many([{"id": 5, "name": "number"}, {"id": "u1\x00", "dealership_id": "D5", "name": "nul"}])
        await db.cover_offers.insert_one({"id": "nul", "submission_id": "c3", "agent_user_id": "u1\x00"})
        pages[1] = (None, 40)
        assert {"name": "nul"} in (await same(1))[2] and {"name": "n7"} in (await same(1))[2]
        await db.submissions.insert_one({"id": "c9", "dealership_id": "D1", "at": ["2026-02-01"]})
        assert len((await in_turn())[0]) == 4
        assert await docstore.read_together(db, reads, projections=fields, pages=pages) == await in_turn()

        # A link through a field the light copy leaves out is read from the whole record.
        await db.submissions.insert_one({"id": "c8", "dealership_id": "D8", "notes": "", "ad_blurb": "u3"})
        assert (await docstore.read_together(db, [("submissions", {"id": "c8"}), ("users", {"id": Via(0, "ad_blurb")})],
                                             projections=[{"_id": 0, "id": 1}, {"_id": 0, "id": 1}])) == [[{"id": "c8"}], [{"id": "u3"}]]

        with pytest.raises(ValueError):
            await docstore.read_together(db, [("users", {"id": Via(0, "id")})])
    run(t)


def test_distinct_and_the_codebases_aggregations():
    async def t(db):
        await db.vehicle_specs.insert_many([
            {"make": "BMW", "model": "X5"}, {"make": "BMW", "model": "X3"}, {"make": "BMW", "model": "X5"},
            {"make": "Audi", "model": "A4"}, {"make": "Audi"},
        ])
        assert sorted(await db.vehicle_specs.distinct("make")) == ["Audi", "BMW"]
        assert sorted(await db.vehicle_specs.distinct("model", {"make": "BMW"})) == ["X3", "X5"]
        # server.py admin_get_makes_catalogue
        pairs = await db.vehicle_specs.aggregate([
            {"$group": {"_id": {"make": "$make", "model": "$model"}}},
            {"$sort": {"_id.make": 1, "_id.model": 1}},
        ]).to_list(50000)
        assert [p["_id"] for p in pairs] == [{"make": "Audi"}, {"make": "Audi", "model": "A4"},
                                            {"make": "BMW", "model": "X3"}, {"make": "BMW", "model": "X5"}]
        # server.py cover_offers highest/count per submission
        await db.cover_offers.insert_many([
            {"submission_id": "s1", "price_zar": 100}, {"submission_id": "s1", "price_zar": 300},
            {"submission_id": "s2", "price_zar": None}, {"submission_id": "s3", "price_zar": 50},
        ])
        rows = [r async for r in db.cover_offers.aggregate([
            {"$match": {"submission_id": {"$in": ["s1", "s2"]}}},
            {"$group": {"_id": "$submission_id", "max_price": {"$max": "$price_zar"}, "count": {"$sum": 1}}},
        ])]
        assert sorted(rows, key=lambda r: r["_id"]) == [{"_id": "s1", "max_price": 300, "count": 2},
                                                         {"_id": "s2", "max_price": None, "count": 1}]
        # routes/partner_api.py usage summary
        await db.partner_api_calls.insert_many([
            {"client_id": "p", "started_at": "2026-11-02", "status_code": 200, "cost_billed_zar": 12.0, "served_from_cache": True},
            {"client_id": "p", "started_at": "2026-11-03", "status_code": 502, "cost_billed_zar": 0},
            {"client_id": "p", "started_at": "2026-10-30", "status_code": 200, "cost_billed_zar": 99},
        ])
        agg = await db.partner_api_calls.aggregate([
            {"$match": {"client_id": "p", "started_at": {"$gte": "2026-11-01"}}},
            {"$group": {"_id": None,
                        "successful_lookups": {"$sum": {"$cond": [{"$eq": ["$status_code", 200]}, 1, 0]}},
                        "failed_lookups": {"$sum": {"$cond": [{"$ne": ["$status_code", 200]}, 1, 0]}},
                        "served_from_cache": {"$sum": {"$cond": [{"$eq": ["$served_from_cache", True]}, 1, 0]}},
                        "amount_zar": {"$sum": "$cost_billed_zar"}}},
        ]).to_list(None)
        assert agg == [{"_id": None, "successful_lookups": 1, "failed_lookups": 1, "served_from_cache": 1, "amount_zar": 12.0}]
        # submissions per make/model excluding drafts
        await db.submissions.insert_many([{"make": "BMW", "model": "X5", "status": "pending"}, {"make": "BMW", "model": "X5", "status": "draft"}])
        assert await db.submissions.aggregate([
            {"$match": {"status": {"$ne": "draft"}}},
            {"$group": {"_id": {"make": "$make", "model": "$model"}, "n": {"$sum": 1}}},
        ]).to_list(None) == [{"_id": {"make": "BMW", "model": "X5"}, "n": 1}]
    run(t)


def test_unique_partial_sparse_indexes_raise_duplicate_key():
    async def t(db):
        await db.public_submissions.create_index("reference", unique=True)
        await db.public_submissions.insert_one({"reference": "PV-1"})
        with pytest.raises(DuplicateKeyError):
            await db.public_submissions.insert_one({"reference": "PV-1"})
        # server.py reward_ledger: unique sub_id only among type=earn with a string sub_id
        await db.reward_ledger.create_index([("sub_id", 1)], unique=True,
                                            partialFilterExpression={"type": "earn", "sub_id": {"$type": "string"}}, name="uniq_earn_sub_id")
        await db.reward_ledger.insert_one({"type": "earn", "sub_id": "s1"})
        await db.reward_ledger.insert_one({"type": "redeem", "sub_id": "s1"})  # other types are free
        with pytest.raises(DuplicateKeyError):
            await db.reward_ledger.insert_one({"type": "earn", "sub_id": "s1"})
        with pytest.raises(DuplicateKeyError):  # also enforced on update
            r = await db.reward_ledger.insert_one({"type": "earn", "sub_id": "s2"})
            await db.reward_ledger.update_one({"_id": r.inserted_id}, {"$set": {"sub_id": "s1"}})
        await db.users.create_index([("referral_code", 1)], unique=True, sparse=True, name="uniq_referral_code")
        await db.users.insert_many([{"id": "admin1"}, {"id": "admin2"}])  # no code: allowed twice
        await db.users.insert_one({"id": "d1", "referral_code": "ABC"})
        with pytest.raises(DuplicateKeyError):
            await db.users.insert_one({"id": "d2", "referral_code": "ABC"})
        await db.users.insert_one({"_id": "fixed"})
        with pytest.raises(DuplicateKeyError):  # duplicate _id
            await db.users.insert_one({"_id": "fixed"})
    run(t)


def test_ttl_index_expires_old_documents():
    async def t(db):
        await db.public_valuation_ratelimit.create_index("at", expireAfterSeconds=3600)
        now = datetime.now(timezone.utc)
        await db.public_valuation_ratelimit.insert_many([{"ip": "old", "at": now - timedelta(hours=2)}, {"ip": "new", "at": now}])
        coll = db.public_valuation_ratelimit
        coll._last_purge = float("-inf")  # Mongo's TTL monitor runs every 60s; force a pass now
        assert [d["ip"] for d in await coll.find({}).to_list(None)] == ["new"]
    run(t)


def test_datetimes_round_trip_like_motor():
    async def t(db):
        aware = datetime(2026, 11, 29, 18, 33, 24, 892_345, tzinfo=timezone(timedelta(hours=2)))
        await db.e.insert_one({"id": "x", "at": aware})
        got = (await db.e.find_one({"id": "x"}))["at"]
        assert got == datetime(2026, 11, 29, 16, 33, 24, 892_000) and got.tzinfo is None  # UTC, naive, ms precision
        assert await db.e.count_documents({"at": {"$gte": aware - timedelta(seconds=1)}}) == 1
        assert await db.e.count_documents({"at": {"$gte": "2026-01-01"}}) == 0  # date vs string never compare
    run(t)


def test_nul_and_backslash_text_round_trip_and_filter():
    """Review fixes: NUL in a filter must not 500; a literal backslash-u0000 in text must survive untouched."""
    async def t(db):
        literal = "note \\u0000 and \\\\u0000b"  # backslashes as typed by a user, no real NUL
        await db.e.insert_one({"id": "lit", "note": literal})
        assert (await db.e.find_one({"id": "lit"}))["note"] == literal
        assert await db.e.find_one({"note": literal}) is not None          # pushed-down equality still finds it
        assert await db.e.find_one({"reference": "TA-1\x00"}) is None       # NUL in a filter: no match, no error
        await db.e.insert_one({"id": "nul", "reference": "TA-1\x00"})
        assert (await db.e.find_one({"reference": "TA-1\x00"}))["id"] == "nul"
    run(t)


def test_project_exclude_id_with_computed_fields():
    async def t(db):
        await db.p.insert_many([{"price": 10, "make": "BMW"}, {"price": 5, "make": "VW"}])
        rows = await db.p.aggregate([{"$project": {"_id": 0, "total": "$price"}}]).to_list(None)
        assert rows == [{"total": 10}, {"total": 5}]
        rows = await db.p.aggregate([{"$project": {"make": 1, "total": "$price"}}]).to_list(None)
        assert [sorted(r) for r in rows] == [["_id", "make", "total"]] * 2
    run(t)


def test_update_locks_only_target_rows():
    """A write on one row must not block a concurrent write on a different row of the same collection."""
    async def t(db):
        await db.q.insert_many([{"id": "a", "status": "pending", "n": 0}, {"id": "b", "status": "pending", "n": 0}])
        pool = await db.client._pool.get()
        async with pool.acquire() as conn:
            async with conn.transaction():
                # Hold a write lock on row "a" the way update_one now does...
                await db.q._lock_targets(conn, {"id": "a"}, many=False)
                # ...and a non-pushed-down update of row "b" must still complete promptly.
                await asyncio.wait_for(db.q.update_one({"status": {"$regex": "^pend"}, "id": "b"}, {"$inc": {"n": 1}}), 5)
        assert (await db.q.find_one({"id": "b"}))["n"] == 1
    run(t)


def test_pool_is_per_loop_object():
    """Scripts call asyncio.run() repeatedly with one client; each run must get a working pool."""
    client = AsyncIOMotorClient(URL)
    db = client[f"t_{uuid.uuid4().hex[:10]}"]
    for _ in range(3):
        asyncio.run(db.r.insert_one({"x": 1}))
    async def cleanup():
        pool = await client._pool.get()
        async with pool.acquire() as c:
            n = await c.fetchval(f'SELECT count(*) FROM "{db._schema}"."r"')
            await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
        await client._pool.close()
        await docstore.close_loop_pools()  # the app's shared clients too
        return n
    assert asyncio.run(cleanup()) == 3


def test_odd_values_survive():
    async def t(db):
        oid = ObjectId()
        await db.e.insert_one({"_id": oid, "note": "nul\x00byte", "big": 2**40, "f": 0.1, "nested": [{"a": [1, {"b": None}]}]})
        got = await db.e.find_one({"_id": oid})
        assert got == {"_id": oid, "note": "nul\x00byte", "big": 2**40, "f": 0.1, "nested": [{"a": [1, {"b": None}]}]}
        assert await db.e.find_one(oid) == got
    run(t)


def test_transaction_commits_or_rolls_back_everything(monkeypatch):
    import docstore

    def hook(collection, op, pairs):
        return [{"collection": collection, "op": op} for _ in pairs]
    monkeypatch.setattr(docstore, "AUDIT_HOOK", hook)

    async def t(db):
        async with docstore.transaction(db):
            await db.invoices.insert_one({"id": "i1", "paid": True})
            await db.payments.insert_one({"id": "p1", "invoice": "i1"})
        with pytest.raises(RuntimeError):
            async with docstore.transaction(db):
                await db.invoices.update_one({"id": "i1"}, {"$set": {"paid": False}})
                await db.payments.insert_one({"id": "p2", "invoice": "i1"})
                raise RuntimeError("crash between writes")
        async with docstore.transaction(db):
            await db.payments.insert_one({"id": "p3"})
            with pytest.raises(DuplicateKeyError):
                async with docstore.transaction(db):  # nested = savepoint: only this part is undone
                    await db.payments.insert_one({"id": "p4"})
                    await db.payments.insert_one({"_id": (await db.payments.find_one({"id": "p3"}))["_id"]})
        assert (await db.invoices.find_one({"id": "i1"}))["paid"] is True          # rolled back
        assert sorted(d["id"] for d in await db.payments.find({}).to_list(None)) == ["p1", "p3"]
        ops = await db[docstore.AUDIT_COLLECTION].find({}).to_list(None)
        assert [o["op"] for o in ops].count("update") == 0                       # its audit entry rolled back too
    run(t)

def test_catalogue_reload_is_all_or_nothing(monkeypatch):
    async def t(db):
        import routes.vehicles as vehicles
        monkeypatch.setattr(vehicles, "db", db)
        monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
        await vehicles._replace_kredo_specs([{"make": "VW", "model": "Polo"}, {"make": "VW", "model": "Golf"}])
        real = type(db.vehicle_specs).delete_many

        async def boom(self, *a, **k):
            raise RuntimeError("crash after inserting the new rows")
        monkeypatch.setattr(type(db.vehicle_specs), "delete_many", boom)
        with pytest.raises(RuntimeError):
            await vehicles._replace_kredo_specs([{"make": "BMW", "model": "X5"}])
        monkeypatch.setattr(type(db.vehicle_specs), "delete_many", real)
        models = sorted(r["model"] for r in await db.vehicle_specs.find({}).to_list(None))
        marker = await db.catalogue_versions.find_one({"_id": "vehicle_specs"})
        assert models == ["Golf", "Polo"]          # the failed reload left the old catalogue whole, no duplicates
        assert marker["rows"] == 2 and len(marker["digest"]) == 64
    run(t)

def test_catalogue_checked_at_startup(monkeypatch, tmp_path):
    """#37 RR-9: a partial or unknown catalogue is never silently served as complete."""
    async def t(db):
        import core.startup as startup
        import routes.vehicles as vehicles
        bundled = [{"make": "VW", "model": "Polo"}, {"make": "VW", "model": "Golf"}, {"make": "BMW", "model": "X5"}]
        monkeypatch.setattr(vehicles, "db", db)
        monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
        monkeypatch.setattr(startup, "db", db)
        monkeypatch.setattr(startup, "KREDO_SPECS_PATH", tmp_path)  # exists
        monkeypatch.setattr(startup, "_read_kredo_specs", lambda: [dict(r) for r in bundled])

        async def models():
            return sorted(r["model"] for r in await db.vehicle_specs.find({"spec_source": "kredo"}).to_list(None))

        async def status():
            return (await startup.catalogue_status())["verified"]

        async def marker():
            return await db.catalogue_versions.find_one({"_id": "vehicle_specs"}, {"_id": 0})

        # 1. Legacy load equal to the bundled file, no marker: adopted and verified.
        await db.vehicle_specs.insert_many([{**r, "id": f"x{i}", "spec_source": "kredo"} for i, r in enumerate(bundled)])
        await startup.verify_catalogue()
        assert await status() is True and (await marker())["rows"] == 3

        # 2. Rows lost behind the marker's back: repaired from the bundled file, which the marker recorded.
        await db.vehicle_specs.delete_many({"model": "Golf"})
        await startup.verify_catalogue()
        assert await status() is True and await models() == ["Golf", "Polo", "X5"]

        # 3. Legacy partial load, no marker, differing from the bundled file: left untouched, flagged, and still
        #    flagged on the next start; no trusted digest is invented for it.
        await db.catalogue_versions.delete_many({})
        await db.vehicle_specs.delete_many({"model": {"$in": ["Golf", "X5"]}})
        await startup.verify_catalogue()
        await startup.verify_catalogue()
        m = await marker()
        assert await status() is False and await models() == ["Polo"]
        assert m["observed_rows"] == 1 and "digest" not in m

        # 4. An admin reload clears the flag and the observation.
        await vehicles._replace_kredo_specs([dict(r) for r in bundled])
        await startup.verify_catalogue()
        m = await marker()
        assert await status() is True and "observed_digest" not in m

        # 5. #37 RR-14: a trusted load, then content that matches neither it nor the bundled file. The check flags it
        #    but keeps the trusted record (rows, digest, source) as it was.
        trusted = await marker()
        monkeypatch.setattr(startup, "_read_kredo_specs", lambda: [{"make": "Other", "model": "File"}])
        await db.vehicle_specs.delete_many({"model": "X5"})
        await startup.verify_catalogue()
        m = await marker()
        assert await status() is False and m["observed_rows"] == 2
        assert (m["rows"], m["digest"], m["source"]) == (trusted["rows"], trusted["digest"], trusted["source"])
    run(t)

def test_nul_in_filters_finds_nothing_instead_of_failing():
    async def t(db):
        await db.things.insert_one({"_id": "a", "reference": "TA-1"})
        assert await db.things.find_one({"reference": "TA-1\x00"}) is None
        assert await db.things.find_one({"_id": "a\x00"}) is None
        assert await db.things.find_one({"_id": {"$in": ["a\x00", "a"]}}) is not None
        assert await db.things.count_documents({"reference": {"$in": ["x\x00"]}}) == 0
    run(t)

def test_a_table_first_used_inside_a_transaction_with_no_free_connection_fails_instead_of_hanging(monkeypatch):
    """Creating a table inside a transaction needs a second connection. With the pool held, it waits TABLE_WAIT
    seconds and fails with how to fix it (docstore.prepare), never forever (the PR #74 CI hang)."""
    import docstore
    monkeypatch.setenv("DB_POOL_SIZE", "1")
    monkeypatch.setattr(docstore, "TABLE_WAIT", 0.5)

    async def t(db):
        await db.prepared.insert_one({"id": "x"})  # schema and one table exist
        with pytest.raises(RuntimeError, match="prepare"):
            async with docstore.transaction(db):  # holds the only connection
                await db.not_created_yet.insert_one({"id": "y"})
        await docstore.prepare(db, ["not_created_yet"])
        async with docstore.transaction(db):  # prepared first: no second connection needed
            await db.not_created_yet.insert_one({"id": "y"})
        assert await db.not_created_yet.count_documents({}) == 1
    run(t)


def test_shared_reader_borrows_once_and_observes_fresh_rows(monkeypatch):
    async def t(db):
        await db.users.insert_one({"id": "u", "dealer": "d", "private": "hidden"})
        await db.dealerships.insert_one({"id": "d", "active": True})
        checkout = docstore._checkout
        calls = []

        async def counted(*args, **kwargs):
            calls.append(1)
            return await checkout(*args, **kwargs)

        monkeypatch.setattr(docstore, "_checkout", counted)
        async with docstore.read_connection(db, ("users", "dealerships")) as reader:
            user = await db.users.find_one({"id": "u"}, {"dealer": 1, "_id": 0}, _reader=reader)
            assert user == {"dealer": "d"}
            assert await db.dealerships.find_one({"id": user["dealer"], "active": True}, _reader=reader)
            assert not await db.dealerships.find_one({"id": "other"}, _reader=reader)
        assert len(calls) == 1
        await db.dealerships.update_one({"id": "d"}, {"$set": {"active": False}})
        async with docstore.read_connection(db, ("dealerships",)) as reader:
            assert not await db.dealerships.find_one({"id": "d", "active": True}, _reader=reader)
    run(t)


def test_submission_id_pages_preserve_scope_duplicates_and_legacy_values():
    async def t(db):
        ids = [f"car-{i}" for i in range(40)]
        cars = db.submissions
        await cars.insert_many([
            {"id": "car-1", "dealer": "other"},
            {"id": ["car-4", "car-3"], "dealer": "mine"},
            {"id": "car-2", "dealer": "mine"},
            {"id": "car-2", "dealer": "mine"},
            {"id": "car-\x005", "dealer": "mine"},
            {"id": "outside", "dealer": "mine"},
        ])
        scope = {"dealer": "mine"}
        page = {"id": {"$in": ids + ["car-2"]}}
        query = {"$and": [scope, page]}
        proj = {"_id": 0, "id": 1}
        expected = [{"id": ["car-4", "car-3"]}, {"id": "car-2"}, {"id": "car-2"}]
        assert await cars.find(query, proj).to_list(None) == expected
        assert await cars.find(query, proj).sort("created_at", -1).limit(40).to_text_page() == expected
        assert await cars.find(query, proj).sort([("created_at", -1), ("status", 1)]).limit(40).to_text_page() == expected
        assert await cars.find(query, proj).skip(1).limit(2).to_list(None) == expected[1:]
        assert await cars.find_one({"id": "car-3"}, proj) == expected[0]
        either = {"$or": [page, {"id": "outside"}], **scope}
        assert await cars.find(either, proj).to_list(None) == expected + [{"id": "outside"}]
        assert await cars.find_one({"id": "car-\x005"}, proj) == {"id": "car-\x005"}
    run(t)


def test_indexed_first_page_checks_legacy_keys_beyond_the_limit():
    async def t(db):
        cars = db.submissions
        await cars.insert_many([{"id": "first", "created_at": "2026"}, {"id": "second", "created_at": "2025"}])
        proj = {"_id": 0, "id": 1}
        def page():
            return cars.find({}, proj).sort("created_at", -1).limit(1)
        assert await page().to_list(None) == [{"id": "first"}]
        await cars.insert_one({"id": "legacy", "created_at": ["2027"]})
        assert await page().to_text_page() == [{"id": "legacy"}]
        assert await page().to_list(None) == [{"id": "legacy"}]
    run(t)
