"""#1117 (owner, 15 December 2026): a dealer edits a car loaded for cover from My Valuations. The car is loaded again as a
new version, and its active covers are cancelled as a condition change cancels them (#873): confirmed first, each
logged, each covering dealer told once."""
import billing.suspension  # noqa: F401  (imported first, so use_test_db points it at each test's database too)
from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR


def test_editing_a_covered_car_confirms_then_cancels_its_covers_with_the_new_version(monkeypatch):
    from core import notify_outbox

    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {
            "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        first = await api.post("/api/submissions", headers=a, json=CAR)
        assert first.status_code == 200, first.text
        sid = first.json()["id"]
        base = {"submission_id": sid, "created_at": RECENT, "agent_user_id": "ub", "agent_dealership_id": "DB"}
        await db.cover_offers.insert_many([{**base, "id": "one", "status": "active", "price_zar": 100000},
                                           {**base, "id": "old", "status": "declined", "price_zar": 90000}])
        edit = lambda **query: api.post(f"/api/submissions/{sid}/resubmit", headers=a, params=query,  # noqa: E731
                                        json={**CAR, "colour": "Red"})

        # Pending (no value yet) can be edited too: the gate is an open deal, no longer 14 days from pricing.
        prompt = await edit()
        assert prompt.status_code == 409, prompt.text
        detail = prompt.json()["detail"]
        assert detail["code"] == "confirm_cover_cancellation" and detail["count"] == 1
        car = await db.submissions.find_one({"id": sid})
        assert not car.get("retracted") and not car.get("resubmit_in_progress")
        assert (await db.cover_offers.find_one({"id": "one"}))["status"] == "active"
        assert not await db[notify_outbox.COLL].count_documents({"id": {"$regex": "^condition:"}})

        assert (await edit(confirm_covers="0" * 64)).status_code == 409
        saved = await edit(confirm_covers=detail["token"])
        assert saved.status_code == 200, saved.text
        new_id = saved.json()["id"]
        assert saved.json()["cancelled_covers"] == ["one"]
        assert (await db.submissions.find_one({"id": new_id}))["colour"] == "Red"
        old = await db.submissions.find_one({"id": sid})
        assert old["retracted"] is True and old["replaced_by_id"] == new_id
        cover = await db.cover_offers.find_one({"id": "one"})
        assert cover["status"] == "cancelled" and cover["cancelled_reason"] == "vehicle details changed"
        assert (await db.cover_offers.find_one({"id": "old"}))["status"] == "declined"
        notices = await db[notify_outbox.COLL].find({"id": {"$regex": "^condition:"}}).to_list(None)
        assert sorted(n["channel"] for n in notices) == ["email", "push"]
        assert all(n["payload"]["action_url"] == f"/cover/{new_id}" for n in notices if n["channel"] == "push")
        assert any("Vehicle details changed" in str(n["payload"]) for n in notices)
        log = (await api.get(f"/api/submissions/{sid}/deal-log", headers=a)).json()["entries"]
        assert any("cancelled because the vehicle details changed" in r["what"] for r in log), log

        # The new version takes covers again; it is edited without a prompt while it has none.
        again = await api.post(f"/api/submissions/{new_id}/resubmit", headers=a, json={**CAR, "colour": "Blue"})
        assert again.status_code == 200, again.text
        assert again.json()["cancelled_covers"] == []

    run(monkeypatch, scenario)


def test_a_warranty_or_plan_cleared_in_an_edit_is_saved_as_not_answered(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        plans = ("factory_warranty_status", "maintenance_plan_status", "service_plan_status")
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {
            "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
        first = await api.post("/api/submissions", headers=a, json={**CAR, **dict.fromkeys(plans, "active")})
        assert first.status_code == 200, first.text
        car = await db.submissions.find_one({"id": first.json()["id"]})
        assert [car[k] for k in plans] == ["active"] * 3 and car["factory_warranty"] is True
        edit = await api.post(f"/api/submissions/{car['id']}/resubmit", headers=a, json={**CAR, **dict.fromkeys(plans)})
        assert edit.status_code == 200, edit.text
        car = await db.submissions.find_one({"id": edit.json()["id"]})
        # The old yes/no answer too: False would print the warranty as expired.
        assert [car[k] for k in (*plans, "factory_warranty")] == [None] * 4
        expired = await api.post(f"/api/submissions/{car['id']}/resubmit", headers=a, json={**CAR, plans[0]: "expired"})
        assert (await db.submissions.find_one({"id": expired.json()["id"]}))["factory_warranty"] is False
    run(monkeypatch, scenario)


def test_a_car_with_an_outcome_or_another_dealerships_car_is_not_edited(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                          "company_info": {"company_name": "A Motors"}}})
        sid = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]
        await db.submissions.update_one({"id": sid}, {"$set": {"deal": {"done": False, "no_deal_reason": "Price"}}})
        refused = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)
        assert refused.status_code == 409 and "outcome" in refused.text
        assert not (await db.submissions.find_one({"id": sid})).get("retracted")
        assert (await api.post("/api/submissions/sub-b/resubmit", headers=a, json=CAR)).status_code == 403

    run(monkeypatch, scenario)


# ----------------------------------------------------------------------------- review of PR 1119

