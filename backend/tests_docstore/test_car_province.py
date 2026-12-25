"""#1558: the province a dealer picks for a car. Other dealers see it, filter by it and get alerts for it; a car without one
keeps its dealership's. The dealership's own province never changes."""
import json

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_submit_repeat import CAR_A, _dealer


def test_the_picked_province_is_kept_and_checked(monkeypatch):
    async def scenario(api, tokens, db):
        await _dealer(db)
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Gauteng"}})
        send = lambda key, **more: api.post("/api/submissions", json={**CAR_A, **more},  # noqa: E731
                                            headers={**auth(tokens["a"]), "Idempotency-Key": key})
        for wrong in ("Atlantis", "western cape", ""):
            assert (await send("bad", province=wrong)).status_code == 422, wrong
        picked = await send("k1", province="Western Cape")
        assert picked.status_code == 200, picked.text
        older_app = await send("k2", vin="WVWZZZ6RZEY000002", license_number="BBB 222 GP")
        assert older_app.status_code == 200, older_app.text

        async def shown(sent):
            assert sent.status_code == 200, sent.text
            got = await api.get(f"/api/submissions/{sent.json()['id']}", headers=auth(tokens["a"]))
            assert got.status_code == 200, got.text
            return got.json()["submission"]["dealership_province"]

        assert await shown(picked) == "Western Cape"
        assert await shown(older_app) == "Gauteng"

        # Edited and sent again: an app that doesn't know the field keeps the car's province; this one can change it.
        async def edit(sent, **more):
            return await api.post(f"/api/submissions/{sent.json()['id']}/resubmit", json={**CAR_A, **more}, headers=auth(tokens["a"]))

        again = await edit(picked)
        assert await shown(again) == "Western Cape"
        moved = await edit(again, province="Limpopo")
        assert await shown(moved) == "Limpopo"
        assert await shown(await edit(moved, province=None)) == "Gauteng"
        assert (await db.dealerships.find_one({"id": "DA"}))["province"] == "Gauteng"

    run(monkeypatch, scenario)


def test_a_repeated_edit_tells_a_province_set_back_from_one_left_out(monkeypatch):
    async def scenario(api, tokens, db):
        await _dealer(db)
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Gauteng"}})
        a = auth(tokens["a"])
        sent = await api.post("/api/submissions", json={**CAR_A, "province": "Limpopo"}, headers=a)

        async def edit(car_id, key, **more):
            return await api.post(f"/api/submissions/{car_id}/resubmit", json={**CAR_A, **more}, headers={**a, "Idempotency-Key": key})

        left_out = await edit(sent.json()["id"], "e1")  # the car keeps Limpopo
        assert left_out.status_code == 200, left_out.text
        assert (await edit(sent.json()["id"], "e1")).json()["id"] == left_out.json()["id"]  # a retry
        refused = await edit(sent.json()["id"], "e1", province=None)  # now asked to set it back: not a retry
        assert refused.status_code == 409, refused.text
        assert (await db.submissions.find_one({"id": left_out.json()["id"]}))["province"] == "Limpopo"

        reset = await edit(left_out.json()["id"], "e2", province=None)
        assert reset.status_code == 200, reset.text
        again = await edit(left_out.json()["id"], "e2", province=None)
        assert again.status_code == 200 and again.json()["duplicate"] is True and again.json()["id"] == reset.json()["id"]
        for changed in ({}, {"province": "Gauteng"}):
            assert (await edit(left_out.json()["id"], "e2", **changed)).status_code == 409, changed
        assert (await db.submissions.find_one({"id": reset.json()["id"]}))["province"] is None

    run(monkeypatch, scenario)


def test_other_dealers_see_and_find_a_car_by_its_own_province(monkeypatch):
    from core.saved_searches import matches

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        await db.submissions.delete_many({})
        car = {"dealership_id": "DB", "status": "pending", "created_at": RECENT, "make_name": "Suzuki"}
        cars = [{**car, "id": "own", "province": "Limpopo"}, {**car, "id": "theirs"}]
        await db.submissions.insert_many(cars)
        a = auth(tokens["a"])

        async def feed(**filters):
            got = await api.get("/api/cover/submissions", headers=a, params={"worklist": 1, "window": 40, "filters": json.dumps(filters)})
            assert got.status_code == 200, got.text
            return got.json()

        everything = await feed()
        assert {s["id"]: s["dealership_province"] for s in everything["submissions"]} == {"own": "Limpopo", "theirs": "Gauteng"}
        assert everything["provinces"] == ["Gauteng", "Limpopo"]
        assert all("province" not in s for s in everything["submissions"])  # one name for it, the one apps know
        for province, expected in (("Limpopo", ["own"]), ("Gauteng", ["theirs"])):
            assert [s["id"] for s in (await feed(prov=province))["submissions"]] == expected
            assert [c["id"] for c in cars if matches(c, {"prov": province}, "Gauteng")] == expected  # saved-search alerts

        # The car's own page, as another dealer opens it from its card.
        for car_id, expected in (("own", "Limpopo"), ("theirs", "Gauteng")):
            page = await api.get(f"/api/cover/submissions/{car_id}", headers=a)
            assert page.status_code == 200, page.text
            assert page.json()["submission"]["dealership_province"] == expected
            assert "province" not in page.json()["submission"]

        # Cover deadlines: a search for the province finds the same car.
        await db.cover_offers.insert_many([{"id": f"o-{c['id']}", "submission_id": c["id"], "agent_user_id": "ua", "agent_dealership_id": "DA",
                                            "price_zar": 1000, "status": "active", "created_at": RECENT, "updated_at": RECENT} for c in cars])
        found = await api.post("/api/cover/deadlines", headers=a, json={"q": "limpopo"})
        assert found.status_code == 200, found.text
        assert [s["id"] for s in found.json()["submissions"]] == ["own"]

    run(monkeypatch, scenario)
