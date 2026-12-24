"""#1385: stale edits, older drafts, identity, paging and same-slot photo reuse."""
from test_api_core import auth, pytestmark, run  # noqa: F401
from test_draft_photos import DISC, FRONT, DENT


def test_checkpoint_and_stale_devices(monkeypatch, sent):
    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        path = "/api/drafts/checkpoint"
        body = {"create_key": "one-vehicle", "data": {
            "license_number": "CA987654", "manual_entry": True, "unseen": True, "wizard_step": 3,
            "license_disk_info": {"licenseNumber": "CA987654"}, "license_disk_photo": DISC,
            "photos": {"front": FRONT}, "recon_items": [{"photos": [DENT]}]}}
        first = await api.post(path, headers=owner, json=body)
        assert first.status_code == 200, first.text
        draft = first.json()["draft"]
        assert (await api.post(path, headers=auth(tokens["admin"]), json=body)).status_code == 403
        listed = (await api.get("/api/drafts", headers=owner)).json()["drafts"]
        assert len(listed) == 1 and listed[0]["label"] == "CA987654" and "license_disk_info" not in listed[0]["data"]
        keep = {"keep_photo": True}
        next_body = {**body, "id": draft["id"], "revision": draft["updated_at"], "data": {
            **body["data"], "make_name": "Toyota", "photos": {"front": keep}, "license_disk_photo": keep,
            "recon_items": [{"photos": [keep]}]}}
        assert (await api.post(path, headers=auth(tokens["a"]), json=next_body)).status_code == 404
        assert (await api.post(path, headers=owner, json={**next_body, "data": {"photos": {"wrong": keep}}})).status_code == 409
        sent.clear()
        second = await api.post(path, headers=owner, json=next_body)
        writes = [s for s in sent if "submission_drafts" in s or s.startswith(("BEGIN", "COMMIT", "SAVEPOINT", "RELEASE"))
                  or "advisory" in s]
        assert len(writes) == 5, writes  # the draft, BEGIN, the revision check, the change with its audit entry, COMMIT
        assert second.status_code == 200 and FRONT not in second.text
        assert (await api.post(path, headers=owner, json=body)).status_code == 409
        assert (await api.post(path, headers=owner, json=next_body)).status_code == 409
        row = f'/api/drafts/{draft["id"]}'
        assert (await api.delete(row, headers=owner, params={"revision": draft["updated_at"]})).status_code == 409
        opened = (await api.get(row, headers=owner)).json()["draft"]
        assert opened["data"] == {**body["data"], "make_name": "Toyota"}
        assert opened["label"] == "Toyota · CA987654"
        assert (await api.delete(row, headers=owner, params={"revision": opened["updated_at"]})).status_code == 200
        assert (await api.post(path, headers=owner, json=next_body)).status_code == 404
        assert (await api.post(path, headers=owner, json=body)).status_code == 409
    run(monkeypatch, scenario)


def test_lost_create_reply_reuses_only_the_dealers_untouched_draft(monkeypatch):
    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        path = "/api/drafts/checkpoint"
        body = {"create_key": "lost-response", "data": {"mileage": "12", "photos": {"front": FRONT}}}
        original = (await api.post(path, headers=owner, json=body)).json()["draft"]
        other = (await api.post(path, headers=auth(tokens["a"]), json=body)).json()["draft"]
        assert other["id"] != original["id"]

        # The client has no id or revision, and the dealer kept typing after the network error.
        changed = {**body, "data": {**body["data"], "mileage": "1234"}}
        retry = await api.post(path, headers=owner, json=changed)
        assert retry.status_code == 200, retry.text
        draft = retry.json()["draft"]
        assert draft["id"] == original["id"] and draft["updated_at"] != original["updated_at"]
        assert (await api.post(path, headers=owner, json=body)).status_code == 409
        assert len((await api.get("/api/drafts", headers=owner)).json()["drafts"]) == 1
        row = f'/api/drafts/{draft["id"]}'
        assert (await api.get(row, headers=owner)).json()["draft"]["data"] == changed["data"]
        assert (await api.delete(row, headers=owner, params={"revision": draft["updated_at"]})).status_code == 200
        assert (await api.post(path, headers=owner, json=changed)).status_code == 409

        # A discarded first revision may never be resurrected, even without an intervening edit.
        other_row = f'/api/drafts/{other["id"]}'
        assert (await api.delete(other_row, headers=auth(tokens["a"]))).status_code == 200
        assert (await api.post(path, headers=auth(tokens["a"]), json=changed)).status_code == 409
        for data in ({"photos": {"front": {"keep_photo": True}}}, {"license_disk_photo": {"keep_photo": True}},
                     {"recon_items": [{"photos": [{"keep_photo": True}]}]}):
            assert (await api.post("/api/drafts", headers=owner, json={"data": data})).status_code == 422
    run(monkeypatch, scenario)


def test_labels_and_tied_page_boundaries(monkeypatch):
    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        data = {"vin": "WVWZZZ1KZAW123456"}
        saved = (await api.post("/api/drafts", headers=owner, json={"data": data})).json()["draft"]
        assert saved["label"] == "VIN …123456"
        save = {"id": saved["id"], "data": data}
        await api.post("/api/drafts", headers=owner, json={**save, "label": "Personal title"})
        assert (await api.post("/api/drafts", headers=owner, json=save)).json()["draft"]["label"] == "Personal title"
        await db.submission_drafts.insert_many([
            {"id": str(i), "dealer_id": "ub", "updated_at": "2020", "label": "Untitled draft", "data": data}
            for i in range(201)])
        first = (await api.get("/api/drafts", headers=owner)).json()
        last = first["drafts"][-1]
        assert first["has_more"] and last["label"] == "VIN …123456"
        second = (await api.get("/api/drafts", headers=owner, params={
            "before": last["updated_at"], "before_id": last["id"]})).json()
        assert not second["has_more"] and len({d["id"] for d in first["drafts"] + second["drafts"]}) == 202
    run(monkeypatch, scenario)
