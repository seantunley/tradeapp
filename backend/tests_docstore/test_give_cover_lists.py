"""Give cover lists (#211, review #233): the "new since your last visit" baseline and the row caps."""
import asyncio
import base64
import io
import json
import random
from time import perf_counter
from datetime import datetime, timedelta, timezone

from test_api_core import RECENT, URL, auth, run  # noqa: F401  (URL: the skip marker below)
import pytest
from PIL import Image

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def _naive(delta):
    return (datetime.now(timezone.utc) - delta).replace(tzinfo=None).isoformat()  # a legacy row: no timezone


def test_cover_window_snapshot_rechecks_agent_and_membership(monkeypatch):
    from asyncpg import Connection
    from routes import cover

    async def scenario(api, tokens, db):
        ids = ["sub-b", "own", "ambiguous", "missing"]
        await db.submissions.insert_many([
            {"id": sid, "dealership_id": dealer, "status": "pending", "created_at": RECENT}
            for sid, dealer in (("own", "DA"), ("ambiguous", "DB"), ("ambiguous", "DA"))])
        await db.cover_offers.insert_many([
            {"id": agent, "submission_id": "sub-b", "agent_user_id": agent, "price_zar": 99}
            for agent in ("ub", "ua\x00")])
        await db.cover_vehicle_views.insert_one({
            "_id": cover._view_id("ua", "DA", "sub-b"), "submission_id": "sub-b"})
        await db.stored_documents.insert_one({
            "submission_id": "sub-b", "kind": next(iter(cover.TRUST_REPORT_KINDS)), "audience": "owner"})

        async def window(tab):
            return await cover._window_data({"id": "ua"}, ids, tab, ["DA"], viewer=("ua", "DA"))

        await window("waiting")  # prepare tables
        original, queries = Connection.fetch, []

        async def measured(self, sql, *args, **kwargs):
            queries.append(sql)
            return await original(self, sql, *args, **kwargs)

        monkeypatch.setattr(Connection, "fetch", measured)
        cars, extras, counts, opened, _, reports = await window("waiting")
        assert [car["id"] for car in cars] == ["sub-b"]
        assert extras == {"sub-b": {"my_cover": None}}
        assert counts == {"sub-b": 2} and opened == {"sub-b"}
        assert reports == [{"submission_id": "sub-b"}]
        # A legacy NUL may trigger an exact fallback for counts. Ordinary rows never do.
        await db.cover_offers.delete_many({"agent_user_id": "ua\x00"})
        await db.cover_offers.insert_one({"id": "mine", "agent_user_id": "ua", "submission_id": "sub-b",
                                          "price_zar": 12, "notes": "private"})
        assert not (await window("waiting"))[0]
        queries.clear()
        cars, extras, *_ = await window("given")
        assert len(queries) == 1
        assert [car["id"] for car in cars] == ["sub-b"]
        assert extras["sub-b"]["my_cover"] == {"id": "mine", "submission_id": "sub-b", "price_zar": 12}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DA"}})
        assert not (await window("given"))[0]

    run(monkeypatch, scenario)


def test_give_cover_reuses_only_matching_authorised_thumbnails(monkeypatch):
    mode = "application/json; thumbs=v1"
    rng = random.Random(1240)

    def photo():
        stream = io.BytesIO()
        Image.frombytes("RGB", (160, 120), rng.randbytes(160 * 120 * 3)).save(stream, "JPEG")
        return "data:image/jpeg;base64," + base64.b64encode(stream.getvalue()).decode()

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        template = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        cars = [{**template, "id": f"car-{i}", "reference": f"TEST-{i}",
                 "thumbnail": photo(), "mileage": 100} for i in range(24)]
        await db.submissions.insert_many(cars)
        await db.cover_offers.insert_many([{"id": "offer-" + car["id"], "submission_id": car["id"],
                                            "agent_user_id": "ua", "status": "active", "price_zar": 100000,
                                            "created_at": RECENT} for car in cars[8:16]])
        await db.cover_declines.insert_many([{"agent_user_id": "ua", "submission_id": car["id"],
                                              "declined_at": RECENT} for car in cars[16:]])
        paths = ["/api/cover/submissions?worklist=1", "/api/cover/mine", "/api/cover/declined-submissions"]

        async def load(accept):
            start = perf_counter()
            headers = {**auth(tokens["a"]), "Accept": accept}
            responses = await asyncio.gather(*(api.get(path, headers=headers) for path in paths))
            elapsed = (perf_counter() - start) * 1000
            for response in responses:
                response.raise_for_status()
                assert "no-store" in response.headers["cache-control"]
            size = sum(len(r.content) for r in responses)
            print(f"Give cover: {size} JSON bytes, {3 * len(accept)} Accept bytes, {elapsed:.1f} ms")
            return [{r["id"]: r for r in response.json()["submissions"]} for response in responses], size

        await load("*/*")  # warm the handlers
        original, baseline = await load("*/*")
        cold, _ = await load(mode)
        keys = []
        for before, after in zip(original, cold, strict=True):
            assert sum(bool(row.get("thumbnail_key")) for row in after.values()) == 8
            for sid, row in after.items():
                if row.get("thumbnail"):
                    keys.append(row.pop("thumbnail_key"))
                assert row == before[sid]
        known = ".".join([mode, *keys])
        await db.submissions.update_many({"mileage": 100}, {"$set": {"mileage": 200}})
        warm, size = await load(known)
        assert size + 3 * len(known) < baseline
        for i, tab in enumerate(warm):
            for car in cars[i * 8:(i + 1) * 8]:
                row = tab[car["id"]]
                assert row["thumbnail"] is None and row["thumbnail_key"] in keys and row["mileage"] == 200
            assert (await api.get(paths[i], headers={"Accept": known})).status_code == 401
        await db.submissions.update_one({"id": "car-0"}, {"$set": {"thumbnail": photo()}})
        await db.submissions.update_one({"id": "car-8"}, {"$unset": {"thumbnail": ""}})
        await db.submissions.update_one({"id": "car-1"}, {"$set": {"dealership_id": "DA"}})
        (waiting, given, _), _ = await load(known)
        assert waiting["car-0"]["thumbnail"] and waiting["car-0"]["thumbnail_key"] not in keys
        assert "car-1" not in waiting
        assert given["car-8"]["thumbnail"] is None and "thumbnail_key" not in given["car-8"]

    run(monkeypatch, scenario)


def test_standalone_queue_preserves_waiting_order_without_enrichment_or_visit(monkeypatch):
    import routes.cover as cover

    async def scenario(api, tokens, db):
        path = "/api/cover/submissions"
        headers = auth(tokens["a"])
        assert (await api.get(path + "?queue_only=1")).status_code == 401
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        template = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        rows = ["redo", "hidden", "covered", "available"]
        await db.submissions.insert_many([{**template, "id": name, "reference": "TEST-" + name,
                                           "created_at": _naive(timedelta(minutes=i + 1))}
                                          for i, name in enumerate(rows)])
        await db.cover_offers.insert_many([{"id": "offer-" + key, "submission_id": key, "agent_user_id": "ua",
                                            "status": status, "price_zar": 100000, "created_at": RECENT}
                                           for key, status in [("redo", "declined"), ("covered", "active")]])
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "hidden", "declined_at": RECENT})
        cards = await api.get(path, headers=headers)
        expected = [row["id"] for row in cards.json()["submissions"]]
        assert expected[0] == "redo" and "available" in expected
        assert not {"hidden", "covered", "sub-a"}.intersection(expected)

        async def unexpected(*args, **kwargs):
            pytest.fail("Previous / Next should not enrich cards or load visit data")

        monkeypatch.setattr(cover, "_list_cards", unexpected)
        monkeypatch.setattr(cover, "_visit_baseline", unexpected)
        queue = await api.get(path + "?queue_only=1&visit=1", headers=headers)
        assert queue.json() == {"ids": expected, "saved_ids": []}
        assert len(queue.content) < len(cards.content)

    run(monkeypatch, scenario)


