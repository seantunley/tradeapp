from test_api_core import auth, pytestmark, run  # noqa: F401


def test_team_scope_and_projection(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DA", "DB"]})
        import server
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "reporting_group_id": "G", "reporting_mode": "direct", "managed_dealership_ids": ["DB"]}})
        await db.users.update_one({"id": "ub"}, {"$set": {"sa_id_number_enc": "secret", "dealer_info": {"first_name": "B", "phone": "private"}}})
        headers = auth(server.sign_token("ua", "a@example.com", "regional_manager", amr=("pwd", "otp")))
        path = "/api/admin/dealer-directory/team"
        allowed = await api.get(path, headers=headers, params={"dealership_id": "DB"})
        assert allowed.status_code == 200, allowed.text
        assert [u["id"] for u in allowed.json()["users"]] == ["ub"]
        assert "dealer_group_id" not in allowed.text
        assert "secret" not in allowed.text and "private" not in allowed.text and "b@example.com" not in allowed.text
        assert (await api.get(path, headers=headers, params={"dealership_id": "DA"})).status_code == 404
        assert (await api.get("/api/admin/dealer-directory/applications", headers=headers)).status_code == 403
        assert (await api.post("/api/auth/regional-sign-out", headers=headers)).status_code == 200
        assert (await api.get("/api/auth/me", headers=headers)).status_code == 401
    run(monkeypatch, scenario)


def test_manager_invitation_and_access_preview(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DA", "DB"]})
        import governance
        import secrets
        from core import util
        from notifications import dispatch, settings
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setenv("APP_BASE_URL", "https://example.invalid")
        real_send = util.send_email
        ready_now = [False]

        async def ready():
            return ready_now[0]

        monkeypatch.setattr(dispatch, "email_ready", ready)
        path = "/api/admin/regional-managers"
        admin = auth(tokens["admin"])
        # Email off, paused or its settings unreadable: 503 before any account is made.
        early = await api.post(path, headers=admin, json={"group_id": "G", "email": "early@example.com",
                                                          "first_name": "E", "last_name": "Arly"})
        assert early.status_code == 503 and not await db.users.find_one({"email": "early@example.com"})
        ready_now[0] = True
        mail = []

        async def send(**kwargs):
            mail.append(kwargs)
            return True

        monkeypatch.setattr(util, "send_email", send)
        details = {"group_id": "G", "email": "manager@example.com", "first_name": "Regional", "last_name": "Test"}
        assert (await api.post(path, headers=admin, json={**details, "password": "unused"})).status_code == 422
        reply = await api.post(path, headers=admin, json=details)
        assert reply.status_code == 201, reply.text
        assert reply.json()["invitation_sent"] and "token" not in reply.text and len(mail) == 1
        uid = reply.json()["id"]
        account = await db.users.find_one({"id": uid})
        assert account["invitation_pending"] and account["managed_dealership_ids"] == []
        preview = await api.post(path + "/preview", headers=admin, json={"scope_version": 0, "mode": "direct", "group_id": "G", "dealership_ids": ["DA", "DA"]})
        assert preview.json() == {"dealership_count": 1}
        assert (await db.users.find_one({"id": uid}))["managed_dealership_ids"] == []
        token = mail[0]["html"].split("token=")[1].split('"')[0]
        # The plain-text part carries the same working link, not only the HTML's href.
        assert f"https://example.invalid/reset-password?token={token}" in mail[0]["text"]
        body = {"token": token, "new_password": secrets.token_urlsafe(25)}
        assert (await api.post("/api/auth/reset-password", json=body)).status_code == 200
        assert (await api.post("/api/auth/reset-password", json=body)).status_code == 400
        assert not (await db.users.find_one({"id": uid}))["invitation_pending"]
        login = await api.post("/api/auth/login", json={"email": details["email"], "password": body["new_password"]})
        async def fail_delivery(**kwargs):
            return False

        monkeypatch.setattr(util, "send_email", fail_delivery)
        failed = await api.post(path, headers=admin, json={**details, "email": "undelivered@example.com"})
        assert failed.status_code == 201 and not failed.json()["invitation_sent"]
        pending = await db.users.find_one({"id": failed.json()["id"]})
        assert pending["invitation_pending"] and pending["reporting_mode"] == "none"
        # The check before the account passes, then the settings read for the send fails after it is saved: a
        # controlled answer with the account's id, not a 500 that a retry would turn into 409.
        monkeypatch.setattr(util, "send_email", real_send)
        monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")  # so the send reaches the settings read

        async def unreadable():
            raise RuntimeError("settings store down")

        monkeypatch.setattr(settings, "load", unreadable)
        late = await api.post(path, headers=admin, json={**details, "email": "late@example.com"})
        assert late.status_code == 201 and late.json()["invitation_sent"] is False, late.text
        assert (await db.users.find_one({"id": late.json()["id"]}))["invitation_pending"]
        assert login.json()["mfa_required"] and login.json()["method"] == "enrol"

    run(monkeypatch, scenario)


def test_people_directory_account_controls_and_access_reasons(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DA", "DB"]})
        import governance
        import server
        monkeypatch.setattr(governance, "_db", db)
        admin = auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "reporting_group_id": "G", "reporting_mode": "direct", "invitation_pending": True,
            "managed_dealership_ids": ["DB"], "scope_version": 0, "dealer_info": {"first_name": "Jill"}}})
        path = "/api/admin/regional-managers/ua"
        directory = "/api/admin/people"
        assert (await api.get(directory, headers=auth(tokens["b"]))).status_code == 403
        page = await api.get(directory, headers=admin, params={"role": "regional_manager", "q": "jil"})
        assert page.status_code == 200, page.text
        assert page.json()["total"] == 1 and page.json()["people"][0]["status"] == "invited"
        assert "password_hash" not in page.text
        assert (await api.get(path, headers=admin)).json()["labels"]["DB"] == "B Motors"
        preview = await api.post("/api/admin/regional-managers/preview?details=true", headers=admin,
                                 json={"scope_version": 0, "mode": "direct", "group_id": "G", "dealership_ids": ["DB"]})
        assert preview.json()["dealerships"][0]["via"] == ["Direct assignment"]
        token = server.sign_token("ua", "a@example.com", "regional_manager", amr=("pwd", "otp"))
        stale = server.sign_token("adm", "admin@example.com", "admin", amr=("pwd", "otp"), auth_time=1)
        data = {"active": False, "scope_version": 0}
        assert (await api.put(path + "/status", headers=auth(stale), json=data)).status_code == 403
        assert (await api.put(path.replace("/ua", "/ub") + "/status", headers=admin, json=data)).status_code == 404
        assert (await api.put(path + "/status", headers=admin, json=data)).status_code == 200
        assert (await api.put(path + "/status", headers=admin, json=data)).status_code == 409
        assert (await api.put(path + "/status", headers=admin, json={"active": True, "scope_version": 1})).is_success
        assert (await api.get("/api/auth/me", headers=auth(token))).status_code == 401
    run(monkeypatch, scenario)


