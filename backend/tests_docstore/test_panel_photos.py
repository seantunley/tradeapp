"""Valuation panel photos stay attached through drafts, submission and later access."""
import base64
from urllib.parse import urlsplit

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR
from test_photo_uploads import _jpeg, _ready


def test_optional_panel_photos_are_pinned_and_private(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store

        a, b = auth(tokens["a"]), auth(tokens["b"])
        await _ready(db)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        marks = [{"panel": "bonnet", "state": "Scratches", "additional_states": ["Dents"], "recon_zar": 2350}, {"panel": "roof", "microns": 180}]
        jpeg = _jpeg((320, 240))
        pic = "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")
        form = {**CAR, "unseen": False, "service_history": "Partial Service History", "marked_panels": marks}

        saved = await api.post("/api/drafts", headers=a, json={"data": {
            "marked_panels": marks, "panel_photos": {"bonnet": pic},
        }})
        assert saved.status_code == 200
        draft = saved.json()["draft"]
        assert draft["data"]["panel_photos"]["bonnet"] is None
        listed = (await api.get("/api/drafts", headers=a)).json()["drafts"]
        assert "panel_photos" not in listed[0]["data"]
        private_draft = f"/api/drafts/{draft['id']}"
        assert (await api.get(private_draft, headers=b)).status_code == 404
        restored = (await api.get(private_draft, headers=a)).json()["draft"]
        assert restored["data"]["marked_panels"][0]["additional_states"] == ["Dents"]
        assert restored["data"]["panel_photos"] == {"bonnet": pic}

        no_photo = await api.post("/api/submissions", headers=a, json=form)
        assert no_photo.status_code == 200
        assert (await api.get(f"/api/submissions/{no_photo.json()['id']}/panel-photos", headers=a)).json() == {"panel_photos": {}}
        invalid = await api.post("/api/submissions", headers=a, json={**form, "panel_photos": {"boot": pic}})
        assert invalid.status_code == 422
        link = await api.post("/api/submissions", headers=a, json={**form, "panel_photos": {"bonnet": "https://example.test/img.jpg"}})
        assert link.status_code == 422

        uploaded = await api.post("/api/photo-uploads", headers={**a, "Content-Type": "image/jpeg"}, content=jpeg)
        assert uploaded.status_code == 200
        new = await api.post("/api/submissions", headers=a, json={**form, "panel_photos": {"bonnet": uploaded.json()["ref"]}})
        assert new.status_code == 200, new.text
        sub_id = new.json()["id"]
        path = f"/api/submissions/{sub_id}"
        stored = await db.submissions.find_one({"id": sub_id})
        assert stored["marked_panels"][0]["additional_states"] == ["Dents"]
        assert stored["reconditioning_total_zar"] == 2350
        assert [r["body_panel"] for r in stored["reconditioning_items"]] == ["bonnet"]
        assert stored["panel_photo_ids"] == ["bonnet"] and "panel_photos" not in stored
        assert not await db.photo_uploads.count_documents({"user_id": "ua"})
        manifest = await db.submission_media.find_one({"id": sub_id})
        assert set(manifest[photo_store.PANEL_PHOTOS]["slots"]) == {"bonnet"}

        await photo_store.sweep()
        links = (await api.get(f"{path}/panel-photos", headers=a)).json()["panel_photos"]
        response = await api.get(links["bonnet"])
        assert response.status_code == 200 and response.headers["content-type"] == "image/webp"
        assert (await api.get(links["bonnet"], headers={"If-None-Match": response.headers["etag"]})).status_code == 304
        assert (await api.get(urlsplit(links["bonnet"]).path, headers=b)).status_code == 404
        assert (await api.get(f"{path}/panel-photos", headers=b)).status_code == 403
        ordinary = (await api.get(f"{path}/media", headers=a)).json()["media"]
        assert "panel_photos" not in ordinary
        agent = (await api.get(f"{path}/media?original=1", headers=b)).json()["media"]
        assert "panel_photos" not in agent

        original = (await api.get(f"{path}/media?original=1", headers=a)).json()["media"]["panel_photos"]
        assert set(original) == {"bonnet"} and original["bonnet"].startswith("data:image/jpeg;base64,")
        await db.submissions.update_one({"id": sub_id}, {"$set": {"status": "priced", "priced_at": RECENT}})
        replacement = await api.post(f"{path}/resubmit", headers=a, json={**form, "panel_photos": original,
                                     "reconditioning_items": stored["reconditioning_items"]})
        assert replacement.status_code == 200, replacement.text
        replacement_id = replacement.json()["id"]
        repeated = await db.submissions.find_one({"id": replacement_id})
        assert repeated["reconditioning_total_zar"] == 2350 and len(repeated["reconditioning_items"]) == 1
        copied = (await api.get(f"/api/submissions/{replacement_id}/panel-photos", headers=a)).json()["panel_photos"]
        assert set(copied) == {"bonnet"} and (await api.get(copied["bonnet"])).status_code == 200
        revised = await api.patch(f"/api/submissions/{replacement_id}/condition", headers=a,
                                  json={"revision": 0, "marked_panels": []})
        assert revised.status_code == 200 and not revised.json()["marked_panels"]
        assert revised.json()["reconditioning_total_zar"] == 0 and revised.json()["reconditioning_items"] == []
        assert (await api.get(copied["bonnet"])).status_code == 200
        assert (await api.get(links["bonnet"])).status_code == 200

    run(monkeypatch, scenario)