def test_waiting_rejects_history_before_projection(monkeypatch):
    """Exercise the exact subquery used for first page, filters and Load more."""
    from core.cover_browse import _waiting_stock
    from query_indexes import ensure_query_indexes

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        old = "2001-01-01T00:00:00+00:00"
        pool = await db.client._pool.get()
        table = db.submissions._tbl
        async with pool.acquire() as conn:
            await conn.execute(f"DELETE FROM {table}")
            await conn.execute(f"""INSERT INTO {table} (_id, raw, doc)
                SELECT 's:old-'||i, rec::text, rec FROM generate_series(1,20000) i
                CROSS JOIN LATERAL (SELECT jsonb_build_object('id','old-'||i,'dealership_id','DB',
                    'created_at',$1::text, 'thumbnail',repeat('abc',2500),
                    'status', CASE WHEN i <= 19900 THEN 'sold' ELSE 'priced' END) AS rec) a""", old)
        base = {"dealership_id": "DB", "created_at": RECENT, "status": "pending"}
        await db.submissions.insert_many([
            {**base, "id": "live"}, {**base, "id": "relisted", "created_at": old, "cover_relisted_at": RECENT},
            {**base, "id": "legacy", "created_at": None, "submitted_at": RECENT},
            {**base, "id": "withdrawn", "retracted": True}, {**base, "id": "done", "deal": {"done": False}},
            {**base, "id": "editing", "resubmit_in_progress": "new"},
            {**base, "id": "expired", "feed_days": 1, "created_at": _naive(timedelta(days=2))}])
        async with pool.acquire() as conn:
            await conn.execute(f"VACUUM (ANALYZE) {table}")
            w = db.submissions._where()
            sql = f"SELECT seq, doc FROM {_waiting_stock(table, w)}"
            plan = json.loads(await conn.fetchval("EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) " + sql, *w.args))[0]["Plan"]
            # The scan feeding the fenced projection must reject every historical row and answered car itself, and so
            # leave 6 of the cars above. An outer WHERE alone still returns the right final IDs.
            def scans(node):
                if "Relation Name" in node:
                    yield node
                for child in node.get("Plans", []):
                    yield from scans(child)

            scan, = scans(plan)
            assert scan["Actual Rows"] * scan["Actual Loops"] == 6, plan
            assert {r["id"] for r in await conn.fetch(f"SELECT doc->>'id' AS id FROM ({sql}) s", *w.args)} == {
                "live", "relisted", "legacy", "expired"}
            print("Waiting stock", scan["Node Type"], "rows", scan["Actual Rows"], "ms", plan["Actual Total Time"])
        await ensure_query_indexes(db, {"submissions"})
        async with pool.acquire() as conn:
            await conn.execute(f"ANALYZE {table}")
            w = db.submissions._where()
            sql = f"SELECT seq, doc FROM {_waiting_stock(db.submissions._light_tbl, w)}"
            scan, = scans(json.loads(await conn.fetchval("EXPLAIN (FORMAT JSON) " + sql, *w.args))[0]["Plan"])
            assert scan.get("Index Name") == "submissions__l_open", scan  # sold cars aren't read to be left out
        response = await api.get("/api/cover/submissions?window=40", headers=auth(tokens["a"]))
        response.raise_for_status()
        assert {r["id"] for r in response.json()["submissions"]} == {"live", "legacy", "relisted"}

    run(monkeypatch, scenario)


def test_cover_filters_sort_and_facets_precede_the_page(monkeypatch):
    """Rare matches beyond the first two pages, including all tabs and sparse Saved."""
    async def scenario(api, tokens, db):
        h = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Western Cape"}})
        now = datetime.now(timezone.utc)
        before = (now - timedelta(hours=3)).isoformat()
        yesterday = (now - timedelta(days=2)).isoformat()
        await db.submissions.insert_many([{
            "id": f"test-{i}", "dealership_id": "DB", "status": "pending", "make_name": "Ford",
            "model_name": "Focus", "year_registered": 2021, "created_at": RECENT, "reference": f"TA-{i}",
            "mileage": 100000 + i, "tu_values_trade": 10000 + i, "license_number": f"CA{i}",
        } for i in range(90)])
        rare = {"id": "rare", "dealership_id": "DB", "status": "pending", "make_name": "Abarth",
                "model_name": "500", "body_type": "Hatchback", "transmission": "DSG", "year_registered": 2024,
                "fuel_type": "Petrol-Electric Hybrid", "mechanical_condition": 8, "history_condition": 9,
                "created_at": yesterday, "reference": "XYZ-11", "mileage": 1234, "vin": "ABC123456789",
                "license_number": "CB 124-32", "tu_values_trade": 900000,
                "tu_values_attempt": {"at": RECENT}, "mm_code": "12345678", "year_of_production": 2023,
                "market_values": {"status": "ok", "mm_code": "12345678", "resolved_year": 2023,
                                  "input_mileage": 1234, "trade_price_zar": 100, "retail_price_zar": 200}}
        await db.submissions.insert_many([rare, {**rare, "id": "own", "dealership_id": "DA", "make_name": "Private"},
                                          {**rare, "id": "done", "deal": {"done": False}},
                                          {**rare, "id": "closed", "resubmit_in_progress": "next"},
                                          {**rare, "id": "bad", "created_at": "not-a-date"}])
        await db.stored_documents.insert_one({"submission_id": "rare", "kind": "valuation", "audience": "owner"})
        await db.cover_offers.insert_one({"id": "theirs", "submission_id": "rare", "agent_user_id": "someone",
                                          "created_at": RECENT, "status": "active", "price_zar": 123})
        await db.cover_vehicle_views.insert_one({"submission_id": "rare", "user_id": "ua", "dealership_id": "DA",
                                                 "viewed_at": RECENT})
        await db.saved_cars.insert_many([{"submission_id": sid, "user_id": "ua", "saved_at": RECENT}
                                         for sid in ("test-2", "rare", "done")])
        path = "submissions"
        async def query(filters=None, *, endpoint=path, **extra):
            params = {"window": 40, "worklist": 1, "month": "2026-01", "filters": json.dumps(filters or {}), **extra}
            response = await api.get("/api/cover/" + endpoint, params=params, headers=h)
            response.raise_for_status()
            return response.json()

        def ids(page):
            return [r["id"] for r in page["submissions"]]

        first = await query(sort_key="km")
        assert ids(first)[0] == "rare"
        assert first["unfiltered_total"] == first["total"] == 92 and len(ids(first)) == 40
        assert first["years"] == [2021, 2024] and first["provinces"] == ["Western Cape"]
        assert first["next_start"] == 40
        assert "rare" not in ids(await query())
        assert ids(await query(sort_key="created", sort_dir=1, window=1)) == ["rare"]
        await db.cover_preferences.insert_one({"_id": "ua", "picks": {"ford": 2}})
        ranked = await query(personal=1, auto_sort=1, sort_key="left", window=1)
        assert ranked["personalised"] and ids(ranked) == ["test-0"]
        assert ids(await query(personal=1, sort_key="left", window=1)) == ["rare"]
        ford = await query({"make": ["Ford"]}, start=80, sort_key="ref")
        assert ids(ford) == [f"test-{i}" for i in range(80, 90)]
        assert not ford["has_more"] and ford["total"] == 90
        assert {m["make"]: m["n"] for m in ford["makes"]} == {"Abarth": 1, "Ford": 90, "VW": 1}
        filters = {"make": ["Abarth"], "body": "Hatchback", "trans": "Automatic", "fuel": "Hybrid",
                   "cond": "Excellent", "mil": [0], "prov": "Western Cape", "y0": 2024, "y1": 2024,
                   "reports": "with"}
        for search in ("cb12432", "2024 abarth 500", "XYZ-11", "abc123456789"):
            page = await query({**filters, "q": search})
            assert ids(page) == ["rare"] and page["total"] == 1
        await db.submissions.update_one({"id": "rare"}, {"$set": {
            "license_number": "ABC123X", "license_disk_data": "%MVL1CC%1%2%3%DISC1%GP 123-456%ABC123X%SEDAN%VW%JETTA%WHITE%WVWZZZ1KZAW000001%E%2026-01-31%"}})
        assert ids(await query({"q": "gp123456"})) == ["rare"]
        assert not ids(await query({"q": "ABC123X"}))  # private registration token
        assert (await query({"reports": "without"}))["total"] == 91
        assert (await query({"newOnly": True}, since=before))["total"] == 0
        assert (await query(since=(now - timedelta(hours=36)).isoformat()))["fresh_total"] == 91
        for key in ("trade", "retail", "source", "left", "status"):
            assert ids(await query(sort_key=key, window=1)) == ["rare"], key
        for key in ("covers", "plate"):
            assert ids(await query(sort_key=key, sort_dir=-1, window=1)) == ["rare"], key
        for key in ("prov", "car"):
            assert (await query(sort_key=key, window=1))["total"] == 92
        saved = await query(filters, saved_only=1)
        assert saved["saved_total"] == 2 and saved["unavailable_saved_ids"] == ["done"] and ids(saved) == ["rare"]
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "rare", "declined_at": RECENT})
        assert ids(await query(filters, endpoint="declined-submissions")) == ["rare"]
        assert ids(await query(filters, personal=1, saved_only=1)) == ["rare"]
        assert (await query(filters))["total"] == 0
        await db.cover_offers.insert_one({"id": "ours", "submission_id": "rare", "agent_user_id": "ua",
                                          "created_at": RECENT, "status": "active", "price_zar": 321})
        assert ids(await query(filters, endpoint="mine")) == ["rare"]
        saved_offer = await query(filters, personal=1, saved_only=1)
        assert ids(saved_offer) == ["rare"] and saved_offer["submissions"][0]["my_cover"]["price_zar"] == 321
        assert (await query(filters, endpoint="declined-submissions"))["total"] == 0
        for invalid in ({"sort_key": "unknown"}, {"sort_dir": 3}, {"filters": '{"mil":[12]}'}, {"month": "2026-99"}):
            r = await api.get("/api/cover/submissions", params={"window": 40, **invalid}, headers=h)
            assert r.status_code == 422

    run(monkeypatch, scenario)


