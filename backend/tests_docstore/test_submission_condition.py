"""The condition editor's access, media continuity and transactional audit."""
import asyncio
from datetime import datetime, timedelta, timezone

import docstore
import pytest

from test_api_core import RECENT, auth, run, pytestmark

PATH = "/api/submissions/sub-b/condition"
PANEL = {"panel": "bonnet", "state": "Scratches", "additional_states": ["Dents"], "microns": 180}


@pytest.mark.parametrize("mark,field", [
    ({"panel": "bonnet", "state": "Other", "other": "Check description 1", "recon_zar": 300}, "other"),
    ({"panel": "body_other", "state": "Other", "other": "Bonnet: Check description 10"}, "other"),
    ({"panel": "detail_valet", "state": "Required", "note": " CHECK description 2 "}, "note"),
    ({"panel": "detail_other", "state": "Other", "other": "Check description 1"}, "other"),
])
def test_reminders_stay_in_drafts_until_edited_before_submit_or_condition_update(mark, field):
    from models.submission import VehicleSubmission, clean_panels
    from routes.submission_condition import ConditionEdit
    from test_lifecycle import CAR

    assert clean_panels([mark], draft=True)[0][field] == mark[field].strip()
    for model, data in [(VehicleSubmission, {**CAR, "unseen": False, "service_history": "Partial Service History"}),
                        (ConditionEdit, {"revision": 0})]:
        with pytest.raises(ValueError, match="Describe the item"):
            model(**{**data, "marked_panels": [mark]})
        fixed = model(**{**data, "marked_panels": [{**mark, field: "Polish required"}]})
        assert fixed.marked_panels[0][field] == "Polish required"


def test_other_findings_keep_separate_descriptions_costs_and_their_section():
    from core.cover_view import for_cover_agent
    from models.submission import VehicleSubmission, clean_panels, other_parts
    from services.recon_pricing import options_for
    from test_lifecycle import CAR

    marks = [
        {"panel": "body_other", "state": "Other", "other": "Front badge missing", "recon_zar": 1000},
        {"panel": "body_other_2", "state": "Other", "other": "Aerial broken", "recon_zar": 250},
        {"panel": "interior_other", "state": "Other", "other": "Handbrake clip missing", "recon_zar": 1000},
        {"panel": "mechanical_other", "state": "Other", "other": "Major service"},
        {"panel": "wheels_other", "state": "Other", "other": "Tyre valve missing 082 123 4567", "recon_zar": 150},
    ]
    submitted = VehicleSubmission(**{**CAR, "unseen": False, "service_history": "Partial Service History",
                                     "marked_panels": list(reversed(marks))})
    lines = submitted.reconditioning_items
    assert [r["category"] for r in lines] == ["Bodywork", "Bodywork", "Interior / Trim", "Tyres"]
    assert sum(r["amount_zar"] for r in lines) == 2400
    assert lines[0]["area"] == "Panel · Front badge missing"
    assert lines[-1]["area"].endswith("[hidden]")
    assert VehicleSubmission(**submitted.model_dump()).reconditioning_items == lines
    shared = for_cover_agent(submitted.model_dump())
    assert len(shared["marked_panels"]) == 5 and shared["marked_panels"][-1]["other"] == "Major service"
    assert all(not options_for(key) for key in other_parts("body"))
    for invalid in [{"other": " "}, {"panel": "body_other_13"}, {"state": "Dents"},
                    {"state": None, "other": None}, {"microns": 150}, {"other": "a" * 121}]:
        with pytest.raises(ValueError):
            clean_panels([{**marks[0], **invalid}])


