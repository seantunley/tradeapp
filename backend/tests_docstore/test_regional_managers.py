"""Real API boundaries for the additive regional role."""
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_regional_scope_and_default_deny(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        import governance
        monkeypatch.setattr(governance, "_db", db)
        from core.tenancy import dealership_scope, owns, visible_dealerships
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Western Cape", "bank_account_no": "sensitive-test-field"}})
        await db.dealerships.insert_many([{"id": "DC", "name": "C Motors", "province": "Western Cape"},
                                          {"id": "DD", "name": "D Motors", "active": False, "province": "Western Cape"},
                                          {"id": "DE", "name": "E Motors", "province": "Western Cape"}])
        admin = auth(tokens["admin"])
        group = (await api.post("/api/admin/dealer-groups", headers=admin,
                                json={"name": "North", "dealership_ids": ["DA", "DB", "DC"]})).json()["group"]
        path = "/api/admin/users/ua/regional-scope"
        payload = {"scope_version": 0, "mode": "direct", "group_id": group["id"], "dealership_ids": ["DB"]}
        assert (await api.put(path, headers=admin, json={**payload, "dealership_ids": ["DE"]})).status_code == 400
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager"}})
        stale = server.sign_token("adm", "admin@example.com", "admin", amr=("pwd", "otp"), auth_time=1)
        assert (await api.put(path, headers=auth(stale), json=payload)).status_code == 403
        assigned = await api.put("/api/admin/users/ua/regional-scope", headers=admin,
                                 json={"scope_version": 0, "mode": "province", "group_id": group["id"], "dealership_ids": ["DB"], "provinces": ["Western Cape"]})
        assert assigned.status_code == 200, assigned.text
        assert (await api.get("/api/auth/me", headers=auth(tokens["a"]))).status_code == 401
        assert assigned.json()["scope_version"] == 1
        assert (await api.put(path, headers=admin, json=payload)).status_code == 409
        fresh = await db.users.find_one({"id": "ua"})
        from core.auth import _epoch
        token = server.sign_token("ua", fresh["email"], "regional_manager", amr=("pwd", "otp"), epoch=_epoch(fresh))
        headers = auth(token)
        me = await api.get("/api/auth/me", headers=headers)
        assert me.status_code == 200, me.text
        assert me.json()["user"]["capabilities"]["read_only"]
        assert me.json()["user"]["dealership_count"] == 3
        assert "dealership_ids" not in me.json()["user"]
        route = "/api/admin/dealer-directory"
        page = await api.get(route, headers=headers, params={"limit": 2})
        assert page.status_code == 200, page.text
        rows = page.json()["dealerships"]
        assert [r["id"] for r in rows] == ["DA", "DB"]
        assert "bank_account_no" not in str(rows)
        page2 = await api.get(route, headers=headers, params={"after": page.json()["next_after"]})
        assert [r["id"] for r in page2.json()["dealerships"]] == ["DC"]
        for site, seen in (("DB", ["DB"]), ("DE", [])):  # one by ID, only inside the network
            one = await api.get(route, headers=headers, params={"dealership_id": site})
            assert [r["id"] for r in one.json()["dealerships"]] == seen
        assert (await api.get(route, headers={**headers, "X-Dealership-Id": "DE"})).status_code == 403
        for method, path, body in [
            ("GET", "/api/admin/dealers", None), ("GET", "/api/admin/audit", None),
            ("POST", "/api/admin/dealerships", {"name": "Forbidden"}),
            ("PATCH", "/api/admin/dealerships/DA", {"name": "Forbidden"}),
            ("POST", "/api/suppliers", {"name": "Forbidden"}),
            ("PUT", "/api/admin/users/ub/regional-scope", {"dealership_ids": ["DA"]}),
        ]:
            assert (await api.request(method, path, headers=headers, json=body)).status_code == 403, path
        assert await dealership_scope(fresh) == frozenset({"DA", "DB", "DC"})
        assert await owns(fresh, {"dealership_id": "DB"}, write=False)
        assert not await owns(fresh, {"dealership_id": "DB"}, write=True)
        assert not await owns(fresh, {"dealership_id": "DE"}, write=False)
        await db.dealer_groups.update_one({"id": group["id"]}, {"$set": {"dealership_ids": ["DB"]}})
        assert (await api.get(route, headers=headers)).json()["dealerships"][0]["id"] == "DB"
        assert (await api.put("/api/admin/users/ua/regional-scope", headers=admin, json={"scope_version": 1})).status_code == 200
        assert (await api.get(route, headers=headers)).status_code == 401
        fresh = await db.users.find_one({"id": "ua"})
        assert await dealership_scope(fresh) == frozenset()
        assert await visible_dealerships(fresh) == {"$in": []}
        assert fresh["role"] == "regional_manager"
        assert (await api.get(route, headers=auth(tokens["b"]))).status_code == 403
    run(monkeypatch, scenario)


def test_regional_renewal_audit_logout_and_suspended_grants(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import mfa
        from core.auth import _epoch

        await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DA", "DB"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "reporting_group_id": "G",
                                                          "reporting_mode": "direct", "managed_dealership_ids": ["DB"]}})
        user = await db.users.find_one({"id": "ua"})
        token, _ = await mfa.issue_token("ua", epoch_was=_epoch(user), pwv=None, amr=("pwd", "otp"))
        headers = auth(token)
        assert (await api.get("/api/auth/me?startup=1", headers=headers)).json()["user"]["session_window"]["idle_seconds"] == 1800
        assert (await api.get("/api/auth/session", headers=headers)).status_code == 200
        renewed = await api.post("/api/auth/renew", headers=headers)
        assert renewed.status_code == 200, renewed.text
        headers = auth(renewed.json()["token"])
        actors = []
        original = governance.set_actor

        def track(actor, *args, **kwargs):
            if actor:
                actors.append(actor["id"])
            return original(actor, *args, **kwargs)

        monkeypatch.setattr(governance, "set_actor", track)
        assert (await api.get("/api/admin/audit", headers=headers)).status_code == 403
        assert "ua" in actors
        actors.clear()
        assert (await api.post("/api/auth/logout", headers=headers)).is_success
        assert "ua" in actors
        assert (await api.get("/api/auth/session", headers=headers)).status_code == 401
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"active": False}})
        path = "/api/admin/users/ua/regional-scope"
        admin = auth(tokens["admin"])
        assert (await api.put(path, headers=admin, json={"scope_version": 0, "mode": "direct", "group_id": "G", "dealership_ids": ["DB", "DA"]})).is_success
        from core.tenancy import dealership_scope
        assert await dealership_scope(await db.users.find_one({"id": "ua"})) == frozenset({"DA"})
        assert (await api.put(path, headers=admin, json={"scope_version": 1})).is_success
        assert (await api.put(path, headers=admin, json={"scope_version": 2, "mode": "direct", "group_id": "G", "dealership_ids": ["DB"]})).status_code == 400
    run(monkeypatch, scenario)