def test_one_car_is_looked_up_only_where_its_list_still_has_it(monkeypatch):
    """#1520 review: a car the dealer is reading that a refresh pushed past the loaded pages. `car` answers whether the same
    tab, filters and access still list it, wherever it stands in the order."""
    async def scenario(api, tokens, db):
        h = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_many([{
            "id": f"q-{i}", "dealership_id": "DB", "status": "pending", "make_name": "Ford", "model_name": "Focus",
            "created_at": RECENT, "mileage": 1000 + i} for i in range(81)])
        await db.submissions.insert_one({"id": "own", "dealership_id": "DA", "status": "pending", "make_name": "Ford",
                                         "created_at": RECENT})

        async def query(endpoint="submissions", **params):
            response = await api.get("/api/cover/" + endpoint, headers=h, params={"window": 40, "sort_key": "km", "worklist": 1, **params})
            response.raise_for_status()
            page = response.json()
            return [row["id"] for row in page["submissions"]], page

        listed, first = await query(filters='{"make":["Ford"]}')
        assert len(listed) == 40 and "q-80" not in listed
        found, page = await query(filters='{"make":["Ford"]}', window=1, car="q-80")
        assert found == ["q-80"] and page["total"] == 1 and page["next_start"] is None
        assert page["unfiltered_total"] == first["unfiltered_total"]
        assert page["change_version"] == first["change_version"]
        assert page["submissions"][0].keys() == first["submissions"][0].keys()
        for gone in ("own", "nowhere"):
            assert (await query(window=1, car=gone))[0] == []
        assert (await query(window=1, car="q-80", filters='{"make":["VW"]}'))[0] == []
        assert (await query(window=1, car="q-80", saved_only=1))[0] == []
        assert (await query("mine", window=1, car="q-80"))[0] == []
        assert (await query("declined-submissions", window=1, car="q-80"))[0] == []

        # Covered: out of Waiting, in Given. The deal done: in neither.
        await db.cover_offers.insert_one({"id": "ours", "submission_id": "q-80", "agent_user_id": "ua",
                                          "created_at": RECENT, "status": "active", "price_zar": 321})
        found, page = await query(window=1, car="q-80")
        assert found == [] and page["total"] == 0
        assert (await query("mine", window=1, car="q-80"))[0] == ["q-80"]
        await db.submissions.update_one({"id": "q-79"}, {"$set": {"deal": {"done": True}}})
        assert (await query(window=1, car="q-79"))[0] == []
        for invalid in ("", "q\x0080", "q" * 129):
            r = await api.get("/api/cover/submissions", params={"window": 1, "car": invalid}, headers=h)
            assert r.status_code == 422, invalid

    run(monkeypatch, scenario)


def test_received_covers_home_batch(monkeypatch, sent):
    """Compare identical offers through both real routes; only Home's display fields may cross the wire."""
    async def scenario(api, tokens, db):
        ids = [f"home-{i}" for i in range(12)]
        await db.submissions.insert_many([{"id": sid, "dealership_id": "DB", "dealer_id": "ub"} for sid in ids])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True,
                                  "dealer_info": {"first_name": "Test", "last_name": "Dealer"}}})
        await db.cover_offers.insert_many([{"id": f"{sid}-{i}", "submission_id": sid, "agent_user_id": "ua",
                                           "price_zar": 100000 + i, "status": status, "created_at": RECENT,
                                           "note": "private note", "history": [{"price_zar": 80000}]}
                                          for sid in ids for i, status in enumerate(("active", "closed"))])
        owner = auth(tokens["b"])
        query = "/api/cover/received-batch?" + "&".join(f"ids={sid}" for sid in ids)
        # Warm both handlers before the measured runs. Timing is diagnostic only.
        (await api.get("/api/submissions/home-0/covers", headers=owner)).raise_for_status()
        (await api.get("/api/cover/received-batch?ids=home-0", headers=owner)).raise_for_status()
        start = perf_counter()
        single = await asyncio.gather(*(api.get(f"/api/submissions/{sid}/covers", headers=owner) for sid in ids))
        middle = perf_counter()
        with monkeypatch.context() as fast_path:
            from routes import cover

            def unexpected_per_car_read(*args):
                pytest.fail("small Home batch fell back to per-car offer queries")

            fast_path.setattr(cover, "_cover_rows", unexpected_per_car_read)
            sent.clear()
            batch = await api.get(query, headers=owner)
            assert len(sent) == 2, sent  # who is asking, then the cars, their covers and who gave them (#1444)
        end = perf_counter()
        batch.raise_for_status()
        fields = {"id", "price_zar", "status", "created_at", "agent_name", "agent_dealership_name",
                  "agent_dealership_province"}
        for sid, response in zip(ids, single):
            response.raise_for_status()
            expected = [{k: c.get(k) for k in fields} for c in response.json()["covers"]]
            assert batch.json()["covers"][sid] == expected
        old_bytes = sum(len(r.content) for r in single)
        print(f"Home received covers: 12 requests, {old_bytes} bytes, {(middle-start)*1000:.1f} ms"
              f" -> 1 request, {len(batch.content)} bytes, {(end-middle)*1000:.1f} ms")
        assert len(batch.content) < old_bytes
        foreign = await api.get(query, headers=auth(tokens["a"]))
        assert foreign.json() == {"covers": {}}
        mixed = await api.get("/api/cover/received-batch?ids=sub-b&ids=missing&ids=sub-b", headers=owner)
        assert mixed.json() == {"covers": {"sub-b": []}}
        assert (await api.get(query + "&ids=one-more", headers=owner)).status_code == 422

    run(monkeypatch, scenario)


