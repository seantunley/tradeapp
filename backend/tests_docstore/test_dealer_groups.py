"""Dealer groups: a group manager works across the group's dealerships from one login (all of them at once on list
screens, or one at a time), and nobody else's isolation changes. Groups are managed by admins only."""
from test_api_core import RECENT, URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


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
                "created_at": RECENT}  # keep the isolation fixture within the active list window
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


def test_a_group_managers_reach_is_one_read_and_always_current(monkeypatch, sent):
    """Every request of a group manager read the group and then its dealerships, and the session read them again (#1444)."""
    async def scenario(api, tokens, db, g):
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})

        async def me():
            sent.clear()
            user = (await api.get("/api/auth/me?startup=1", headers=auth(tokens["a"]))).json()["user"]
            return user, [s for s in sent if "dealer_groups" in s or "dealerships" in s]
        user, reads = await me()
        assert len(reads) == 2 and "_group_dealerships" not in user  # the account with its home, then the group
        home = await db.dealerships.find_one({"id": "DA"})
        assert user["dealer_group"]["dealerships"] == [
            {"id": "DA", "name": home["name"], "province": home.get("province")},
            {"id": "DB", "name": (await db.dealerships.find_one({"id": "DB"}))["name"], "province": "Gauteng"}]
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"active": False}})
        assert [d["id"] for d in (await me())[0]["dealer_group"]["dealerships"]] == ["DA"]
        return (await api.get("/api/submissions/my", headers=acting(tokens["a"], "DB"))).status_code

    assert with_group(monkeypatch, scenario) == 403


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
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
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


# ---- PR #89 review: writes bound to the acting dealership, live dealerships only, serialised group changes
import asyncio  # noqa: E402


def test_changes_only_touch_the_acting_dealership(monkeypatch):
    async def scenario(api, tokens, db, g):
        a, url = tokens["a"], "/api/submissions/sub-b/market-values/refresh"
        out = {
            "read B while acting A": (await api.get("/api/submissions/sub-b", headers=acting(a, "DA"))).status_code,
            "change B while acting A": (await api.post(url, headers=acting(a, "DA"))).status_code,
            "change B in all view": (await api.post(url, headers=acting(a, "all"))).status_code,
            "change B while acting B": (await api.post(url, headers=acting(a, "DB"))).status_code,
        }
        before = await db.report_orders.count_documents({})
        out["paid report on B while acting A"] = (await api.post(
            "/api/submissions/sub-b/reports", json={"type": "bmw_options"},
            headers=acting(a, "DA"))).status_code
        out["no charge recorded"] = await db.report_orders.count_documents({}) == before
        return out

    out = with_group(monkeypatch, scenario)
    assert out["read B while acting A"] == 200                       # reading spans the group
    assert out["change B while acting A"] == 403 and out["change B in all view"] == 403
    assert out["change B while acting B"] == 200
    assert out["paid report on B while acting A"] == 403 and out["no charge recorded"]


def test_only_live_dealerships_and_groups_count(monkeypatch):
    async def scenario(api, tokens, db, g):
        a, adm, out = tokens["a"], auth(tokens["admin"]), {}
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"active": False}})
        out["suspended member: read"] = (await api.get("/api/submissions/sub-b", headers=auth(a))).status_code
        out["suspended member: act"] = (await api.get("/api/submissions/my", headers=acting(a, "DB"))).status_code
        out["suspended member: listed"] = [d["id"] for d in (await api.get("/api/auth/me", headers=auth(a))).json()["user"]["dealer_group"]["dealerships"]]
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"active": True}})
        out["add suspended dealership"] = (await api.patch(f"/api/admin/dealer-groups/{g['id']}",
                                                           json={"dealership_ids": ["DA", "DB", "nope"]}, headers=adm)).status_code
        await db.users.update_one({"id": "ub"}, {"$set": {"active": False}})
        out["suspended user as manager"] = (await api.put("/api/admin/users/ub/dealer-group",
                                                          json={"group_id": g["id"]}, headers=adm)).status_code
        await api.delete(f"/api/admin/dealer-groups/{g['id']}", headers=adm)
        out["deleted group: act"] = ids(await api.get("/api/submissions/my", headers=acting(a, "DB")))
        out["deleted group: membership"] = (await db.users.find_one({"id": "ua"})).get("dealer_group_id")
        entry = await db.trash.find_one({"collection": "dealer_groups"}, {"_id": 0, "id": 1})
        await api.post(f"/api/admin/trash/{entry['id']}/restore", headers=adm)
        out["restored group: membership"] = (await db.users.find_one({"id": "ua"})).get("dealer_group_id")
        out["restored group: act"] = ids(await api.get("/api/submissions/my", headers=acting(a, "DB")))
        return out

    out = with_group(monkeypatch, scenario)
    assert out["suspended member: read"] == 403 and out["suspended member: act"] == 403
    assert out["suspended member: listed"] == ["DA"]
    assert out["add suspended dealership"] == 400 and out["suspended user as manager"] == 400
    # No longer a group manager: the header is ignored and only their own dealership is shown.
    assert out["deleted group: act"] == ["sub-a"] and out["deleted group: membership"] is None
    assert out["restored group: membership"] is None and out["restored group: act"] == ["sub-a"]  # no revived reach