def test_vehicle_condition_attachments_and_recon(monkeypatch):
    async def scenario(api, tokens, db):
        await _ready(db)
        owner, other = auth(tokens["a"]), auth(tokens["b"])
        pic = "data:image/jpeg;base64," + base64.b64encode(_jpeg((240, 320))).decode("ascii")
        marks = [{"panel": "left_headlight", "state": "Cracked", "recon_zar": 2450},
                 {"panel": "right_front_seat", "state": "Torn", "recon_zar": 1850}]
        form = {**CAR, "unseen": False, "service_history": "Partial Service History",
                "marked_panels": marks, "panel_photos": {"left_headlight": pic, "left_headlight__2": pic}}
        result = await api.post("/api/submissions", headers=owner, json=form)
        assert result.status_code == 200, result.text
        path = "/api/submissions/" + result.json()["id"]
        original = (await api.get(path + "/panel-photos", headers=owner)).json()
        assert original["panel_captures"]["left_headlight"]["take_on"]
        assert len(original["panel_photos"]) == 2
        uploaded = await api.post("/api/photo-uploads", headers={**owner, "Content-Type": "image/jpeg"},
                                  content=_jpeg((480, 360)))
        assert uploaded.status_code == 200
        addition = {"revision": 0, "marked_panels": marks, "panel_photos": {"left_headlight__3": uploaded.json()["ref"]}}
        edit = path + "/condition"
        assert (await api.patch(edit, headers=other, json=addition)).status_code == 403
        for bad_slot in ("left_headlight__4", "left_headlight__1", "right_headlight"):
            assert (await api.patch(edit, headers=owner, json={**addition, "panel_photos": {bad_slot: pic}})).status_code == 422
        assert (await api.patch(edit, headers=owner, json={**addition, "panel_photos": {"left_headlight": pic}})).status_code == 409
        invalid = {"revision": 0, "marked_panels": [{"panel": "right_front_seat", "state": "Dents"}]}
        assert (await api.patch(edit, headers=owner, json=invalid)).status_code == 422
        from core import business_events

        async def fail_audit(*args, **kwargs):
            raise RuntimeError("audit failure")

        with monkeypatch.context() as patch:
            patch.setattr(business_events, "emit", fail_audit)
            assert (await api.patch(edit, headers=owner, json=addition)).status_code == 500
        rolled_back = (await api.get(edit, headers=owner)).json()
        assert rolled_back["revision"] == 0 and len(rolled_back["panel_photo_ids"]) == 2
        response = await api.patch(edit, headers=owner, json=addition)
        assert response.status_code == 200, response.text
        saved = response.json()
        assert saved["revision"] == 1 and len(saved["panel_photo_ids"]) == 3
        assert saved["reconditioning_total_zar"] == 4300
        assert [row["category"] for row in saved["reconditioning_items"]] == ["Bodywork", "Interior / Trim"]
        stale = {**addition, "panel_photos": {"left_headlight__3": pic}}
        assert (await api.patch(edit, headers=owner, json=stale)).status_code == 409
        links = (await api.get(path + "/panel-photos", headers=owner)).json()
        assert links["panel_captures"]["left_headlight"] == original["panel_captures"]["left_headlight"]
        capture = links["panel_captures"]["left_headlight__3"]
        assert not capture["take_on"] and capture["at"] and capture["user_id"] == "ua"
        assert (await api.get(links["panel_photos"]["left_headlight__3"])).status_code == 200
        assert (await api.get(path + "/panel-photos", headers=other)).status_code == 403
        marks[1]["recon_zar"] = 1000
        update = await api.patch(edit, headers=owner, json={"revision": 1, "marked_panels": marks})
        assert update.json()["reconditioning_total_zar"] == 3450
        assert len(update.json()["reconditioning_items"]) == 2

        # Re-submit the same follow-up photo both in its own slot and as a replacement
        # in the first slot. Only the unchanged slot should keep the follow-up history.
        photos = (await api.get(path + "/media?original=1", headers=owner)).json()["media"]["panel_photos"]
        assert set(photos) == set(links["panel_photos"])
        follow_up = base64.b64decode(photos["left_headlight__3"].split(",", 1)[1])
        upload = await api.post("/api/photo-uploads", headers={**owner, "Content-Type": "image/jpeg"}, content=follow_up)
        assert upload.status_code == 200
        photos["left_headlight"] = photos["left_headlight__3"] = upload.json()["ref"]
        await db.submissions.update_one({"id": result.json()["id"]}, {"$set": {"status": "priced", "priced_at": RECENT}})
        replacement = await api.post(path + "/resubmit", headers=owner, json={**form, "panel_photos": photos})
        assert replacement.status_code == 200, replacement.text
        new_path = "/api/submissions/" + replacement.json()["id"]
        captures = (await api.get(new_path + "/panel-photos", headers=owner)).json()["panel_captures"]
        assert captures["left_headlight__3"] == capture
        assert captures["left_headlight__2"] == original["panel_captures"]["left_headlight__2"]
        assert captures["left_headlight"]["take_on"]
        assert captures["left_headlight"]["at"] != original["panel_captures"]["left_headlight"]["at"]
    run(monkeypatch, scenario)