def test_condition_and_recon_edits_are_atomic_and_audited(monkeypatch):
    async def scenario(api, tokens, db):
        from core import business_events, photo_store

        before = [
            {"category": "Valet", "label": "Valet", "amount_zar": 850},
            {"category": "Bodywork", "label": "Bodywork", "area": "Bonnet", "amount_zar": 1200,
             "supplier": {"id": "supplier-a"}},
        ]
        photo = {"photos": [{"url": "https://example.com/bonnet.jpg"}]}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "overall_condition": "Very good", "marked_panels": [], "reconditioning_items": before,
            "reconditioning_total_zar": 2050, "created_at": RECENT,
        }})
        await db[photo_store.MEDIA].insert_one({"id": "sub-b", photo_store.RECON: {
            "lines": [{}, {**photo, "line": photo_store._line_id(before[1])}],
        }})
        assert (await api.get(PATH, headers=auth(tokens["a"]))).status_code == 403
        assert (await api.patch(PATH, json={"revision": 0, "marked_panels": [PANEL]},
                                headers=auth(tokens["a"]))).status_code == 403
        owner = auth(tokens["b"])
        original = (await api.get(PATH, headers=owner)).json()
        assert original["revision"] == 0
        assert original["reconditioning_items"] == [{k: v for k, v in row.items() if k != "supplier"} for row in before]

        changes = {"revision": 0, "overall_condition": "Good", "service_history": "Partial Service History",
                   "extras_fitted": ["Tow bar"], "extras_other": "Rubber mats", "marked_panels": [PANEL],
                   "reconditioning_items": [{"index": 1, "amount_zar": "1250.50"},
                                            {"category": "Tyres", "area": "Front pair", "amount_zar": 1500}]}
        response = await api.patch(PATH, json=changes, headers=owner)
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["revision"] == 1 and data["reconditioning_total_zar"] == 2750.50
        assert data["marked_panels"] == [PANEL] and data["recon_sources"] == [1, None]
        assert data["body_panels_edited_at"] == data["condition_edited_at"]
        stored = await db.submissions.find_one({"id": "sub-b"})
        assert stored[photo_store.RECON][0]["supplier"] == {"id": "supplier-a"}
        resolved = await photo_store.with_recon(stored)
        assert resolved[photo_store.RECON][0]["photos"] == ["https://example.com/bonnet.jpg"]
        assert not resolved[photo_store.RECON][1].get("photos")
        events = db[docstore.AUDIT_COLLECTION]
        query = {"event": "submission.condition_updated", "entity_id": "sub-b"}
        event = await events.find_one(query)
        assert event["actor_id"] == "ub" and event["dealership_id"] == "DB" and event["at"]
        details = event["details"]
        assert details["before"]["overall_condition"] == "Very good" and details["after"]["overall_condition"] == "Good"
        assert details["before"]["marked_panels"] == [] and details["after"]["marked_panels"] == [PANEL]
        assert details["before"]["reconditioning_items"]["1"]["amount_zar"] == 1200
        assert details["after"]["reconditioning_items"]["0"]["amount_zar"] == 1250.5
        assert details["recon_sources"] == {"0": 1, "1": None}
        supplier = await api.post("/api/submissions/sub-b/reconditioning/0/supplier", headers=auth(tokens["admin"]),
                                  json={"supplier_id": None, "condition_revision": 0})
        assert supplier.status_code == 409

        async def patch(**data):
            return await api.patch(PATH, json=data, headers=owner)

        assert (await patch(revision=0, overall_condition="Fair")).status_code == 409
        assert (await patch(revision=1, overall_condition="Good", marked_panels=[PANEL])).json()["revision"] == 1
        assert (await patch(revision=1, marked_panels=[{"panel": "roof", "microns": 7000}])).status_code == 422
        assert (await patch(revision=1, reconditioning_items=[{"index": 0}, {"index": 0}])).status_code == 422
        assert await events.count_documents(query) == 1

        first, second = await asyncio.gather(patch(revision=1, overall_condition="Fair"),
                                             patch(revision=1, overall_condition="Excellent"))
        assert sorted([first.status_code, second.status_code]) == [200, 409]
        assert await events.count_documents(query) == 2

        attempted_audit = []

        async def fail_audit(*args, **kwargs):
            attempted_audit.append(True)
            raise RuntimeError("audit failure")

        monkeypatch.setattr(business_events, "emit", fail_audit)
        failed = await patch(revision=2, marked_panels=[], reconditioning_items=[])
        assert failed.status_code == 500 and attempted_audit == [True], failed.text
        still = await db.submissions.find_one({"id": "sub-b"})
        assert still["condition_revision"] == 2 and still["marked_panels"] == [PANEL]
        assert len(still["reconditioning_items"]) == 2
        assert (await photo_store.with_recon(still))[photo_store.RECON][0]["photos"] == ["https://example.com/bonnet.jpg"]
        assert await events.count_documents(query) == 2

    run(monkeypatch, scenario)