def test_a_group_with_switched_off_dealerships_can_still_be_changed(monkeypatch):
    async def scenario(api, tokens, db, g):
        adm, path = auth(tokens["admin"]), f"/api/admin/dealer-groups/{g['id']}"
        await db.dealerships.insert_one({"id": "DX", "name": "X Motors", "active": False})
        await db.dealerships.update_many({"id": {"$in": ["DA", "DB"]}}, {"$set": {"active": False}})

        async def patch(*wanted):
            r = await api.patch(path, json={"dealership_ids": list(wanted)}, headers=adm)
            return r.status_code, (await db.dealer_groups.find_one({"id": g["id"]}))["dealership_ids"]
        return [await patch("DA", "DB", "DC"), await patch("DA", "DB", "DC", "DX"), await patch("DB", "DC"), await patch("DC"),
                await patch("DC", "DA")]

    out = with_group(monkeypatch, scenario)
    assert out == [(200, ["DA", "DB", "DC"]), (400, ["DA", "DB", "DC"]),  # a live one joins; a switched-off one can't
                   (200, ["DB", "DC"]), (200, ["DC"]), (400, ["DC"])]     # each switched-off member can go, and not come back


def test_membership_and_deletion_are_serialised(monkeypatch):
    async def scenario(api, tokens, db, g):
        adm = auth(tokens["admin"])
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": None}, headers=adm)
        await asyncio.gather(api.put("/api/admin/users/ua/dealer-group", json={"group_id": g["id"]}, headers=adm),
                             api.delete(f"/api/admin/dealer-groups/{g['id']}", headers=adm))
        member = (await db.users.find_one({"id": "ua"})).get("dealer_group_id")
        group = await db.dealer_groups.find_one({"id": g["id"]})
        return member, group

    member, group = with_group(monkeypatch, scenario)
    assert not (member and group is None)          # never a member of a group that no longer exists


def test_exports_and_downloads_follow_the_group(monkeypatch):
    async def scenario(api, tokens, db, g):
        await db.stock_items.insert_many([{"id": "st-a", "dealership_id": "DA", "make_name": "Kia", "sold": False},
                                          {"id": "st-b", "dealership_id": "DB", "make_name": "Audi", "sold": False},
                                          {"id": "st-c", "dealership_id": "DC", "make_name": "Opel", "sold": False}])
        csv_all = (await api.get("/api/stock/export.csv", headers=acting(tokens["a"], "all"))).text
        csv_b = (await api.get("/api/stock/export.csv", headers=acting(tokens["a"], "DB"))).text
        grant = (await api.post("/api/auth/download-grant", json={"path": "/api/submissions/sub-b/reconditioning.pdf"},
                                headers=auth(tokens["a"]))).json()
        grant_c = await api.post("/api/auth/download-grant", json={"path": "/api/submissions/sub-c/reconditioning.pdf"},
                                 headers=auth(tokens["a"]))
        url = grant.get("url") or f"/api/submissions/sub-b/reconditioning.pdf?access_token={grant.get('token')}"
        return csv_all, csv_b, (await api.get(url)).status_code, grant_c

    csv_all, csv_b, download, grant_c = with_group(monkeypatch, scenario)
    assert "Kia" in csv_all and "Audi" in csv_all and "Opel" not in csv_all
    assert "Audi" in csv_b and "Kia" not in csv_b
    assert download != 403


