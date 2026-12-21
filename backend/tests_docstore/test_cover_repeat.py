"""Repeated lists may reuse keys but must fetch and check fresh scoped data."""
import asyncio

import asyncpg
import docstore
import pytest
from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_session_renew import sign_in


def test_repeat_declined_and_waiting_read_current_rows(monkeypatch):
    from core import cover_pages

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(await sign_in(api, db))
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "sub-b", "declined_at": RECENT})
        await db.submissions.insert_one({
            "id": "other", "status": "pending", "dealership_id": "DB", "created_at": RECENT})
        await db.saved_cars.insert_one({"user_id": "ua", "submission_id": "other", "saved_at": RECENT})
        await db.cover_preferences.insert_one({"_id": "ua", "picks": {"vw": 1}})
        waiting = "/api/cover/submissions?window=40&personal=1&worklist=1"
        dashboard = "/api/cover/submissions?window=40&dashboard=1&totals=1&worklist=1"
        declined = "/api/cover/declined-submissions?window=40"
        hits = []
        original = cover_pages.WindowRead.take

        def record(self, sql, args):
            result = original(self, sql, args)
            if result is not None:
                hits.append(self)
            return result

        monkeypatch.setattr(cover_pages.WindowRead, "take", record)

        async def get(path):
            response = await api.get(path, headers=h)
            assert response.status_code == 200, response.text
            return response.json()

        # Freeze only the quiet interval. All subsequent mutations use the
        # real primary snapshot, even under concurrent test workers.
        with monkeypatch.context() as quiet:
            quiet.setattr(cover_pages, "STAMP", cover_pages.STAMP.replace("pg_current_snapshot()::text", "'quiet'::text"))
            for path, expected in [(declined, "sub-b"), (waiting, "other"), (dashboard, "other"),
                                   (waiting + "&saved_only=1", "other")]:
                await get(path)  # cold tables can change the snapshot
                first = await get(path)
                hits.clear()
                assert await get(path) == first
                assert [row["id"] for row in first["submissions"]] == [expected]
                assert len(hits) == 1 and hits[0].rows
                if path == waiting:
                    assert first["saved_ids"] == ["other"] and first["picks"] == {"vw": 1}

        assert "WVWZZZ" not in repr(cover_pages._hints.get())
        assert h["Authorization"] not in repr(cover_pages._hints.get())
        # A different agent's offer affects only the count. No price, offer or
        # private report data may survive in the hinted statement or its facts.
        await db.cover_offers.insert_one({"agent_user_id": "ub", "submission_id": "sub-b",
                                          "price_zar": 678123, "status": "active"})
        await db.stored_documents.insert_one({"submission_id": "sub-b", "kind": "valuation",
                                              "audience": "owner", "body": "private-sentinel"})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        for _ in range(3):
            card, = (await get(declined))["submissions"]
            assert card["open_cover_count"] == 1 and card["has_trust_report"]
            assert card["dealership_province"] == "Gauteng"
        assert all(value not in repr(cover_pages._hints.get()) for value in ("private-sentinel", "678123"))
        await db.stored_documents.delete_many({"submission_id": "sub-b"})
        assert not (await get(declined))["submissions"][0]["has_trust_report"]
        assert (await api.get(declined, headers=auth(tokens["b"]))).status_code == 403
        assert (await api.get(declined, headers={**h, "x-session-family": "another"})).status_code == 409
        # A committed offer changes eligibility even without version publication.
        await db.cover_offers.insert_one({"agent_user_id": "ua", "submission_id": "sub-b", "status": "active",
                                          "price_zar": 110000})
        assert (await get(declined))["submissions"] == []
        given = "/api/cover/mine?window=40"
        # Freeze only the quiet interval. All subsequent mutations use the
        # real primary snapshot, even under concurrent test workers.
        with monkeypatch.context() as quiet:
            quiet.setattr(cover_pages, "STAMP", cover_pages.STAMP.replace("pg_current_snapshot()::text", "'quiet'::text"))
            await get(given)
            first = await get(given)
            hits.clear()
            assert await get(given) == first and hits
        assert first["submissions"][0]["my_cover"]["price_zar"] == 110000
        assert "110000" not in repr(cover_pages._hints.get())
        await db.cover_offers.update_one({"agent_user_id": "ua"}, {"$set": {"price_zar": 125000}})
        assert (await get(given))["submissions"][0]["my_cover"]["price_zar"] == 125000
        # Given and Saved include an active offer after its feed closes,
        # until archive. A relisting extends a priced car's life.
        from datetime import datetime, timedelta, timezone
        now = datetime.now(timezone.utc)
        await db.saved_cars.insert_one({"user_id": "ua", "submission_id": "sub-b", "saved_at": RECENT})
        saved = waiting + "&saved_only=1"
        for age, relist, visible in [(20, None, True), (40, None, False), (40, RECENT, True)]:
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {
                "status": "priced", "feed_days": 14, "cover_relisted_at": relist,
                "created_at": (now - timedelta(days=age)).isoformat()}})
            for path in (given, saved):
                initial = await get(path)
                repeated = await get(path)
                assert repeated == initial
                assert any(row["id"] == "sub-b" for row in repeated["submissions"]) is visible
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal.done": True}})
        assert (await get(given))["submissions"] == []
        await db.saved_cars.delete_many({"user_id": "ua"})
        assert (await get(waiting + "&saved_only=1"))["submissions"] == []
        await db.submissions.update_one({"id": "other"}, {"$set": {"dealership_id": "DA"}})
        page = await get(waiting)
        assert page["submissions"] == [] and page["saved_ids"] == []
        assert (await get(dashboard))["totals"]["available"] == 0
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": False}})
        assert (await api.get(waiting, headers=h)).status_code == 403
        assert (await api.post("/api/auth/logout", headers=h)).status_code == 200
        assert (await api.get(declined, headers=h)).status_code == 401

    run(monkeypatch, scenario)


