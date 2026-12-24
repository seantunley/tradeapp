"""#1499: the Idempotency-Key of a submit. A repeat gets the first answer; the same key with another car or other details is
never answered as if it had been saved; an edited car's repeat gets the version it already made."""
from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR, PNG

CAR_A = {**CAR, "vin": "WVWZZZ6RZEY000001", "license_number": "AAA 111 GP", "feed_days": None,
         "extras_fitted": ["Tow bar"], "photos": {"front": PNG}}
CAR_B = {**CAR_A, "vin": "WVWZZZ6RZEY000002", "license_number": "BBB 222 GP"}


async def _dealer(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True, "dealer_info": {
        "first_name": "Ann", "last_name": "A", "phone": "0820000000"}, "company_info": {"company_name": "A Motors"}}})


def test_a_repeat_gets_the_first_answer_and_another_car_is_refused(monkeypatch):
    async def scenario(api, tokens, db):
        a = {**auth(tokens["a"]), "Idempotency-Key": "k1"}
        await _dealer(db)
        send = lambda car, headers=a: api.post("/api/submissions", headers=headers, json=car)  # noqa: E731
        first = await send(CAR_A)
        assert first.status_code == 200, first.text
        sid, ref = first.json()["id"], first.json()["submission"]["reference"]

        # The same car once more. How its photos and lookup are named may differ between two tries; the days not sent
        # and the usual 14 are the same.
        for repeat in (CAR_A, {**CAR_A, "photos": {}, "tu_quote_id": "q2", "vin_check_unavailable": True, "feed_days": 14}):
            again = await send(repeat)
            assert again.status_code == 200, again.text
            assert again.json()["duplicate"] is True and again.json()["id"] == sid

        # Another car, as an app from before #1499 sends it after a lost answer: refused with a text that app shows.
        other = await send(CAR_B)
        assert other.status_code == 409, other.text
        detail = other.json()["detail"]
        assert detail["code"] == "already_submitted" and detail["other_vehicle"] is True and detail["reference"] == ref
        assert ref in detail["detail"] and "Saved drafts" in detail["detail"]

        # The same car corrected after the lost answer: the correction is not dropped without a word.
        for change in ({"mileage": 51000}, {"extras_fitted": []}, {"feed_days": 7}, {"vin": "WVWZZZ6RZEY000009"}, {"colour": "Red"}):
            changed = await send({**CAR_A, **change})
            assert changed.status_code == 409, changed.text
            assert changed.json()["detail"]["other_vehicle"] is False
            assert "My Valuations" in changed.json()["detail"]["detail"]
        assert await db.submissions.count_documents({"dealer_id": "ua"}) == 1

        # Its own key saves it; another dealer's key is never read.
        assert (await send(CAR_B, {**a, "Idempotency-Key": "k2"})).json().get("duplicate") is None
        assert await db.submissions.count_documents({"dealer_id": "ua"}) == 2

        # A car saved before #1499 has no mark: answered as then.
        await db.submissions.update_one({"id": sid}, {"$unset": {"idempotency_details": ""}})
        assert (await send(CAR_A)).json()["id"] == sid

    run(monkeypatch, scenario)


def test_an_edit_whose_answer_was_lost_gets_the_version_it_made(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _dealer(db)
        sid = (await api.post("/api/submissions", headers=a, json=CAR_A)).json()["id"]
        await db.cover_offers.insert_one({"id": "one", "submission_id": sid, "created_at": RECENT, "agent_user_id": "ub",
                                          "agent_dealership_id": "DB", "status": "active", "price_zar": 100000})
        edit = lambda car, key="e1", on=sid, **q: api.post(  # noqa: E731
            f"/api/submissions/{on}/resubmit", headers={**a, "Idempotency-Key": key}, params=q, json=car)
        red = {**CAR_A, "colour": "Red"}
        token = (await edit(red)).json()["detail"]["token"]  # nothing saved yet, so the key is still free
        saved = await edit(red, confirm_covers=token)
        assert saved.status_code == 200, saved.text
        version = saved.json()["id"]
        again = await edit(red, confirm_covers=token)
        assert again.status_code == 200, again.text
        assert (again.json()["id"], again.json()["reference"], again.json()["duplicate"]) == (version, saved.json()["reference"], True)
        assert await db.submissions.count_documents({"replaces_id": sid}) == 1
        assert (await db.cover_offers.find_one({"id": "one"}))["status"] == "cancelled"  # once, with the first

        # Changed after the lost answer, or the key sent for another car: said, never answered as saved.
        for r in (await edit({**red, "mileage": 1}), await edit(red, on=version), await edit(red, on="sub-b")):
            assert r.status_code == 409 and r.json()["detail"]["code"] == "already_submitted", r.text
        # Without the key the withdrawn car still can't be edited again, as before.
        assert (await edit(red, key="e2")).status_code == 409

    run(monkeypatch, scenario)


def test_a_repeated_edit_is_compared_with_the_days_the_original_was_listed_for(monkeypatch):
    """An edit that doesn't say how long keeps the original's own days, so those are what its repeat is held against."""
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _dealer(db)
        edit = lambda on, key, **change: api.post(  # noqa: E731
            f"/api/submissions/{on}/resubmit", headers={**a, "Idempotency-Key": key}, json={**CAR_A, "colour": "Red", **change})
        # First sent without the days, then with the original's seven: the same car on the same listing either way.
        for n, first in enumerate(({}, {"feed_days": 7})):
            car = {**CAR_A, "feed_days": 7, "vin": f"WVWZZZ6RZEY00010{n}", "license_number": f"CCC 11{n} GP"}
            own = {"vin": car["vin"], "license_number": car["license_number"]}
            sid = (await api.post("/api/submissions", headers=a, json=car)).json()["id"]
            saved = await edit(sid, f"d{n}", **own, **first)
            assert saved.status_code == 200, saved.text
            version = saved.json()["id"]
            assert (await db.submissions.find_one({"id": version}))["feed_days"] == 7
            for same in ({}, {"feed_days": 7}):
                again = await edit(sid, f"d{n}", **own, **same)
                assert again.status_code == 200, again.text
                assert again.json()["duplicate"] is True and again.json()["id"] == version
            longer = await edit(sid, f"d{n}", **own, feed_days=14)  # a real change: seven days are saved
            assert longer.status_code == 409, longer.text
            assert longer.json()["detail"]["code"] == "already_submitted" and longer.json()["detail"]["id"] == version

    run(monkeypatch, scenario)