def test_all_view_names_no_dealership_for_a_change(monkeypatch):
    async def scenario(api, tokens, db, g):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        r = await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=acting(tokens["a"], "all"))
        return r.status_code, r.json().get("detail"), await db.suppliers.count_documents({"name": "Panel Pro"})

    status, detail, created = with_group(monkeypatch, scenario)
    assert status == 400 and "viewing only" in detail and created == 0   # never silently the home dealership


def test_reads_never_start_a_lookup_for_another_dealership(monkeypatch):
    from routes import submissions
    looked_up = []

    async def fake_lookup(sub, **_):
        looked_up.append(sub["id"])
        return {}
    monkeypatch.setattr(submissions, "_ensure_market_values", fake_lookup)

    async def scenario(api, tokens, db, g):
        a = tokens["a"]
        for headers in (acting(a, "DA"), acting(a, "all")):
            assert (await api.get("/api/submissions/sub-b", headers=headers)).status_code == 200
        before = list(looked_up)
        await api.get("/api/submissions/sub-b", headers=acting(a, "DB"))
        await api.get("/api/submissions/sub-a", headers=auth(a))
        return before

    before = with_group(monkeypatch, scenario)
    assert before == []                                    # reading B as A, or in "all" view: no vendor call
    assert looked_up == ["sub-b", "sub-a"]                 # acting as the car's own dealership: looked up


def test_every_dealer_write_rechecks_who_is_writing():
    """Every dealer write goes through tenancy.write_guard with the writer, so recheck_reach runs in its transaction."""
    import ast
    import pathlib
    calls = [n for p in pathlib.Path("routes").glob("*.py") for n in ast.walk(ast.parse(p.read_text(encoding="utf-8")))
             if isinstance(n, ast.Call) and getattr(n.func, "id", "") == "write_guard"]
    assert len(calls) >= 5 and all(len(c.args) + len(c.keywords) == 2 for c in calls)


