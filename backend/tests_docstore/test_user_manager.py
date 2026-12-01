"""User Manager: every button the admin screen offers (mobile/src/features/dealers) does what it says, and every
security control takes effect at once, including on sessions that are already signed in."""
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

GOOD = "Correct-Horse-1"
NEW = "A-new-strong-pass-7"
VALID_SA_ID = "8001015009087"


async def me(api, token):
    return (await api.get("/api/auth/me", headers=auth(token))).status_code


async def login(api, email, password):
    return (await api.post("/api/auth/login", json={"email": email, "password": password})).status_code


def test_suspend_archive_and_password_reset_end_open_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        adm, out = auth(tokens["admin"]), {}
        # Suspend / reactivate one dealer
        await api.post("/api/admin/dealers/ua/active", json={"active": False}, headers=adm)
        out["suspended"] = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD))
        await api.post("/api/admin/dealers/ua/active", json={"active": True}, headers=adm)
        out["reactivated"] = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD))
        # Suspend / reactivate the whole dealership
        await api.patch("/api/admin/dealerships/DB", json={"active": False}, headers=adm)
        out["dealership suspended"] = (await me(api, tokens["b"]), await login(api, "b@example.com", GOOD))
        await api.patch("/api/admin/dealerships/DB", json={"active": True}, headers=adm)
        out["dealership reactivated"] = (await me(api, tokens["b"]), await login(api, "b@example.com", GOOD))
        # Archive / restore
        await api.post("/api/admin/dealers/ua/archive", headers=adm)
        listed = (await api.get("/api/admin/dealers", headers=adm)).json()
        out["archived"] = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD),
                           any(d.get("id") == "ua" for d in listed.get("dealers", listed if isinstance(listed, list) else [])))
        await api.post("/api/admin/dealers/ua/restore", headers=adm)
        fresh = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": GOOD})).json()["token"]
        out["restored"] = (await me(api, fresh),)
        # Password reset by an admin: new password works, old one doesn't, open sessions end
        await api.post("/api/admin/dealers/ua/password", json={"new_password": NEW}, headers=adm)
        out["password reset"] = (await me(api, fresh), await login(api, "a@example.com", GOOD),
                                 await login(api, "a@example.com", NEW))
        return out

    out = run(monkeypatch, scenario)
    assert out["suspended"] == (401, 403)             # open session ended, sign-in refused
    assert out["reactivated"] == (200, 200)
    assert out["dealership suspended"] == (401, 403)  # every user of the dealership
    assert out["dealership reactivated"] == (200, 200)
    assert out["archived"] == (401, 403, False)       # hidden from the list too
    assert out["restored"] == (200,)
    assert out["password reset"] == (401, 401, 200)


def test_permission_toggles_take_effect_immediately(monkeypatch):
    async def scenario(api, tokens, db):
        adm, a, out = auth(tokens["admin"]), auth(tokens["a"]), {}
        out["before"] = ((await api.get("/api/cover/submissions", headers=a)).status_code,
                         (await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=a)).status_code)
        await api.patch("/api/admin/users/ua/permissions", json={"is_cover_agent": True, "is_manager": True}, headers=adm)
        out["granted"] = ((await api.get("/api/cover/submissions", headers=a)).status_code,
                          (await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=a)).status_code)
        await api.patch("/api/admin/users/ua/permissions", json={"is_cover_agent": False, "is_manager": False}, headers=adm)
        out["removed"] = ((await api.get("/api/cover/submissions", headers=a)).status_code,
                          (await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=a)).status_code)
        return out

    out = run(monkeypatch, scenario)
    assert out["before"] == (403, 403) and out["granted"] == (200, 200) and out["removed"] == (403, 403)


def test_create_dealership_invite_and_edit_user(monkeypatch):
    async def scenario(api, tokens, db):
        adm, out = auth(tokens["admin"]), {}
        r = await api.post("/api/admin/dealerships", json={"name": "C Motors"}, headers=adm)
        out["create"] = r.status_code
        did = (r.json().get("dealership") or r.json()).get("id")
        user = {"email": "new@example.com", "password": NEW, "sa_id_number": VALID_SA_ID,
                "dealer_info": {"first_name": "Nia", "last_name": "Cole", "phone": "0820000000"}}
        out["weak password"] = (await api.post(f"/api/admin/dealerships/{did}/users", json={**user, "password": "short"},
                                               headers=adm)).status_code
        out["bad id"] = (await api.post(f"/api/admin/dealerships/{did}/users", json={**user, "sa_id_number": "123"},
                                        headers=adm)).status_code
        out["invite"] = (await api.post(f"/api/admin/dealerships/{did}/users", json=user, headers=adm)).status_code
        out["duplicate"] = (await api.post(f"/api/admin/dealerships/{did}/users", json=user, headers=adm)).status_code
        created = await db.users.find_one({"email": "new@example.com"})
        out["in dealership"] = created and created.get("dealership_id") == did
        out["signs in"] = await login(api, "new@example.com", NEW)
        uid = created["id"]
        out["edit"] = (await api.patch(f"/api/admin/dealers/{uid}", json={"first_name": "Nina"}, headers=adm)).status_code
        out["edited"] = (await db.users.find_one({"id": uid}))["dealer_info"]["first_name"]
        out["email taken"] = (await api.patch(f"/api/admin/dealers/{uid}", json={"email": "a@example.com"},
                                              headers=adm)).status_code
        return out

    out = run(monkeypatch, scenario)
    assert out["create"] == 200
    assert out["weak password"] == 400 and out["bad id"] == 400
    assert out["invite"] == 200 and out["duplicate"] == 409 and out["in dealership"]
    assert out["signs in"] == 200
    assert out["edit"] == 200 and out["edited"] == "Nina" and out["email taken"] == 409


def test_delete_dealer_ends_access(monkeypatch):
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        with_subs = (await api.delete("/api/admin/dealers/ub", headers=adm)).status_code  # has a submission
        gone = (await api.delete("/api/admin/dealers/ua", headers=adm)).status_code
        return with_subs, gone, await me(api, tokens["a"]), await login(api, "a@example.com", GOOD)

    with_subs, gone, session, signin = run(monkeypatch, scenario)
    assert with_subs == 409          # dealers with history are archived, never deleted
    assert gone == 200 and session == 401 and signin == 401


def test_user_manager_is_admin_only(monkeypatch):
    """Every /api/admin route refuses a dealer, a cover agent and a manager."""
    from test_tenancy import all_routes, fill

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "is_manager": True}})
        opened = []
        for method, path in all_routes():
            if path.startswith("/api/admin"):
                r = await api.request(method, fill(path), headers=auth(tokens["a"]), json={} if method != "GET" else None)
                if r.status_code not in (401, 403, 422):
                    opened.append((method, path, r.status_code))
        return opened

    assert run(monkeypatch, scenario) == []
