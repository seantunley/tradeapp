from test_api_core import auth, pytestmark, run  # noqa: F401


def test_application_projection_and_admin_filtered_directory(monkeypatch):
    async def scenario(api, tokens, db):
        await db.access_requests.insert_many([
            {"id": "a", "status": "new", "dealership": "A Motors", "province": "Western Cape", "draft_token_hash": "secret"},
            {"id": "b", "status": "draft", "dealership": "B Motors", "province": "Western Cape"},
        ])
        admin = auth(tokens["admin"])
        path = "/api/admin/dealer-directory/applications"
        result = await api.get(path, headers=admin, params={"province": "Western Cape"})
        assert result.status_code == 200, result.text
        assert [r["id"] for r in result.json()["applications"]] == ["a"]
        assert "secret" not in result.text
        assert (await api.get(path, headers=auth(tokens["a"]))).status_code == 403
        await db.users.update_one({"id": "ub"}, {"$set": {"sa_id_number_enc": "sensitive", "private_marker": "private"}})
        await db.submissions.insert_one({"id": "elsewhere", "dealer_id": "ub", "dealership_id": "DA"})
        await db.dealer_groups.insert_one({"id": "g1", "name": "Cape Group", "dealership_ids": ["DB"]})
        groups = await api.get("/api/admin/dealer-directory/hierarchy?q=cape", headers=admin)
        assert groups.json()["groups"][0]["dealership_ids"] == ["DB"]
        scoped = await api.get("/api/admin/dealers", headers=admin, params={"dealership_id": "DB"})
        assert [u["id"] for u in scoped.json()["dealers"]] == ["ub"]
        assert scoped.json()["dealers"][0]["submission_count"] == 2
        assert "private_marker" not in scoped.text and "sa_id_number_enc" not in scoped.text
        await db.users.update_one({"id": "ub"}, {"$set": {"archived_at": "2026-01-01"}})
        archived = await api.get("/api/admin/dealer-directory?status=with_archived_users", headers=admin)
        assert [d["id"] for d in archived.json()["dealerships"]] == ["DB"]
        assert archived.json()["dealerships"][0]["archived_users"] == 1
        directory = await api.get("/api/admin/dealer-directory", headers=admin, params={"q": "B Motors"})
        assert [d["id"] for d in directory.json()["dealerships"]] == ["DB"]
    run(monkeypatch, scenario)


def test_directory_name_cursor_pending_dates_and_search_validation(monkeypatch):
    async def scenario(api, tokens, db):
        headers = auth(tokens["admin"])
        path = "/api/admin/dealer-directory"
        await db.dealerships.insert_many([{"id": "Z", "name": "A Motors"}, {"id": "A", "name": "Zulu"}])
        cursor, found = "", []
        for _ in range(4):
            page = (await api.get(path, headers=headers, params={"limit": 1, "after": cursor})).json()
            found.append(page["dealerships"][0]["id"])
            cursor = page["next_after"]
        assert found == ["DA", "Z", "DB", "A"] and cursor is None
        one = (await api.get(path, headers=headers, params={"limit": 1, "dealership_id": "Z"})).json()
        assert [d["id"] for d in one["dealerships"]] == ["Z"] and one["next_after"] is None  # DA has the same name
        assert (await api.get(path, headers=headers, params={"dealership_id": "a\x00b"})).status_code == 422
        for suffix in ("", "/applications", "/hierarchy"):
            assert (await api.get(path + suffix, headers=headers, params={"q": "a\x00b"})).status_code == 422
        await db.access_requests.insert_many([
            {"id": "new", "status": "new", "email": "new@example.com", "created_at": "2026-01-02", "role": "sales"},
            {"id": "old", "status": "new", "email": "old@example.com", "created_at": "2026-01-01"},
            {"id": "exists", "status": "new", "email": "A@example.com", "created_at": "2026-01-03"},
        ])
        # One whose email already has an account is listed and marked, in its place in the paging (#1612).
        cursor, listed = "", []
        for _ in range(3):
            page = (await api.get(path + "/applications", params={"limit": 1, "after": cursor}, headers=headers)).json()
            listed += [(r["id"], r["has_account"], r["role"]) for r in page["applications"]]
            cursor = page["next_after"]
        assert listed == [("exists", True, None), ("new", False, "sales"), ("old", False, None)] and cursor is None
    run(monkeypatch, scenario)
