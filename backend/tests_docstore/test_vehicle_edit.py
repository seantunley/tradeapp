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
