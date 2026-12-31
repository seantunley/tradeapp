"""Moving a person to another dealership (#1612): what they could reach at the old one stays there."""
import asyncio

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

MOVE = "/api/admin/dealers/ub/move"
TO_A = {"dealership_id": "DA", "from_dealership_id": "DB"}


async def _history(db, uid="ub", site="DB"):
    """What someone leaves behind at a dealership: a car with its outcome, a stock item, a report and a draft."""
    from core.util import now_utc
    at = now_utc()
    await db.submissions.insert_one({
        "id": "sold", "reference": "TA-77", "dealership_id": site, "dealer_id": uid, "status": "priced", "price": 1,
        "make_name": "Toyota", "model_name": "Hilux", "created_at": at, "submitted_at": at, "priced_at": at,
        "deal": {"done": True, "sold": True, "sale_price_zar": 100000, "updated_at": at}})
    await db.stock_items.insert_one({"id": "st", "submission_id": "sold", "dealership_id": site, "dealer_id": uid,
                                     "stock_number": "S1", "vin": "OLDSTOCKVIN", "created_at": at})
    await db.vin_report_orders.insert_one({
        "id": "vo", "user_id": uid, "user_role": "dealer", "dealership_id": site, "vin": "OLDREPORTVIN", "make": "BMW",
        "report_type": "outvin", "report_label": "Vehicle build", "status": "completed", "ordered_at": at, "completed_at": at,
        "request_id": "press-old-1", "result_data": {}})


async def _reach(api, h) -> dict:
    """How much of `_history` this session can read."""
    outcomes = (await api.get("/api/stats/deal-outcomes", headers=h)).json()
    page = await api.post("/api/stats/deal-outcomes/page", headers=h, json={"bucket": "deal_done"})
    return {"counts": outcomes["deal_done"],
            "list": "TA-77" in (await api.get("/api/stats/deal-outcomes/list", headers=h)).text,
            "page": "TA-77" in page.text and page.status_code == 200,
            "stock": "OLDSTOCKVIN" in (await api.get("/api/stock", headers=h)).text,
            "csv": "S1" in (await api.get("/api/stock/export.csv", headers=h)).text,
            "orders": "OLDREPORTVIN" in (await api.get("/api/vin-reports/mine", headers=h)).text,
            "press": (await api.get("/api/vin-reports/request/press-old-1", headers=h)).status_code,
            "order": (await api.get("/api/vin-reports/vo", headers=h)).status_code,
            "pdf": (await api.get("/api/vin-reports/vo/pdf", headers=h)).status_code}


ALL = {"counts": 1, "list": True, "page": True, "stock": True, "csv": True, "orders": True, "press": 200, "order": 200, "pdf": 200}
NONE = {"counts": 0, "list": False, "page": False, "stock": False, "csv": False, "orders": False, "press": 404, "order": 403, "pdf": 403}


def test_a_persons_own_records_are_read_only_at_their_dealership(monkeypatch):
    """Deal outcomes, stock and VIN reports were also found by the person's id alone, whatever their dealership."""
    async def scenario(api, tokens, db):
        await _history(db)
        b = auth(tokens["b"])
        before = await _reach(api, b)
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DA"}})
        after = await _reach(api, b)
        # A row from before dealerships still belongs to whoever made it.
        await db.vin_report_orders.update_one({"id": "vo"}, {"$unset": {"dealership_id": ""}})
        return before, after, (await api.get("/api/vin-reports/vo", headers=b)).status_code

    before, after, legacy = run(monkeypatch, scenario)
    assert before == ALL
    assert after == NONE
    assert legacy == 200


def _audited(monkeypatch, db):
    import governance
    monkeypatch.setattr(governance, "_db", db)


