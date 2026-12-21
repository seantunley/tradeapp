"""Candidate reuse is conditional on a fresh database snapshot and the exact audience."""
import asyncio

import pytest

from test_api_core import RECENT, URL, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set")


def test_adjacent_pages_scope_mutation_and_rollback(monkeypatch):
    import docstore
    from core import cover_browse, cover_pages

    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            {"id": f"p{i}", "status": "pending", "dealership_id": "DB", "created_at": RECENT}
            for i in range(17)])
        # Missing IDs never joined a vehicle and must not poison exclusion sets.
        await db.cover_offers.insert_one({"agent_user_id": "ua", "status": "active"})
        await db.cover_declines.insert_one({"agent_user_id": "ua"})
        scans = []
        fetch = docstore._MeasuredConnection.fetchrow

        async def counted(self, sql, *args, **kwargs):
            if "WITH mine AS (" in sql:
                scans.append(sql)
            return await fetch(self, sql, *args, **kwargs)

        monkeypatch.setattr(docstore._MeasuredConnection, "fetchrow", counted)

        async def page(offset=0, *, user="ua", scope="DA", filters="{}"):
            return await cover_browse.page(
                db, {"id": user}, "waiting", offset, 3, [scope], cover_browse.Browse(filters),
                since=None, saved=[], reach=[scope], picks=None, learned=None)

        # Only the no-write phase requires an exact hit count. Other schemas
        # and background maintenance can advance the cluster-wide snapshot.
        with monkeypatch.context() as quiet:
            quiet.setattr(cover_pages, "STAMP", cover_pages.STAMP.replace("pg_current_snapshot()::text", "'quiet'::text"))
            ids, meta = await page()
            assert len(ids) == 3 and meta["total"] >= 17
            assert (await page(1))[0][:2] == ids[1:]
            assert not set(ids).intersection((await page(3))[0])
            assert len((await page(11))[0]) == 3
            assert len(scans) == 1
            await page(12)
            await page(user="ub")
            assert not set(ids).intersection((await page(scope="DB"))[0])
            assert not (await page(filters='{"make":["absent-brand"]}'))[0]
            assert len(scans) == 5

        # Prime the real stamp before testing direct SQL invalidation.
        assert (await page())[0] == ids
        assert len(scans) == 6
        # Even direct SQL with no version publication changes visibility.
        async with docstore.read_connection(db, ["submissions"]) as conn:
            await conn.execute(f"DELETE FROM {db.submissions._tbl} WHERE doc->>'id'=$1", ids[0])
        fresh, counts = await page()
        assert ids[0] not in fresh and counts["total"] == meta["total"] - 1
        assert len(scans) == 7
        with pytest.raises(RuntimeError, match="rollback"):
            async with docstore.transaction(db):
                assert (await page())[0] == fresh
                await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": fresh[0]})
                assert fresh[0] not in (await page())[0]
                raise RuntimeError("rollback")
        assert len(scans) == 9
        assert (await page())[0] == fresh

    run(monkeypatch, scenario)


def test_clock_boundaries_and_primary_stamp(caplog):
    from core import cover_pages

    class Connection:
        now = 10
        stamp = ["primary"]
        scans = 0

        def is_in_transaction(self):
            return False

        async def fetchrow(self, sql, *args):
            if sql != "page":
                return self.stamp, self.now
            self.scans += 1
            return dict(_stamp=self.stamp, _start=self.now, _stop=self.now + 1, ids=[self.scans])

    async def scenario():
        conn = Connection()

        async def read():
            return await cover_pages.read(conn, conn, "page", [], waiting=True)

        (await read())["ids"].clear()
        conn.now = 10.999
        assert await read() == {"ids": [1]}
        conn.now = 11
        assert await read() == {"ids": [2]}
        conn.now = 9
        assert await read() == {"ids": [3]}
        conn.stamp = None
        assert await read() == {"ids": [4]}
        assert await read() == {"ids": [5]}
        assert cover_pages._reuse.get() == (6, 1)
        conn.stamp = ["next-primary"]
        with caplog.at_level("INFO", logger=cover_pages.__name__):
            for _ in range(94):
                await read()
        assert cover_pages._reuse.get() == (0, 0)
        assert [r.message for r in caplog.records if r.name == cover_pages.__name__] == [
            "Cover page selections reads=100 hits=94"]

    asyncio.run(scenario())