def test_panel_pricing_and_manual_recon_share_one_revision_and_total(monkeypatch):
    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "created_at": RECENT, "marked_panels": [], "reconditioning_items": [], "reconditioning_total_zar": 0,
        }})

        async def change(revision, **fields):
            response = await api.patch(PATH, json={"revision": revision, **fields}, headers=owner)
            assert response.status_code == 200, response.text
            return response.json()

        priced = {**PANEL, "recon_zar": 2350}
        added = await change(0, marked_panels=[priced])
        assert added["reconditioning_total_zar"] == 2350
        assert added["reconditioning_items"][0]["body_panel"] == "bonnet"
        row = added["reconditioning_items"][0]
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "reconditioning_items": [{**row, "supplier": {"id": "s1"}}]}})
        other = await change(1, reconditioning_items=[{"category": "Valet", "amount_zar": 600}])
        assert other["recon_sources"] == [None, 0] and other["reconditioning_total_zar"] == 2950
        edited = await change(2, marked_panels=[{**priced, "recon_zar": 1800}])
        assert edited["reconditioning_total_zar"] == 2400 and edited["recon_sources"] == [0, 1]
        stored = await db.submissions.find_one({"id": "sub-b"})
        assert stored["reconditioning_items"][1]["supplier"]["id"] == "s1"
        # An older app can edit or omit the generated line. Only the manual edit should stick.
        legacy = await change(3, reconditioning_items=[{"index": 0, "amount_zar": 700}, {"index": 1, "amount_zar": 300}])
        assert legacy["revision"] == 4 and legacy["reconditioning_total_zar"] == 2500
        assert [row["amount_zar"] for row in legacy["reconditioning_items"]] == [700, 1800]
        assert legacy["recon_sources"] == [0, 1] and legacy["marked_panels"] == edited["marked_panels"]
        assert (await change(4, reconditioning_items=[{"index": 0}]))["revision"] == 4
        assert (await change(4, reconditioning_items=[{"index": 0}, {"index": 1, "amount_zar": 300}]))["revision"] == 4
        duplicate = await api.patch(PATH, headers=owner, json={"revision": 4, "marked_panels": [priced],
                                    "reconditioning_items": [{"index": 0}, {"index": 1, "amount_zar": 300}]})
        assert duplicate.status_code == 422
        removed = await change(4, marked_panels=[PANEL])
        assert removed["reconditioning_total_zar"] == 700 and removed["recon_sources"] == [0]

    run(monkeypatch, scenario)

def test_detailing_costs_preserve_legacy_valet_and_require_other_description(monkeypatch):
    async def scenario(api, tokens, db):
        from models.submission import VehicleSubmission
        from test_lifecycle import CAR

        valet = {"category": "Valet", "amount_zar": 850}
        marks = [{"panel": "detail_polish", "state": "Required", "recon_zar": 650, "note": "Use soft pad"},
                 {"panel": "detail_underbody", "state": "Required", "recon_zar": 250}]
        form = {**CAR, "unseen": False, "service_history": "Partial Service History", "marked_panels": marks,
                "reconditioning_items": [valet]}
        from core.cover_view import for_cover_agent
        from pydantic import ValidationError

        with pytest.raises(ValidationError, match="needs a description"):
            VehicleSubmission(**{**form, "marked_panels": [{"panel": "detail_other", "state": "Other"}]})
        created = VehicleSubmission(**form)
        shared = for_cover_agent({"marked_panels": created.marked_panels})
        assert shared["marked_panels"][0]["panel"] == "detail_polish"
        assert "note" not in shared["marked_panels"][0]
        assert sum(row["amount_zar"] for row in created.reconditioning_items) == 1750
        assert VehicleSubmission(**created.model_dump()).reconditioning_items == created.reconditioning_items
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": [valet]}})

        async def edit(revision, items):
            return await api.patch(PATH, headers=auth(tokens["b"]), json={"revision": revision, "marked_panels": items})

        other = {"panel": "detail_other", "state": "Other", "other": "  "}
        for bad in [other, {"panel": "detail_other", "recon_zar": 1},
                    {"panel": "detail_valet", "state": "Required", "recon_zar": 850}]:
            assert (await edit(0, marks + [bad])).status_code == 422
        saved = (await edit(0, marks)).json()
        assert saved["reconditioning_total_zar"] == 1750 and saved["recon_sources"] == [0, None, None]
        assert saved["marked_panels"][0]["note"] == "Use soft pad"
        assert (await edit(1, marks)).json()["revision"] == 1
        revised = (await edit(1, [{**other, "other": "Clean soft top", "recon_zar": 200}])).json()
        assert revised["reconditioning_total_zar"] == 1050
        assert (await edit(2, [])).json()["reconditioning_total_zar"] == 850

    run(monkeypatch, scenario)