async def _covered_car(api, db, a):
    """A car of dealership A with one active cover from B, and the token that confirms it."""
    await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {
        "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
    sid = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]
    await db.cover_offers.insert_one({"id": "one", "submission_id": sid, "created_at": RECENT, "agent_user_id": "ub",
                                      "agent_dealership_id": "DB", "status": "active", "price_zar": 100000})
    token = (await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)).json()["detail"]["token"]
    return sid, token


async def _untouched(db, sid):
    """Nothing of a failed edit was kept: no new version, the cover still active, no notice, the car open again."""
    from core import notify_outbox
    assert await db.submissions.count_documents({"replaces_id": sid}) == 0
    assert (await db.cover_offers.find_one({"id": "one"}))["status"] == "active"
    assert not await db[notify_outbox.COLL].count_documents({"id": {"$regex": "^condition:"}})
    car = await db.submissions.find_one({"id": sid})
    assert not car.get("retracted") and not car.get("resubmit_in_progress") and not car.get("replaced_by_id")


def test_a_failure_before_the_commit_keeps_nothing_and_a_retry_makes_exactly_one_version(monkeypatch):
    from core import business_events, notify_outbox

    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sid, token = await _covered_car(api, db, a)
        emit = business_events.emit

        async def fail_late(event, *args, **kwargs):  # after the new version, its photos and the cover were written
            if event == "cover.cancelled":
                raise RuntimeError("injected failure")
            await emit(event, *args, **kwargs)

        monkeypatch.setattr(business_events, "emit", fail_late)
        failed = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, params={"confirm_covers": token}, json=CAR)
        assert failed.status_code == 500
        await _untouched(db, sid)
        monkeypatch.setattr(business_events, "emit", emit)
        saved = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, params={"confirm_covers": token}, json=CAR)
        assert saved.status_code == 200, saved.text
        assert await db.submissions.count_documents({"replaces_id": sid}) == 1
        old = await db.submissions.find_one({"id": sid})
        assert old["retracted"] and old["replaced_by_id"] == saved.json()["id"] and not old.get("resubmit_in_progress")
        again = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, params={"confirm_covers": token}, json=CAR)
        assert again.status_code == 409 and await db.submissions.count_documents({"replaces_id": sid}) == 1

    run(monkeypatch, scenario)


def test_changes_made_while_the_new_version_is_valued_are_never_lost(monkeypatch):
    """The claim holds the car while the supplier and photo work runs. An outcome or offer is refused meanwhile, and the
    final transaction checks the claim, the outcome and the exact covers again (with and without confirmed covers)."""
    from core import notify_outbox
    from routes import submissions

    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sid, token = await _covered_car(api, db, a)
        valued = submissions._valued
        during = {}
        other = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]  # created before the wait is staged

        async def meanwhile(doc, quote_id, current):
            car = await db.submissions.find_one({"id": during.get("car", sid)})
            assert car["resubmit_in_progress"] and car["retracted"]
            during["deal"] = await api.patch(f"/api/submissions/{sid}/deal", headers=a, json={"dealer_offer_zar": 90000})
            await during["change"]()
            return await valued(doc, quote_id, current)

        monkeypatch.setattr(submissions, "_valued", meanwhile)
        edit = lambda **q: api.post(f"/api/submissions/{sid}/resubmit", headers=a, params=q, json=CAR)  # noqa: E731

        async def reprice():
            await db.cover_offers.update_one({"id": "one"}, {"$set": {"price_zar": 120000, "updated_at": "later"}})
        during["change"] = reprice
        refused = await edit(confirm_covers=token)
        assert during["deal"].status_code == 409 and "new version" in during["deal"].text
        assert refused.status_code == 409 and refused.json()["detail"]["code"] == "confirm_cover_cancellation"
        assert await db.submissions.count_documents({"replaces_id": sid}) == 0
        assert (await db.cover_offers.find_one({"id": "one"}))["status"] == "active"
        assert not (await db.submissions.find_one({"id": sid})).get("resubmit_in_progress")

        async def outcome():  # as if recorded by a path that skipped the claim check
            await db.submissions.update_one({"id": sid}, {"$set": {"deal": {"done": False, "no_deal_reason": "Other"}}})
        during["change"] = outcome
        fresh = (await edit()).json()["detail"]["token"]
        assert (await edit(confirm_covers=fresh)).status_code == 409
        await _untouched(db, sid)
        assert (await db.submissions.find_one({"id": sid}))["deal"]["done"] is False

        # No covers confirmed: a cover that appears during the wait stops the save too.
        async def new_cover():
            await db.cover_offers.insert_one({"id": "late", "submission_id": other, "created_at": RECENT, "agent_user_id": "ub",
                                              "agent_dealership_id": "DB", "status": "active", "price_zar": 50000})
        during["change"], during["car"] = new_cover, other
        late = await api.post(f"/api/submissions/{other}/resubmit", headers=a, json=CAR)
        assert late.status_code == 409 and late.json()["detail"]["code"] == "confirm_cover_cancellation"
        assert await db.submissions.count_documents({"replaces_id": other}) == 0
        assert (await db.cover_offers.find_one({"id": "late"}))["status"] == "active"

    run(monkeypatch, scenario)