def test_visit_baseline_reads_naive_legacy_times_and_two_clients_agree(monkeypatch):
    old = _naive(timedelta(hours=2))

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "cover_visit_last": old,
                                                          "cover_visit_prev": _naive(timedelta(days=3))}})
        h = auth(tokens["a"])
        both = await asyncio.gather(api.get("/api/cover/submissions?visit=1", headers=h),
                                    api.get("/api/cover/submissions?visit=1", headers=h))
        user = await db.users.find_one({"id": "ua"})
        # A naive "recent" visit (5 minutes ago) is still recent: no new visit starts.
        await db.users.update_one({"id": "ua"}, {"$set": {"cover_visit_last": _naive(timedelta(minutes=5))}})
        again = await api.get("/api/cover/submissions?visit=1", headers=h)
        return both, user, again, await db.users.find_one({"id": "ua"})

    both, user, again, after = run(monkeypatch, scenario)
    expected = datetime.fromisoformat(old).replace(tzinfo=timezone.utc).isoformat()
    assert [r.status_code for r in both] == [200, 200]
    assert [r.json()["last_visit_at"] for r in both] == [expected, expected]  # same baseline for both clients
    assert user["cover_visit_prev"] == expected  # the visit before was kept, not overwritten by the second client
    assert again.status_code == 200 and again.json()["last_visit_at"] == expected
    assert after["cover_visit_prev"] == expected


def test_lists_hold_only_cars_open_for_cover_and_closed_ones_use_no_cap(monkeypatch):
    """Review #233: Waiting and Declined use core.deals.open_for_cover, before the cap. A closed (deal done),
    retracted, archived (priced over 30 days ago) or re-submitting car is not listed and takes no row of the cap."""
    import routes.cover as cover
    monkeypatch.setattr(cover, "WAITING_CAP", 1)
    now = datetime.now(timezone.utc)
    recent, old = (now - timedelta(hours=1)).isoformat(), (now - timedelta(days=40)).isoformat()
    base = {"dealership_id": "DB", "dealer_id": "ub", "make_name": "VW", "model_name": "Polo", "created_at": recent}
    closed = [
        {**base, "id": "done", "status": "priced", "deal": {"done": True}},
        {**base, "id": "nodeal", "status": "priced", "deal": {"done": False}},
        {**base, "id": "retracted", "status": "pending", "retracted": True},
        {**base, "id": "aged", "status": "priced", "created_at": old},
        {**base, "id": "resubmit", "status": "pending", "resubmit_in_progress": "sub-new"},
    ]

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_many([dict(c) for c in closed] + [{**base, "id": "open-priced", "status": "priced",
                                                                        "created_at": (now - timedelta(hours=2)).isoformat()}])  # newer than sub-b
        h = auth(tokens["a"])
        waiting = (await api.get("/api/cover/submissions", headers=h)).json()
        await db.cover_declines.insert_many([{"agent_user_id": "ua", "submission_id": c["id"], "declined_at": recent}
                                             for c in closed] + [{"agent_user_id": "ua", "submission_id": "sub-b",
                                                                  "declined_at": recent}])
        declined = (await api.get("/api/cover/declined-submissions", headers=h)).json()
        return waiting, declined

    waiting, declined = run(monkeypatch, scenario)
    # Five newer closed cars, cap 1: the newest open car is still listed.
    assert [s["id"] for s in waiting["submissions"]] == ["open-priced"]
    assert waiting["truncated"] is True  # open-priced and sub-b are both open: the cap of 1 cuts the list
    assert [s["id"] for s in declined["submissions"]] == ["sub-b"]


def test_lists_say_when_they_are_cut(monkeypatch):
    import routes.cover as cover
    monkeypatch.setattr(cover, "WAITING_CAP", 1)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        one = (await api.get("/api/cover/submissions", headers=h)).json()
        await db.submissions.insert_one({"id": "sub-b2", "reference": "TA-10", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "make_name": "VW", "model_name": "Golf",
                                         "created_at": datetime.now(timezone.utc).isoformat()})  # newer than sub-b
        two = (await api.get("/api/cover/submissions", headers=h)).json()
        monkeypatch.setenv("TRADING_DESK_ENABLED", "true")
        desk = (await api.get("/api/trading-desk/giving", headers=h)).json()  # the oldest: it ends soonest
        assert desk["truncated"] and [s["id"] for s in desk["submissions"]] == ["sub-b"]
        mine = (await api.get("/api/cover/mine", headers=h)).json()
        declined = (await api.get("/api/cover/declined-submissions", headers=h)).json()
        return one, two, mine, declined

    one, two, mine, declined = run(monkeypatch, scenario)
    assert one["truncated"] is False and [s["id"] for s in one["submissions"]] == ["sub-b"]
    assert two["truncated"] is True and two["limit"] == 1 and [s["id"] for s in two["submissions"]] == ["sub-b2"]
    assert mine["truncated"] is False and declined["truncated"] is False


