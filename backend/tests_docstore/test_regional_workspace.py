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
        assert (await api.post("/api/auth/regional-sign-out", headers=headers)).status_code == 200
        assert (await api.get("/api/auth/me", headers=headers)).status_code == 401
    run(monkeypatch, scenario)


def test_manager_invitation_and_access_preview(monkeypatch):
    async def scenario(api, tokens, db):
        import email_direct
        import governance
        import secrets
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setenv("APP_BASE_URL", "https://example.invalid")
        monkeypatch.setattr(email_direct, "resend_configured", lambda: True)
        mail = []

        async def send(**kwargs):
            mail.append(kwargs)
            return True

        monkeypatch.setattr(email_direct, "send_via_resend", send)
        path = "/api/admin/regional-managers"
        admin = auth(tokens["admin"])
        details = {"email": "manager@example.com", "first_name": "Regional", "last_name": "Test"}
        assert (await api.post(path, headers=admin, json={**details, "password": "unused"})).status_code == 422
        reply = await api.post(path, headers=admin, json=details)
        assert reply.status_code == 201, reply.text
        assert reply.json()["invitation_sent"] and "token" not in reply.text and len(mail) == 1
        uid = reply.json()["id"]
        account = await db.users.find_one({"id": uid})
        assert account["invitation_pending"] and account["managed_dealership_ids"] == []
        preview = await api.post(path + "/preview", headers=admin, json={"scope_version": 0, "dealership_ids": ["DA", "DA"]})
        assert preview.json() == {"dealership_count": 1}
        assert (await db.users.find_one({"id": uid}))["managed_dealership_ids"] == []
        token = mail[0]["html"].split("token=")[1].split('"')[0]
        body = {"token": token, "new_password": secrets.token_urlsafe(25)}
        assert (await api.post("/api/auth/reset-password", json=body)).status_code == 200
        assert (await api.post("/api/auth/reset-password", json=body)).status_code == 400
        assert not (await db.users.find_one({"id": uid}))["invitation_pending"]
        login = await api.post("/api/auth/login", json={"email": details["email"], "password": body["new_password"]})
        assert login.json()["mfa_required"] and login.json()["method"] == "enrol"

    run(monkeypatch, scenario)