def test_dealer_writes_recheck_reach_in_their_transaction(monkeypatch):
    """Every revocation, by any route, is seen by a dealer's write or waits for it (locked rows, core.tenancy)."""
    async def scenario(api, tokens, db, g):
        import time
        from core.tenancy import write_guard
        adm = auth(tokens["admin"])
        ua = await db.users.find_one({"id": "ua"})
        from core.auth import password_version

        def session():  # what sign-in attached when the request started: a group manager acting for DB
            return {"id": "ua", "role": "dealer", "dealership_id": "DB", "dealership_ids": ["DA", "DB"],
                    "dealer_group_id": g["id"], "_session": {"iat": time.time(), "sv": ua.get("session_gen") or 0,
                                                             "pwv": password_version(ua["password_hash"])}}

        async def buy(user=None, dealership="DB"):
            try:
                async with write_guard(dealership, user or session()):
                    return 200
            except Exception as e:  # HTTPException
                return getattr(e, "status_code", repr(e))

        out = {"member": await buy(), "all view": await buy({**session(), "view_all": True}),
               "group dealership not acted for": await buy(dealership="DA"),   # acting for DB: DA is refused
               "dealer, no dealership": await buy(dealership=None),
               "admin, nothing charged": await buy({"id": "adm", "role": "admin", "_session": {"iat": time.time(), "sv": 0}}, None),
               # a session that still says admin, for a user who is a dealer now: checked as the dealer
               "stale admin, no dealership": await buy({"id": "ub", "role": "admin", "_session": {"iat": time.time(), "sv": 0}}, None),
               "stale admin, other dealership": await buy({"id": "ub", "role": "admin", "_session": {"iat": time.time(), "sv": 0}}, "DA"),
               "stale admin, own dealership": await buy({"id": "ub", "role": "admin", "_session": {"iat": time.time(), "sv": 0}}, "DB")}
        stale = session()
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": None}, headers=adm)
        out["removed from group"] = await buy(stale)
        # The next request after removal: an ordinary dealer acting for the home dealership.
        out["own dealership still fine"] = await buy({**session(), "dealership_id": "DA", "dealership_ids": None,
                                                      "dealer_group_id": None}, "DA")
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": g["id"]}, headers=adm)
        await api.patch("/api/admin/dealerships/DB", json={"active": False}, headers=adm)
        out["target suspended"] = await buy()
        await api.patch("/api/admin/dealerships/DB", json={"active": True}, headers=adm)
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": False}})
        out["home suspended"] = await buy()
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": True}})
        await db.users.update_one({"id": "ua"}, {"$set": {"security_hold_until": "2999-01-01T00:00:00+00:00"}})
        out["security hold"] = await buy()
        await db.users.update_one({"id": "ua"}, {"$unset": {"security_hold_until": ""},
                                                 "$set": {"security_locked_at": "2026-12-01T09:00:00+00:00"}})
        out["security lock"] = await buy()
        await db.users.update_one({"id": "ua"}, {"$unset": {"security_locked_at": ""}})
        stale = session()
        await db.users.update_one({"id": "ua"}, {"$set": {"password_hash": "$2b$12$changed"}})
        out["password changed"] = await buy(stale)
        await db.users.update_one({"id": "ua"}, {"$set": {"password_hash": ua["password_hash"]}})

        # Any revocation that starts while a purchase is in flight waits for it, and the next purchase is refused:
        # a group removal (admin route), and a sign-out written straight to the user row (any route).
        # The revocation starts once the purchase holds its guard, not after a fixed sleep (#669: on a busy runner the
        # guard was taken after 0.1 s, the removal landed first and the purchase was rightly refused).
        order, held = [], asyncio.Event()

        async def slow_purchase():
            async with write_guard("DB", session()):
                held.set()
                await asyncio.sleep(0.3)
                order.append("charged")

        async def revoke():
            await held.wait()
            await api.put("/api/admin/users/ua/dealer-group", json={"group_id": None}, headers=adm)
            order.append("removed")

        async def sign_out():
            await held.wait()
            await db.users.update_one({"id": "ua"}, {"$set": {"sessions_valid_from": time.time()}})
            order.append("signed out")

        stale = session()
        await asyncio.gather(slow_purchase(), revoke())
        held.clear()
        out["after removal"] = await buy(stale)
        await api.put("/api/admin/users/ua/dealer-group", json={"group_id": g["id"]}, headers=adm)
        stale = session()
        await asyncio.gather(slow_purchase(), sign_out())
        out["order"] = order
        out["after sign-out"] = await buy(stale)
        return out

    out = with_group(monkeypatch, scenario)
    assert out["member"] == 200 and out["all view"] == 400
    assert out["group dealership not acted for"] == 403 and out["dealer, no dealership"] == 400
    assert out["admin, nothing charged"] == 200
    assert out["stale admin, no dealership"] == 400 and out["stale admin, other dealership"] == 403
    assert out["stale admin, own dealership"] == 200
    assert out["removed from group"] == 403 and out["own dealership still fine"] == 200
    assert out["target suspended"] == 403 and out["home suspended"] == 403
    assert out["security hold"] == 429 and out["security lock"] == 403 and out["password changed"] == 401
    assert out["order"] == ["charged", "removed", "charged", "signed out"]
    assert out["after removal"] == 403 and out["after sign-out"] == 401


def test_dealership_details_change_only_the_chosen_dealership(monkeypatch):
    """Review of #228: Profile's company details are read and saved for the acting dealership; the all view names
    none, so a save there is refused instead of landing on the home dealership."""
    async def scenario(api, tokens, db, g):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        a, url = tokens["a"], "/api/my-dealership"
        out = {"all": (await api.patch(url, json={"website": "all.example"}, headers=acting(a, "all"))).status_code,
               "B": (await api.patch(url, json={"website": "b.example"}, headers=acting(a, "DB"))).status_code,
               "read B": (await api.get(url, headers=acting(a, "DB"))).json()["dealership"]["id"]}
        out["sites"] = {d["id"]: d.get("website") for d in await db.dealerships.find({"id": {"$in": ["DA", "DB"]}}).to_list(None)}
        return out

    out = with_group(monkeypatch, scenario)
    assert out["all"] == 400 and out["B"] == 200 and out["read B"] == "DB"
    assert out["sites"] == {"DA": None, "DB": "b.example"}