def test_list_rows_carry_the_trade_and_retail_values_and_a_count_of_standing_covers(monkeypatch):
    """#615: Give cover's table shows each car's TransUnion trade and retail values and how many covers stand on it,
    the agent's own included. Declined covers don't count, and no other agent's price or name is in the row."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"tu_values_trade": 250000, "tu_values_retail": 290000}})
        await db.submissions.insert_one({"id": "sub-c", "reference": "TA-11", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "make_name": "VW", "model_name": "Golf",
                                         "created_at": RECENT})
        offer = {"agent_user_id": "uz", "price_zar": 123457, "created_at": RECENT, "updated_at": RECENT}
        await db.cover_offers.insert_many([
            {**offer, "id": "c1", "submission_id": "sub-c", "status": "active"},
            {**offer, "id": "c2", "submission_id": "sub-c"},  # a cover from before statuses: standing
            {**offer, "id": "c3", "submission_id": "sub-c", "status": "declined"},
            {**offer, "id": "c4", "submission_id": "sub-b", "status": "declined"},
            {**offer, "id": "c5", "submission_id": "sub-c", "status": None},
            {**offer, "id": "c6", "submission_id": "sub-c", "status": "cancelled"},
            {**offer, "id": "c7", "submission_id": "outside", "status": "active"},
        ])
        h = auth(tokens["a"])
        waiting = (await api.get("/api/cover/submissions", headers=h)).json()["submissions"]
        await api.post("/api/submissions/sub-c/covers", headers=h, json={"price_zar": 240000})
        given = (await api.get("/api/cover/mine", headers=h)).json()["submissions"]
        return waiting, given

    waiting, given = run(monkeypatch, scenario)
    rows = {s["id"]: s for s in waiting}
    assert (rows["sub-b"]["tu_values_trade"], rows["sub-b"]["tu_values_retail"]) == (250000, 290000)
    assert rows["sub-b"]["open_cover_count"] == 0 and rows["sub-c"]["open_cover_count"] == 3
    assert [(s["id"], s["open_cover_count"]) for s in given] == [("sub-c", 4)]  # the agent's own cover counts too
    assert "123457" not in json.dumps(waiting + given) and "uz" not in json.dumps(waiting + given)


def test_given_skips_closed_cars_before_card_enrichment(monkeypatch):
    from routes import cover

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"done": True}}})
        await db.cover_offers.insert_one({"id": "old", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "created_at": RECENT, "price_zar": 100000, "status": "active"})
        original = cover._list_cards

        async def checked(cars):
            assert all(car["id"] != "sub-b" for car in cars)
            return await original(cars)

        monkeypatch.setattr(cover, "_list_cards", checked)
        result = await api.get("/api/cover/mine", headers=auth(tokens["a"]))
        result.raise_for_status()
        assert all(row["id"] != "sub-b" for row in result.json()["submissions"])

    run(monkeypatch, scenario)


def test_large_home_batch_preserves_open_offers_and_identifies_failed_car(monkeypatch):
    from routes import cover

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "other-owned", "dealership_id": "DB"})
        await db.cover_offers.insert_many([
            {"id": f"c{i}", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": i,
             "status": "active" if i == 0 else "closed"} for i in range(101)])
        real_read = cover._cover_rows

        async def read(sid, fields):
            if sid == "other-owned":
                raise RuntimeError("temporary failure")
            return await real_read(sid, fields)

        monkeypatch.setattr(cover, "_cover_rows", read)
        response = await api.get("/api/cover/received-batch?ids=sub-b&ids=other-owned&ids=missing",
                                 headers=auth(tokens["b"]))
        response.raise_for_status()
        return response.json()

    result = run(monkeypatch, scenario)
    assert {c["agent_dealership_name"] for c in result["covers"]["sub-b"]} == {"A Motors"}
    assert result["failed"] == ["other-owned"]
    assert list(result["covers"]) == ["sub-b"]
    assert len(result["covers"]["sub-b"]) == 100
    assert [c["id"] for c in result["covers"]["sub-b"][:2]] == ["c0", "c100"]


def test_cover_list_keeps_active_first_and_counts_beyond_the_page(monkeypatch):
    async def scenario(api, tokens, db):
        rows = [{"id": f"active-{n}", "submission_id": "sub-b", "agent_user_id": f"agent-{n}",
                 "price_zar": n + 100, "status": "active", "created_at": RECENT} for n in range(105)]
        rows.append({"id": "closed-high", "submission_id": "sub-b", "agent_user_id": "closed-agent",
                     "price_zar": 999999, "status": "closed", "created_at": RECENT})
        await db.cover_offers.insert_many(rows)
        return await api.get("/api/submissions/sub-b/covers", headers=auth(tokens["b"]))

    response = run(monkeypatch, scenario)
    assert response.status_code == 200
    body = response.json()
    assert body["counts"] == {"open": 105, "all": 106}
    assert len(body["covers"]) == 100
    assert all(row["status"] == "active" for row in body["covers"])
    assert [row["price_zar"] for row in body["covers"]] == list(range(204, 104, -1))


def test_recent_visit_uses_request_user_and_expired_clients_share_a_baseline(monkeypatch):
    import docstore
    from routes import cover

    async def scenario(api, tokens, db):
        old = _naive(timedelta(hours=2))
        user = {"id": "visit-test", "cover_visit_last": old, "cover_visit_prev": None}
        await db.users.insert_one(user.copy())
        expected = datetime.fromisoformat(old).replace(tzinfo=timezone.utc).isoformat()
        both = await asyncio.gather(*(cover._visit_baseline(user, True) for _ in range(2)))
        assert both == [expected, expected]
        current = await db.users.find_one({"id": user["id"]})

        def unexpected(*args, **kwargs):
            raise AssertionError("A recent visit acquired another transaction")

        with monkeypatch.context() as patch:
            patch.setattr(docstore, "transaction", unexpected)
            assert await cover._visit_baseline(current, True) == expected
            assert await cover._visit_baseline({**current, "cover_visit_last": _naive(timedelta(minutes=5))}, True) == expected
        # Missing or malformed timestamps must still use the locked database answer.
        assert await cover._visit_baseline({"id": user["id"], "cover_visit_last": "?"}, True) == expected

    run(monkeypatch, scenario)


def test_bounded_text_page_orders_all_candidates_and_rechecks_legacy_values(monkeypatch):
    import docstore

    async def scenario(api, tokens, db):
        saved = db.saved_cars
        await saved.insert_many([
            {"user_id": "sort-test", "submission_id": sid, "saved_at": stamp, "private": True}
            for sid, stamp in [("z", "2026"), ("a", "2026"), ("b", None), ("c", "2025")]])
        await saved.insert_one({"user_id": "elsewhere", "submission_id": "hidden", "saved_at": "2027"})

        def page():
            return saved.find({"user_id": "sort-test"}, {"_id": 0, "submission_id": 1}).sort(
                [("saved_at", -1), ("submission_id", 1)]).limit(2)

        def unexpected(*args, **kwargs):
            raise AssertionError("An ordinary text page needed a second sort")

        with monkeypatch.context() as patch:
            patch.setattr(docstore.Collection, "_sorted_matches", unexpected)
            cursor = page()
            assert await cursor.to_text_page() == [{"submission_id": "a"}, {"submission_id": "z"}]
            assert await cursor.to_list(None) == []
        # A legacy array could sort into the first page even when its text representation would not.
        await saved.insert_one({"user_id": "sort-test", "submission_id": "array", "saved_at": ["2028"]})
        assert await page().to_text_page() == await page().to_list(None)
        await saved.insert_one({"user_id": "sort-test\x00", "submission_id": "other", "saved_at": "2029"})
        assert await page().to_text_page() == [{"submission_id": "array"}, {"submission_id": "a"}]

    run(monkeypatch, scenario)


def test_window_preview_and_card_metadata_do_not_cross_candidates(monkeypatch):
    from routes import cover

    async def scenario(api, tokens, db):
        base = {"dealership_id": "DB", "status": "pending", "created_at": RECENT, "thumbnail": "candidate"}
        await db.submissions.insert_many([{**base, "id": "preview-a"}, {**base, "id": "preview-b"}])
        await db.stored_documents.insert_many([
            {"submission_id": "preview-a", "audience": "agent:ua", "kind": "valuation"},
            {"submission_id": "preview-a", "audience": "owner", "kind": "report:other"},
            {"submission_id": "preview-b", "audience": "owner", "kind": "valuation:dealer-file"}])
        ids = ["preview-b", "preview-a"]
        agent = {"id": "ua"}
        cars, _ = await cover._window_members(agent, ids, "waiting", ["DA"], first_picture=True)
        assert [c.get("thumbnail") for c in cars] == ["candidate", None]
        cards = await cover._list_cards(cars)
        assert cards["preview-b"]["has_trust_report"] and not cards["preview-a"]["has_trust_report"]
        await db.submissions.update_one({"id": "preview-b"}, {"$set": {"dealership_id": "DA"}})
        cars, _ = await cover._window_members(agent, ids, "waiting", ["DA"], first_picture=True)
        assert [c["id"] for c in cars] == ["preview-a"] and "thumbnail" not in cars[0]

    run(monkeypatch, scenario)


def test_owner_totals_and_lossless_fallback_match_full_cover_rows(monkeypatch):
    from core import deals

    async def scenario(api, tokens, db):
        await db.cover_offers.insert_many([
            {"id": f"summary-{i}", "submission_id": sid, "agent_user_id": f"agent-{i}", "price_zar": price,
             **({"status": status} if status is not None else {})}
            for i, (sid, status, price) in enumerate([
                ("summary", None, 67000), ("summary", "active", 81000.50), ("summary", "", 81000),
                ("summary", "declined", 90000), ("summary", "cancelled", 91000), ("outside", "active", 99999),
                ("closed", "accepted", 86000)])])
        ids = ["summary", "closed", "empty"]
        assert await deals._dashboard_cover_totals(ids) == {"summary": (5, 3, 81000.5), "closed": (1, 0, None)}
        # The stored JSONB shadow can lose NUL characters. Never add a neighbour's price to this summary.
        await db.cover_offers.insert_one({"id": "legacy", "submission_id": "summary\x00", "price_zar": 999999})
        assert await deals._dashboard_cover_totals(ids) is None
        small = [{"id": sid} for sid in ids]
        full = [car.copy() for car in small]
        await deals._enrich_submissions_with_covers(small, dashboard=True)
        await deals._enrich_submissions_with_covers(full)
        assert small[0]["top_cover_zar"] == 81000.5
        for row, original in zip(small, full, strict=True):
            assert row == {key: original[key] for key in row}

    run(monkeypatch, scenario)


def test_dashboard_owner_rows_match_full_list_without_its_expensive_fields(monkeypatch):
    import docstore
    from core import value_estimate

    async def scenario(api, tokens, db):
        path = "/api/submissions/my"
        owner = auth(tokens["b"])
        base = {"dealership_id": "DB", "status": "priced", "created_at": RECENT, "license_plate": "CA 123456",
                "thumbnail": "data:image/jpeg;base64," + "A" * 8000, "reconditioning_items": [{"amount_zar": 200}],
                "vin": "WVWZZZ1KZAW000002", "reference": "TA-1", "make_name": "VW", "year": 2018, "mileage": 42000}
        await db.submissions.insert_many([
            {**base, "id": "live", "deal": {"dealer_offer_zar": 98000}, "feed_days": 7},
            {**base, "id": "sold", "deal": {"done": True, "buyer": {"kind": "cover", "name": "Private"}, "sold_at": RECENT,
                                            "sale_price_zar": 91000}, "updated_at": RECENT, "year_of_production": 2017},
            {**base, "id": "other", "dealership_id": "DA"}, {**base, "id": "withdrawn", "retracted": True},
            {**base, "id": "archived", "created_at": "2001-01-01T00:00:00Z"},
        ])
        await db.cover_offers.insert_many([
            {"id": uid, "agent_user_id": uid, "submission_id": "live", "price_zar": price, "status": status, "created_at": RECENT}
            for uid, price, status in [("ua", 85000, "active"), ("legacy", 90000, None), ("old", 125000, "declined")]])

        async def get(query):
            response = await api.get(path + query, headers=owner)
            response.raise_for_status()
            return response.json()

        full = await get("?cover_activity=1")
        for query in ("?dashboard=1&worklist=1", "?dashboard=1&cover_activity=1", "?dashboard=1&limit=1"):
            assert "front_photo" in (await get(query))["submissions"][0]
        assert (await api.get(path + "?dashboard=1")).status_code == 401
        find = docstore.Collection.find

        def projected(self, flt=None, projection=None, **kwargs):
            if self.name == "submissions":
                assert projection and not {"thumbnail", "market_values.inputs", "reconditioning_items"} & projection.keys()
            if self.name == "cover_offers":
                assert projection and "agent_user_id" not in projection
            return find(self, flt, projection, **kwargs)

        def unexpected(*args):
            raise AssertionError("Dashboard calculated an unused value estimate")

        monkeypatch.setattr(docstore.Collection, "find", projected)
        monkeypatch.setattr(value_estimate, "estimate", unexpected)
        small = await get("?dashboard=1")
        rows = small.pop("submissions")
        originals = full.pop("submissions")
        assert small == full
        assert {r["id"] for r in rows} == {"live", "sold", "sub-b"}
        keys = ("id", "created_at", "reference", "year", "make_name", "vin", "mileage", "license_number", "status",
                "cover_count", "open_cover_count", "top_cover_zar", "feed_until", "can_place_cover")
        for row, original in zip(rows, originals, strict=True):
            assert {k: row.get(k) for k in keys} == {k: original.get(k) for k in keys}
            assert not row.keys() & {"front_photo", "value_estimate", "license_plate", "top_cover_by", "dealer_email"}
        live = next(r for r in rows if r["id"] == "live")
        assert live["top_cover_zar"] == 90000 and live["open_cover_count"] == 2 and live["cover_count"] == 3
        assert live["deal"]["dealer_offer_zar"] == 98000
        assert next(r for r in rows if r["id"] == "sold")["deal"] == {
            "done": True, "buyer": {"kind": "cover"}, "sold_at": RECENT}
        assert len(json.dumps(rows)) < len(json.dumps(originals)) / 2
        # Home's worklist (#1444): the same rows with what its cards show, and photos asked for on their own.
        more = ("updated_at", "thumbnail_rev", "year_of_production")
        listed = (await get("?dashboard=1&pictures=0"))["submissions"]
        assert next(r for r in listed if r["id"] == "sold")["deal"]["sale_price_zar"] == 91000
        for row, plain, original in zip(listed, rows, originals, strict=True):
            assert row.pop("thumbnail_pending") is True and "thumbnail_pending" not in plain
            assert {k: row.pop(k, None) for k in more} == {k: original.get(k) for k in more}
            price = (row.get("deal") or {}).pop("sale_price_zar", None)
            assert price == (original.get("deal") or {}).get("sale_price_zar") and row == plain
        # The lookahead row signals truncation but must never enter the response.
        from routes import submissions
        monkeypatch.setattr(submissions, "MY_CAP", 1)
        capped = await get("?dashboard=1")
        assert capped["submissions"] == rows[:1] and capped["truncated"] and capped["next_offset"] == 1

    run(monkeypatch, scenario)


def test_projected_membership_rechecks_agent_and_trims_raw_fallback(monkeypatch):
    import docstore

    async def scenario(api, tokens, db):
        for table in ("cover_offers", "cover_declines"):
            await db[table].insert_many([
                {"id": agent, "agent_user_id": agent, "submission_id": "sub-b", "notes": "private\x00text"}
                for agent in ("ua", "ua\x00", "ub")])
        mine = {"agent_user_id": "ua", "submission_id": {"$in": ["sub-b"]}}
        reads = [("cover_offers", mine), ("cover_declines", mine)]
        results = await docstore.read_together(db, reads, projections=[
            {"_id": 0, "id": 1}, {"_id": 0, "submission_id": 1}])
        assert results == [[{"id": "ua"}], [{"submission_id": "sub-b"}]]
        assert (await docstore.read_together(db, reads))[0][0]["notes"] == "private\x00text"
        with pytest.raises(ValueError):
            await docstore.read_together(db, reads, projections=[{}])

    run(monkeypatch, scenario)


def test_dashboard_windows_match_browse_without_card_enrichment(monkeypatch):
    import routes.cover as cover

    async def scenario(api, tokens, db):
        headers = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        base = {"dealership_id": "DB", "created_at": RECENT, "status": "pending", "reference": "TA-1",
                "make_name": "Toyota", "mileage": 1234, "vin": "WVWZZZ1KZAW000002", "license_number": "CA 123456",
                "market_values": {"private": "test"}, "colour": "Blue", "tu_values_trade": 150000}
        await db.submissions.insert_many([
            {**base, "id": "redo"}, {**base, "id": "placed"}, {**base, "id": "hidden"},
            {**base, "id": "legacy", "created_at": None, "submitted_at": RECENT},
            {**base, "id": "own", "dealership_id": "DA"}, {**base, "id": "closed", "deal": {"done": False}},
            {**base, "id": "expired", "feed_days": 1, "created_at": _naive(timedelta(days=3))},
            {**base, "id": "relisted", "created_at": "2001-01-01T00:00:00Z", "cover_relisted_at": RECENT},
        ])
        await db.cover_offers.insert_many([
            {"id": sid + agent, "submission_id": sid, "agent_user_id": agent,
             "status": status, "price_zar": 10000, "created_at": RECENT}
            for sid, agent, status in [("redo", "ua", "declined"), ("placed", "ua", "active"),
                                       ("redo", "ub", "active")]])
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "hidden", "declined_at": RECENT})
        await db.saved_cars.insert_one({"user_id": "ua", "submission_id": "legacy", "saved_at": RECENT})

        async def get(path):
            response = await api.get("/api/cover/" + path, headers=headers)
            response.raise_for_status()
            return response.json()

        waiting, given = "submissions?worklist=1&window=40", "mine?window=40"
        paths = [waiting, given, "submissions?worklist=1&window=2"]
        original = {path: await get(path) for path in paths}
        assert "makes" in await get(waiting + "&dashboard=1&sort_key=car")
        assert "picks" in await get(waiting + "&dashboard=1&personal=1")
        await db.cover_vehicle_views.insert_many([
            {"user_id": user, "dealership_id": dealer, "submission_id": sid}
            for user, dealer, sid in [("ua", "DA", "legacy"), ("ub", "DB", "redo"), ("ua", "DB", "relisted")]])
        small = await get(paths[-1] + "&dashboard=1&totals=1")
        # The Give Cover tile (#1493) is the screen's own Waiting count: not my cars, nor those I covered or declined.
        screen = await get("submissions?worklist=1&personal=1&window=40")
        assert small["totals"]["available"] == screen["unfiltered_total"] == len(screen["submissions"])
        assert not {"own", "placed", "hidden"} & {row["id"] for row in screen["submissions"]}
        assert len(small["submissions"]) == 2 and small["truncated"]
        assert small["totals"]["available"] == 4 and small["totals"]["viewed"] == 1
        assert small["totals"]["unseen"] == 3 and small["totals"]["queueDue"] == 0
        assert "totals" not in await get(waiting + "&dashboard=1&totals=1&sort_key=car")

        async def unexpected(*args, **kwargs):
            raise AssertionError("Dashboard entered Give Cover card enrichment")

        monkeypatch.setattr(cover, "_list_cards", unexpected)
        for path in paths:
            result = await get(path + "&dashboard=1")
            assert set(result) == {"submissions", "change_version", "truncated"}
            assert result["truncated"] == original[path]["truncated"]
            assert result["change_version"] == original[path]["change_version"]
            rows = result["submissions"]
            for row, full in zip(rows, original[path]["submissions"], strict=True):
                assert not (row.keys() & {"market_values", "tu_values_trade", "thumbnail", "has_trust_report",
                                          "license_disk_data", "dealership_id", "deal", "colour", "dealership_province"})
                keys = ["id", "reference", "make_name", "vin", "license_number", "mileage", "my_cover"]
                if path != given:
                    keys += ["created_at", "submitted_at", "open_until", "can_place_cover", "open_cover_count",
                             "viewed_before", "needs_new_cover"]
                assert {k: row.get(k) for k in keys} == {k: full.get(k) for k in keys}
            if path == waiting:
                assert {r["id"] for r in rows} == {"redo", "sub-b", "legacy", "relisted"}
                assert rows[0]["id"] == "redo" and rows[0]["open_cover_count"] == 1
            elif path == given:
                assert [r["id"] for r in rows] == ["placed"]
            else:
                assert len(rows) == 2 and result["truncated"]
        for path in (waiting, given):
            url = "/api/cover/" + path + "&dashboard=1"
            assert (await api.get(url)).status_code == 401
            assert (await api.get(url, headers=auth(tokens["b"]))).status_code == 403

    run(monkeypatch, scenario)


def test_give_pages_prioritise_redo_and_reauthorise_thumbnails(monkeypatch):
    import routes.cover as cover

    # Even with a legacy cap of one, every new page can be reached.
    monkeypatch.setattr(cover, "WAITING_CAP", 1)
    image = io.BytesIO()
    Image.new("RGB", (32, 32), "red").save(image, "JPEG")
    picture = "data:image/jpeg;base64," + base64.b64encode(image.getvalue()).decode()

    async def scenario(api, tokens, db):
        headers = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.cover_preferences.insert_one({"_id": "ua", "picks": {"ford": 2}})
        cars = ["redo", "again", "favourite", "hidden", "placed", "closed", "own", "normal"]
        await db.submissions.insert_many([{
            "id": sid, "status": "pending", "created_at": RECENT, "thumbnail": picture,
            "dealership_id": "DA" if sid == "own" else "DB", "retracted": sid == "closed",
            "make_name": "Ford" if sid in ("favourite", "placed", "hidden") else "VW",
        } for sid in cars])
        await db.cover_offers.insert_many([{"id": "o-" + sid, "submission_id": sid, "agent_user_id": "ua",
                                            "status": status, "price_zar": 10000, "created_at": RECENT}
                                           for sid, status in (("redo", "declined"), ("again", "cancelled"),
                                                               ("placed", "active"))])
        await db.cover_declines.insert_one({"submission_id": "hidden", "agent_user_id": "ua", "declined_at": RECENT})
        await db.saved_cars.insert_one({"submission_id": "normal", "user_id": "ua", "saved_at": RECENT})

        async def get(path):
            response = await api.get("/api/cover/" + path, headers=headers)
            response.raise_for_status()
            return response.json()

        path = "submissions?worklist=1&personal=1&window=2"
        first = await get(path + "&visit=1")
        second = await get(path + "&start=2")
        third = await get(path + "&start=4")
        assert [p["next_start"] for p in (first, second, third)] == [2, 4, None]
        rows = first["submissions"] + second["submissions"] + third["submissions"]
        assert [r["id"] for r in rows] == ["redo", "again", "favourite", "sub-b", "normal"]
        assert all(r["needs_new_cover"] for r in rows[:2]) and rows[1]["my_cover"] is None
        assert all(r["thumbnail_pending"] and not r["thumbnail"] for r in rows)
        phone = path + "&first_picture=1"
        preview = (await get(phone + "&visit=1"))["submissions"]
        assert [r["id"] for r in preview] == ["redo", "again"]
        assert preview[0]["thumbnail"].startswith("data:image/") and not preview[0]["thumbnail_pending"]
        assert preview[1]["thumbnail_pending"] and preview[1]["thumbnail"] is None
        for other in (phone, phone + "&start=2&visit=1", phone + "&saved_only=1&visit=1",
                      "submissions?worklist=1&window=2&visit=1&first_picture=1"):
            assert all(r["thumbnail_pending"] and not r["thumbnail"] for r in (await get(other))["submissions"])
        await db.submissions.update_one({"id": "redo"}, {"$set": {"thumbnail": picture + "A" * 131072}})
        assert all(r["thumbnail_pending"] and not r["thumbnail"] for r in (await get(phone + "&visit=1"))["submissions"])
        assert [r["id"] for r in (await get("mine?window=2"))["submissions"]] == ["placed"]
        assert [r["id"] for r in (await get("declined-submissions?window=2"))["submissions"]] == ["hidden"]
        assert [r["id"] for r in (await get(path + "&saved_only=1"))["submissions"]] == ["normal"]
        await db.saved_cars.insert_many([{"submission_id": sid, "user_id": "ua", "saved_at": RECENT}
                                         for sid in ("hidden", "placed")])
        saved = (await get("submissions?worklist=1&personal=1&window=40&saved_only=1"))["submissions"]
        assert {row["id"] for row in saved} == {"normal", "hidden", "placed"}
        assert (await get("submissions"))["limit"] == 1

        thumbs = "thumbnails?ids=favourite&ids=own&ids=closed&ids=favourite&ids=placed&ids=missing"
        images = (await get(thumbs))["submissions"]
        assert [r["id"] for r in images] == ["favourite", "placed"]
        assert all(set(r) == {"id", "thumbnail"} and r["thumbnail"].startswith("data:image/") for r in images)
        await db.submissions.update_one({"id": "favourite"}, {"$set": {"dealership_id": "DA"}})
        assert [r["id"] for r in (await get(thumbs))["submissions"]] == ["placed"]
        assert (await api.get("/api/cover/" + thumbs)).status_code == 401
        assert (await api.get("/api/cover/" + thumbs, headers=auth(tokens["b"]))).status_code == 403
        assert (await api.get("/api/cover/thumbnails?" + "&".join(["ids=x"] * 13), headers=headers)).status_code == 422
        assert (await api.get("/api/cover/submissions?window=61", headers=headers)).status_code == 422

    run(monkeypatch, scenario)


def test_the_whole_queue_sends_photos_for_its_first_cars_only(monkeypatch):
    """The unpaged list read and sent up to 500 photos in one answer (#1459). The rest say theirs is pending."""
    import docstore
    from routes import cover
    monkeypatch.setattr(cover, "QUEUE_PICTURES", 2)
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)
    stream = io.BytesIO()
    Image.new("RGB", (16, 12), "red").save(stream, "JPEG")
    photo = "data:image/jpeg;base64," + base64.b64encode(stream.getvalue()).decode()

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.delete_many({})
        await db.submissions.insert_many([{"id": f"car-{i}", "dealership_id": "DB", "dealer_id": "ub", "status": "pending",
                                           "created_at": _naive(timedelta(minutes=i + 1)), "thumbnail": photo} for i in range(4)])
        read, load = [], docstore._load

        def spy(raw):
            doc = load(raw)
            if isinstance(doc, dict) and "thumbnail" in doc:
                read.append(doc["id"])
            return doc
        monkeypatch.setattr(docstore, "_load", spy)
        h = auth(tokens["a"])
        for query in ("", "?worklist=1", "?worklist=1&personal=1"):
            read.clear()
            rows = (await api.get("/api/cover/submissions" + query, headers=h)).json()["submissions"]
            assert [r["id"] for r in rows] == ["car-0", "car-1", "car-2", "car-3"]
            assert [r["thumbnail"] for r in rows] == [photo, photo, None, None], query
            assert [r.get("thumbnail_pending") for r in rows] == [None, None, True, True]
            assert sorted(read) == ["car-0", "car-1"], query
        read.clear()
        desk = (await api.get("/api/trading-desk/giving?limit=3", headers=h)).json()
        assert len(desk["submissions"]) == 3 and all(r["thumbnail"] == photo for r in desk["submissions"])
        assert sorted(read) == sorted(r["id"] for r in desk["submissions"])

    run(monkeypatch, scenario)


