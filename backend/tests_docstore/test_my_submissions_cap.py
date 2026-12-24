"""My submissions says when it was cut at its row limit, so Home never shows a cut count as exact (review #237)."""
from test_api_core import URL, auth, run  # noqa: F401  (URL: the skip marker below)
import pytest

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_worklists_keep_scope_counts_filters_pagination_and_image_free_exports(monkeypatch):
    async def scenario(api, tokens, db):
        from test_api_core import RECENT
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "pending", "created_at": RECENT,
               "thumbnail": "data:image/jpeg;base64,YQ=="}
        await db.submissions.insert_many([
            *[{**car, "id": f"a{i:02}"} for i in range(41)],
            {**car, "id": "done", "deal": {"done": True}},
            {**car, "id": "lost", "deal": {"done": False}},
            {**car, "id": "check", "status": "declined"},
            {**car, "id": "removed", "retracted": True},
            {**car, "id": "archived", "created_at": "2000-01-01T00:00:00Z", "status": "priced"},
        ])
        headers = auth(tokens["a"])
        for path, count in (("/api/submissions/my", 44), ("/api/history", 45)):
            url = path + "?worklist=1"
            first = (await api.get(url, headers=headers)).json()
            assert first["facets"] == {"all": count, "progress": count - 2, "done": 1, "nodeal": 1, "check": 1}
            assert first["next_offset"] == 40 and not first["truncated"]
            second = (await api.get(url + "&offset=40", headers=headers)).json()
            assert second["next_offset"] is None and second["total"] == count
            ids = [row["id"] for row in first["submissions"] + second["submissions"]]
            assert len(ids) == len(set(ids)) == count
            assert "sub-b" not in ids and "removed" not in ids
            assert ("archived" in ids) == (path == "/api/history")
            for status, sid in (("done", "done"), ("nodeal", "lost"), ("check", "check")):
                selected = (await api.get(url + "&outcome=" + status, headers=headers)).json()
                assert [row["id"] for row in selected["submissions"]] == [sid]
                assert selected["total"] == 1 and selected["facets"] == first["facets"]
            assert (await api.get(url + "&outcome=unknown", headers=headers)).status_code == 422
            assert (await api.get(url + "&offset=-1", headers=headers)).status_code == 422
            assert (await api.get(url)).status_code == 401
        exported = (await api.get("/api/history?omit_images=1", headers=headers)).json()["submissions"]
        assert len(exported) == 46 and all(row["front_photo"] is None for row in exported)
        assert (await api.get("/api/history?worklist=1&q=car", headers=headers)).status_code == 422

        await db.submissions.update_one({"id": "a40"}, {"$set": {"submitted_at": "2030-02-01T00:00:00Z"}})
        admin = auth(tokens["admin"])
        route = "/api/admin/submissions?bucket=incoming"
        home = (await api.get(route + "&limit=4&recent=1", headers=admin)).json()
        assert len(home["submissions"]) == 4 and home["submissions"][0]["id"] == "a40"
        assert home["counts"]["incoming"] == 44
        export = (await api.get(route + "&omit_images=1", headers=admin)).json()
        assert len(export["submissions"]) == 44 and all(row["front_photo"] is None for row in export["submissions"])
        assert (await api.get(route + "&omit_images=1", headers=headers)).status_code == 403

    run(monkeypatch, scenario)


def test_worklist_scans_past_unclassified_rows_and_preserves_history_ties(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import submissions
        from test_api_core import RECENT
        monkeypatch.setattr(submissions, "MY_CAP", 2)
        # Simulate records whose derived archive time is unavailable.
        monkeypatch.setattr(submissions, "listed_now", lambda: {"dealer_id": "ua"})
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "pending", "created_at": RECENT}
        await db.submissions.insert_many([
            {**car, "id": "z"}, {**car, "id": "a-hidden", "retracted": True}, {**car, "id": "m"},
            {**car, "id": "b-hidden", "retracted": True}, {**car, "id": "n"},
        ])
        headers = auth(tokens["a"])
        board = (await api.get("/api/submissions/my?worklist=1", headers=headers)).json()
        assert [s["id"] for s in board["submissions"]] == ["m", "n"]
        assert board["facets"]["all"] == 2 and board["truncated"] and not board["has_more"]
        history = (await api.get("/api/history?worklist=1", headers=headers)).json()
        assert [s["id"] for s in history["submissions"]] == ["z", "m", "n"]

    run(monkeypatch, scenario)


