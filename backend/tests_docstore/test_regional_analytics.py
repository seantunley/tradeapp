from datetime import datetime, timedelta, timezone
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_analytics_is_scoped_read_only_and_uses_recorded_outcomes(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        now = datetime.now(timezone.utc)
        recent = (now - timedelta(days=2)).isoformat()
        older = (now - timedelta(days=35)).isoformat()
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DB"]})
        await db.dealerships.update_many({}, {"$set": {"province": "Gauteng"}})
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "reporting_group_id": "G",
                                                           "reporting_mode": "province", "managed_provinces": ["Gauteng"]}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": recent, "status": "priced",
            "priced_at": (now - timedelta(days=2, hours=-1)).isoformat(), "deal": {"done": True, "sold": True}}})
        await db.submissions.insert_many([
            {"id": "unanswered", "dealership_id": "DB", "created_at": older, "status": "priced", "priced_at": older},
            {"id": "old", "dealership_id": "DB", "created_at": older, "status": "priced", "deal": {"done": False}},
            {"id": "outside", "dealership_id": "DA", "created_at": recent, "status": "priced", "deal": {"done": True, "sold": True}},
            {"id": "retracted", "dealership_id": "DB", "created_at": recent, "status": "priced", "retracted": True},
        ])
        headers = auth(server.sign_token("ua", "a@example.com", "regional_manager", amr=("pwd", "otp")))
        path = "/api/admin/dealer-directory/analytics"
        before = await db.submissions.find_one({"id": "unanswered"})
        r = await api.get(path, headers=headers, params={"days": 30})
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["active_dealerships"] == 1 and data["active_users"] == 1
        assert data["current"]["submissions"] == data["current"]["deals_done"] == 1
        assert data["current"]["conversion_pct"] == 100
        assert data["current"]["priced"] == 0
        assert data["previous"]["no_deal"] == 1
        assert [d["id"] for d in data["dealerships"]] == ["DB"]
        assert await db.submissions.find_one({"id": "unanswered"}) == before
        assert (await api.get(path, headers=auth(tokens["b"]))).status_code == 403
        # A dealer can read the same scoped report while retaining their operational role.
        await db.users.update_one({"id": "ub"}, {"$set": {"reporting_group_id": "G", "reporting_mode": "province",
                                                           "managed_provinces": ["Gauteng"]}})
        dealer = auth(tokens["b"])
        profile = (await api.get("/api/auth/me?startup=1", headers=dealer)).json()["user"]
        assert profile["role"] == "dealer" and profile["capabilities"]["dealer_directory_read"]
        assert not profile["capabilities"]["dealer_directory_write"]
        view = await api.get(path, headers=dealer)
        assert view.json()["active_dealerships"] == 1 and view.json()["current"] == data["current"]
        await db.dealer_groups.update_one({"id": "G"}, {"$set": {"dealership_ids": ["DA"]}})
        assert (await api.get(path, headers=dealer)).json()["active_dealerships"] == 0
    run(monkeypatch, scenario)


def test_analytics_large_cohort_is_complete_and_ranking_is_bounded(monkeypatch):
    async def scenario(api, tokens, db):
        recent = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"status": "draft"}})
        await db.dealerships.insert_many([{"id": f"R{i}", "name": f"Shop {i}"} for i in range(150)])
        async with (await db.submissions._conn_pool()).acquire() as conn:
            await conn.execute(f"""
                INSERT INTO {db.submissions._tbl} (_id, raw, doc)
                SELECT 'synthetic:' || i, data::text, data
                FROM (SELECT i, jsonb_build_object('id', 'unit' || i, 'dealership_id', 'R' || (i % 25),
                      'created_at', $1::text, 'status', 'pending') AS data
                      FROM generate_series(1, 50001) AS i) AS generated
            """, recent)
        path = "/api/admin/dealer-directory/analytics"
        response = await api.get(path, headers=auth(tokens["admin"]))
        assert response.status_code == 200, response.text
        assert "no-store" in response.headers["cache-control"]
        data = response.json()
        assert data["current"]["submissions"] == 50001
        assert data["current"]["conversion_pct"] is None
        assert data["inactive_dealerships"] == 127
        assert data["dealerships_with_activity"] == 25
        assert len(data["dealerships"]) == 20
        assert data["dealerships"][0]["id"] == "R1"
        assert data["dealerships"][0]["submissions"] == 2001
        # Regional reporting lists every dealership of the group with its results, not the busiest twenty (#972).
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DB", *(f"R{i}" for i in range(30))]})
        await db.users.update_one({"id": "ub"}, {"$set": {"reporting_group_id": "G", "reporting_mode": "group"}})
        data = (await api.get(path, headers=auth(tokens["b"]))).json()
        assert data["active_dealerships"] == 31 and len(data["dealerships"]) == 25
        assert sum(d["submissions"] for d in data["dealerships"]) == data["current"]["submissions"] == 50001
    run(monkeypatch, scenario)