@pytest.mark.parametrize("archived", [False, True])
def test_a_switched_off_dealerships_cars_leave_give_cover_until_it_is_on_again(monkeypatch, archived):
    """#1499: nobody at a switched-off dealership can sell, decline or record an outcome. Its cars went on collecting
    covers. A cover given before stays under Given, unchangeable, and everything returns when it is switched on."""
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.delete_many({})
        car = {"dealer_id": "ub", "status": "priced", "make_name": "VW", "model_name": "Polo", "mileage": 1000,
               "created_at": datetime.now(timezone.utc).isoformat()}
        await db.submissions.insert_many([{**car, "id": sid, "dealership_id": dealer} for sid, dealer in (
            ("open", "DB"), ("skipped", "DB"), ("covered", "DB"), ("no-row", "GONE"))])
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        link = (await api.post("/api/submissions/open/share", headers=auth(tokens["b"]))).json()["url"].split("#", 1)[1]
        assert (await api.post("/api/cover/submissions/skipped/decline", headers=a)).status_code == 200
        price = lambda sid, zar: api.post(f"/api/submissions/{sid}/covers", headers=a, json={"price_zar": zar})  # noqa: E731
        assert (await price("covered", 90000)).status_code == 200

        async def seen():
            out = {}
            for name, path in (("waiting", "submissions?worklist=1&window=40"), ("all", "submissions"),
                               ("personal", "submissions?worklist=1&personal=1&window=40"),
                               ("home", "submissions?worklist=1&dashboard=1&totals=1&window=8"),
                               ("declined", "declined-submissions?window=40"), ("old declined", "declined-submissions"),
                               ("given", "mine?window=40")):
                got = await api.get(f"/api/cover/{path}", headers=a)
                assert got.status_code == 200, (path, got.text)
                rows = got.json()["submissions"]
                out[name] = sorted(r["id"] for r in rows)
                if name == "given":
                    out["can change"] = [r["can_place_cover"] for r in rows]
            out["desk"] = sorted(r["id"] for r in (await api.get("/api/trading-desk/giving", headers=a)).json()["submissions"])
            out["detail"] = [(await api.get(f"/api/cover/submissions/{s}", headers=a)).status_code for s in ("open", "covered")]
            out["may change"] = (await api.get("/api/cover/submissions/covered", headers=a)).json()["can_place_cover"]
            out["share"] = (await api.get(f"/api/share/status?token={link}")).status_code
            return out

        async def switch(on):
            if archived:  # set on the record; the admin screens only switch a dealership on and off
                await db.dealerships.update_one({"id": "DB"}, {"$set": {"archived_at": None if on else RECENT}})
            else:
                assert (await api.patch("/api/admin/dealerships/DB", headers=admin, json={"active": on})).status_code == 200

        before = await seen()
        await switch(False)
        during = await seen()
        refused = [(await price(s, 95000)).status_code for s in ("open", "covered")]
        others = (await price("no-row", 95000)).status_code
        await db.cover_offers.delete_many({"submission_id": "no-row"})
        await switch(True)
        return before, during, refused, others, await seen()

    before, during, refused, others, after = run(monkeypatch, scenario)
    assert before == {"waiting": ["no-row", "open"], "all": ["no-row", "open"], "personal": ["no-row", "open"],
                      "home": ["no-row", "open"], "declined": ["skipped"], "old declined": ["skipped"], "given": ["covered"],
                      "can change": [True], "desk": before["desk"], "detail": [200, 200],
                      "may change": True, "share": 200}
    assert "open" in before["desk"] and "open" not in during.pop("desk")
    assert during == {"waiting": ["no-row"], "all": ["no-row"], "personal": ["no-row"], "home": ["no-row"], "declined": [],
                      "old declined": [], "given": ["covered"], "can change": [False], "detail": [404, 200],
                      "may change": False, "share": 410}
    assert refused == [409, 409] and others == 200  # a car whose dealership has no row is as before
    assert after == before


