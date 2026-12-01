"""Dealer groups: a group manager works across the group's dealerships from one login (all of them at once on list
screens, or one at a time), and nobody else's isolation changes. Groups are managed by admins only."""
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def acting(token, dealership):
    return {**auth(token), "X-Dealership-Id": dealership}


def ids(resp):
    return sorted(s["id"] for s in resp.json()["submissions"])


def with_group(monkeypatch, scenario):
    """Dealerships DA and DB (test_api_core) plus DC; a car in each; group "North" = DA + DB, run by user a."""
    async def wrapped(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        base = {"status": "priced", "year": 2021, "make_name": "Kia", "model_name": "Rio", "vin": "KNADN512AM0000001",
                "created_at": "2026-11-20T00:00:00+00:00"}
        await db.submissions.insert_many([{**base, "id": "sub-a", "reference": "TA-1", "dealership_id": "DA", "dealer_id": "ua"},
                                          {**base, "id": "sub-c", "reference": "TA-3", "dealership_id": "DC", "dealer_id": "uc"}])
        adm = auth(tokens["admin"])
        g = (await api.post("/api/admin/dealer-groups", json={"name": "North", "dealership_ids": ["DA", "DB"]},
                            headers=adm)).json()["group"]
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": g["id"]}, headers=adm)
        return await scenario(api, tokens, db, g)
    return run(monkeypatch, wrapped)


def test_group_manager_sees_the_group_and_nothing_else(monkeypatch):
    async def scenario(api, tokens, db, g):
        a = tokens["a"]
        return {
            "home": ids(await api.get("/api/submissions/my", headers=auth(a))),
            "all": ids(await api.get("/api/submissions/my", headers=acting(a, "all"))),
            "switched": ids(await api.get("/api/submissions/my", headers=acting(a, "DB"))),
            "outside": (await api.get("/api/submissions/my", headers=acting(a, "DC"))).status_code,
            "group car": (await api.get("/api/submissions/sub-b", headers=auth(a))).status_code,
            "other car": (await api.get("/api/submissions/sub-c", headers=auth(a))).status_code,
            "me": (await api.get("/api/auth/me", headers=auth(a))).json()["user"]["dealer_group"],
        }

    out = with_group(monkeypatch, scenario)
    assert out["home"] == ["sub-a"]                     # no header: the home dealership
    assert out["all"] == ["sub-a", "sub-b"]             # one window across the group
    assert out["switched"] == ["sub-b"]                 # one dealership at a time
    assert out["outside"] == 403                        # can't act for a dealership outside the group
    assert out["group car"] == 200 and out["other car"] == 403
    assert out["me"]["name"] == "North" and [d["id"] for d in out["me"]["dealerships"]] == ["DA", "DB"]


def test_records_go_to_the_chosen_dealership(monkeypatch):
    async def scenario(api, tokens, db, g):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=acting(tokens["a"], "DB"))
        return (await db.suppliers.find_one({"name": "Panel Pro"}))["dealership_id"]

    assert with_group(monkeypatch, scenario) == "DB"


def test_everyone_else_stays_isolated_and_removal_is_immediate(monkeypatch):
    async def scenario(api, tokens, db, g):
        adm, b = auth(tokens["admin"]), tokens["b"]
        out = {
            # b (DB, not a group manager) can't see DA, and can't borrow a group header
            "b sees DA car": (await api.get("/api/submissions/sub-a", headers=auth(b))).status_code,
            "b header DA": ids(await api.get("/api/submissions/my", headers=acting(b, "DA"))),
        }
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": None}, headers=adm)
        out["after removal"] = (await api.get("/api/submissions/sub-b", headers=auth(tokens["a"]))).status_code
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": g["id"]}, headers=adm)
        await api.patch(f"/api/admin/dealer-groups/{g['id']}", json={"dealership_ids": ["DA"]}, headers=adm)
        out["dealership taken out"] = (await api.get("/api/submissions/sub-b", headers=auth(tokens["a"]))).status_code
        return out

    out = with_group(monkeypatch, scenario)
    assert out["b sees DA car"] == 403 and "sub-a" not in out["b header DA"]
    assert out["after removal"] == 403 and out["dealership taken out"] == 403


def test_a_group_never_covers_its_own_cars(monkeypatch):
    async def scenario(api, tokens, db, g):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "agreement_accepted_at": "2026-12-01T00:00:00+00:00"}})
        listed = await api.get("/api/cover/submissions", headers=auth(tokens["a"]))
        own_group = (await api.post("/api/submissions/sub-b/covers", json={"price_zar": 1000},
                                    headers=auth(tokens["a"]))).status_code
        return listed.status_code, [s["id"] for s in listed.json().get("submissions", [])], own_group

    status, listed, own_group = with_group(monkeypatch, scenario)
    assert status == 200 and "sub-b" not in listed and "sub-a" not in listed
    assert own_group == 403


def test_groups_are_admin_only(monkeypatch):
    async def scenario(api, tokens, db, g):
        a = auth(tokens["a"])
        return [(await api.request(m, u, headers=a, json=body)).status_code for m, u, body in (
            ("GET", "/api/admin/dealer-groups", None),
            ("POST", "/api/admin/dealer-groups", {"name": "Mine", "dealership_ids": ["DC"]}),
            ("PATCH", f"/api/admin/dealer-groups/{g['id']}", {"dealership_ids": ["DA", "DB", "DC"]}),
            ("PUT", "/api/admin/users/ub/dealer-group", {"group_id": g["id"]}))]

    assert with_group(monkeypatch, scenario) == [403, 403, 403, 403]
