from test_api_core import auth, pytestmark, run  # noqa: F401


def test_team_scope_and_projection(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "managed_dealership_ids": ["DB"]}})
        await db.users.update_one({"id": "ub"}, {"$set": {"sa_id_number_enc": "secret", "dealer_info": {"first_name": "B", "phone": "private"}}})
        headers = auth(server.sign_token("ua", "a@example.com", "regional_manager", amr=("pwd", "otp")))
        path = "/api/admin/dealer-directory/team"
        allowed = await api.get(path, headers=headers, params={"dealership_id": "DB"})
        assert allowed.status_code == 200, allowed.text
        assert [u["id"] for u in allowed.json()["users"]] == ["ub"]
        assert "secret" not in allowed.text and "private" not in allowed.text and "b@example.com" not in allowed.text
        assert (await api.get(path, headers=headers, params={"dealership_id": "DA"})).status_code == 404
        assert (await api.get("/api/admin/dealer-directory/applications", headers=headers)).status_code == 403
    run(monkeypatch, scenario)