def test_a_saved_search_and_the_browse_filter_read_a_cars_condition_alike(monkeypatch):
    """Review M17 (#1499). The alert ignored the condition word the dealer had picked and rounded the average its own way,
    so a search for "Good" cars missed some that Give Cover showed under Good, and alerted for others it didn't."""
    from core.saved_searches import matches
    words = ("Excellent", "Very good", "Good", "Fair", "Poor")
    scores = lambda *v: dict(zip(("mechanical_condition", "cosmetic_condition", "interior_condition", "history_condition"), v))  # noqa: E731
    cars = {
        "picked over the scores": ({"overall_condition": "Fair", **scores(10, 10, 10, 9)}, "Fair"),
        "8.5 is excellent": (scores(8, 9, 8, 9), "Excellent"), "just under": (scores(8, 8, 8, 9), "Very good"),
        "6.5 is very good": (scores(6, 7, 6, 7), "Very good"), "4.5 is good": (scores(4, 5, 4, 5), "Good"),
        "2.5 is fair": (scores(2, 3, 2, 3), "Fair"), "below is poor": (scores(2, 2, 2, 3), "Poor"),
        "some scores": (scores(3, 6), "Good"), "out of range left out": (scores(99, 3, -5, 3), "Fair"),
        "not a number": (scores(True, "9", 6, None), "Good"), "none": ({}, None)}

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.delete_many({})
        await db.submissions.insert_many([{**car, "id": name, "dealership_id": "DB", "status": "pending", "created_at": RECENT}
                                          for name, (car, _) in cars.items()])
        out = {}
        for word in words:
            got = await api.get("/api/cover/submissions", headers=auth(tokens["a"]),
                                params={"worklist": 1, "window": 40, "filters": json.dumps({"cond": word})})
            assert got.status_code == 200, got.text
            out[word] = {s["id"] for s in got.json()["submissions"]}
        return out

    browsed = run(monkeypatch, scenario)
    assert browsed == {w: {n for n, (_, is_) in cars.items() if is_ == w} for w in words}
    assert {w: {n for n, (car, _) in cars.items() if matches(car, {"cond": w}, None)} for w in words} == browsed