def test_weekly_summary_for_a_group_manager(monkeypatch):
    """Review of #228: a group manager's weekly summary is their group's totals, labelled as the group's."""
    from datetime import datetime, timezone

    async def scenario(api, tokens, db, g):
        import push_direct
        from core import notify_outbox, util, weekly_summary
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        sent = []

        async def fake_push(_db, users, data, **kw):
            sent.append(data["message"])

        async def fake_email(**kw):
            sent.append(kw["html"])
            return True
        monkeypatch.setattr(push_direct, "send", fake_push)
        monkeypatch.setattr(util, "send_email", fake_email)
        await db.users.update_one({"id": "ua"}, {"$set": {"notification_preferences": {"weekly_summary": True}}})
        week = {"created_at": "2026-11-25T10:00:00+00:00"}
        await db.submissions.insert_many([{**week, "id": "g1", "dealership_id": "DA", "dealer_id": "ua"},
                                          {**week, "id": "g2", "dealership_id": "DB", "dealer_id": "ub"},
                                          {**week, "id": "g3", "dealership_id": "DC", "dealer_id": "uc"}])  # not the group's
        await weekly_summary.queue_weekly(datetime(2026, 11, 30, 6, tzinfo=timezone.utc))
        await notify_outbox.drain()
        return sorted(sent)

    mail, push = with_group(monkeypatch, scenario)
    assert push == "Your group: 2 dealerships · 2 cars submitted · 0 covers received · 0 deals done · 0 covers given"
    assert "your group, <b>North</b> (2 dealerships)" in mail and "<li>2 cars submitted</li>" in mail


def test_a_delivered_manager_summary_opens_only_while_the_manager_keeps_that_view(monkeypatch):
    """Review of #1288: a weekly summary push holds totals. A group manager who loses a branch, or a manager who is
    demoted, can no longer open the totals they were sent; a dealer's own summary still opens after a move."""
    import push_direct
    sent = {}

    async def fake_fcm(client, token, title, body, extra):
        sent[token] = extra["event_id"]
        return True
    monkeypatch.setattr(push_direct, "_send_fcm", fake_fcm)

    async def scenario(api, tokens, db, g):
        import server
        from core import weekly_summary
        on = {"notification_preferences": {"weekly_summary": True}}
        await db.users.update_one({"id": "ua"}, {"$set": on})
        await db.users.update_one({"id": "ub"}, {"$set": {**on, "is_manager": True}})
        await db.users.insert_one({"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DC",
                                   "active": True, **on})
        heads = {"ua": auth(tokens["a"]), "ub": auth(tokens["b"]),
                 "uc": auth(server.sign_token("uc", "c@example.com", "dealer", amr=("pwd", "otp")))}
        await db.push_tokens.insert_many([{"device_token": f"phone-{u}", "user_id": u, "platform": "android",
                                           "updated_at": "2099-01-01T00:00:00+00:00"} for u in heads])
        for u in heads:
            await weekly_summary._send("push", u, {"week": "2026-11-23"})
        url = {u: f"/api/push/events/{sent[f'phone-{u}']}" for u in heads}
        opened = lambda u: api.get(url[u], headers=heads[u])  # noqa: E731
        out = {"before": [(await opened(u)).status_code for u in heads]}
        await db.dealer_groups.update_one({"id": g["id"]}, {"$set": {"dealership_ids": ["DA"]}})  # DB leaves the group
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": False}})                  # demoted
        await db.users.update_one({"id": "uc"}, {"$set": {"dealership_id": "DA"}})                 # moved
        out["after"] = [(await opened(u)).status_code for u in heads]
        return out

    out = with_group(monkeypatch, scenario)
    assert out["before"] == [200, 200, 200]
    assert out["after"] == [404, 404, 200]  # group totals, dealership totals, own figures


def test_the_admin_lists_take_one_read_each(monkeypatch, sent):
    """Groups with their managers, and staff with their second factors (#1444)."""
    async def scenario(api, tokens, db, g):
        await db.user_mfa.insert_one({"user_id": "adm", "totp_secret": "sealed"})
        await db.passkeys.insert_many([{"id": "k1", "user_id": "adm"}, {"id": "k2", "user_id": "adm"}, {"id": "k3", "user_id": "ua"}])
        adm, out = auth(tokens["admin"]), []
        for path in ("/api/admin/dealer-groups", "/api/admin/staff"):
            for _ in range(2):  # the second finds the tables open
                sent.clear()
                got = await api.get(path, headers=adm)
            assert got.status_code == 200 and len(sent) == 2, (path, len(sent))  # sign-in, then the list
            out.append(got.json())
        return out

    groups, staff = with_group(monkeypatch, scenario)
    group, = groups["groups"]
    assert [d["name"] for d in group["dealerships"]] == ["A Motors", "B Motors"]
    assert [m["id"] for m in group["managers"]] == ["ua"]
    me = next(a for a in staff["admins"] if a["me"])
    assert me["two_factor"] == {"totp": True, "passkeys": 2}