def test_analytics_empty_scope_and_time_boundaries(monkeypatch):
    async def scenario(api, tokens, db):
        from core.regional import performance_report

        now = datetime(2026, 10, 31, tzinfo=timezone.utc)
        start, previous = now - timedelta(days=30), now - timedelta(days=60)
        await db.submissions.insert_many([
            {"id": "first", "dealership_id": "DB", "created_at": previous.isoformat()},
            {"id": "offset", "dealership_id": "DB", "created_at": "2026-09-30T22:00:00-02:00",
             "status": "priced", "priced_at": "2026-10-01T00:20:00Z"},
            {"id": "invalid", "dealership_id": "DB", "created_at": "2026-10-35T00:00:00Z"},
            {"id": "end", "dealership_id": "DB", "created_at": now.isoformat()},
        ])
        manager = {"role": "regional_manager"}
        empty = await performance_report(db, manager, previous, start, now)
        assert empty["active_users"] == empty["current"]["submissions"] == 0
        assert empty["dealerships"] == []
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DB"]})
        manager.update(reporting_group_id="G", reporting_mode="direct", managed_dealership_ids=["DB", "DB"])
        result = await performance_report(db, manager, previous, start, now)
        assert result["current"]["submissions"] == result["previous"]["submissions"] == 1
        assert result["current"]["unanswered"] == 1
    run(monkeypatch, scenario)


def test_auto_expiry_does_not_change_conversion(monkeypatch):
    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"status": "draft"}})
        docs = []
        for days in (2, 35):
            stamp = now - timedelta(days=days)
            for i in range(10):
                row = {"id": f"{days}-{i}", "dealership_id": "DB", "status": "priced",
                       "price": 140000 if i < 4 else None, "submitted_at": stamp.replace(tzinfo=None).isoformat()}
                if i < 3:
                    row["deal"] = {"done": i < 2}
                elif days == 35:
                    row["deal"] = {"done": False, "auto_expired": True}
                docs.append(row)
        await db.submissions.insert_many(docs)
        result = await api.get("/api/admin/dealer-directory/analytics", headers=auth(tokens["admin"]))
        for key in ("current", "previous"):
            values = result.json()[key]
            assert values["conversion_pct"] == 66.7
            assert values["no_deal"] == 1 and values["unanswered"] == 7
            assert values["priced"] == 4 and values["submissions"] == 10
    run(monkeypatch, scenario)


def test_report_disconnect_stops_database_work(monkeypatch):
    """Send a real disconnect through the app's HTTP middleware during an asyncpg statement."""
    import asyncio
    import docstore
    import server
    from routes import regional_managers as routes

    async def scenario(api, tokens, db):
        started, stopped = asyncio.Event(), asyncio.Event()

        async def report(*args):
            async with docstore._acquire(await db.users._conn_pool()) as conn:
                started.set()
                try:
                    await conn.execute("SELECT pg_sleep(10)")
                except asyncio.CancelledError:
                    stopped.set()
                    raise

        monkeypatch.setattr(routes, "performance_report", report)
        path = "/api/admin/dealer-directory/analytics"
        headers = [(k.lower().encode(), v.encode()) for k, v in auth(tokens["admin"]).items()]
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET",
                 "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
                 "headers": [(b"host", b"t"), *headers], "client": ("127.0.0.1", 80), "server": ("t", 80)}
        events = asyncio.Queue()
        events.put_nowait({"type": "http.request", "body": b"", "more_body": False})

        async def send(message):
            pass

        task = asyncio.create_task(server.app(scope, events.get, send))
        try:
            await asyncio.wait_for(started.wait(), 3)
            await asyncio.sleep(0.1)
            events.put_nowait({"type": "http.disconnect"})
            await asyncio.wait_for(task, 3)
            assert stopped.is_set() and not routes._report_lock.locked()
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    run(monkeypatch, scenario)


def test_a_report_that_finishes_as_the_request_body_arrives_is_sent(monkeypatch):
    """The HTTP middleware can absorb a cancel while it hands over the request's empty body. The report was then ready,
    but its answer waited for the client to hang up (#1459)."""
    import asyncio
    from types import SimpleNamespace
    from routes import regional_managers as routes

    async def scenario():
        async def receive():
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                if receive.calls:
                    raise
                receive.calls = 1
            return {"type": "http.request", "body": b"", "more_body": False}
        receive.calls = 0

        async def report(*args):
            await asyncio.sleep(0)
            return {"active_users": 1}

        monkeypatch.setattr(routes, "performance_report", report)
        now = datetime.now(timezone.utc)
        waiting = routes._connected_report(SimpleNamespace(receive=receive), {}, timedelta(days=30), now)
        assert await asyncio.wait_for(waiting, 2) == {"active_users": 1}
    asyncio.run(scenario())