def test_distinct_wheel_and_mechanical_findings(monkeypatch):
    async def scenario(api, tokens, db):
        from core.cover_view import for_cover_agent

        await _ready(db)
        owner = auth(tokens["a"])
        pic = "data:image/jpeg;base64," + base64.b64encode(_jpeg((320, 240))).decode("ascii")
        marks = [
            {"panel": "suspension", "state": "Knocking", "additional_states": ["Other"],
             "other": "Loose strut mount", "recon_zar": 2450},
            {"panel": "left_front_tyre", "state": "Uneven wear", "tread_mm": 2.5, "recon_zar": 1650},
            {"panel": "left_front_rim", "state": "Kerb rash", "recon_zar": 850},
            {"panel": "spare_tyre", "tread_mm": 0},
        ]
        form = {**CAR, "unseen": False, "service_history": "Partial Service History", "marked_panels": marks}
        unfinished = {"panel": "right_front_seat", "state": "Other"}
        draft = await api.post("/api/drafts", headers=owner, json={"data": {"marked_panels": [unfinished]}})
        assert draft.status_code == 200
        for invalid in (unfinished, {"panel": "bonnet", "state": "Other", "other": "   "},
                        {"panel": "engine", "state": "No issues found", "additional_states": ["Smoke"]},
                        {"panel": "engine", "state": "No issues found", "recon_zar": 150},
                        {**marks[0], "other": None}, {**marks[0], "other": "x" * 121},
                        {**marks[1], "state": "Bent"}, {**marks[2], "tread_mm": 1},
                        {**marks[1], "tread_mm": -1}, {**marks[1], "tread_mm": 2.55}):
            response = await api.post("/api/submissions", headers=owner, json={**form, "marked_panels": [invalid]})
            assert response.status_code == 422, response.text
        new = await api.post("/api/submissions", headers=owner, json={**form, "panel_photos": {"left_front_rim": pic}})
        assert new.status_code == 200, new.text
        path = "/api/submissions/" + new.json()["id"]
        snapshot = (await api.get(path + "/condition", headers=owner)).json()
        assert snapshot["reconditioning_total_zar"] == 4950
        assert [r["category"] for r in snapshot["reconditioning_items"]] == ["Tyres", "Rims", "Mechanical"]
        assert snapshot["marked_panels"][2]["tread_mm"] == 0
        shared = for_cover_agent(snapshot)
        assert shared["marked_panels"][0]["tread_mm"] == 2.5
        assert shared["marked_panels"][-1]["other"] == "Loose strut mount"
        assert "panel_photo_ids" not in shared
        redacted = for_cover_agent({"marked_panels": [{**marks[0], "other": "Broken mount 0123456789"}]})
        assert redacted["marked_panels"][0]["other"] == "Broken mount [hidden]"
        marks[0]["other"] = "Right front mount"
        marks[1]["recon_zar"] = 1500
        patch = {"revision": 0, "marked_panels": marks, "panel_photos": {"left_front_tyre": pic, "suspension": pic}}
        updated = await api.patch(path + "/condition", headers=owner, json=patch)
        assert updated.status_code == 200, updated.text
        saved = updated.json()
        assert saved["reconditioning_total_zar"] == 4800 and len(saved["reconditioning_items"]) == 3
        assert saved["marked_panels"][-1]["other"] == "Right front mount"
        assert set(saved["panel_photo_ids"]) == {"left_front_tyre", "left_front_rim", "suspension"}

    run(monkeypatch, scenario)