def test_a_move_takes_nothing_of_the_old_dealership_along(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    from core import field_crypto as fc

    async def scenario(api, tokens, db):
        _audited(monkeypatch, db)
        admin, b = auth(tokens["admin"]), auth(tokens["b"])
        await _history(db)
        me = {"id": "ub", "dealership_id": "DB"}
        await db.dealer_groups.insert_many([{"id": "G1", "name": "North", "dealership_ids": ["DB", "DC"]},
                                            {"id": "G2", "name": "All", "dealership_ids": ["DA", "DB"]}])
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors", "active": True})
        await db.users.update_one({"id": "ub"}, {"$set": {
            "is_manager": True, "is_cover_agent": True, "is_pricing_agent": True, "dealer_group_id": "G1",
            "reporting_group_id": "G1", "reporting_mode": "group", "managed_dealership_ids": [], "managed_provinces": [],
            "sa_id_number_enc": fc.seal_record("8001015009087", "users", me, "sa_id_number"),
            "company_info": {"company_name": "B Motors", "company_address": "Old Road"}}})
        await db.submission_drafts.insert_many([{"id": f"dr{i}", "dealer_id": "ub", "label": "Draft", "data": {}, "updated_at": "2026-12-01",
                                                 "loaded_location": {"lat": 1}} for i in range(2)])
        await db.stock_items.insert_one({"id": "legacy", "dealer_id": "ub", "vin": "LEGACYSTOCKVIN", "stock_number": "S0"})
        out = {"refused": [(await api.post(MOVE, json=TO_A)).status_code, (await api.post(MOVE, headers=b, json=TO_A)).status_code,
                           (await api.post(MOVE, headers=admin, json={**TO_A, "note": "x"})).status_code]}
        moved = await api.post(MOVE, headers=admin, json=TO_A)
        assert moved.status_code == 200, moved.text
        out["answer"], out["old session"] = moved.json(), (await api.get("/api/auth/me", headers=b)).status_code
        user = await db.users.find_one({"id": "ub"}, {"_id": 0})
        assert fc.reveal_record(user["sa_id_number_enc"], "users", user, "sa_id_number") == "8001015009087"
        out["user"] = user
        now = auth((await api.post("/api/auth/login", json={"email": "b@example.com", "password": "Correct-Horse-1"})).json()["token"])
        assert (await api.get("/api/auth/me", headers=now)).status_code == 200
        out["reach"] = await _reach(api, now)
        out["car"] = (await api.get("/api/submissions/sold", headers=now)).status_code
        stock = (await api.get("/api/stock", headers=now)).text
        out["legacy"] = ("LEGACYSTOCKVIN" in stock, (await db.stock_items.find_one({"id": "legacy"}))["dealership_id"])
        out["drafts"] = (await api.get("/api/drafts", headers=now)).json()["drafts"]
        out["trash"] = await db.trash.find_one({"collection": "submission_drafts"}, {"_id": 0})
        out["kept"] = (await db.submissions.find_one({"id": "sold"}))["dealership_id"]
        [out["event"]] = await db.audit_events.find({"event": "user.moved"}, {"_id": 0}).to_list(None)
        # Back again, into a dealership their reporting group holds: that link stays.
        await db.users.update_one({"id": "ub"}, {"$set": {"reporting_group_id": "G2", "reporting_mode": "group", "dealer_group_id": "G2"}})
        back = await api.post(MOVE, headers=admin, json={"dealership_id": "DB", "from_dealership_id": "DA"})
        out["links kept"] = (back.json()["links_removed"], (await db.users.find_one({"id": "ub"})).get("reporting_mode"))
        return out

    r = run(monkeypatch, scenario)
    assert r["refused"] == [401, 403, 422] and r["old session"] == 401
    assert r["answer"] == {"status": "moved", "dealership": {"id": "DA", "name": "A Motors"},
                           "links_removed": ["dealer_group_id", "reporting_group_id"], "drafts_trashed": 2}
    u = r["user"]
    assert u["dealership_id"] == "DA" and u["company_info"]["company_name"] == "A Motors" and u["company_info"]["company_address"] == ""
    assert (u["is_manager"], u["is_cover_agent"], u["is_pricing_agent"], u["active"]) == (False, False, False, True)
    assert not {"dealer_group_id", "reporting_group_id", "reporting_mode", "managed_dealership_ids", "managed_provinces"} & set(u)
    assert r["reach"] == NONE and r["car"] in (403, 404) and r["kept"] == "DB"
    assert r["legacy"] == (False, "DB") and r["drafts"] == []
    assert r["trash"]["dealership_id"] == "DB" and "loaded_location" not in str(r["trash"]["bundle"])
    d = r["event"]["details"]
    assert (r["event"]["dealership_id"], d["from_dealership_id"], d["was_manager"], d["was_cover_agent"]) == ("DA", "DB", True, True)
    assert "8001015009087" not in str(r["event"]) and "b@example.com" not in str(d)
    assert r["links kept"] == ([], "group")


def test_a_move_that_is_not_safe_changes_nothing(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    from core import field_crypto as fc

    async def scenario(api, tokens, db):
        _audited(monkeypatch, db)
        admin, out = auth(tokens["admin"]), {}

        async def refused(name, body=TO_A, uid="ub"):
            before = await db.users.find_one({"id": uid}, {"_id": 0})
            r = await api.post(f"/api/admin/dealers/{uid}/move", headers=admin, json=body)
            assert await db.users.find_one({"id": uid}, {"_id": 0}) == before, name
            out[name] = r.status_code
            return r.text

        await refused("an admin", uid="adm")
        await refused("nobody", uid="none")
        await refused("an old page", {**TO_A, "from_dealership_id": "DC"})
        await refused("the same dealership", {"dealership_id": "DB", "from_dealership_id": "DB"})
        await refused("no such dealership", {**TO_A, "dealership_id": "DX"})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": False}})
        await refused("switched off")
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": True}})
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "s", "agent_user_id": "ub", "agent_dealership_id": "DB", "status": "declined"})
        assert "given covers" in await refused("covers given")
        await db.cover_offers.delete_many({})
        await db.users.update_one({"id": "ub"}, {"$set": {"sa_id_number_enc": fc.seal_record(
            "8001015009087", "users", {"id": "someone", "dealership_id": "DB"}, "sa_id_number")}})
        await refused("an unreadable ID number")
        await db.users.update_one({"id": "ub"}, {"$set": {"archived_at": "2026-01-01"}, "$unset": {"sa_id_number_enc": ""}})
        await refused("archived")
        assert await db.audit_events.count_documents({"event": "user.moved"}) == 0
        return out

    out = run(monkeypatch, scenario)
    assert out == {"an admin": 404, "nobody": 404, "an old page": 409, "the same dealership": 400, "no such dealership": 409,
                   "switched off": 409, "covers given": 409, "an unreadable ID number": 409, "archived": 409}


