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
