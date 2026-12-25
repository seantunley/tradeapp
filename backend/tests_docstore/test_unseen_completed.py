"""#1533: a car loaded "Vehicle unseen" gets its recon, service history and condition once its deal is done: on the same
record, once, with no new valuation; everyone who can open the car then sees them, and its covering dealers are told."""
import base64

import docstore
import pytest

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_lifecycle import CAR
from test_panel_photos import _jpeg, _ready

SEEN = {"revision": 0, "overall_condition": "Good", "mechanical_condition": 9, "cosmetic_condition": 6,
        "interior_condition": 9, "history_condition": 9, "service_history": "Full Service History with Agents",
        "last_service_date": "2026-06-01", "last_service_mileage": 45000, "maintenance_plan_status": "active",
        "factory_warranty_status": "expired", "paint_evidence": True, "paint_quality": "Fair", "accident_damage": False,
        "accident_damage_types": ["Structural"],  # left over from a Yes: not kept with a No, as on Submit
        "marked_panels": [{"panel": "bonnet", "state": "Dents", "recon_zar": 1200}]}


def cover(cid, user, dealership, **over):
    return {"id": cid, "submission_id": "sub-b", "agent_user_id": user, "agent_dealership_id": dealership,
            "price_zar": 100000, "status": "active", "created_at": RECENT, "updated_at": RECENT, **over}