def test_a_person_without_a_living_dealership_can_be_moved(monkeypatch):
    """Their dealership was deleted, or switched off (which had switched them off with it)."""
    async def scenario(api, tokens, db):
        _audited(monkeypatch, db)
        admin = auth(tokens["admin"])
        await api.patch("/api/admin/dealerships/DB", headers=admin, json={"active": False})
        off = await api.post(MOVE, headers=admin, json=TO_A)
        user = await db.users.find_one({"id": "ub"}, {"_id": 0})
        await db.dealerships.delete_one({"id": "DB"})
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DB"}})
        gone = await api.post(MOVE, headers=admin, json=TO_A)
        await db.users.update_one({"id": "ub"}, {"$unset": {"dealership_id": ""}})
        none = await api.post(MOVE, headers=admin, json={"dealership_id": "DA"})
        return off.status_code, user, gone.status_code, none.status_code

    off, user, gone, none = run(monkeypatch, scenario)
    assert (off, gone, none) == (200, 200, 200)
    assert user["active"] is True and "disabled_by_dealership" not in user


def test_a_move_racing_another_move_or_a_switch_off(monkeypatch):
    """Two moves at once leave one, and a dealership switched off at that moment never gains a person who can sign in."""
    async def scenario(api, tokens, db):
        _audited(monkeypatch, db)
        admin = auth(tokens["admin"])
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors", "active": True})
        two = await asyncio.gather(api.post(MOVE, headers=admin, json=TO_A),
                                   api.post(MOVE, headers=admin, json={**TO_A, "dealership_id": "DC"}))
        now = (await db.users.find_one({"id": "ub"}))["dealership_id"]
        other = {"DA": "DC", "DC": "DA"}[now]
        moved, switched = await asyncio.gather(
            api.post(MOVE, headers=admin, json={"dealership_id": other, "from_dealership_id": now}),
            api.patch(f"/api/admin/dealerships/{other}", headers=admin, json={"active": False}))
        active = await db.users.count_documents({"dealership_id": other, "id": "ub", "active": True})
        return sorted(r.status_code for r in two), moved.status_code, switched.status_code, active

    two, moved, switched, active = run(monkeypatch, scenario)
    assert two == [200, 409]
    assert switched == 200 and moved in (200, 409) and active == 0