def test_organisation_navigation_and_branch_readers(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import business_events
        from core.auth import is_manager, is_cover_agent
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(business_events, "db", db)
        admin = auth(tokens["admin"])
        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DA", "DB"]})
        await db.dealerships.insert_one({"id": "DC", "name": "Other", "province": "Gauteng"})
        await db.dealerships.update_many({}, {"$set": {"province": "Gauteng"}})
        network = "/api/admin/access-network"
        assert (await api.get(network, headers=auth(tokens["a"]))).status_code == 403
        assert [o["id"] for o in (await api.get(network, headers=admin)).json()["items"]] == ["G", "DC"]
        assert (await api.get(network, headers=admin, params={"q": "B Motors"})).json()["items"][0]["id"] == "G"
        a = await db.users.find_one({"id": "ua"})
        data = {"scope_version": 0, "group_id": "G", "mode": "province", "provinces": ["Gauteng"],
                "home": {"dealership_id": "DA", "manager": True, "cover": False,
                         "previous_manager": is_manager(a), "previous_cover": is_cover_agent(a)}}
        reply = await api.put("/api/admin/users/ua/regional-scope", headers=admin, json=data)
        assert reply.is_success, reply.text
        page = await api.get("/api/admin/people?group_id=G&branch_id=DB&sort=grouped", headers=admin)
        assert page.status_code == 200, page.text
        assert [(p["id"], p["external_reader"]) for p in page.json()["people"]] == [("ub", False), ("ua", True)]
        assert len(page.json()["sites"]) == 2
        assert page.json()["sites"][0]["users"] == 1
        await db.users.update_one({"id": "ub"}, {"$set": {"managed_provinces": None, "managed_dealership_ids": None}})
        assert (await api.get("/api/admin/people?offset=99999999999999999999", headers=admin)).status_code == 422
        sorted_page = await api.get("/api/admin/people?group_id=G&sort=access&descending=true", headers=admin)
        assert [p["id"] for p in sorted_page.json()["people"]] == ["ua", "ub"]
        one = (await api.get("/api/admin/people?person_id=ub", headers=admin)).json()
        assert one["total"] == 1 and [p["id"] for p in one["people"]] == ["ub"]
        assert (await api.get("/api/admin/people?person_id=nobody", headers=admin)).json()["total"] == 0
        assert (await api.get("/api/admin/people?group_id=G&branch_id=DC", headers=admin)).status_code == 400
        assert (await api.get("/api/admin/people?independent_id=DC", headers=admin)).json()["total"] == 0
    run(monkeypatch, scenario)


def test_network_user_search_includes_missing_and_deleted_homes(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G", "name": "One", "dealership_ids": ["DA"]})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"deleted_at": "2026-01-01"}})
        await db.users.insert_many([
            {"role": "dealer", "id": "uc", "email": "missing@example.com"},
            {"role": "regional_manager", "id": "ud", "email": "office@example.com", "reporting_group_id": "G"},
        ])
        headers = auth(tokens["admin"])
        url = "/api/admin/people?role=network"
        page = await api.get(url, headers=headers)
        assert page.status_code == 200, page.text
        found = {p["id"]: p for p in page.json()["people"]}
        assert set(found) == {"ua", "ub", "uc", "ud"}
        assert found["ub"]["base"] == "Deleted dealership" and found["ub"]["destinations"] == []
        assert found["uc"]["base"] == "No dealership" and found["uc"]["destinations"] == []
        for uid in ("ua", "ud"):
            assert found[uid]["destinations"][0]["id"] == "G"
        match = await api.get(url + "&q=missing%40example.com", headers=headers)
        assert match.json()["total"] == 1
        bad = await api.post("/api/admin/regional-managers/preview", headers=headers,
                             json={"group_id": "G\x00", "mode": "group", "scope_version": 0})
        assert bad.status_code == 422
    run(monkeypatch, scenario)