def test_an_unseen_car_is_completed_once_after_its_deal(monkeypatch):
    async def scenario(api, tokens, db):
        from core import business_events, cover_view
        from routes import submissions

        await _ready(db)
        owner, other = auth(tokens["a"]), auth(tokens["b"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        sid = (await api.post("/api/submissions", headers=owner, json={**CAR, "extras_fitted": ["Tow bar"]})).json()["id"]
        path = f"/api/submissions/{sid}"
        url = path + "/condition"
        pic = "data:image/jpeg;base64," + base64.b64encode(_jpeg((240, 320))).decode("ascii")
        upload = await api.post("/api/photo-uploads", headers={**owner, "Content-Type": "image/jpeg"}, content=_jpeg((480, 360)))
        ref = upload.json()["ref"]
        body = {**SEEN, "panel_photos": {"bonnet": pic},
                "reconditioning_items": [{"category": "Tyres", "label": "Tyres", "area": "Front pair", "amount_zar": 3000,
                                          "photos": ["upload://" + ref.split(":")[1]]}]}

        async def complete(who=owner, **over):
            return await api.post(url, headers=who, json={**body, **over})

        early = await complete()
        assert early.status_code == 409 and "deal as done" in early.json()["detail"]
        page = (await api.get(url, headers=owner)).json()
        assert page["can_complete"] is False and page["reference"] and page["dealership_id"] == "DA"
        no_deal = await api.patch(path + "/deal", headers=owner, json={"done": False, "no_deal_reason": "Covers too low"})
        assert no_deal.status_code == 200, no_deal.text
        assert (await complete()).status_code == 409
        done = await api.patch(path + "/deal", headers=owner, json={"done": True, "sold": True, "sale_price_zar": 90000,
                                                                    "buyer": {"kind": "stock"}})
        assert done.status_code == 200, done.text
        assert (await api.get(url, headers=owner)).json()["can_complete"] is True
        before = await db.submissions.find_one({"id": sid}, {"_id": 0})

        # Submit's own rules: every rating, the overall word and the service history are needed; nothing else is taken.
        for bad in ({"overall_condition": None}, {"service_history": None}, {"mechanical_condition": 0}, {"unseen": True},
                    {"price": 1}, {"tu_quote_id": "q"}, {"note": "x" * 1_100_000},  # over 1 MB is read: photos can come with it
                    {"marked_panels": [{"panel": "bonnet", "state": "Torn"}]},
                    {"reconditioning_items": [{"category": "Tyres", "amount_zar": -1}]}):
            assert (await complete(**bad)).status_code == 422, bad
        assert (await complete(who=other)).status_code == 403
        assert (await complete(revision=4)).status_code == 409

        async def never(*args, **kwargs):
            raise AssertionError("completing a car never values it")

        async def fail(*args, **kwargs):
            raise RuntimeError("audit failure")

        monkeypatch.setattr(submissions, "_valued", never)
        with monkeypatch.context() as patch:
            patch.setattr(business_events, "emit", fail)
            assert (await complete()).status_code == 500
        assert (await db.submissions.find_one({"id": sid}, {"_id": 0})) == before  # nothing half saved, and the photo unused

        saved = await complete()
        assert saved.status_code == 200, saved.text
        assert saved.json()["revision"] == 1 and saved.json()["reconditioning_total_zar"] == 4200
        assert saved.json()["told"] == 0 and (await api.get(url, headers=owner)).json()["can_complete"] is False
        assert (await complete(revision=1)).status_code == 409  # once: a repeat neither saves nor tells anyone again
        car = await db.submissions.find_one({"id": sid}, {"_id": 0})
        changed = {k for k in {*before, *car} if before.get(k) != car.get(k)}
        assert not changed & {"price", "price_history", "status", "deal", "tu_values_trade", "tu_values_retail", "reference",
                              "submitted_at", "created_at", "photos", "thumbnail", "extras_fitted"}, changed
        assert car["unseen"] is False and car["overall_condition"] == "Good" and car["condition"] == 8
        assert car["service_history"].startswith("Full") and car["last_service_mileage"] == 45000
        assert car["paint_quality"] == "Fair" and car["accident_damage_types"] == [] and car["factory_warranty"] is False
        assert [(r["category"], r["amount_zar"]) for r in car["reconditioning_items"]] == [("Tyres", 3000), ("Bodywork", 1200)]
        shared = cover_view.for_cover_agent(car)
        assert shared["unseen"] is False and shared["overall_condition"] == "Good"

        shown = (await api.get(path + "/panel-photos", headers=owner)).json()
        assert not shown["panel_captures"]["bonnet"]["take_on"]  # taken after the car was loaded, and said so
        media = (await api.get(path + "/media?original=1", headers=owner)).json()["media"]
        assert media["reconditioning_items"][0]["photos"][0].startswith("data:image/")

        event = await db[docstore.AUDIT_COLLECTION].find_one({"event": "submission.condition_updated", "entity_id": sid})
        assert event["details"]["loaded_unseen"] is True and event["actor_id"] == "ua"
        assert event["details"]["before"]["unseen"] is True and event["details"]["after"]["overall_condition"] == "Good"

    run(monkeypatch, scenario)


@pytest.mark.parametrize("buyer", ["cover", "stock"])
def test_the_dealers_whose_covers_stood_until_the_deal_are_told_once(monkeypatch, buyer):
    async def scenario(api, tokens, db):
        from core import notify_outbox

        await _ready(db)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.insert_many([
            {"id": uid, "email": f"{uid}@example.com", "role": "dealer", "dealership_id": "DA", "active": uid != "gone"}
            for uid in ("closed", "declined", "cancelled", "gone")])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"unseen": True}})
        await db.cover_offers.insert_many([
            cover("won", "ua", "DA"), cover("lost", "closed", "DA"), cover("left", "gone", "DA"),
            cover("no", "declined", "DA", status="declined"), cover("off", "cancelled", "DA", status="cancelled")])
        owner = auth(tokens["b"])
        choice = {"kind": "stock"} if buyer == "stock" else {
            "kind": "cover", "cover_id": "won", "expected_price_zar": 100000, "expected_version": RECENT}
        done = await api.patch("/api/submissions/sub-b/deal", headers=owner, json={
            "done": True, "sold": True, "sale_price_zar": 100000, "buyer": choice})
        assert done.status_code == 200, done.text
        covers = await db.cover_offers.find({}, {"_id": 0}).sort("id", 1).to_list(None)

        async def seen_by_the_other_dealer():
            page = await api.get("/api/cover/submissions/sub-b", headers=auth(tokens["a"]))
            assert page.status_code == 200, page.text
            car = page.json().get("submission") or page.json()
            return car["unseen"], car.get("overall_condition"), car.get("service_history")

        assert await seen_by_the_other_dealer() == (True, None, None)
        for status, dealers in ((200, 2), (409, None)):
            answer = await api.post("/api/submissions/sub-b/condition", headers=owner, json=SEEN)
            assert answer.status_code == status and answer.json().get("told") == dealers
        assert await seen_by_the_other_dealer() == (False, "Good", "Full Service History with Agents")
        told = await db[notify_outbox.COLL].find({"payload.pref": "cover_completed"}).to_list(None)
        assert sorted(row["to"][0] for row in told) == ["closed", "ua"]
        notice = told[0]["payload"]
        assert notice["title"] == "Vehicle condition added" and notice["action_url"] == "/cover/sub-b"
        assert "2020 VW Polo" in notice["message"] and "The deal has not changed." in notice["message"]
        assert await db.cover_offers.find({}, {"_id": 0}).sort("id", 1).to_list(None) == covers  # no cover moved

    run(monkeypatch, scenario)


def test_a_car_that_was_seen_is_not_completed_again(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"done": True}, "overall_condition": "Fair"}})
        refused = await api.post("/api/submissions/sub-b/condition", headers=auth(tokens["b"]), json=SEEN)
        assert refused.status_code == 409 and "already recorded" in refused.json()["detail"]
        assert (await db.submissions.find_one({"id": "sub-b"}))["overall_condition"] == "Fair"

    run(monkeypatch, scenario)
