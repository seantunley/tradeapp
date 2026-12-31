"""Ava audio is private, single-use and retained with its own draft or submission."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark as db_required, run
from test_draft_photos import FRONT
from test_lifecycle import CAR

pytestmark = db_required
PATH = "/api/inspection/recordings"
WEBM = b"\x1aE\xdf\xa3webm A_OPUS" + b"\x00" * 60
OGG = b"OggS\x00\x02OpusHead" + b"\x00" * 60
INDEXED = "audio/vnd.tradeapp.recording-v1"
FRAMED = bytes([0, 2, 0, 4, 0, 3, 132, 39]) + WEBM


def test_private_recording_lifecycle(monkeypatch):
    from core import ava_settings, notify_outbox, photo_store
    from routes import inspection

    monkeypatch.setattr(inspection, "enabled", lambda: True)
    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)
    enabled = True

    async def feature(key):
        assert key == "recording_intelligence"
        return enabled

    monkeypatch.setattr(ava_settings, "is_enabled", feature)

    async def scenario(api, tokens, db):
        nonlocal enabled
        for uid in ("ua", "ub"):
            await db.users.update_one({"id": uid}, {"$set": {"dealer_info": {}, "company_info": {"company_name": uid}}})
        a, b, admin = (auth(tokens[key]) for key in ("a", "b", "admin"))
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})

        async def upload(mode, mime, raw):
            r = await api.post(PATH + "?mode=" + mode, headers={**a, "Content-Type": mime}, content=raw)
            assert r.status_code == 200, r.text
            assert set(r.json()) == {"id", "mode", "created_at"} and r.json()["mode"] == mode
            return r.json()

        first = await upload("guided", INDEXED, FRAMED)
        rid = first["id"]
        pending = PATH + "/" + rid
        response = await api.get(pending, headers=a)
        assert response.content == WEBM, response.text
        indexed = await api.get(pending + "?indexed=true", headers=a)
        assert indexed.content == FRAMED and indexed.headers["content-type"] == INDEXED
        assert "no-store" in indexed.headers["cache-control"]
        assert (await api.get(pending + "?indexed=true", headers=b)).status_code == 404
        assert "no-store" in response.headers["cache-control"]
        assert (await api.get(pending, headers=b)).status_code == 404
        assert (await api.get(pending, headers=admin)).status_code == 404
        data = {"inspection_recording_ids": [rid]}
        assert (await api.post("/api/drafts", headers=b, json={"data": data})).status_code == 409
        assert (await api.post("/api/submissions", headers=b, json={**CAR, **data})).status_code == 409
        data["photos"] = {"front": FRONT}
        draft = await api.post("/api/drafts/checkpoint", headers=a, json={"create_key": "audio-key", "data": data})
        assert draft.status_code == 200, draft.text
        did = draft.json()["draft"]["id"]
        assert rid not in (await api.get("/api/drafts", headers=a)).text
        assert (await api.get(pending, headers=a)).status_code == 404
        assert (await api.get(pending + "?draft_id=" + did, headers=b)).status_code == 404
        assert (await api.get(pending + "?draft_id=" + did, headers=a)).content == WEBM
        assert (await api.get(pending + "?indexed=true&draft_id=" + did, headers=a)).content == FRAMED
        await db.dealer_groups.insert_one({"id": "G", "name": "Group", "dealership_ids": ["DA", "DB"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "G"}})
        other_dealer = {**a, "X-Dealership-Id": "DB"}
        assert (await api.get(pending + "?draft_id=" + did, headers=other_dealer)).status_code == 404
        assert (await api.get(pending + "?indexed=true&draft_id=" + did, headers=other_dealer)).status_code == 404
        assert (await api.get("/api/drafts/" + did, headers=other_dealer)).status_code == 404
        assert (await api.post("/api/drafts", headers=other_dealer, json={"id": did, "data": {}})).status_code == 404
        assert (await api.post("/api/drafts", headers=other_dealer, json={"id": did, "data": data})).status_code == 409
        a = {**a, "X-Dealership-Id": "DA"}
        await photo_store.sweep()
        saved = (await api.get("/api/drafts/" + did, headers=a)).json()["draft"]
        assert saved["data"] == data and "media" not in saved
        again = await api.post("/api/drafts/checkpoint", headers=a, json={
            "id": did, "revision": saved["updated_at"], "create_key": "audio-key",
            "data": {**data, "photos": {"front": {"keep_photo": True}}}})
        assert again.status_code == 200, again.text
        second = await upload("notes", "audio/ogg", OGG)
        payload = {**CAR, "inspection_recording_ids": [rid, second["id"]], "inspection_recording_draft_id": did}
        result = await api.post("/api/submissions", headers=a, json=payload)
        assert result.status_code == 200, result.text
        path = "/api/submissions/" + result.json()["id"]
        assert rid not in result.text
        assert (await api.post("/api/submissions", headers=a, json=payload)).status_code == 409
        assert (await api.get(pending + "?draft_id=" + did, headers=a)).status_code == 404
        await photo_store.sweep()
        after = (await api.get("/api/drafts/" + did, headers=a)).json()["draft"]["data"]
        assert not after["inspection_recording_ids"] and after["photos"] == data["photos"]
        assert (await api.get("/api/drafts/" + did, headers=other_dealer)).status_code == 200
        for kept in ({}, {"photos": {"front": FRONT}}):
            new = await upload("guided", "audio/webm", WEBM)
            saved = await api.post("/api/drafts", headers=a, json={"data": {"inspection_recording_ids": [new["id"]]}})
            draft_id = saved.json()["draft"]["id"]
            assert (await api.get("/api/drafts/" + draft_id, headers=other_dealer)).status_code == 404
            cleared = await api.post("/api/drafts", headers=a, json={"id": draft_id, "data": kept})
            assert cleared.status_code == 200
            assert (await api.get("/api/drafts/" + draft_id, headers=other_dealer)).status_code == 200
        full = (await api.get(path, headers=a)).json()["submission"]
        assert full["inspection_recordings"] == [first, second]
        clip = path + "/recordings/" + rid + "?indexed=true"
        assert (await api.get(clip, headers=a)).content == FRAMED
        enabled = False
        assert (await api.get(clip, headers=a)).content == WEBM
        unindexed = await upload("notes", INDEXED, FRAMED)
        enabled = True
        assert (await api.get(PATH + "/" + unindexed["id"] + "?indexed=true", headers=a)).content == WEBM
        assert (await api.get(path + "?light=1", headers=a)).json()["submission"]["inspection_recordings"] == [first, second]
        assert rid not in (await api.get("/api/submissions/my", headers=a)).text
        for other in (b, admin, other_dealer, {**a, "X-Dealership-Id": "all"}):
            assert rid not in (await api.get(path + "?light=1", headers=other)).text
            assert (await api.get(path + "/recordings/" + rid, headers=other)).status_code == 404
            assert (await api.get(clip, headers=other)).status_code == 404
        assert (await api.get(path + "/recordings/" + second["id"], headers=a)).content == OGG
        result = await api.post(path + "/resubmit", headers=a, json={**CAR, "colour": "Green"})
        assert result.status_code == 200, result.text
        replacement = "/api/submissions/" + result.json()["id"]
        assert (await api.get(replacement + "/recordings/" + rid, headers=a)).content == WEBM
        assert (await api.get(replacement + "/recordings/" + rid + "?indexed=true", headers=a)).content == FRAMED
        assert (await api.get(path + "/recordings/" + rid, headers=a)).content == WEBM
        other = await api.post("/api/submissions", headers=a, json=CAR)
        assert (await api.get("/api/submissions/" + other.json()["id"] + "/recordings/" + rid, headers=a)).status_code == 404

    run(monkeypatch, scenario)


def test_recording_constraints_and_expiry(monkeypatch):
    from core import photo_store
    from routes import inspection, inspection_recordings

    async def scenario(api, tokens, db):
        for uid in ("ua", "ub"):
            await db.users.update_one({"id": uid}, {"$set": {"dealer_info": {}, "company_info": {"company_name": uid}}})
        a = auth(tokens["a"])
        headers = {**a, "Content-Type": "audio/mp4"}
        path = PATH + "?mode=notes"
        raw = b"\x00\x00\x00\x10ftypmp42 soun" + b"\x00" * 60
        monkeypatch.setattr(inspection, "enabled", lambda: False)
        assert (await api.post(path, headers=headers, content=raw)).status_code == 404
        monkeypatch.setattr(inspection, "enabled", lambda: True)
        assert (await api.post(path, headers=headers, content=b"not audio")).status_code == 415
        assert (await api.post(path, headers=headers, content=WEBM)).status_code == 415
        envelope = {**a, "Content-Type": INDEXED}
        for prefix in ([], [0, 0], [0, 65], [3, 1, 0, 1, 0], [0, 1, 0, 1, 40], [0, 1, 3, 133, 0],
                       [0, 2, 0, 1, 1, 0, 0, 0], [0, 2, 0, 1, 1, 0, 1, 1]):
            assert (await api.post(path, headers=envelope, content=bytes(prefix) + WEBM)).status_code == 400
        assert (await api.post(path, headers=envelope, content=FRAMED[:8] + OGG)).status_code == 415
        monkeypatch.setattr(inspection_recordings, "MAX_BYTES", len(raw))
        assert (await api.post(path, headers=headers, content=raw + b"x")).status_code == 413
        assert (await api.post(path, headers=envelope, content=FRAMED[:8] + raw + b"x")).status_code == 413
        clip = (await api.post(path, headers=headers, content=raw)).json()
        rid = clip["id"]
        assert (await api.get(PATH + "/" + rid, headers=a)).content == raw
        async with inspection_recordings._UPLOAD_SLOTS, inspection_recordings._UPLOAD_SLOTS:
            assert (await api.post(path, headers=headers, content=raw)).status_code == 503
            assert (await api.get(PATH + "/" + rid, headers=a)).content == raw
        with monkeypatch.context() as patch:
            patch.setattr(inspection_recordings, "BODY_TIMEOUT", 0)
            assert (await api.post(path, headers=headers, content=raw)).status_code == 408
        assert (await api.post(path, headers=headers, content=raw)).status_code == 200
        for ids in [[rid, rid], ["bad"], [f"{i:032x}" for i in range(13)]]:
            payload = {"inspection_recording_ids": ids}
            assert (await api.post("/api/drafts", headers=a, json={"data": payload})).status_code == 422
            assert (await api.post("/api/submissions", headers=a, json={**CAR, **payload})).status_code == 422
        expired = datetime.now(timezone.utc) - timedelta(hours=photo_store.UPLOAD_HOURS + 1)
        await db.photo_uploads.update_one({"id": inspection_recordings.PREFIX + rid}, {"$set": {"created_at": expired}})
        assert (await api.get(PATH + "/" + rid, headers=a)).status_code == 404
        expired_car = {**CAR, "inspection_recording_ids": [rid]}
        assert (await api.post("/api/submissions", headers=a, json=expired_car)).status_code == 409

    run(monkeypatch, scenario)