def test_a_claim_left_by_a_dead_request_is_released_only_when_stale(monkeypatch):
    from datetime import datetime, timedelta, timezone

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                          "company_info": {"company_name": "A Motors"}}})
        sid = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]
        claim = lambda minutes: db.submissions.update_one({"id": sid}, {"$set": {  # noqa: E731
            "retracted": True, "resubmit_in_progress": "never-saved",
            "retracted_at": (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()}})
        await claim(1)
        busy = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)
        assert busy.status_code == 409 and "already being saved" in busy.text
        await claim(60)
        saved = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)
        assert saved.status_code == 200, saved.text
        assert await db.submissions.count_documents({"replaces_id": sid}) == 1

    run(monkeypatch, scenario)


# ----------------------------------------------------------------------------- second review of PR 1119: stock

async def _stocked_car(api, db, a, number):
    """A car of dealership A moved into stock through the stock endpoint; returns the car's and the stock row's ids."""
    await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {
        "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
    sid = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]
    offer = await api.patch(f"/api/submissions/{sid}/deal", headers=a, json={"dealer_offer_zar": 90000})
    assert offer.status_code == 200, offer.text
    moved = await api.post(f"/api/submissions/{sid}/transfer-to-stock", headers=a,
                           json={"stock_number": number, "target_sell_price_zar": 150000})
    assert moved.status_code == 200, moved.text
    return sid, moved.json()["id"]


def test_a_stock_sale_takes_a_real_date_only(monkeypatch):
    """Review (#1499). Any text was stored as a stock car's sale date."""
    async def scenario(api, tokens, db):
        a, out = auth(tokens["a"]), []
        _, stock_id = await _stocked_car(api, db, a, "S9")
        await db.stock_items.update_one({"id": stock_id}, {"$set": {"created_at": "2026-12-01T00:00:00+00:00"}})
        for typed in ("last week", "2026-13-45", "0001-01-01T00:00:00+14:00", "2026-12-11", "2026-12-11T01:00:00+02:00", "2026-12-11T01:00:00Z",
                      "2026-12-11T01:00:00"):
            r = await api.post(f"/api/stock/{stock_id}/mark-sold", headers=a, json={"sale_price_zar": 160000, "sold_at": typed})
            row = await db.stock_items.find_one({"id": stock_id})
            out.append((r.status_code, row.get("sold_at"), row.get("days_to_sell") if row.get("sold") else None))
            await db.stock_items.update_one({"id": stock_id}, {"$set": {"sold": False, "sold_at": None}})
        return out

    assert run(monkeypatch, scenario) == [(400, None, None)] * 3 + [
        (200, "2026-12-11T00:00:00+00:00", 10), (200, "2026-12-10T23:00:00+00:00", 9), (200, "2026-12-11T01:00:00+00:00", 10),
        (200, "2026-12-11T01:00:00+00:00", 10)]


def test_every_stock_event_names_the_cars_dealership(monkeypatch):
    """Review (#1499). Moving a car out of stock and selling it left the dealership out of the trail's named events."""
    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        a = auth(tokens["a"])
        sid, _ = await _stocked_car(api, db, a, "S7")
        assert (await api.post(f"/api/submissions/{sid}/untransfer-from-stock", headers=a)).status_code == 200
        _, stock_id = await _stocked_car(api, db, a, "S8")
        assert (await api.post(f"/api/stock/{stock_id}/mark-sold", headers=a, json={"sale_price_zar": 160000})).status_code == 200
        rows = await db.audit_events.find({"event": {"$in": ["stock.transferred", "stock.returned", "stock.sold"]}}, {"_id": 0}).to_list(None)
        return {(r["event"], r.get("dealership_id")) for r in rows}

    assert run(monkeypatch, scenario) == {("stock.transferred", "DA"), ("stock.returned", "DA"), ("stock.sold", "DA")}