def test_restored_drafts_open_only_at_the_dealership_they_were_made_at(monkeypatch):
    """Review of #1624: a restore put the old dealership's drafts back under the person's new one."""
    async def scenario(api, tokens, db):
        import trash
        _audited(monkeypatch, db)
        admin, b = auth(tokens["admin"]), auth(tokens["b"])
        made = [(await api.post("/api/drafts", headers=b, json={"label": n, "data": {"make_name": "Toyota"}})).json()["draft"]["id"]
                for n in ("kept", "discarded")]
        assert (await api.delete(f"/api/drafts/{made[1]}", headers=b)).status_code == 200  # before the move, by the dealer
        assert (await api.post(MOVE, headers=admin, json=TO_A)).status_code == 200
        entries = await db.trash.find({"collection": "submission_drafts"}, {"_id": 0, "id": 1, "dealership_id": 1}).to_list(None)
        for e in entries:
            assert await trash.restore(db, e["id"])

        async def session():
            return auth((await api.post("/api/auth/login", json={"email": "b@example.com", "password": "Correct-Horse-1"})).json()["token"])

        async def seen(h):
            listed = {d["id"] for d in (await api.get("/api/drafts", headers=h)).json()["drafts"]}
            opened = [(await api.get(f"/api/drafts/{i}", headers=h)).status_code for i in made]
            edited = [(await api.post("/api/drafts", headers=h, json={"id": i, "data": {"make_name": "BMW"}})).status_code for i in made]
            return listed, opened, edited
        away = await seen(await session())
        gone = (await api.delete(f"/api/drafts/{made[0]}", headers=await session())).status_code
        assert (await api.post(MOVE, headers=admin, json={"dealership_id": "DB", "from_dealership_id": "DA"})).status_code == 200
        # The move back took nothing of DB's: both drafts were swept with them, and a restore gives them back here.
        for e in await db.trash.find({"collection": "submission_drafts"}, {"_id": 0, "id": 1}).to_list(None):
            assert await trash.restore(db, e["id"])
        return made, [e["dealership_id"] for e in entries], away, gone, await seen(await session())

    made, sites, away, gone, home = run(monkeypatch, scenario)
    assert sites == ["DB", "DB"]
    assert away == (set(), [404, 404], [404, 404]) and gone == 404
    assert home == (set(made), [200, 200], [200, 200])


def test_a_draft_still_saving_when_its_owner_is_moved_is_refused(monkeypatch):
    """Review of #1624: its photos are stored before the save's own transaction, and the move finishes in between."""
    async def scenario(api, tokens, db):
        from core import photo_store
        _audited(monkeypatch, db)
        admin, b = auth(tokens["admin"]), auth(tokens["b"])
        staged, moved = asyncio.Event(), asyncio.Event()
        stage = photo_store.stage

        async def slow(prepared, *a, **k):
            await stage(prepared, *a, **k)
            staged.set()
            await moved.wait()
        monkeypatch.setattr(photo_store, "stage", slow)
        saves = [asyncio.create_task(api.post("/api/drafts", headers=b, json={"data": {"make_name": "Toyota"}})),
                 asyncio.create_task(api.post("/api/drafts/checkpoint", headers=b, json={"data": {}, "create_key": "first-save-1"}))]
        await asyncio.wait_for(staged.wait(), 20)
        move = await api.post(MOVE, headers=admin, json=TO_A)
        moved.set()
        return move.status_code, [(await s).status_code for s in saves], await db.submission_drafts.count_documents({})

    assert run(monkeypatch, scenario) == (200, [401, 401], 0)


def test_a_draft_discarded_while_its_owner_is_moved_stays_with_the_old_dealership(monkeypatch):
    """Review of #1624: a discard that landed after the move named the older trash entries, and before it swept the
    drafts, left an entry without a dealership."""
    async def scenario(api, tokens, db):
        import trash
        _audited(monkeypatch, db)
        admin, b = auth(tokens["admin"]), auth(tokens["b"])
        draft = (await api.post("/api/drafts", headers=b, json={"data": {"make_name": "Toyota"}})).json()["draft"]["id"]
        discarding, sweeping, discarded = asyncio.Event(), asyncio.Event(), asyncio.Event()
        real = trash.move_to_trash

        async def in_turn(*a, reason, **k):
            if reason == "Discarded by the dealer":
                discarding.set()
                await asyncio.wait_for(sweeping.wait(), 20)
                entry = await real(*a, reason=reason, **k)
                discarded.set()
                return entry
            sweeping.set()
            await asyncio.wait_for(discarded.wait(), 20)
            return await real(*a, reason=reason, **k)
        monkeypatch.setattr(trash, "move_to_trash", in_turn)
        discard = asyncio.create_task(api.delete(f"/api/drafts/{draft}", headers=b))
        await asyncio.wait_for(discarding.wait(), 20)
        codes = [(await api.post(MOVE, headers=admin, json=TO_A)).status_code, (await discard).status_code]
        [entry] = await db.trash.find({"collection": "submission_drafts"}, {"_id": 0, "id": 1, "dealership_id": 1}).to_list(None)
        assert await trash.restore(db, entry["id"])
        now = auth((await api.post("/api/auth/login", json={"email": "b@example.com", "password": "Correct-Horse-1"})).json()["token"])
        return codes, entry["dealership_id"], (await api.get("/api/drafts", headers=now)).json()["drafts"], [
            (await api.get(f"/api/drafts/{draft}", headers=now)).status_code,
            (await api.post("/api/drafts", headers=now, json={"id": draft, "data": {"make_name": "BMW"}})).status_code]

    assert run(monkeypatch, scenario) == ([200, 200], "DB", [], [404, 404])