def test_private_detailing_notes_are_audited_without_disturbing_covers(monkeypatch):
    from core import notify_outbox
    from models.submission import panel_recon_lines

    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        initial = {"panel": "detail_polish", "state": "Required", "microns": None, "recon_zar": 650}
        lines = list(panel_recon_lines([initial]))
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "marked_panels": [initial], "reconditioning_items": lines, "reconditioning_total_zar": 650,
            "condition_revision": 3, "cover_revision": 2, "cover_relisted_at": RECENT,
        }})
        await db.cover_offers.insert_one({"id": "standing", "submission_id": "sub-b", "status": "active",
                                         "agent_user_id": "ua", "agent_dealership_id": "DA", "price_zar": 100000})
        async def change(revision, mark, **changes):
            return await api.patch(PATH, headers=owner, json={"revision": revision, "marked_panels": [mark], **changes})

        for revision, note in enumerate(["Soft pad", "Use clean cloth", ""], start=3):
            response = await change(revision, {**initial, "note": note})
            assert response.status_code == 200, response.text
            assert response.json()["revision"] == revision + 1 and "cancelled_covers" not in response.json()
            stored = await db.submissions.find_one({"id": "sub-b"})
            assert stored["marked_panels"][0].get("note", "") == note
            assert stored["cover_revision"] == 2 and stored["cover_relisted_at"] == RECENT
            assert stored["reconditioning_items"] == lines and stored["reconditioning_total_zar"] == 650

        audit = db[docstore.AUDIT_COLLECTION]
        assert await audit.count_documents({"entity_id": "sub-b", "event": "submission.condition_updated"}) == 3
        # A note must never mask a simultaneous material edit.
        noted = {**initial, "note": "Soft pad"}
        for response in (await change(6, {**noted, "recon_zar": 700}),
                         await change(6, noted, overall_condition="Fair"),
                         await change(6, noted, reconditioning_items=[{"category": "Rims", "amount_zar": 250}])):
            assert response.status_code == 409 and response.json()["detail"]["code"] == "confirm_cover_cancellation"
        assert (await db.cover_offers.find_one({"id": "standing"}))["status"] == "active"
        assert await audit.count_documents({"event": "cover.cancelled"}) == 0
        assert await db[notify_outbox.COLL].count_documents({}) == 0

    run(monkeypatch, scenario)


