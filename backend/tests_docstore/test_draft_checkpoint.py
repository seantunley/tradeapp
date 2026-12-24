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


def test_a_save_after_lost_answers_goes_on_but_never_over_another_device(monkeypatch):
    """#1499: the app never heard of the revisions its own saves made."""
    async def scenario(api, tokens, db):
        owner = auth(tokens["b"])
        path = "/api/drafts/checkpoint"
        mark = lambda m: {**owner, "Idempotency-Key": m}  # noqa: E731
        body = {"create_key": "lost-update", "data": {"mileage": "1", "photos": {"front": FRONT}}}
        # Two creates in a row whose answers never arrive, then one that does.
        for n, mileage in ((1, "1"), (2, "12"), (3, "123")):
            made = await api.post(path, headers=mark(f"run-aaaa.{n}"), json={**body, "data": {**body["data"], "mileage": mileage}})
            assert made.status_code == 200, made.text
        draft = made.json()["draft"]
        row = f'/api/drafts/{draft["id"]}'
        save = lambda m, mileage: api.post(path, headers=mark(m), json={  # noqa: E731
            **body, "id": draft["id"], "revision": draft["updated_at"],
            "data": {"mileage": mileage, "photos": {"front": {"keep_photo": True}}}})

        # Every one of these names the revision the app last heard of.
        for n, mileage in ((1, "1234"), (2, "12345"), (3, "123456")):
            assert (await save(f"run-bbbb.{n}", mileage)).status_code == 200
        opened = (await api.get(row, headers=owner)).json()["draft"]
        assert opened["data"] == {"mileage": "123456", "photos": {"front": FRONT}}

        # A save that arrives late, after a newer one of its run, and one of another run change nothing.
        assert (await save("run-bbbb.2", "9")).status_code == 409
        assert (await save("run-cccc.1", "9")).status_code == 409
        assert (await api.post(path, headers=owner, json={**body, "id": draft["id"], "revision": draft["updated_at"]})).status_code == 409

        # Another device saves: this run is over, for a save and for the delete after a submit.
        there = {**body, "id": draft["id"], "revision": opened["updated_at"], "data": {"mileage": "7"}}
        assert (await api.post(path, headers=mark("run-dddd.1"), json=there)).status_code == 200
        assert (await save("run-bbbb.4", "9")).status_code == 409
        gone = lambda m: api.delete(row, headers=mark(m), params={"revision": draft["updated_at"]})  # noqa: E731
        assert (await gone("run-bbbb.5")).status_code == 409
        assert (await api.post("/api/drafts", headers=owner, json={"id": draft["id"], "data": {"mileage": "8"}})).status_code == 200
        assert (await gone("run-dddd.2")).status_code == 409  # an older app saved it since
        assert (await api.get(row, headers=owner)).json()["draft"]["data"] == {"mileage": "8"}

        # Submitted after a lost answer: its own draft goes, whether the app knows its id or only its create key.
        now = (await api.get(row, headers=owner)).json()["draft"]["updated_at"]
        assert (await api.post(path, headers=mark("run-eeee.1"), json={**there, "revision": now})).status_code == 200
        assert (await gone("run-eeee.2")).status_code == 200
        made = await api.post(path, headers=mark("run-ffff.1"), json={**body, "create_key": "only-the-key"})
        other = "/api/drafts/only-the-key"
        assert (await api.delete(other, headers=owner, params={"created": True})).status_code == 409
        assert (await api.delete(other, headers={**auth(tokens["a"]), "Idempotency-Key": "run-ffff.2"}, params={"created": True})).status_code == 404
        assert (await api.delete(other, headers=mark("run-ffff.2"), params={"created": True})).status_code == 200
        assert (await api.get(f'/api/drafts/{made.json()["draft"]["id"]}', headers=owner)).status_code == 404
        assert "save_mark" not in str((await api.get("/api/drafts", headers=owner)).json())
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
