"""#1385. Exercise the app and real PostgreSQL, without external calls."""
from time import perf_counter

import pytest
from test_api_core import URL, RECENT, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set")


def test_complete_dealer_pages(monkeypatch):
    async def scenario(api, tokens, db):
        path = "/api/vehicle-page"
        assert (await api.post(path, json={})).status_code == 401
        headers = auth(tokens["a"])

        async def read(**body):
            response = await api.post(path, headers=headers, json=body)
            assert response.status_code == 200, response.text[:300]
            return response.json()

        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "pending", "created_at": RECENT,
               "make_name": "Alpha", "thumbnail": "data:image/jpeg;base64,YQ=="}
        older = {**car, "id": "older", "reference": "TA018000", "license_number": "CA 123-456",
                 "vin": "TESTVIN", "created_at": "2020-01-31T22:00:00Z", "mileage": 999999}
        await db.submissions.insert_many([
            *[{**car, "id": f"a{i:04}", "mileage": i} for i in range(4001)],
            older, {**older, "id": "hidden", "retracted": True},
            {**older, "id": "archived", "status": "priced", "price": 4, "deal": {"done": True}},
            {**car, "id": "declined", "status": "declined"}, {**car, "id": "lost", "deal": {"done": False}},
            {**car, "id": "legacy", "dealership_id": None, "license_plate": "CA654321"},
        ])
        await db.cover_offers.insert_many([
            {"id": "offer", "submission_id": "older", "price_zar": 112},
            {"id": "other", "submission_id": "sub-b", "price_zar": 10000},
        ])
        for history, legacy in ((True, "/api/history"), (False, "/api/submissions/my?cover_activity=1")):
            for route in (legacy, path):
                start = perf_counter()
                response = await (api.get(route, headers=headers) if route == legacy else
                                  api.post(path, headers=headers, json={"history": history}))
                print(f"{route} history={history} {len(response.content)} bytes {(perf_counter()-start)*1000:.0f} ms")
                assert response.status_code == 200
            first = response.json()
            assert first["facets"] == {"all": 4005 + int(history), "check": 1, "done": int(history),
                                       "progress": 4004, "nodeal": 1}
            assert len(first["submissions"]) == first["next_offset"] == 40
            second = await read(history=history, offset=40)
            assert second["submissions"][0]["id"] == "a0040"
            assert (await read(history=history, offset=4000))["next_offset"] is None
            for term in ("TA018000", " ca 123456 ", "testVIN"):
                found = await read(history=history, q=term, outcome="progress")
                assert found["total"] == 1 and found["submissions"][0]["id"] == "older"
            assert (await read(history=history, q="ca654321"))["total"] == 1
            assert not (await read(history=history, q="WVWZZZ1KZAW000001"))["total"]
            assert not (await read(history=history, q="%"))["total"]
            assert (await read(history=history, sort="km", outcome="progress"))["submissions"][0]["id"] == "older"
            assert (await read(history=history, sort="top", outcome="progress"))["submissions"][0]["id"] == "older"
            assert (await read(history=history, sort="covers", outcome="progress"))["submissions"][0]["id"] == "older"
        for sort in ("ref", "car", "feed", "source", "plate", "val", "covers", "status"):
            assert (await read(sort=sort, outcome="check"))["total"] == 1
        period = dict(history=True, start="2020-02-01T00:00:00+02:00", end="2020-03-01T00:00:00+02:00")
        exported = await read(**period, export=True, outcome="done")
        assert exported["total"] == 1 and exported["facets"]["all"] == 2
        row = exported["submissions"][0]
        assert row["id"] == "archived" and row["deal"] == {"done": True}
        assert "thumbnail" not in row and "front_photo" not in row and "dealer_id" not in row
        # #1609: My offer on the screen, in its order and in the export: the deal's, else an older car's own field
        old = {**{k: v for k, v in older.items() if k != "_id"}, "status": "priced", "price": 5}
        await db.submissions.insert_many([
            {**old, "id": "low", "deal": {"done": True, "dealer_offer_zar": 90000}, "dealer_offer_zar": 500000},
            {**old, "id": "high", "deal": {"done": True}, "dealer_offer_zar": 100000}])
        for direction, order in ((1, ["low", "high"]), (-1, ["high", "low"])):
            for export in (False, True):
                got = (await read(**period, outcome="done", sort="val", direction=direction, export=export))["submissions"]
                assert [c["id"] for c in got] == [*order, "archived"]
                offers = {c["id"]: c["deal"].get("dealer_offer_zar") or c.get("dealer_offer_zar") for c in got}
                assert offers == {"low": 90000, "high": 100000, "archived": None}
        assert (await read(history=True, end=period["start"]))["total"] == 0
        for bad in ({"offset": -1}, {"sort": "bad"}, {"q": "x" * 161}):
            assert (await api.post(path, headers=headers, json=bad)).status_code == 422

    run(monkeypatch, scenario)