def test_stock_writes_wait_for_an_edit_and_a_sold_car_is_never_trashed(monkeypatch):
    """Sale, untransfer and transfer take the car's lock and refuse a car being saved as a new version; a sale that
    lands before the edit's final step stops the edit; a sale and an edit run together never both succeed."""
    import asyncio
    from routes import submissions

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sold = {"sale_price_zar": 160000}

        # During the claim the stock endpoints refuse; the edit then trashes the unsold row, and a later sale finds none.
        sid, stock_id = await _stocked_car(api, db, a, "S1")
        valued = submissions._valued
        during = {}

        async def meanwhile(doc, quote_id, current):
            during["sell"] = await api.post(f"/api/stock/{stock_id}/mark-sold", headers=a, json=sold)
            during["back"] = await api.post(f"/api/submissions/{sid}/untransfer-from-stock", headers=a)
            return await valued(doc, quote_id, current)

        monkeypatch.setattr(submissions, "_valued", meanwhile)
        saved = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)
        monkeypatch.setattr(submissions, "_valued", valued)
        assert saved.status_code == 200, saved.text
        assert all(during[k].status_code == 409 and "new version" in during[k].text for k in ("sell", "back")), \
            {k: (r.status_code, r.text) for k, r in during.items()}
        # A car that is being saved as a new version (or was replaced) isn't moved into stock either.
        assert (await api.post(f"/api/submissions/{sid}/transfer-to-stock", headers=a,
                               json={"stock_number": "S9", "target_sell_price_zar": 1})).status_code == 409
        assert await db.stock_items.find_one({"id": stock_id}) is None
        old = await db.submissions.find_one({"id": sid})
        assert not old.get("stock_item_id") and old["retracted"]
        assert (await api.post(f"/api/stock/{stock_id}/mark-sold", headers=a, json=sold)).status_code == 404

        # A sale that committed before the edit's final step: the edit stops and the sold row stays.
        sid2, stock2 = await _stocked_car(api, db, a, "S2")

        async def sold_first(doc, quote_id, current):
            await db.stock_items.update_one({"id": stock2}, {"$set": {"sold": True}})
            return await valued(doc, quote_id, current)

        monkeypatch.setattr(submissions, "_valued", sold_first)
        refused = await api.post(f"/api/submissions/{sid2}/resubmit", headers=a, json=CAR)
        monkeypatch.setattr(submissions, "_valued", valued)
        assert refused.status_code == 409 and "sold from stock" in refused.text
        assert (await db.stock_items.find_one({"id": stock2}))["sold"] is True
        car = await db.submissions.find_one({"id": sid2})
        assert car["stock_item_id"] == stock2 and not car.get("retracted") and not car.get("resubmit_in_progress")
        assert await db.submissions.count_documents({"replaces_id": sid2}) == 0

        # The real sale endpoint and the edit at the same time: exactly one wins, and a sold row is never trashed.
        sid3, stock3 = await _stocked_car(api, db, a, "S3")
        sale, edit = await asyncio.gather(api.post(f"/api/stock/{stock3}/mark-sold", headers=a, json=sold),
                                          api.post(f"/api/submissions/{sid3}/resubmit", headers=a, json=CAR))
        row = await db.stock_items.find_one({"id": stock3})
        if sale.status_code == 200:
            assert edit.status_code == 409, edit.text
            assert row["sold"] is True and await db.submissions.count_documents({"replaces_id": sid3}) == 0
        else:
            assert sale.status_code in (404, 409) and edit.status_code == 200, (sale.text, edit.text)
            assert row is None

    run(monkeypatch, scenario)


def test_a_failure_after_the_stock_row_is_trashed_keeps_the_row_and_the_link(monkeypatch):
    import trash

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sid, stock_id = await _stocked_car(api, db, a, "S4")
        move = trash.move_to_trash

        async def fail_after(db_, collection, flt, **kwargs):
            entry = await move(db_, collection, flt, **kwargs)
            if kwargs.get("reason", "").startswith("Vehicle re-submitted"):
                raise RuntimeError("injected failure")
            return entry

        monkeypatch.setattr(trash, "move_to_trash", fail_after)
        failed = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)
        assert failed.status_code == 500
        assert (await db.stock_items.find_one({"id": stock_id}))["sold"] is False
        car = await db.submissions.find_one({"id": sid})
        assert car["stock_item_id"] == stock_id and not car.get("retracted") and not car.get("resubmit_in_progress")
        assert await db.submissions.count_documents({"replaces_id": sid}) == 0
        assert await db[trash.TRASH].count_documents({"entity_id": stock_id}) == 0

        monkeypatch.setattr(trash, "move_to_trash", move)
        saved = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json=CAR)
        assert saved.status_code == 200, saved.text
        assert await db.stock_items.find_one({"id": stock_id}) is None
        assert await db[trash.TRASH].count_documents({"entity_id": stock_id}) == 1

    run(monkeypatch, scenario)


