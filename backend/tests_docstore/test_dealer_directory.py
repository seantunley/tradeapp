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
        scoped = await api.get("/api/admin/dealers", headers=admin, params={"dealership_id": "DB"})
        assert [u["id"] for u in scoped.json()["dealers"]] == ["ub"]
        directory = await api.get("/api/admin/dealer-directory", headers=admin, params={"q": "B Motors"})
        assert [d["id"] for d in directory.json()["dealerships"]] == ["DB"]
    run(monkeypatch, scenario)