def test_valuation_history_holds_the_finished_cars(monkeypatch):
    """#1536: a car is in My Valuations until its outcome, then in Valuation History in the month of its deal."""
    async def scenario(api, tokens, db):
        async def read(**body):
            response = await api.post("/api/vehicle-page", headers=auth(tokens["a"]), json=body)
            assert response.status_code == 200, response.text[:300]
            return response.json()

        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT}
        old = {**car, "created_at": "2020-01-10T10:00:00Z", "submitted_at": "2020-01-10T10:00:00Z", "priced_at": "2020-01-10T10:00:00Z"}
        await db.submissions.insert_many([
            {**car, "id": "open"},
            {**old, "id": "lapsed"},
            {**old, "id": "sold", "deal": {"done": True, "sold_at": "2020-03-05T10:00:00Z", "updated_at": "2020-06-01T10:00:00Z"}},
            {**old, "id": "stock", "deal": {"done": True, "purchased_at": "2020-03-31T21:59:00Z", "updated_at": "2020-06-01T10:00:00Z"}},
            {**car, "id": "lost", "deal": {"done": False, "sold_at": "2020-01-01T10:00:00Z", "updated_at": "2020-04-01T10:00:00Z"}},
        ])
        mine = await read(outcome="progress")
        assert [r["id"] for r in mine["submissions"]] == ["open"]
        done = await read(history=True, finished=True)
        assert [r["id"] for r in done["submissions"]] == ["lost", "stock", "sold", "lapsed"]  # the latest outcome first
        assert done["facets"] == {"all": 4, "done": 2, "nodeal": 1, "progress": 1, "check": 0}
        march = await read(history=True, finished=True, start="2020-03-01T00:00:00+02:00", end="2020-04-01T00:00:00+02:00")
        assert [r["id"] for r in march["submissions"]] == ["stock", "sold"]
        oldest = await read(history=True, finished=True, sort="closed", direction=1)
        assert [r["id"] for r in oldest["submissions"]] == ["lapsed", "sold", "stock", "lost"]
        exported = await read(history=True, finished=True, export=True, outcome="done")
        assert exported["submissions"][0]["deal"]["purchased_at"] == "2020-03-31T21:59:00Z"
        assert (await read(history=True))["total"] == 5  # an app from before this still reads every car

    run(monkeypatch, scenario)


def test_manager_scope_and_export(monkeypatch):
    from test_dealer_groups import acting, ids, with_group

    async def scenario(api, tokens, db, group):
        for scope, expected in (("all", ["sub-a", "sub-b"]), ("DB", ["sub-b"]), ("DA", ["sub-a"])):
            for body in ({}, {"history": True, "export": True}):
                response = await api.post("/api/vehicle-page", headers=acting(tokens["a"], scope), json=body)
                assert response.status_code == 200 and ids(response) == expected
                assert response.json()["facets"]["all"] == len(expected)
        outside = await api.post("/api/vehicle-page", headers=acting(tokens["a"], "DC"), json={})
        assert outside.status_code == 403

    with_group(monkeypatch, scenario)