def test_a_car_and_a_cover_carry_the_name_of_the_dealership_they_belong_to(monkeypatch):
    """Review S6 (#1499). The name came from the person's own copy: a group manager's car for another branch went out
    under their home dealership's name, and a renamed dealership kept its old one. Now a new car is stamped from its own
    dealership, a car stamped before shows the present name wherever it's shown, and so do the cover notices."""
    import io
    import pdfplumber
    import notifications
    from test_lifecycle import CAR
    monkeypatch.setenv("PDF_SEAL_ALLOW_UNSIGNED", "true")
    told = []

    async def email(event, **kw):
        told.append(kw["data"].get("who"))
    monkeypatch.setattr(notifications, "email", email)

    async def scenario(api, tokens, db, g):
        import server
        await db.users.update_one({"id": "ua"}, {"$set": {
            "is_manager": True, "is_cover_agent": True, "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        adm, branch = auth(tokens["admin"]), acting(tokens["a"], "DB")
        r = {}
        sid = (await api.post("/api/submissions", headers=branch, json=CAR)).json()["id"]
        r["stamped"] = (await db.submissions.find_one({"id": sid}))["company_name"]
        await db.submissions.update_one({"id": sid}, {"$set": {"company_name": "A Motors"}})  # as stamped before the fix
        assert (await api.patch("/api/admin/dealerships/DB", headers=adm, json={"name": "Bravo Motors"})).status_code == 200

        row = lambda resp: next(s for s in resp.json()["submissions"] if s["id"] == sid)  # noqa: E731
        shown = r["shown"] = {}
        admin_row = row(await api.get("/api/admin/submissions", headers=adm))
        shown["admin list"], shown["admin list copy"] = admin_row["dealership_name"], admin_row["company_name"]
        shown["admin search"] = row(await api.get("/api/history", headers=adm))["company_name"]
        shown["admin car"] = (await api.get(f"/api/submissions/{sid}", headers=adm)).json()["submission"]["company_name"]
        shown["owner's car"] = (await api.get(f"/api/submissions/{sid}", headers=branch)).json()["submission"]["company_name"]
        home = (await api.get(f"/api/submissions/{sid}?light=1&gallery=1", headers=auth(tokens["b"]))).json()
        shown["owner's page"] = home["submission"]["company_name"]
        ticker = (await api.get("/api/dealer/recent-submissions-ticker", headers=auth(tokens["b"]))).json()["entries"]
        shown["activity"] = next(e["dealership_name"] for e in ticker if e["id"] == sid)
        cee = auth(server.sign_token("uc", "c@example.com", "dealer", amr=("pwd", "otp")))
        await db.users.insert_one({"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DC", "active": True,
                                   "is_cover_agent": True, "is_manager": True})
        shown["give cover"] = (await api.get(f"/api/cover/submissions/{sid}", headers=cee)).json()["submission"]["company_name"]
        link = (await api.post(f"/api/submissions/{sid}/share", headers=branch)).json()["url"].split("#", 1)[1]
        await db.share_links.update_one({}, {"$set": {"shared_by.company": "A Motors"}})  # a link made before the rename
        shown["share page"] = (await api.get("/api/share", params={"token": link})).json()["shared_by"]["company"]
        pdf = await api.get(f"/api/submissions/{sid}/valuation.pdf", headers=branch)
        with pdfplumber.open(io.BytesIO(pdf.content)) as doc:
            r["report"] = "\n".join(page.extract_text() or "" for page in doc.pages)

        # The same manager gives a cover for the branch, raises it, and prices again after a decline.
        for price in (150000, 160000):
            made = (await api.post("/api/submissions/sub-c/covers", headers=branch, json={"price_zar": price})).json()["cover"]
        await api.post(f"/api/submissions/sub-c/covers/{made['id']}/decline", headers=cee, json={"expected_version": made["updated_at"]})
        told.append((await api.post("/api/submissions/sub-c/covers", headers=branch, json={"price_zar": 170000})).status_code)
        told.extend(p["payload"]["message"] for p in await db.notify_outbox.find({"channel": "push"}).to_list(None))
        return r

    r = with_group(monkeypatch, scenario)
    assert r["stamped"] == "B Motors"
    assert set(r["shown"].values()) == {"Bravo Motors"}, r["shown"]
    assert "Bravo Motors" in r["report"] and "A Motors" not in r["report"]
    who = [t for t in told if isinstance(t, str) and "Ann" in t]
    assert len(who) >= 5 and all("Ann · Bravo Motors" in t for t in who), told


def test_the_owner_sees_the_dealership_each_cover_was_given_for(monkeypatch):
    """Review M11 (#1499). The owner saw the covering dealer's own dealership, so a group manager's cover for a branch,
    and a cover from a dealer who has since moved, showed the wrong one."""
    async def scenario(api, tokens, db, g):
        import server
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "dealer_info": {"first_name": "Ann"}}})
        await db.users.insert_one({"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DC", "active": True})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        cee = auth(server.sign_token("uc", "c@example.com", "dealer", amr=("pwd", "otp")))
        placed = await api.post("/api/submissions/sub-c/covers", headers=acting(tokens["a"], "DB"), json={"price_zar": 150000})
        assert placed.status_code == 200
        await db.cover_offers.insert_one({"id": "old", "submission_id": "sub-c", "agent_user_id": "ua", "price_zar": 90000,
                                          "status": "active", "created_at": RECENT})  # from before the dealership was stored
        book = (await api.get("/api/submissions/sub-c/covers", headers=cee)).json()["covers"]
        home = (await api.get("/api/cover/received-batch?ids=sub-c", headers=cee)).json()["covers"]["sub-c"]
        return book, home

    for rows in with_group(monkeypatch, scenario):
        assert [(c["agent_dealership_name"], c["agent_dealership_province"], c["agent_name"]) for c in rows] == [
            ("B Motors", "Gauteng", "Ann"), ("A Motors", None, "Ann")]
    assert all("agent_dealership_id" not in c for c in rows)  # the Home answer stays compact