def test_stock_checks_run_again_under_the_lock(monkeypatch):
    """#1137: what a transfer or edit checked before the lock is checked again under it, so a change committed while
    the request waited (rights removed, offer cleared, stock number taken) is seen. A null link counts as none."""
    import contextlib
    from routes import stock

    real_guard = stock.write_guard
    meanwhile = {"do": None}

    @contextlib.asynccontextmanager
    async def guard_after_change(dealership_id, current):
        if meanwhile["do"]:
            await meanwhile["do"]()  # committed while this request waited for the lock
        async with real_guard(dealership_id, current):
            yield

    monkeypatch.setattr(stock, "write_guard", guard_after_change)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        _, kept = await _stocked_car(api, db, a, "K1")

        async def fresh_car():
            sid = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]
            offer = await api.patch(f"/api/submissions/{sid}/deal", headers=a, json={"dealer_offer_zar": 90000})
            assert offer.status_code == 200, offer.text
            return sid

        async def move(sid, number):
            moved = await api.post(f"/api/submissions/{sid}/transfer-to-stock", headers=a,
                                   json={"stock_number": number, "target_sell_price_zar": 1})
            meanwhile["do"] = None
            return moved.status_code

        out = {}
        sid = await fresh_car()
        meanwhile["do"] = lambda: db.users.update_one({"id": "ua"}, {"$set": {"is_manager": False, "is_pricing_agent": False}})
        out["rights removed"] = await move(sid, "N1")
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        meanwhile["do"] = lambda: db.submissions.update_one({"id": sid}, {"$set": {"deal.dealer_offer_zar": None, "priced_at": None,
                                                                                   "dealer_offer_zar": None}})
        out["offer cleared"] = await move(sid, "N2")
        sid2 = await fresh_car()
        meanwhile["do"] = lambda: db.stock_items.insert_one({"id": "other", "dealership_id": "DA", "stock_number": "N3",
                                                             "sold": False, "submission_id": "elsewhere"})
        out["number taken"] = await move(sid2, "N3")
        await db.submissions.update_one({"id": sid2}, {"$set": {"stock_item_id": None}})
        out["null link"] = await move(sid2, "N4")
        meanwhile["do"] = lambda: db.stock_items.update_one({"id": "other"}, {"$set": {"stock_number": "N5"}})
        out["edit to a taken number"] = (await api.patch(f"/api/stock/{kept}", headers=a, json={"stock_number": "N5"})).status_code
        # The stock row is built from the locked read: an offer raised and a detail corrected meanwhile are stored.
        sid3 = await fresh_car()
        meanwhile["do"] = lambda: db.submissions.update_one({"id": sid3}, {"$set": {
            "deal.dealer_offer_zar": 100000, "dealer_offer_zar": 100000, "mileage": 4321}})
        out["offer raised"] = await move(sid3, "N6")
        row = await db.stock_items.find_one({"submission_id": sid3}, {"_id": 0, "my_offer_price_zar": 1, "mileage": 1})
        out["stored"] = (row["my_offer_price_zar"], row["mileage"])
        sid4 = await fresh_car()
        meanwhile["do"] = lambda: db.submissions.update_one({"id": sid4}, {"$set": {"dealership_id": "DB"}})
        out["moved dealership"] = await move(sid4, "N7")
        meanwhile["do"] = None
        out["rows"] = await db.stock_items.count_documents({"dealership_id": "DA"})
        return out

    out = run(monkeypatch, scenario)
    assert out == {"rights removed": 403, "offer cleared": 400, "number taken": 409, "null link": 200,
                   "edit to a taken number": 409, "offer raised": 200, "stored": (100000, 4321),
                   "moved dealership": 409, "rows": 4}, out


# ----------------------------------------------------------------------------- the car's paid reports (#1499)

VIN = "WVWZZZ6RZEY000001"
GUID = "11111111-1111-4111-8111-111111111111"


async def _car_with_reports(api, db, a, **fields):
    """A car of dealership A with every kind of paid report on it, the ownership report still on its way."""
    await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {
        "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
    sid = (await api.post("/api/submissions", headers=a, json={**CAR, "vin": VIN})).json()["id"]
    await db.submissions.update_one({"id": sid}, {"$set": {
        "outvin_spec": {"status": "ok", "options": [{"code": "S1"}]},
        "tyre_estimate": {"total_zar": 9000}, "tyre_estimate_at": RECENT,
        "reports.kredo_vin_history": {"fetched_at": RECENT, "result": {"claim_count": 0, "claims": []}},
        "reports.kredo_cartrust": {"status": "pending", "ordered_at": RECENT, "ordered_by_id": "ua", "ordered_by_role": "dealer",
                                   "sections": ["finance", "ownership"], "vin": VIN, "ack": {"client_guid": GUID}},
        "trust_report_sections": ["spec"], **fields}})
    await db.report_orders.insert_many([
        {"id": "o-spec", "submission_id": sid, "type": "outvin_spec", "status": "delivered", "ordered_at": RECENT,
         "dealer_id": "ua", "result_data": {"status": "ok"}},
        {"id": "o-acc", "submission_id": sid, "type": "kredo_vin_history", "status": "delivered", "ordered_at": RECENT,
         "dealer_id": "ua", "result_data": {"claims": []}}])
    return sid


def test_an_edit_moves_the_paid_reports_with_the_car(monkeypatch):
    """S4: they stayed on the hidden old version. They move with the new version, once, also through a second edit; the
    ownership report still on its way arrives on the newest version; what is charged once per car keeps its key."""
    from billing import capture, config
    from core import trust_sections
    from routes import cartrust, report_ai
    charged = []

    async def record(key, item, *args, **kw):
        charged.append(key)
        return True

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sid = await _car_with_reports(api, db, a)
        await report_ai.request(sid, {"id": "ua", "role": "dealer"})
        monkeypatch.setattr(config, "enabled", lambda: True)
        monkeypatch.setattr(capture, "record", record)
        first = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json={**CAR, "vin": VIN, "colour": "Red"})
        assert first.status_code == 200, first.text
        assert first.json()["reports_left"] == [] and "reports" not in first.json()["submission"]
        second = await api.post(f"/api/submissions/{first.json()['id']}/resubmit", headers=a,
                                json={**CAR, "vin": VIN.lower(), "colour": "Blue"})
        assert second.status_code == 200, second.text
        new_id = second.json()["id"]

        # The supplier's report comes only now: its order's reference finds the newest version.
        async def fetched(ref, url):
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5, "content_type": "application/pdf"}, None
        monkeypatch.setattr(cartrust, "_fetch_report", fetched)
        answer = await cartrust._apply_callback({"client_guid": GUID, "vin": VIN, "report_url": "https://x/r.pdf",
                                                 "status": "completed"}, await cartrust._claim_delivery(b"{}", "1"), None)
        cars = {c["id"]: c for c in await db.submissions.find({"dealership_id": "DA"}, {"_id": 0}).to_list(None)}
        sections = (await api.get(f"/api/submissions/{new_id}/trust-report/sections", headers=a)).json()["sections"]
        return (sid, first.json()["id"], new_id, cars, answer, {s["code"]: s["state"] for s in sections},
                await db.report_orders.find({}, {"_id": 0}).to_list(None),
                await db.report_ai_jobs.find({}, {"_id": 0}).to_list(None),
                [trust_sections.has(c, cars[new_id], []) for c in ("spec", "ownership")])

    sid, middle, new_id, cars, answer, states, orders, jobs, has = run(monkeypatch, scenario)
    for old in (cars[sid], cars[middle]):
        assert not old.get("reports") and not old.get("outvin_spec") and not old.get("tyre_estimate"), old
        assert old["retracted"] is True and old["trust_report_sections"] == []
    new = cars[new_id]
    assert new["outvin_spec"]["options"] == [{"code": "S1"}] and new["tyre_estimate"] == {"total_zar": 9000}
    assert new["reports"]["kredo_vin_history"]["result"]["claims"] == []
    assert new["trust_report_sections"] == ["spec"] and new["report_car_id"] == sid
    assert answer["matched"] and new["reports"]["kredo_cartrust"]["status"] == "completed", answer
    assert {o["submission_id"] for o in orders} == {new_id} and len(orders) == 2
    assert [(j["id"], j["submission_id"], j["status"]) for j in jobs] == [(f"{new_id}:picked", new_id, "pending")]
    assert has == [True, True] and states["accident"] == states["spec"] == states["ownership"] == "included"
    assert charged == [f"report:{GUID}"]  # the ownership report, delivered once; the others were charged before