@pytest.mark.parametrize("final_change", [
    {"reconditioning_items": [{"category": "Valet", "amount_zar": 850}]},
    {"marked_panels": [{"panel": "detail_valet", "state": "Required", "recon_zar": 850}]},
])
def test_changed_condition_confirms_exact_covers_and_logs_each_closure(monkeypatch, final_change):
    from core import business_events, notify_outbox
    from core.deals import auto_expire_pending_deal_outcomes, open_for_cover

    monkeypatch.setenv("APP_BASE_URL", "https://trade.example.test")
    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)

    async def scenario(api, tokens, db):
        owner, agent = auth(tokens["b"]), auth(tokens["a"])
        old = (datetime.now(timezone.utc) - timedelta(days=31)).isoformat()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "created_at": old, "overall_condition": "Good", "marked_panels": [],
        }})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True, "dealer_info": {"first_name": "Sipho"}}})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.insert_one({"id": "uc", "role": "dealer", "dealership_id": "DC", "email": "c@example.com"})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        base = {"submission_id": "sub-b", "created_at": RECENT, "price_zar": 100000}
        await db.cover_offers.insert_many([
            {**base, "id": "one", "agent_user_id": "ua", "agent_dealership_id": "DA", "status": "active"},
            {**base, "id": "two", "agent_user_id": "uc", "agent_dealership_id": "DC", "price_zar": 120000},
            {**base, "id": "past", "status": "closed"}, {**base, "id": "won", "status": "accepted"},
            {**base, "id": "declined", "status": "declined"},
            {**base, "id": "other", "submission_id": "other", "status": "active"},
        ])
        log = "/api/submissions/sub-b/deal-log"
        async def patch(**changes):
            return await api.patch(PATH, headers=owner, json={"revision": 0, **changes})

        assert (await patch(overall_condition="Good")).json()["revision"] == 0
        for change in [{"overall_condition": "Fair"}, {"marked_panels": [PANEL]},
                       final_change]:
            prompt = await patch(**change)
            assert prompt.status_code == 409, prompt.text
            detail = prompt.json()["detail"]
            assert detail["code"] == "confirm_cover_cancellation" and detail["count"] == 2
        assert await db.cover_offers.count_documents({"status": "cancelled"}) == 0
        assert not (await db.submissions.find_one({"id": "sub-b"})).get("condition_revision")
        assert await db[notify_outbox.COLL].count_documents({}) == 0
        assert not [r for r in (await api.get(log, headers=owner)).json()["entries"] if "cancelled" in r["what"]]
        await db.cover_offers.update_one({"id": "one"}, {"$set": {"price_zar": 110000}})
        retry = await patch(**change, confirm_covers=detail["token"])
        assert retry.status_code == 409
        change["confirm_covers"] = retry.json()["detail"]["token"]

        emit = business_events.emit
        async def fail_second(event, *args, **kwargs):
            if event == "cover.cancelled" and args[2] == "two":
                raise RuntimeError("audit failure")
            await emit(event, *args, **kwargs)

        monkeypatch.setattr(business_events, "emit", fail_second)
        assert (await patch(**change)).status_code == 500
        assert await db.cover_offers.count_documents({"status": "cancelled"}) == 0
        assert await db[notify_outbox.COLL].count_documents({}) == 0
        monkeypatch.setattr(business_events, "emit", emit)
        saved = await patch(**change)
        assert saved.status_code == 200, saved.text
        assert sorted(saved.json()["cancelled_covers"]) == ["one", "two"]
        assert (await patch(**change)).status_code == 409
        car = await db.submissions.find_one({"id": "sub-b"})
        assert car["created_at"] == old and open_for_cover(car) and car["reconditioning_total_zar"] == 850
        assert await auto_expire_pending_deal_outcomes() == 0
        states = {c["id"]: c["status"] for c in await db.cover_offers.find({}).to_list(None)}
        assert states == {"one": "cancelled", "two": "cancelled", "won": "accepted", "past": "closed",
                          "declined": "declined", "other": "active"}
        notices = await db[notify_outbox.COLL].find({}).to_list(None)
        assert sorted(n["channel"] for n in notices) == ["email", "email", "push", "push"]
        assert all("/cover/sub-b" in str(n["payload"]) for n in notices)
        entries = (await api.get(log, headers=owner)).json()["entries"]
        closed = [r for r in entries if "cancelled because the vehicle condition changed" in r["what"]]
        assert len(closed) == 2, entries
        assert sorted(row["detail"] for row in closed) == ["R 110 000", "R 120 000"]
        assert all(row["at"] and "Sipho" in row["who"] and row["kind"] == "covers" for row in closed)
        assert any("A Motors" in r["what"] for r in closed) and any("C Motors" in r["what"] for r in closed)
        offers = "/api/submissions/sub-b/covers"
        sale = await api.patch("/api/submissions/sub-b/deal", headers=owner, json={
            "done": True, "sold": True, "recon_cost_zar": 850, "purchase_price_zar": 90000,
            "buyer": {"kind": "cover", "cover_id": "one", "expected_price_zar": 110000,
                                    "expected_version": RECENT}, "sale_price_zar": 110000,
        })
        assert sale.status_code == 409 and "cover has closed" in sale.text, sale.text
        queue = (await api.get("/api/cover/submissions", headers=agent)).json()
        assert any(r["id"] == "sub-b" and not r["my_cover"] for r in queue["submissions"]), queue
        assert (await api.post(offers, headers=agent, json={"price_zar": 105000})).status_code == 409
        fresh = (await api.get("/api/cover/submissions/sub-b", headers=agent)).json()
        renewed = await api.post(offers, headers=agent, json={"price_zar": 105000, "cover_revision": fresh["cover_revision"]})
        assert renewed.status_code == 200, renewed.text
        cover = renewed.json()["cover"]
        assert cover["status"] == "active" and "cancelled_at" not in cover
        assert cover["history"][-1]["event"] == "cancelled"
        after = (await api.get(log, headers=owner)).json()["entries"]
        assert all(r in after for r in closed)

    run(monkeypatch, scenario)