def test_dealer_reporting_never_extends_operational_tenancy(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import mfa
        from core.auth import _epoch
        from core.tenancy import dealership_scope

        monkeypatch.setattr(governance, "_db", db)
        await db.dealerships.update_many({}, {"$set": {"province": "Gauteng"}})
        await db.dealerships.insert_one({"id": "DC", "name": "Other", "province": "Gauteng"})
        await db.dealer_groups.insert_many([{"id": "one", "name": "One", "dealership_ids": ["DA", "DB"]},
                                            {"id": "two", "name": "Two", "dealership_ids": ["DC"]}])
        admin = auth(tokens["admin"])
        path = "/api/admin/users/ua/regional-scope"
        payload = {"scope_version": 0, "mode": "province", "group_id": "one", "provinces": ["Gauteng"]}
        assert (await api.put(path, headers=admin, json={**payload, "group_id": "two"})).status_code == 400
        assert (await api.put(path, headers=admin, json={**payload, "dealership_ids": ["DC"]})).status_code == 400
        assert (await api.put(path, headers=admin, json=payload)).is_success
        user = await db.users.find_one({"id": "ua"})
        assert user["role"] == "dealer" and await dealership_scope(user) == frozenset({"DA"})
        token, _ = await mfa.issue_token("ua", epoch_was=_epoch(user), pwv=None, amr=("pwd", "otp"))
        route = "/api/admin/dealer-directory"
        page = await api.get(route, headers=auth(token))
        assert [d["id"] for d in page.json()["dealerships"]] == ["DA", "DB"]
        path = "/api/admin/dealer-groups/one"
        assert (await api.get(route, headers=admin, params={"group_id": "bad\x00"})).status_code == 422
        body = {"dealership_ids": ["DB"]}
        assert (await api.patch(path, headers=admin, json=body)).status_code == 409
        preview = path + "/reporting-impact?removed=DA"
        assert (await api.get(preview, headers=auth(token))).status_code == 403
        impact = (await api.get(preview, headers=admin)).json()
        assert impact["affected"] == 1 and "ua" not in impact
        await db.users.update_one({"id": "ub"}, {"$set": {"reporting_group_id": "one", "reporting_mode": "direct",
                                                          "managed_dealership_ids": ["DA", "DB"]}})
        assert (await api.patch(path, headers=admin, json=body, params={"confirmation": impact["confirmation"]})).status_code == 409
        impact = (await api.get(preview, headers=admin)).json()
        assert impact["affected"] == 2
        assert (await api.patch(path, headers=admin, json=body, params={"confirmation": impact["confirmation"]})).is_success
        event = await db[governance.AUDIT_COLLECTION].find_one({"event": "dealer_group.reporting_removed"})
        assert event["details"]["affected_user_ids"] == ["ua", "ub"]
        assert (await db.users.find_one({"id": "ub"}))["managed_dealership_ids"] == ["DB"]
        assert (await api.patch(path, headers=admin, json={"dealership_ids": ["DA", "DB"]})).is_success
        assert not (await db.users.find_one({"id": "ua"})).get("reporting_group_id")
        assert (await db.users.find_one({"id": "ub"}))["managed_dealership_ids"] == ["DB"]
        assert (await api.delete(path, headers=admin)).status_code == 409
        impact = (await api.get(path + "/reporting-impact", headers=admin)).json()
        assert impact["affected"] == 1
        assert (await api.delete(path, headers=admin, params={"confirmation": impact["confirmation"]})).is_success
        assert not (await db.users.find_one({"id": "ub"})).get("reporting_group_id")
        assert (await api.get(route, headers=auth(token))).status_code == 403
    run(monkeypatch, scenario)
