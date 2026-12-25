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


def test_the_permanent_trail_leaves_the_position_out():
    import governance
    entries = governance.change_entries("submissions", "insert", [(None, {"id": "s1", "make_name": "VW", "loaded_location": HERE})])
    assert entries and "loaded_location" not in str(entries) and "26.1075" not in str(entries)