def test_a_group_manager_hears_that_a_branch_cover_was_cancelled(monkeypatch):
    """Review M15 (#1499). A cover cancelled because the car changed told only a dealer whose own dealership gave it, so
    a group manager who covered for a branch heard nothing. Someone who no longer acts for that dealership still doesn't."""
    async def scenario(api, tokens, db, g):
        import docstore
        from core import condition_covers
        from core.util import now_utc
        from routes.submission_edits import cover_state_lock
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "is_manager": True}})
        await db.users.insert_one({"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DC", "active": True})
        placed = await api.post("/api/submissions/sub-c/covers", headers=acting(tokens["a"], "DB"), json={"price_zar": 150000})
        assert placed.status_code == 200
        base = {"submission_id": "sub-c", "price_zar": 90000, "status": "active", "created_at": RECENT, "updated_at": RECENT}
        await db.cover_offers.insert_many([
            {**base, "id": "own", "agent_user_id": "ub", "agent_dealership_id": "DB"},
            {**base, "id": "legacy", "agent_user_id": "ub"},
            {**base, "id": "moved", "agent_user_id": "ub", "agent_dealership_id": "DA"}])  # given before moving to DB
        car = await db.submissions.find_one({"id": "sub-c"}, {"_id": 0})
        covers = await db.cover_offers.find({"submission_id": "sub-c"}, {"_id": 0}).to_list(None)
        await docstore.prepare(db, ["cover_offers", "notify_outbox"])
        async with docstore.transaction(db):
            await docstore.lock(cover_state_lock("sub-c"))
            await condition_covers.cancel_covers(car, covers, 1, now_utc())
        rows = await db.notify_outbox.find({"channel": "push", "payload.kind": "lost"}, {"_id": 0}).to_list(None)
        return {r["id"].split(":")[3]: r["payload"]["dealership_id"] for r in rows}, placed.json()["cover"]["id"]

    told, branch = with_group(monkeypatch, scenario)
    assert told == {branch: "DB", "own": "DB", "legacy": None}


def test_a_new_price_is_given_for_the_dealership_acting_now(monkeypatch):
    """Review L19 (#1499). A group manager who covered for one branch and priced again for another left the cover under
    the first, which the owner then saw and whose figures it counted in."""
    async def scenario(api, tokens, db, g):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        out = []
        for branch, price in (("DB", 150000), ("DA", 160000)):
            r = await api.post("/api/submissions/sub-c/covers", headers=acting(tokens["a"], branch), json={"price_zar": price})
            out.append((r.status_code, r.json()["cover"]["agent_dealership_id"]))
        return out, await db.cover_offers.count_documents({"submission_id": "sub-c"})

    assert with_group(monkeypatch, scenario) == ([(200, "DB"), (200, "DA")], 1)