def test_what_is_charged_once_per_car_is_charged_once_across_its_versions(monkeypatch):
    from billing import capture, config
    from core import trust_sections
    charged = []

    async def record(key, item, dealership_id, actor):
        charged.append(key)
        return True

    async def scenario(api, tokens, db):
        monkeypatch.setattr(config, "enabled", lambda: True)
        monkeypatch.setattr(capture, "record", record)
        for car in ({"id": "v2", "report_car_id": "v1", "dealership_id": "DA"}, {"id": "other", "dealership_id": "DA"}):
            await trust_sections.charge("tyres", car, {"id": "ua"})
        await db.submissions.insert_one({"id": "v2", "report_car_id": "v1", "dealership_id": "DA", "reports": {"kredo_cartrust": {
            "status": "completed", "sections": ["finance"], "ownership_summary": {"timeline": [{"role": "title_holder"}]}}}})
        assert await trust_sections.charge_finance("v2")

    run(monkeypatch, scenario)
    assert charged == ["tyres:v1", "tyres:other", "finance:v1"]


def test_a_repeated_edit_is_answered_as_the_first_time_about_its_reports(monkeypatch):
    """The answer to an edit can be lost (#1499): the app sends it again. The stored reports the car carries are never in
    either answer, and the dealer is told again which ones stayed with the old VIN."""
    from core import report_carry

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        for key, vin, left in (("same", VIN, []),
                               ("other", "WVWZZZ6RZEY000002", ["Accident", "Ownership", "Spec data", "Finance history"])):
            sid = await _car_with_reports(api, db, a)
            answers = [await api.post(f"/api/submissions/{sid}/resubmit", headers={**a, "Idempotency-Key": key},
                                      json={**CAR, "vin": vin, "colour": "Red"}) for _ in range(2)]
            first, again = [r.json() for r in answers]
            assert [r.status_code for r in answers] == [200, 200] and again["duplicate"] is True, answers[1].text
            assert first["id"] == again["id"] and first["reports_left"] == again["reports_left"] == left
            assert again["submission"].keys() - first["submission"].keys() <= {"list_until"}  # worked out on saving
            assert not set(report_carry.FIELDS) & again["submission"].keys()
            stored = await db.submissions.find_one({"id": first["id"]}, {"_id": 0, "outvin_spec": 1})
            assert bool(stored) is (key == "same")  # kept on the car, only not sent
            await db.report_orders.delete_many({})

    run(monkeypatch, scenario)


def test_an_edit_that_changes_the_vin_leaves_the_reports_and_says_which(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sid = await _car_with_reports(api, db, a)
        saved = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json={**CAR, "vin": "WVWZZZ6RZEY000002"})
        assert saved.status_code == 200, saved.text
        new = await db.submissions.find_one({"id": saved.json()["id"]}, {"_id": 0})
        old = await db.submissions.find_one({"id": sid}, {"_id": 0})
        assert saved.json()["reports_left"] == ["Accident", "Ownership", "Spec data", "Finance history"]
        assert not new.get("reports") and not new.get("outvin_spec") and not new.get("report_car_id")
        assert old["reports"]["kredo_cartrust"]["status"] == "pending" and old["outvin_spec"]
        assert await db.report_orders.count_documents({"submission_id": sid}) == 2
    run(monkeypatch, scenario)


