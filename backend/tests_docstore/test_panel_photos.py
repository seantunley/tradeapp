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
