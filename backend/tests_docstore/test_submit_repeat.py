"""#1499: the Idempotency-Key of a submit. A repeat gets the first answer; the same key with another car or other details is
never answered as if it had been saved; an edited car's repeat gets the version it already made."""
import pytest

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


def test_a_car_sent_before_it_had_a_draft_is_known_again_from_that_draft(monkeypatch):
    """Sent at once under the form's create key, the answer lost; the draft is saved after it and the app is closed.
    Opened from that draft, the car comes under the draft's key."""
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _dealer(db)
        send = lambda key, car=CAR_A, who=a: api.post("/api/submissions", headers={**who, "Idempotency-Key": key}, json=car)  # noqa: E731
        first = await send("form-one-key")
        assert first.status_code == 200, first.text
        saved = await api.post("/api/drafts/checkpoint", headers=a, json={"create_key": "form-one-key", "data": {"vin": CAR_A["vin"]}})
        draft = f"draft-{saved.json()['draft']['id']}"
        for key in (draft, "form-one-key"):
            again = await send(key)
            assert again.status_code == 200, again.text
            assert again.json()["duplicate"] is True and again.json()["id"] == first.json()["id"]

        # Another car from the same form is refused under either key, and saved once under the next number of either.
        for key in (draft, "form-one-key"):
            assert (await send(key, CAR_B)).json()["detail"]["other_vehicle"] is True
        second = await send("form-one-key.2", CAR_B)
        assert second.status_code == 200 and not second.json().get("duplicate"), second.text
        assert (await send(f"{draft}.2", CAR_B)).json()["id"] == second.json()["id"]
        assert await db.submissions.count_documents({"dealer_id": "ua"}) == 2

        # Another dealer's form with the same key has another draft, so it is another car.
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True, "dealer_info": {
            "first_name": "Bea", "last_name": "B", "phone": "0820000001"}, "company_info": {"company_name": "B Motors"}}})
        theirs = await send("form-one-key", who=auth(tokens["b"]))
        assert theirs.status_code == 200 and not theirs.json().get("duplicate"), theirs.text

        # A car kept under the key as it was sent, by a server still running beside this one: still known.
        await db.submissions.update_one({"id": first.json()["id"]}, {"$set": {"idempotency_key": "older-app-key"}})
        assert (await send("older-app-key")).json()["id"] == first.json()["id"]

    run(monkeypatch, scenario)


def test_a_car_kept_as_its_form_sent_it_is_known_again_from_its_draft(monkeypatch):
    """The server before this kept a car under the form's create key. Its answer was lost, the draft was saved after it, and
    the app is opened again after the update: the draft's key alone comes. `keep_by_draft` ties the two, once."""
    async def scenario(api, tokens, db):
        from core import save_runs
        from routes import submission_ai as ai
        from services import submission_builder as builder
        from unique_indexes import ensure_unique_indexes
        assert not await ensure_unique_indexes(db, migrate=set())
        a = auth(tokens["a"])
        await _dealer(db)
        send = lambda key, car: api.post("/api/submissions", headers={**a, "Idempotency-Key": key}, json=car)  # noqa: E731
        older = lambda sid, **sets: db.submissions.update_one({"id": sid}, {"$set": sets})  # noqa: E731
        ids = [(await send(f"form-key-{n}", car)).json()["id"] for n, car in enumerate((CAR_A, CAR_B))]
        for n, sid in enumerate(ids):
            await older(sid, idempotency_key=f"form-key-{n}")  # as that server kept them
        car = await db.submissions.find_one({"id": ids[0]})
        await older(ids[0], ad_blurb={"copy": "x", "input_fp": ai._input_fp(car, await ai._reports(car))})
        # The second was already loaded twice. An older one has no mark: its key was never a draft's.
        twice = {**CAR_B, "license_number": "BBB 222 GP"}
        monkeypatch.setattr(builder, "_by_draft", True)  # as a server that looks under the draft's key only
        assert (await send(f"draft-{save_runs.created_id('ua', 'form-key-1')}", twice)).json().get("duplicate") is None
        old = (await send("form-key-2", {**CAR_A, "vin": "WVWZZZ6RZEY000003", "license_number": "CCC 333 GP"})).json()["id"]
        await db.submissions.update_one({"id": old}, {"$set": {"idempotency_key": "form-key-2"}, "$unset": {"idempotency_details": ""}})

        saved = await api.post("/api/drafts/checkpoint", headers=a, json={"create_key": "form-key-0", "data": {"vin": CAR_A["vin"]}})
        draft = f"draft-{saved.json()['draft']['id']}"
        assert await builder.keep_by_draft() == {"cars": 1, "twice": 1}
        again = await send(draft, CAR_A)
        assert again.status_code == 200, again.text
        assert again.json()["duplicate"] is True and again.json()["id"] == ids[0]
        assert (await send("form-key-0", CAR_A)).json()["id"] == ids[0]  # and still under the form's own
        kept = {r["id"]: r["idempotency_key"] async for r in db.submissions.find({"dealer_id": "ua"}, {"id": 1, "idempotency_key": 1})
                if r.get("idempotency_key")}
        assert (kept[ids[0]], kept[ids[1]], kept[old]) == (draft, "form-key-1", "form-key-2")
        car = await db.submissions.find_one({"id": ids[0]})
        assert car["ad_blurb"]["input_fp"] == ai._input_fp(car, await ai._reports(car))  # its advert text isn't made again
        assert (await builder.keep_by_draft())["cars"] == 0

    run(monkeypatch, scenario)