def test_an_edit_waits_for_a_report_being_fetched_and_the_old_version_orders_nothing(monkeypatch):
    """A supplier's answer on its way would be stored on the replaced version. Nothing is saved and the car stays open;
    a call that was cut off long ago holds nothing. Once replaced, a version orders no report."""
    import time
    from datetime import datetime, timedelta, timezone
    from routes import cartrust, kredo_vin_history, report_ai, submission_ai

    class Supplier:
        def __getattr__(self, name):
            raise AssertionError(f"a supplier was called: {name}")

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        sid = await _car_with_reports(api, db, a)
        now = datetime.now(timezone.utc)
        long_ago = (now - timedelta(minutes=11)).isoformat()
        edit = lambda sub, vin=VIN: api.post(f"/api/submissions/{sub}/resubmit", headers=a, json={**CAR, "vin": vin})  # noqa: E731

        async def held(collection, row, stale):
            await db[collection].insert_one({"_id": row["id"], **row})
            refused = await edit(sid)
            assert refused.status_code == 423 and "being fetched" in refused.text, (collection, refused.text)
            car = await db.submissions.find_one({"id": sid})
            assert not car.get("retracted") and not car.get("resubmit_in_progress")
            assert await db.submissions.count_documents({"replaces_id": sid}) == 0
            await db[collection].update_one({"id": row["id"]}, {"$set": stale})

        await held("report_orders", {"id": "o-svc", "submission_id": sid, "type": "landrover_osh", "status": "processing",
                                     "ordered_at": now.isoformat()}, {"ordered_at": long_ago})
        await held("ai_result_claims", {"id": f"{sid}:kredo_vin_history", "token": "t", "until": time.time() + 60},
                   {"until": time.time() - 1})
        await held("report_ai_jobs", {"id": f"{sid}:picked", "submission_id": sid, "status": "pending", "client_guid": None,
                                      "ordered_by_id": "ua", "next_at": now.isoformat(),
                                      "lease_until": (now + timedelta(minutes=5)).isoformat()}, {"lease_until": long_ago})
        p = "reports.kredo_cartrust."
        await db.submissions.update_one({"id": sid}, {"$set": {p + "status": "ordering", p + "dispatched_at": now.isoformat()}})
        assert (await edit(sid)).status_code == 423
        await db.submissions.update_one({"id": sid}, {"$set": {p + "reconcile": {"at": now.isoformat()}}})

        saved = await edit(sid)
        assert saved.status_code == 200, saved.text
        new = await db.submissions.find_one({"id": saved.json()["id"]})
        assert new["reports"]["kredo_cartrust"]["reconcile"] and new["report_car_id"] == sid  # staff's mark moves too

        monkeypatch.setattr(cartrust, "get_kredo_client", Supplier)
        monkeypatch.setattr(kredo_vin_history, "get_kredo_client", Supplier)
        monkeypatch.setattr(submission_ai, "_tyre_estimate", None)
        ordered = [
            await api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": sid}),
            await api.post("/api/kredo/vin-history", headers=a, json={"submission_id": sid, "vin": VIN}),
            await api.post(f"/api/submissions/{sid}/trust-report/sections", headers=a, json={"sections": ["accident"]})]
        await db.submissions.update_one({"id": sid}, {"$set": {"make_name": "LAND ROVER"}})
        ordered.append(await api.post(f"/api/submissions/{sid}/reports", headers=a, json={"type": "landrover_osh"}))
        assert [(r.status_code, "new version" in r.text) for r in ordered] == [(409, True)] * 4, [r.text for r in ordered]
        assert await db.report_orders.count_documents({"submission_id": sid}) == 0
        await report_ai.request(sid, {"id": "ua", "role": "dealer"})  # as one that slipped in beside the edit
        await db.report_ai_jobs.delete_one({"id": f"{new['id']}:picked"})
        assert await report_ai.drain() == 0
        assert "409" in (await db.report_ai_jobs.find_one({"id": f"{sid}:picked"}))["last_error"]
    run(monkeypatch, scenario)


