"""#1563 (owner, 25 December 2026): where the device was when a car was loaded. TradeAPP admins see it; no dealer does,
the one who loaded the car included. A missing or broken position never stops a car being loaded."""
from test_api_core import auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR

HERE = {"status": "ok", "lat": -26.107567, "lng": 28.056702, "accuracy_m": 12, "read_at": "2026-12-25T10:00:00Z"}


async def _ready(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                      "company_info": {"company_name": "A Motors"}}})
    await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})


def test_admins_see_where_a_car_was_loaded_and_no_dealer_does(monkeypatch):
    async def scenario(api, tokens, db):
        await _ready(db)
        a, b, admin = (auth(tokens[k]) for k in ("a", "b", "admin"))
        key = {**a, "Idempotency-Key": "k1"}
        first = await api.post("/api/submissions", headers=key, json={**CAR, "loaded_location": HERE})
        assert first.status_code == 200, first.text
        sid = first.json()["id"]
        # A repeat reads the position again: still the same car, not another one.
        repeat = await api.post("/api/submissions", headers=key, json={**CAR, "loaded_location": {**HERE, "lat": -26.2}})
        assert repeat.status_code == 200 and repeat.json()["duplicate"] is True, repeat.text

        seen = (await api.get(f"/api/submissions/{sid}", headers=admin)).json()["submission"]["loaded_location"]
        assert (seen["lat"], seen["lng"], seen["accuracy_m"]) == (HERE["lat"], HERE["lng"], 12)

        answers = [first, repeat]
        for who, paths in ((a, (f"/api/submissions/{sid}", f"/api/submissions/{sid}?light=1&gallery=1&recon_links=1",
                                "/api/submissions/my", "/api/history")),
                           (b, (f"/api/submissions/{sid}", f"/api/cover/submissions/{sid}", "/api/cover/submissions"))):
            for path in paths:
                answers.append(got := await api.get(path, headers=who))
                assert got.status_code == 200, (path, got.text)

        # An edit from somewhere else keeps where the car was loaded.
        edited = await api.post(f"/api/submissions/{sid}/resubmit", headers=a,
                                json={**CAR, "mileage": 51000, "loaded_location": {**HERE, "lat": -33.9}})
        assert edited.status_code == 200, edited.text
        answers.append(edited)
        kept = await db.submissions.find_one({"id": edited.json()["id"]}, {"_id": 0, "loaded_location": 1})
        assert kept["loaded_location"]["lat"] == HERE["lat"]

        for answer in answers:
            assert "loaded_location" not in answer.text and "26.1075" not in answer.text, answer.url

    run(monkeypatch, scenario)


def test_no_position_or_a_broken_one_still_loads_the_car(monkeypatch):
    async def scenario(api, tokens, db):
        await _ready(db)
        for sent, kept in ((None, None), ({"status": "denied"}, "denied"), ({"status": "timeout", "lat": 1, "lng": 1}, "timeout"),
                           ({"status": "ok", "lat": 91, "lng": 0}, None), ({"status": "ok"}, None), ("here", None),
                           ({**HERE, "read_at": "soon"}, None)):
            r = await api.post("/api/submissions", headers=auth(tokens["a"]), json={**CAR, "loaded_location": sent})
            assert r.status_code == 200, (sent, r.text)
            row = await db.submissions.find_one({"id": r.json()["id"]}, {"_id": 0, "loaded_location": 1})
            got = row["loaded_location"]
            assert (got and got["status"]) == kept, sent
            assert not got or got["lat"] is None  # a refusal never carries a position

    run(monkeypatch, scenario)


def test_a_car_sent_from_its_draft_keeps_the_drafts_position(monkeypatch):
    async def scenario(api, tokens, db):
        await _ready(db)
        ann = await db.users.find_one({"id": "ua"}, {"_id": 0, "dealer_info": 1, "company_info": 1})
        await db.users.update_one({"id": "ub"}, {"$set": ann})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        answers = []

        async def save(key, place, draft=None, who=a, **more):
            body = {"create_key": key, "data": {"mileage": str(len(answers))}, **more}
            if place != "none sent":
                body["loaded_location"] = place
            if draft:
                body.update(id=draft["id"], revision=draft["updated_at"])
            answers.append(got := await api.post("/api/drafts/checkpoint", headers=who, json=body))
            assert got.status_code == 200, got.text
            return got.json()["draft"]

        async def sent(key, place, who=a, **car):
            answers.append(got := await api.post("/api/submissions", headers={**who, "Idempotency-Key": key},
                                                 json={**CAR, **car, "loaded_location": place}))
            assert got.status_code == 200, got.text
            row = await db.submissions.find_one({"id": got.json()["id"]}, {"_id": 0, "loaded_location": 1})
            return row["loaded_location"]

        silent, moved = {"status": "timeout"}, {**HERE, "lat": -33.9}
        # Saves without a position, or with only the reason there is none, leave the draft's alone.
        draft = await save("form-one", HERE)
        for nothing in ("none sent", silent, {"status": "denied"}):
            draft = await save("form-one", nothing, draft)
        # No draft answer holds it: opening one, the list, or the older way to save.
        row = f"/api/drafts/{draft['id']}"
        for path in (row, "/api/drafts"):
            answers.append(got := await api.get(path, headers=a))
            assert got.status_code == 200
        for body in ({"id": draft["id"], "data": {}}, {"data": {}, "loaded_location": HERE}):
            answers.append(got := await api.post("/api/drafts", headers=a, json=body))
            assert got.status_code == 200
        for answer in answers:
            assert "loaded_location" not in answer.text and "26.1075" not in answer.text, answer.url

        # Opened again on its last step: the device hasn't answered, so the car has the draft's.
        assert (await sent(f"draft-{draft['id']}", silent))["lat"] == HERE["lat"]
        # Another dealer who names this draft doesn't get it.
        assert (await sent(f"draft-{draft['id']}", silent, who=b))["status"] == "timeout"
        # Finished somewhere else: the first position stays, on the draft and on the car (owner, 28 December 2026).
        other = await save("form-two", HERE)
        other = await save("form-two", moved, other)
        answers.append(got := await api.post("/api/drafts", headers=a, json={"id": other["id"], "data": {}, "loaded_location": moved}))
        assert got.status_code == 200
        assert (await sent("form-two", moved))["lat"] == HERE["lat"]
        # The form took another car: the last one's position is off the draft.
        third = await save("form-three", HERE)
        await save("form-three", None, third)
        assert (await sent("form-three", silent))["status"] == "timeout"
        # The same, but the save that says so never arrived: the app marks what it sends as another car's.
        await save("form-five", HERE)
        assert (await sent("form-five", {**silent, "another_car": True}))["status"] == "timeout"
        fifth = await sent("form-five.2", {**moved, "another_car": True}, vin="WVWZZZ1KZAW000002", license_number="ZZZ999GP")
        assert fifth["lat"] == moved["lat"] and "another_car" not in fifth
        sixth = await save("form-six", HERE)
        await save("form-six", {**moved, "another_car": True}, sixth)
        assert (await sent("form-six", silent))["lat"] == moved["lat"]
        # Sent straight from the form that saved it, before the draft's id is known to it.
        await save("form-four", HERE)
        assert (await sent("form-four", None))["lat"] == HERE["lat"]

        # The trash keeps the draft for good, but not where the dealer was.
        assert (await api.delete(f"/api/drafts/{other['id']}", headers=a)).status_code == 200
        entry = await db.trash.find_one({"entity_id": other["id"]}, {"_id": 0})
        assert entry["bundle"][0]["documents"][0]["id"] == other["id"] and "loaded_location" not in str(entry)
        for got in answers:
            assert "loaded_location" not in got.text and "26.1075" not in got.text, got.url

    run(monkeypatch, scenario)


