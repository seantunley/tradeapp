"""The condition editor's access, media continuity and transactional audit."""
import asyncio

import docstore

from test_api_core import RECENT, auth, run, pytestmark

PATH = "/api/submissions/sub-b/condition"
PANEL = {"panel": "bonnet", "state": "Scratches", "additional_states": ["Dents"], "microns": 180}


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