def test_the_four_areas_are_edited_with_the_word_and_unseen_cars_are_not_rated(monkeypatch):
    """#1037: the report shows the word above the areas, so a dealer edits both together. The stored overall number
    follows the areas, other dealers can't rate the car, and a car submitted unseen has only placeholder ratings."""
    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "overall_condition": "Very good", "mechanical_condition": 9, "cosmetic_condition": 9, "interior_condition": 9,
            "history_condition": 9, "condition": 9, "created_at": RECENT}})
        opened = (await api.get(PATH, headers=owner)).json()
        assert opened["mechanical_condition"] == 9 and opened["unseen"] is False

        async def patch(revision, who=owner, **data):
            return await api.patch(PATH, json={"revision": revision, **data}, headers=who)

        for bad in (0, 11, "9", True, None):
            assert (await patch(0, mechanical_condition=bad)).status_code == 422, bad
        assert (await patch(0, who=auth(tokens["a"]), mechanical_condition=3)).status_code == 403
        saved = await patch(0, overall_condition="Fair", mechanical_condition=3, cosmetic_condition=6)
        assert saved.status_code == 200, saved.text
        assert (saved.json()["mechanical_condition"], saved.json()["interior_condition"]) == (3, 9)
        car = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        assert car["condition"] == 6  # 3 x 30% + 6 x 25% + 9 x 25% + 9 x 20% = 6.45
        event = await db[docstore.AUDIT_COLLECTION].find_one({"event": "submission.condition_updated", "entity_id": "sub-b"})
        assert event["details"]["before"] == {"overall_condition": "Very good", "mechanical_condition": 9, "cosmetic_condition": 9}
        assert event["details"]["after"] == {"overall_condition": "Fair", "mechanical_condition": 3, "cosmetic_condition": 6}

        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"unseen": True}})
        refused = await patch(1, mechanical_condition=6)
        assert refused.status_code == 422 and "unseen" in refused.json()["detail"]

    run(monkeypatch, scenario)


def test_the_services_go_when_the_history_becomes_none(monkeypatch):
    """#1569: ticked services never stand beside "No Service History", and don't come back with another answer."""
    async def scenario(api, tokens, db):
        from core import cover_view

        record = {"interval_km": 15000, "done": [15000, 30000]}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "service_history": "Partial Service History", "service_record": record, "mileage": 47300, "created_at": RECENT}})
        owner = auth(tokens["b"])

        async def save(revision, **data):
            response = await api.patch(PATH, json={"revision": revision, **data}, headers=owner)
            assert response.status_code == 200, response.text
            return await db.submissions.find_one({"id": "sub-b"})

        kept = await save(0, service_history="Full Service History with Agents")
        assert cover_view.for_share(kept)["service_record"] == record
        gone = await save(1, service_history="No Service History")
        assert gone["service_record"] is None and "service_record" not in cover_view.for_share(gone)
        event = await db[docstore.AUDIT_COLLECTION].find_one(
            {"event": "submission.condition_updated", "entity_id": "sub-b", "details.revision": 2})
        assert event["details"]["before"]["service_record"] == record and event["details"]["after"]["service_record"] is None
        back = await save(2, service_history="Partial Service History")
        assert back["service_record"] is None and "service_record" not in cover_view.for_share(back)
    run(monkeypatch, scenario)


def test_the_deal_log_words_the_areas_and_leaves_out_the_worked_out_number():
    from core import deal_log

    label, kind = deal_log.VEHICLE_FIELDS["mechanical_condition"]
    assert deal_log._field_line(label, kind, 9, 3) == ("Changed mechanical condition", "Good → Poor")
    assert deal_log._field_line(label, kind, 9, 8) == ("Updated mechanical condition", None)
    assert deal_log._field_line(label, kind, None, 6) == ("Set mechanical condition", "Fair")
    assert "condition" in deal_log._QUIET and "condition" not in deal_log.VEHICLE_FIELDS