def test_a_drafts_position_goes_only_to_its_own_car(monkeypatch):
    """Review of #1564: a draft the dealer can't open here gives none, nor does one whose position is another car's."""
    first = {"vin": "AHTFR22G106012345", "license_number": "AAA111GP", "make_name": "Toyota", "model_name": "Hilux"}
    second = {"vin": "WVWZZZ1KZAW123456", "license_number": "BBB222GP", "make_name": "Volkswagen", "model_name": "Golf"}
    far, silent = {**HERE, "lat": -33.9}, {"status": "timeout"}

    async def scenario(api, tokens, db):
        await _ready(db)
        a = auth(tokens["a"])
        answers = []

        async def save(key, place, car, draft=None):
            body = {"create_key": key, "data": car, "loaded_location": place}
            if draft:
                body.update(id=draft["id"], revision=draft["updated_at"])
            answers.append(got := await api.post("/api/drafts/checkpoint", headers=a, json=body))
            assert got.status_code == 200, got.text
            return got.json()["draft"]

        async def sent(key, place, car, **more):
            body = {**CAR, "vin": car["vin"], "license_number": car["license_number"], "make": car["make_name"],
                    "model": car["model_name"], "loaded_location": place, **more}
            answers.append(got := await api.post("/api/submissions", headers={**a, "Idempotency-Key": key}, json=body))
            assert got.status_code == 200, got.text
            row = await db.submissions.find_one({"id": got.json()["id"]}, {"_id": 0, "loaded_location": 1})
            assert "car" not in row["loaded_location"]
            return row["loaded_location"]

        # Recorded for another dealership: opening it answers 404 here, so its position isn't given either.
        away = await save("form-away", HERE, first)
        await db.submission_drafts.update_one({"id": away["id"]}, {"$set": {"recording_dealership_id": "elsewhere"}})
        assert (await api.get(f"/api/drafts/{away['id']}", headers=a)).status_code == 404
        assert (await sent(f"draft-{away['id']}", silent, first))["status"] == "timeout"

        # Two forms on one draft: one gave it to the second car, the other still sends the first.
        shared = await save("form-shared", HERE, first)
        await save("form-shared", {**far, "another_car": True}, second, shared)
        assert (await sent(f"draft-{shared['id']}", silent, first))["status"] == "timeout"

        # The first car's answer was lost: the next one goes out under the numbered key of the same draft.
        await save("form-lost", HERE, first)
        assert (await sent("form-lost", silent, first))["lat"] == HERE["lat"]
        assert (await sent("form-lost.2", far, second))["lat"] == far["lat"]

        # Saved with what is clearly another car, though unmarked: the new position replaces the last car's.
        typed = await save("form-typed", HERE, first)
        await save("form-typed", far, second, typed)
        assert (await sent("form-typed", silent, second))["lat"] == far["lat"]

        # A VIN corrected on the same registration is the same car: the first position stays.
        fixed = {**first, "vin": "AHTFR22G106012346"}
        slip = await save("form-slip", HERE, first)
        await save("form-slip", far, fixed, slip)
        assert (await sent("form-slip", far, fixed))["lat"] == HERE["lat"]
        for got in answers:
            assert "loaded_location" not in got.text and "26.1075" not in got.text, got.url

    run(monkeypatch, scenario)


def test_the_permanent_trail_leaves_the_position_out():
    import governance
    for kept_in in ("submissions", "submission_drafts"):
        entries = governance.change_entries(kept_in, "insert", [(None, {"id": "s1", "make_name": "VW", "loaded_location": HERE})])
        assert entries and "loaded_location" not in str(entries) and "26.1075" not in str(entries)