def test_a_car_the_outgoing_server_takes_during_an_update_is_known_from_its_draft(monkeypatch):
    """The server being replaced still takes cars after the first pass of `keep_by_draft`. Until the second one, a car sent
    from its draft is looked for under the form's key too: before anything is prepared, and once more under the
    dealership's lock. When both passes are through, that look is over."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from services import submission_builder as builder
        from unique_indexes import ensure_unique_indexes
        assert not await ensure_unique_indexes(db, migrate=set())
        monkeypatch.setattr(builder, "_by_draft", False)
        a = auth(tokens["a"])
        await _dealer(db)
        cars = lambda: db.submissions.count_documents({"dealer_id": "ua", "idempotency_key": {"$exists": True}})  # noqa: E731
        send = lambda key, car: api.post("/api/submissions", headers={**a, "Idempotency-Key": key}, json=car)  # noqa: E731
        kept_under = lambda sid, key: db.submissions.update_one({"id": sid}, {"$set": {"idempotency_key": key}})  # noqa: E731

        async def draft_of(form, car):
            saved = await api.post("/api/drafts/checkpoint", headers=a, json={"create_key": form, "data": {"vin": car["vin"]}})
            return f"draft-{saved.json()['draft']['id']}"

        assert not (await builder.keep_by_draft())["cars"]  # the first pass
        first = (await send("form-key-0", CAR_A)).json()["id"]
        await kept_under(first, "form-key-0")  # taken by the outgoing server after it
        draft = await draft_of("form-key-0", CAR_A)
        again = await send(draft, CAR_A)
        assert again.status_code == 200 and again.json()["duplicate"] is True and again.json()["id"] == first, again.text
        changed = await send(draft, {**CAR_A, "mileage": CAR_A["mileage"] + 1})
        assert changed.status_code == 409 and changed.json()["detail"]["id"] == first
        assert await cars() == 1

        # The outgoing server's own answer lands while the second try is being prepared.
        second = (await send("form-key-1", CAR_B)).json()["id"]
        await kept_under(second, "draft-not-there-yet")
        draft, stage, landed = await draft_of("form-key-1", CAR_B), photo_store.stage, []

        async def meanwhile(*args, **kwargs):
            landed.append(await kept_under(second, "form-key-1"))
            return await stage(*args, **kwargs)
        monkeypatch.setattr(photo_store, "stage", meanwhile)
        again = await send(draft, CAR_B)
        monkeypatch.setattr(photo_store, "stage", stage)
        assert landed and again.status_code == 200 and again.json()["id"] == second, again.text
        assert await cars() == 2

        assert await builder.keep_by_draft() == {"cars": 2, "twice": 0}  # the second pass, then the row that ends it
        await db.migrations.insert_one({"id": builder.BY_DRAFT})

        async def never(*_args):
            raise AssertionError("no car is left under its form's key")
        monkeypatch.setattr(builder, "_as_sent", never)
        assert (await send(draft, CAR_B)).json()["id"] == second
        other = {**CAR_A, "vin": "WVWZZZ6RZEY000009", "license_number": "DDD 444 GP"}
        assert (await send(await draft_of("form-key-3", other), other)).json().get("duplicate") is None
        assert builder._by_draft and not await builder.older_keys_left()

    run(monkeypatch, scenario)


@pytest.mark.parametrize("second_key", ["its draft's", "its form's"])
def test_the_outgoing_server_saves_the_first_try_only_after_the_second_one_came(monkeypatch, second_key):
    """The other order: the server being replaced is still working on the first try when the second one reaches this
    server, and saves it under the form's key later. The second try waits until that server must have stopped, looks again
    under the dealership's lock, and gets the first try's car. Only the first cars after an update wait."""
    async def scenario(api, tokens, db):
        import asyncio
        import time
        from core import photo_store
        from services import submission_builder as builder
        from unique_indexes import ensure_unique_indexes
        assert not await ensure_unique_indexes(db, migrate=set())
        monkeypatch.setattr(builder, "_by_draft", False)
        monkeypatch.setattr(builder, "_first_car", None)
        a = auth(tokens["a"])
        await _dealer(db)
        send = lambda key, car: api.post("/api/submissions", headers={**a, "Idempotency-Key": key}, json=car)  # noqa: E731
        kept_under = lambda sid, key: db.submissions.update_one({"id": sid}, {"$set": {"idempotency_key": key}})  # noqa: E731

        first = (await send("form-key-0", CAR_A)).json()["id"]
        await kept_under(first, "not-saved-yet")
        saved = await api.post("/api/drafts/checkpoint", headers=a, json={"create_key": "form-key-0", "data": {"vin": CAR_A["vin"]}})
        key = f"draft-{saved.json()['draft']['id']}" if second_key == "its draft's" else "form-key-0"
        monkeypatch.setattr(builder, "outgoing_s", 1.5)
        monkeypatch.setattr(builder, "_first_car", None)
        stored, stage = [], photo_store.stage

        async def staged(*args, **kwargs):
            stored.append(time.monotonic())
            return await stage(*args, **kwargs)
        monkeypatch.setattr(photo_store, "stage", staged)
        second = asyncio.create_task(send(key, CAR_A))
        while builder._first_car is None:  # nothing was found, and it is prepared: now it waits
            await asyncio.sleep(0.02)
        assert not stored and not second.done()
        await kept_under(first, "form-key-0")  # the outgoing server's commit
        again = await second
        assert again.status_code == 200 and again.json()["id"] == first and again.json()["duplicate"] is True, again.text
        assert stored[0] - builder._first_car >= 1.5
        assert await db.submissions.count_documents({"dealer_id": "ua", "idempotency_key": {"$exists": True}}) == 1

        began = time.monotonic()  # that server has stopped: the next car doesn't wait
        assert (await send("form-key-1", CAR_B)).json().get("duplicate") is None
        assert time.monotonic() - began < 1.5

    run(monkeypatch, scenario)