def test_an_edited_car_meets_the_saved_searches_again_and_nobody_is_alerted_twice(monkeypatch):
    """Question 4, decided for #1499: an edited car went through no saved search, so a corrected mileage or colour never
    reached the dealers looking for it. Now it does, once for each dealer and car, whatever the version."""
    from core import notify_outbox, saved_searches
    import push_direct
    sent: list = []

    async def push(_db, users, data, **_k):
        sent.append((users[0], data["action_url"]))
    monkeypatch.setattr(push_direct, "send", push)
    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # delivery is driven by settle() below

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {
            "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
        for who in ("early", "late", "covering"):  # three dealers of another dealership
            await db.users.insert_one({**(await db.users.find_one({"id": "ub"}, {"_id": 0})), "id": who,
                                       "email": f"{who}@x.co.za", "is_cover_agent": True})
            await db.saved_searches.insert_one({
                "id": f"s-{who}", "user_id": who, "name": "Any", "channels": ["Push"], "alerts": True,
                "filters": {} if who == "early" else {"q": "highline"}})

        async def settle():
            for _ in range(4):
                await notify_outbox.drain()

        async def edit(sid, **change):
            token = {}
            if await db.cover_offers.count_documents({"submission_id": sid, "status": "active"}):
                asked = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, json={**CAR, **change})
                token = {"confirm_covers": asked.json()["detail"]["token"]}
            r = await api.post(f"/api/submissions/{sid}/resubmit", headers=a, params=token, json={**CAR, **change})
            assert r.status_code == 200, r.text
            return r.json()["id"]

        first = (await api.post("/api/submissions", headers=a, json=CAR)).json()["id"]
        await settle()
        new = list(sent)
        await db.cover_offers.insert_one({"id": "c1", "submission_id": first, "status": "active", "price_zar": 100000,
                                          "created_at": RECENT, "agent_user_id": "covering", "agent_dealership_id": "DB"})
        second = await edit(first, derivative="1.0 TSI Highline")  # it now matches what "late" is looking for
        await settle()
        told = [x for x in sent[len(new):] if x[0] != "covering"]
        # "early" adds a channel: still the same car, so still nothing.
        await db.saved_searches.update_one({"id": "s-early"}, {"$set": {"channels": ["Push", "Email"]}})
        third = await edit(second, derivative="1.0 TSI Highline", colour="Red")
        before = len(sent)
        await settle()
        again = sent[before:]
        alerts = await db.alerts.find({"kind": "match"}, {"_id": 0, "user_id": 1, "action_url": 1}).to_list(None)
        mails = await db.notify_outbox.count_documents({"channel": "search_email"})

        # Edited while its message was still waiting to go: that message goes out, about the car as it is now.
        await db.users.insert_one({**(await db.users.find_one({"id": "ub"}, {"_id": 0})), "id": "slow",
                                   "email": "slow@x.co.za", "is_cover_agent": True})
        await db.saved_searches.insert_one({"id": "s-slow", "user_id": "slow", "name": "Any", "channels": ["Push"],
                                            "alerts": True, "filters": {}})
        await saved_searches.queue_alerts(third)
        await db.submissions.update_one({"id": third}, {"$set": {"retracted": True, "resubmit_in_progress": "x"}})
        try:  # and while the edit is being saved, it waits
            await saved_searches._deliver("push", "slow", {"sub_id": third, "dealership_id": "DB"})
            raise AssertionError("sent about a car being edited")
        except notify_outbox.Retry:
            pass
        await db.submissions.update_one({"id": third}, {"$set": {"retracted": False}, "$unset": {"resubmit_in_progress": ""}})
        fourth = await edit(third, derivative="1.0 TSI Highline", colour="Blue")
        before = len(sent)
        await settle()
        return first, second, third, fourth, new, told, again, alerts, mails, sent[before:]

    first, second, third, fourth, new, told, again, alerts, mails, waiting = run(monkeypatch, scenario)
    assert new == [("early", f"/cover/{first}")]
    assert told == [("late", f"/cover/{second}")]       # the new match only; "early" knows this car
    assert again == [] and mails == 0
    assert sorted((x["user_id"], x["action_url"]) for x in alerts) == [  # one alert each, and it opens the car as it is
        ("early", f"/cover/{third}"), ("late", f"/cover/{third}")]
    assert waiting == [("slow", f"/cover/{fourth}")]


def test_an_accident_report_that_couldnt_be_saved_moves_with_the_car_or_stays_with_its_vin(monkeypatch):
    """#1499: the answer already paid for is kept with the car's orders. The new version's order uses it, once; with
    another VIN it stays behind, and the new version's order is a lookup of its own."""
    from billing import capture
    from routes import kredo_vin_history
    calls, charged = [], []
    saving = {"fails": True}

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            return {"claim-history": {"result": {"claim": [{"@id": "1"}]}}}

    async def charge(kind, key, *args):
        if saving["fails"]:
            raise ConnectionError("database hiccup")
        charged.append(key)
        return True
    monkeypatch.setattr(kredo_vin_history, "get_kredo_client", Supplier)
    monkeypatch.setattr(capture, "report", charge)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {
            "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})
        ask = lambda sub: api.post("/api/kredo/vin-history", headers=a, json={"submission_id": sub})  # noqa: E731
        edit = lambda sub, vin: api.post(f"/api/submissions/{sub}/resubmit", headers=a, json={**CAR, "vin": vin})  # noqa: E731
        sid = (await api.post("/api/submissions", headers=a, json={**CAR, "vin": VIN})).json()["id"]
        assert (await ask(sid)).status_code == 503
        other = await edit(sid, "WVWZZZ6RZEY000002")
        assert other.status_code == 200 and other.json()["reports_left"] == [], other.text
        assert (await db.report_orders.find_one({"submission_id": sid}))["answer"]["vin"] == VIN
        saving["fails"] = False
        assert (await ask(other.json()["id"])).status_code == 200
        assert calls == [VIN, "WVWZZZ6RZEY000002"]

        saving["fails"] = True
        sid = (await api.post("/api/submissions", headers=a, json={**CAR, "vin": "WVWZZZ6RZEY000003"})).json()["id"]
        assert (await ask(sid)).status_code == 503
        new = (await edit(sid, "WVWZZZ6RZEY000003")).json()["id"]
        saving["fails"] = False
        done = await ask(new)
        assert done.status_code == 200 and calls == [VIN, "WVWZZZ6RZEY000002", "WVWZZZ6RZEY000003"], (done.text, calls)
        rows = await db.report_orders.find({"submission_id": {"$in": [sid, new]}}, {"_id": 0}).to_list(None)
        assert [(r["submission_id"], r["status"], "answer" in r) for r in rows] == [(new, "delivered", False)]
        assert len(charged) == 2 and charged[1] == rows[0]["id"]
    run(monkeypatch, scenario)