def test_rows_come_first_and_the_photos_on_screen_after(monkeypatch, sent):
    """My Valuations, History and Deal outcomes ask for rows without photos, then for the photos on screen (#1459).
    An app from before this gets them in the list as it always did."""
    import docstore
    from test_dealer_groups import acting, with_group

    async def scenario(api, tokens, db, group):
        photo = "data:image/jpeg;base64," + "QUJD" * 5000
        await db.submissions.update_many({}, {"$set": {"thumbnail": photo, "status": "priced", "price": 5, "priced_at": RECENT,
                                                       "updated_at": RECENT}})
        reads, find = [], docstore.Collection.find

        def spy(self, flt=None, projection=None, *a, **k):
            if self.name == "submissions":
                reads.append("thumbnail" in (projection or {"thumbnail": 1}))
            return find(self, flt, projection, *a, **k)
        monkeypatch.setattr(docstore.Collection, "find", spy)
        together = docstore.read_together

        async def both(db, asked, *, projections=None, **k):
            reads.extend("thumbnail" in fields for (name, _), fields in zip(asked, projections) if name == "submissions")
            return await together(db, asked, projections=projections, **k)
        monkeypatch.setattr(docstore, "read_together", both)
        outcomes = "/api/stats/deal-outcomes/list?snapshot=1"
        mine = acting(tokens["a"], "DA")

        async def lists(**extra):
            for history in (False, True):
                r = await api.post("/api/vehicle-page", headers=mine, json={"history": history, **extra})
                assert r.status_code == 200, r.text[:300]
                yield r.json()["submissions"]
            query = "" if extra.get("pictures", True) else "&pictures=0"
            yield (await api.get(outcomes + query, headers=mine)).json()["pending"]

        async for rows in lists():
            assert [(r["id"], r["front_photo"]) for r in rows] == [("sub-a", photo)] and "thumbnail_pending" not in rows[0]
        reads.clear()
        async for rows in lists(pictures=False):
            assert [(r["id"], r["front_photo"], r["thumbnail_pending"], r["updated_at"]) for r in rows] == [
                ("sub-a", None, True, RECENT)]
        assert len(reads) >= 3 and not any(reads)  # the photos never left the database

        # Which cars, then the cars with their covers and who gave them (#1444), after a group manager's two for sign-in.
        for call in (lambda: api.post("/api/vehicle-page", headers=mine, json={"pictures": False}),
                     lambda: api.get("/api/history?worklist=1", headers=mine),
                     lambda: api.get("/api/submissions/my?cover_activity=1", headers=mine)):
            sent.clear()
            assert (await call()).status_code == 200
            assert len(sent) <= 4, sent

        url = "/api/submissions/photos?ids=sub-a&ids=sub-b&ids=sub-c&ids=gone"

        async def photos(headers):
            r = await api.get(url, headers=headers)
            assert r.status_code == 200, r.text[:300]
            assert all(set(row) == {"id", "thumbnail"} and row["thumbnail"] == photo for row in r.json()["submissions"])
            return sorted(row["id"] for row in r.json()["submissions"])

        assert await photos(mine) == ["sub-a"]                          # the dealership in view, never the whole group
        assert await photos(acting(tokens["a"], "all")) == ["sub-a", "sub-b"]
        assert await photos(auth(tokens["b"])) == ["sub-b"]
        assert (await api.get(url, headers=acting(tokens["a"], "DC"))).status_code == 403
        too_many = "/api/submissions/photos?" + "&".join(["ids=x"] * 13)
        refused = [(await api.get(u, headers=h)).status_code for u, h in (
            (url, None), (url, auth(tokens["admin"])), (too_many, mine), ("/api/submissions/photos", mine))]
        assert refused == [401, 403, 422, 422]

        # The same key as in a list: a photo the app still has is not sent again.
        first = await api.get(url, headers={**mine, "Accept": "application/json; thumbs=v1"})
        key = first.json()["submissions"][0]["thumbnail_key"]
        again = await api.get(url, headers={**mine, "Accept": "application/json; thumbs=v1." + key})
        assert again.json()["submissions"] == [{"id": "sub-a", "thumbnail": None, "thumbnail_key": key}]

    with_group(monkeypatch, scenario)


def test_short_valuation_opening_keeps_scope_and_bounded_photos(monkeypatch):
    from test_dealer_groups import acting, with_group

    async def scenario(api, tokens, db, group):
        photo = "data:image/jpeg;base64," + "QUJD" * 5000
        await db.submissions.update_many({}, {"$set": {"thumbnail": photo, "status": "priced", "price": 5,
                                                       "priced_at": RECENT, "created_at": RECENT}})
        path = "/api/vehicle-page"
        opening = {"outcome": "progress", "pictures": False, "inline_small_page": True}

        async def read(scope="DA", **options):
            r = await api.post(path, headers=acting(tokens["a"], scope), json={**opening, **options})
            assert r.status_code == 200
            return r.json()["submissions"]

        first, = await read()
        assert first["id"] == "sub-a" and first["front_photo"] == photo and "thumbnail_pending" not in first
        assert {r["id"]: r["front_photo"] for r in await read("all")} == {"sub-a": photo, "sub-b": photo}
        assert (await api.post(path, headers=acting(tokens["a"], "DC"), json=opening)).status_code == 403
        for args in ({"inline_small_page": False}, {"history": True}, {"q": "TA-1"}, {"outcome": "all"}):
            row, = await read(**args)
            assert row["front_photo"] is None and row["thumbnail_pending"]
        await db.submissions.update_one({"id": "sub-a"}, {"$set": {"thumbnail": "http://invalid.example/car"}})
        assert (await read())[0]["front_photo"] is None
        await db.submissions.update_one({"id": "sub-a"}, {"$set": {"thumbnail": photo + "QUJD" * 20000}})
        large, = await read()
        assert large["front_photo"] is None and large["thumbnail_pending"]
        await db.submissions.insert_one({"id": "more", "dealership_id": "DA", "dealer_id": "ua",
                                         "status": "pending", "created_at": RECENT, "thumbnail": photo})
        rows = await read("all")
        assert len(rows) == 3 and all(r["front_photo"] is None and r["thumbnail_pending"] for r in rows)

    with_group(monkeypatch, scenario)


def test_an_imported_cars_photo_link_reaches_its_own_dealership(monkeypatch):
    """PR 1463 review: only a link to an allowed image host, as in the admin queue."""
    monkeypatch.setenv("IMAGE_URL_HOSTS", "photos.example")
    ours = "https://photos.example/a.jpg"

    async def scenario(api, tokens, db):
        got = []
        for photo in (ours, "https://other.example/a.jpg", "http://photos.example/a.jpg"):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"thumbnail": photo}})
            got += (await api.get("/api/submissions/photos?ids=sub-b", headers=auth(tokens["b"]))).json()["submissions"]
        return got

    assert run(monkeypatch, scenario) == [{"id": "sub-b", "thumbnail": photo} for photo in (ours, None, None)]
