"""#1117 (owner, 15 December 2026): a dealer edits a car loaded for cover from My Valuations. The car is loaded again as a
new version, and its active covers are cancelled as a condition change cancels them (#873): confirmed first, each
logged, each covering dealer told once."""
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