def test_my_submissions_says_when_cut(monkeypatch):
    import routes.submissions as submissions
    monkeypatch.setattr(submissions, "MY_CAP", 1)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "pending", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_one({**car, "id": "a1", "created_at": "2026-12-01T00:00:00+00:00"})
        one = (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()
        await db.submissions.insert_one({**car, "id": "a2", "created_at": "2026-12-02T00:00:00+00:00"})
        two = (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()
        return one, two

    one, two = run(monkeypatch, scenario)
    assert one["truncated"] is False and [s["id"] for s in one["submissions"]] == ["a1"]
    assert two["truncated"] is True and two["limit"] == 1 and [s["id"] for s in two["submissions"]] == ["a2"]


def test_opt_in_pages_keep_dealership_scope_and_order(monkeypatch):
    async def scenario(api, tokens, db):
        from test_api_core import RECENT
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "pending", "created_at": RECENT}
        await db.submissions.insert_many([
            {**car, "id": "a1"}, {**car, "id": "a2"},
            {**car, "id": "a1-retracted", "retracted": True},
            {**car, "id": "a1-archived", "status": "priced", "created_at": "2000-01-01T00:00:00+00:00"},
        ])
        headers = auth(tokens["a"])
        first = await api.get("/api/submissions/my?limit=1", headers=headers)
        second = await api.get("/api/submissions/my?limit=1&offset=1", headers=headers)
        invalid = await api.get("/api/submissions/my?limit=201", headers=headers)
        return first, second, invalid

    first, second, invalid = run(monkeypatch, scenario)
    assert first.status_code == second.status_code == 200
    one, two = first.json(), second.json()
    assert {one["submissions"][0]["id"], two["submissions"][0]["id"]} == {"a1", "a2"}
    assert one["next_offset"] == 1 and one["has_more"]
    assert two["next_offset"] is None and not two["has_more"]
    assert invalid.status_code == 422


def test_admin_bucket_paging_and_counts_match_legacy_dates(monkeypatch):
    async def scenario(api, tokens, db):
        from test_api_core import RECENT
        await db.submissions.insert_many([
            {"id": "archived", "status": "priced", "submitted_at": "2000-01-01T00:00:00+00:00"},
            {"id": "incoming", "status": "pending", "created_at": RECENT},
        ])
        headers = auth(tokens["admin"])
        page = await api.get("/api/admin/submissions?bucket=incoming&limit=1", headers=headers)
        archived = await api.get("/api/admin/submissions?bucket=archived&limit=1", headers=headers)
        counts = await api.get("/api/admin/submissions/counts", headers=headers)
        denied = await api.get("/api/admin/submissions?limit=1", headers=auth(tokens["a"]))
        return page, archived, counts, denied

    page, archived, counts, denied = run(monkeypatch, scenario)
    assert page.status_code == archived.status_code == counts.status_code == 200
    assert page.json()["counts"] == counts.json()["counts"]
    assert counts.json()["counts"]["incoming"] == 2
    assert counts.json()["counts"]["archived"] == 1
    assert len(page.json()["submissions"]) == 1 and page.json()["has_more"]
    assert [s["id"] for s in archived.json()["submissions"]] == ["archived"]
    assert denied.status_code == 403


def test_admin_default_page_stops_at_the_cap_and_counts_cover_every_car(monkeypatch):
    from routes import admin_submissions
    monkeypatch.setattr(admin_submissions, "ADMIN_QUEUE_CAP", 2)

    async def scenario(api, tokens, db):
        from test_api_core import RECENT
        await db.submissions.insert_many([
            {"id": "a-first", "status": "pending", "created_at": RECENT},
            {"id": "a-second", "status": "pending", "created_at": RECENT},
            {"id": "old", "status": "priced", "created_at": "2000-01-01T00:00:00+00:00"},
        ])
        headers = auth(tokens["admin"])
        page = (await api.get("/api/admin/submissions", headers=headers)).json()
        counts = (await api.get("/api/admin/submissions/counts", headers=headers)).json()
        return page, counts

    page, counts = run(monkeypatch, scenario)
    assert [row["id"] for row in page["submissions"]] == ["a-first", "a-second"]
    assert page["truncated"] and page["next_offset"] == 2
    assert not page["counts_truncated"] and not counts["counts_truncated"]
    assert page["counts"] == counts["counts"]
    assert counts["counts"] == {"incoming": 3, "priced": 0, "archived": 1, "retracted": 0}