def test_snapshot_token_preserves_every_transaction(monkeypatch):
    from core import cover_pages

    async def scenario(api, tokens, db):
        # The first array item must be text. PostgreSQL name[] can silently
        # truncate long in-progress transaction lists at 63 bytes.
        async with docstore.read_connection(db, []) as conn:
            assert await conn.fetchval(f"SELECT pg_typeof({cover_pages.STAMP})::text") == "text[]"

    run(monkeypatch, scenario)


def test_overlap_reset_is_bounded_and_transactions_keep_their_connection(monkeypatch):
    async def scenario(api, tokens, db):
        pool = await db.client._pool.get()
        releases = []
        original = type(pool).release
        finish = asyncio.Event()

        async def release(self, conn, **kwargs):
            releases.append(conn)
            if len(releases) == 1:
                await finish.wait()
            await original(self, conn, **kwargs)

        monkeypatch.setattr(type(pool), "release", release)
        try:
            async with docstore.read_connection(db, [], overlap_reset=True) as first:
                await first.execute("SELECT 1")
            assert releases == [first]
            async with docstore.read_connection(db, [], overlap_reset=True) as second:
                assert first is not second
            assert releases == [first, second]
            with pytest.raises(asyncpg.InterfaceError, match="released"):
                second.is_closed()
        finally:
            finish.set()
            await asyncio.gather(*[t for t in docstore._read_releases if t.get_loop() is asyncio.get_running_loop()])
        with pytest.raises(asyncpg.InterfaceError, match="released"):
            first.is_closed()
        async with docstore.transaction(db):
            async with docstore.read_connection(db, [], overlap_reset=True) as current:
                assert current is docstore._TX_CONN.get()
            assert await current.fetchval("SELECT 1") == 1

    monkeypatch.setenv("DB_POOL_SIZE", "3")
    run(monkeypatch, scenario)


def test_ordinary_and_extended_json_are_lossless():
    from bson import ObjectId
    assert docstore._load('{"a":[true,null,1.25,"abc"]}') == {"a": [True, None, 1.25, "abc"]}
    value = "507f1f77bcf86cd799439011"
    for key in ("$oid", r"\u0024oid"):
        assert docstore._load('{"a":{"' + key + '":"' + value + '"}}') == {"a": ObjectId(value)}


def test_plain_page_encoding_matches_framework_and_legacy_values_fall_back():
    from datetime import datetime
    from fastapi.encoders import jsonable_encoder
    from fastapi.responses import JSONResponse
    from routes.cover import _page_response

    page = {"submissions": [{"id": "car", "name": "Citroën", "declined_at": None}], "total": 1}
    assert _page_response(page).body == JSONResponse(jsonable_encoder(page)).body
    for special in ({"_sa_private": 1}, datetime(2026, 1, 1)):
        legacy = {"submissions": [{"field": special}]}
        assert _page_response(legacy) is legacy
