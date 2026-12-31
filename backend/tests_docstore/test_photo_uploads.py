"""#565: a photo is uploaded as its own bytes while the dealer works, processed once (type sniffed, upright, no
metadata, display copy and thumbnail made), and the submission names it by `upload:<id>`: only the uploader's own,
for their dealership, used once."""
import base64
import io
import uuid

import pytest
from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_lifecycle import CAR


def _jpeg(size=(1600, 1200), exif_text=None) -> bytes:
    out = io.BytesIO()
    kw = {}
    if exif_text:
        exif = Image.Exif()
        exif[0x010E] = exif_text
        kw["exif"] = exif.tobytes()
    Image.new("RGB", size, "red").save(out, "JPEG", quality=70, **kw)
    return out.getvalue()


async def _ready(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                     "company_info": {"company_name": "A Motors"}}})


def _on_line(ref):
    """How the app names an upload on a recon line (models/submission._RECON_UPLOAD)."""
    return ref.replace("upload:", "upload://")


def test_upload_then_submit_by_reference(monkeypatch, caplog):
    caplog.set_level("INFO", logger="server")
    async def scenario(api, tokens, db):
        from core import photo_store
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await _ready(db)
        up = lambda body, h=a: api.post("/api/photo-uploads", headers={**h, "Content-Type": "image/jpeg"}, content=body)  # noqa: E731
        front = (await up(_jpeg(exif_text="secret"))).json()
        rear = (await up(_jpeg((1200, 1600)))).json()
        theirs = (await up(_jpeg(), b)).json()
        codes = {"not an image": (await up(b"<svg onload=alert(1)>")).status_code,
                 "empty": (await up(b"")).status_code,
                 "admin": (await up(_jpeg(), auth(tokens["admin"]))).status_code}
        codes["someone else's"] = (await api.post("/api/submissions", headers=a, json={
            **CAR, "photos": {"front": theirs["ref"]}})).status_code
        r = await api.post("/api/submissions", headers=a, json={**CAR, "photos": {"front": front["ref"], "rear": rear["ref"]}})
        sub_id = r.json()["id"]
        codes["used again"] = (await api.post("/api/submissions", headers=a, json={
            **CAR, "photos": {"front": front["ref"]}})).status_code
        record = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
        originals = await photo_store.originals(sub_id)
        media = (await api.get(f"/api/submissions/{sub_id}/media", headers=a)).json()["media"]
        left = await db.photo_uploads.count_documents({"user_id": "ua"})
        return front, codes, r.status_code, record, originals, media, left

    front, codes, status, record, originals, media, left = run(monkeypatch, scenario)
    assert front["ref"].startswith("upload:") and (front["w"], front["h"]) == (1600, 1200)
    assert codes == {"not an image": 422, "empty": 400, "admin": 403, "someone else's": 400, "used again": 400}
    assert status == 200 and "photos" not in record and record["thumbnail"].startswith("data:image/jpeg;base64,")
    import base64
    raw = base64.b64decode(originals["photos"]["front"].split(",", 1)[1])
    assert b"secret" not in raw and not dict(Image.open(io.BytesIO(raw)).getexif())  # re-encoded without metadata
    assert {d["slot"]: (d["w"], d["h"]) for d in media["photo_details"]} == {"front": (1000, 750), "rear": (750, 1000)}
    assert left == 0  # used uploads are gone; the manifest names their bytes
    metrics = [record.getMessage() for record in caplog.records if record.getMessage().startswith("submission saved ")]
    assert len(metrics) == 1
    assert "manual=True uploads=2 blobs=0 blob_bytes=0" in metrics[0]
    assert front["ref"] not in metrics[0] and record["id"] not in metrics[0]
    assert all(field in metrics[0] for field in ("valuation_ms=", "prepare_ms=", "write_ms=",
                                                 "sweep_wait_ms=", "sweep_hold_ms=", "store_ms="))


def test_an_upload_is_used_once_and_never_after_it_expires(monkeypatch):
    """#570 review: an upload is claimed inside the write's transaction, under the sweep lock. Two submissions using
    the same upload at once: one saves, the other is refused whole. One whose upload expired or was swept after it
    was checked is refused too, never saved with missing bytes. A body over the limit is refused as it streams."""
    import asyncio
    from datetime import datetime, timedelta, timezone

    async def scenario(api, tokens, db):
        from core import photo_store
        a = auth(tokens["a"])
        up = lambda: api.post("/api/photo-uploads", headers={**a, "Content-Type": "image/jpeg"}, content=_jpeg())  # noqa: E731

        async def checked():
            media = {"photos": {"front": (await up()).json()["ref"]}}
            return media, await photo_store.uploaded(media, "ua", "DA")

        media, ups = await checked()
        twice = await asyncio.gather(photo_store.put("car-1", await photo_store.prepare(media, ups)),
                                     photo_store.put("car-2", await photo_store.prepare(media, ups)), return_exceptions=True)
        stored = [await db.submission_media.count_documents({"id": c}) for c in ("car-1", "car-2")]
        media, ups = await checked()
        await db.photo_uploads.delete_many({})  # expired by its TTL, and its bytes swept, after it was checked
        await photo_store.sweep()
        swept = await asyncio.gather(photo_store.put("car-3", await photo_store.prepare(media, ups)), return_exceptions=True)
        media, ups = await checked()
        await db.photo_uploads.update_many({}, {"$set": {"created_at": datetime.now(timezone.utc) - timedelta(days=2)}})
        old = await asyncio.gather(photo_store.put("car-4", await photo_store.prepare(media, ups)), return_exceptions=True)
        big = await api.post("/api/photo-uploads", headers={**a, "Content-Type": "image/jpeg"},
                             content=b"\xff" * (photo_store.UPLOAD_MAX_BYTES + 1))
        left = [await db.submission_media.count_documents({"id": c}) for c in ("car-3", "car-4")]
        return twice, stored, swept, old, big.status_code, left

    twice, stored, swept, old, big, left = run(monkeypatch, scenario)
    from core.photo_store import UploadRefused
    assert sorted(type(r).__name__ for r in twice) == ["NoneType", "UploadRefused"] and sorted(stored) == [0, 1]
    assert isinstance(swept[0], UploadRefused) and isinstance(old[0], UploadRefused) and left == [0, 0]
    assert big == 413


def test_a_failed_media_batch_rolls_back_the_claim_and_manifest(monkeypatch):
    from core import photo_store

    async def scenario(api, tokens, db):
        ref = (await photo_store.accept_upload(_jpeg(), "ua", "DA"))["ref"]
        media = {"photos": {"front": ref, "rear": "A" * 400}}
        prepared = await photo_store.prepare(media, await photo_store.uploaded(media, "ua", "DA"))
        before = await photo_store.BLOBS.keys()
        put = photo_store.BLOBS.put_many

        async def fail(blobs):
            await put(blobs)
            raise OSError("storage unavailable")

        with monkeypatch.context() as patch:
            patch.setattr(photo_store.BLOBS, "put_many", fail)
            with pytest.raises(OSError):
                await photo_store.put("car", prepared)
        assert not await db.submission_media.find_one({"id": "car"})
        assert await photo_store.BLOBS.keys() == before  # database writes shared the transaction
        assert ref in await photo_store.uploaded(media, "ua", "DA")
        await photo_store.put("car", prepared)
        assert (await photo_store.originals("car"))["photos"]["rear"] == "A" * 400

    run(monkeypatch, scenario)


def test_staged_files_are_stored_before_the_lock_and_survive_a_sweep_until_named(monkeypatch):
    """#923: a write's new files are stored before its transaction, kept from the sweep by a hold taken under the
    sweep lock. A sweep between the upload and the manifest keeps them, also when the same bytes already sat unnamed
    in the store. put stores nothing under the lock and hands the hold to the manifest. A released hold leaves the
    files to the sweep; a hold that expired makes put store them again. Recovery snapshots don't require held files."""
    from core import media_refs, photo_store

    async def scenario(api, tokens, db):
        media = {"photos": {"front": "B" * 400, "rear": "C" * 400}}
        prepared = await photo_store.prepare(media)
        keys = set(prepared["blobs"])
        await photo_store.BLOBS.put_many(prepared["blobs"])  # the same bytes already stored, named by nothing
        stores = []
        put_many = photo_store.BLOBS.put_many

        async def counted(blobs):
            stores.append(sorted(blobs))
            await put_many(blobs)

        monkeypatch.setattr(photo_store.BLOBS, "put_many", counted)
        timings = {}
        await photo_store.stage(prepared, timings=timings)
        hold = prepared["hold"]
        await photo_store.sweep()  # between the upload and the manifest
        kept = keys <= await photo_store.BLOBS.keys()
        hold_row = await db.photo_uploads.find_one({"id": hold}, {"_id": 0})
        live = await photo_store._live_wanted()
        snapshot = await photo_store._live_wanted(held=False)
        await photo_store.put("car-a", prepared)
        after_put = (len(stores), await db.photo_uploads.count_documents({"id": hold}))
        await photo_store.sweep()
        named = keys <= await photo_store.BLOBS.keys()

        other = await photo_store.prepare({"photos": {"front": "D" * 400}})
        await photo_store.stage(other)
        await photo_store.release(other)
        await photo_store.sweep()
        released = set(other["blobs"]) & await photo_store.BLOBS.keys()

        late = await photo_store.prepare({"photos": {"front": "E" * 400}})
        await photo_store.stage(late)
        await db.photo_uploads.delete_many({"id": late["hold"]})  # expired by its TTL
        await photo_store.sweep()
        stores.clear()
        await photo_store.put("car-b", late)
        restored = set(late["blobs"]) <= await photo_store.BLOBS.keys()
        return kept, hold_row, live, snapshot, after_put, named, released, stores, restored, timings

    kept, hold_row, live, snapshot, after_put, named, released, stores, restored, timings = run(monkeypatch, scenario)
    assert kept and media_refs.is_hold(hold_row) and not hold_row.get("user_id")
    assert media_refs.keys(hold_row) <= live and not media_refs.keys(hold_row) & snapshot
    assert after_put == (1, 0)  # stored once, by stage; the hold went with the manifest
    assert named and not released
    assert len(stores) == 1 and restored  # a lost hold: put stores the files itself, under the lock
    assert set(timings) == {"hold", "staged"}


def test_an_upload_is_stored_outside_the_sweep_lock(monkeypatch):
    """#923: accept_upload stores its three files with no lock held, and leaves only the upload row naming them."""
    from core import photo_store

    async def scenario(api, tokens, db):
        held = []
        put_many = photo_store.BLOBS.put_many

        async def watched(blobs):
            held.append(await db.photo_uploads.count_documents({"id": {"$regex": "^hold-"}}))
            await put_many(blobs)

        monkeypatch.setattr(photo_store.BLOBS, "put_many", watched)
        ref = (await photo_store.accept_upload(_jpeg(), "ua", "DA"))["ref"]
        await photo_store.sweep()
        row = await db.photo_uploads.find_one({"id": ref[len(photo_store.UPLOAD_PREFIX):]}, {"_id": 0})
        holds = await db.photo_uploads.count_documents({"id": {"$regex": "^hold-"}})

        async def broken(blobs):
            raise OSError("storage unavailable")

        monkeypatch.setattr(photo_store.BLOBS, "put_many", broken)
        with pytest.raises(OSError):
            await photo_store.accept_upload(_jpeg((800, 600)), "ua", "DA")
        left = await db.photo_uploads.count_documents({"id": {"$regex": "^hold-"}})
        stored = photo_store._keys(row) <= await photo_store.BLOBS.keys()
        return held, holds, left, stored

    held, holds, left, stored = run(monkeypatch, scenario)
    assert held == [1] and holds == 0 and left == 0 and stored


@pytest.fixture
def own_photo_lock(monkeypatch):
    """This test's own name for the photo lock. CI runs four test processes on one database, so under the shared name
    `_lock_held` also saw the photo saves of the other three (#1638)."""
    from core import photo_store
    monkeypatch.setattr(photo_store, "SWEEP_LOCK", f"photo-blobs-{uuid.uuid4().hex}")


async def _lock_held(db) -> bool:
    """Whether any transaction holds the photo lock now: a photo save elsewhere would wait."""
    from core.photo_store import SWEEP_LOCK
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        return bool(await c.fetchval(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted AND ((classid::bigint << 32) | objid::bigint)"
            " = hashtext($1)::bigint AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
            SWEEP_LOCK))


def test_a_sweep_lists_the_store_with_the_lock_free_and_deletes_a_batch_at_a_time(monkeypatch, own_photo_lock):
    """#1499: a restart's sweep listed the whole bucket, then deleted, under the lock every photo save takes, so a save
    meanwhile could be refused as busy. The list is read first; the lock is held per small batch, and a file named
    between two batches is kept."""
    from core import photo_store
    monkeypatch.setattr(photo_store, "SWEEP_BATCH", 2, raising=False)

    async def scenario(api, tokens, db):
        store, seen = photo_store.BLOBS, []
        list_all, delete = store.keys, store.delete

        async def listed():
            seen.append(("list", await _lock_held(db)))
            return await list_all()

        async def deleted(keys):
            seen.append((len(keys), await _lock_held(db)))
            await delete(keys)
            if len(seen) == 2:  # after the first batch: another dealer uses the same photo as an unnamed one
                await db.submission_media.insert_one({"id": "car-n", "license_disk_photo": {"original": {"key": names[4], "prefix": ""}}})

        names = [f"original/{n}" * 4 for n in "abcde"]
        for name in names:
            await store.put(name, b"x" * 400, "image/jpeg")
        monkeypatch.setattr(store, "keys", listed)
        monkeypatch.setattr(store, "delete", deleted)
        swept, first = await photo_store.sweep(), list(seen)
        seen.clear()
        return swept, first, await photo_store.sweep(), seen, await list_all(), names

    swept, first, again, second, left, names = run(monkeypatch, scenario)
    assert first == [("list", False), (2, True), (2, True), (0, True)]
    assert swept == 4 and names[4] in left and not left & set(names[:4])
    assert again == 0 and second == [("list", False)]  # nothing to delete: the lock is never taken


def test_a_drafts_photos_are_stored_with_the_lock_free(monkeypatch, own_photo_lock):
    """#1499: a draft with new photos held the photo lock while they uploaded, so other saves waited for it."""
    from core import photo_store

    async def scenario(api, tokens, db):
        a, store, held = auth(tokens["a"]), photo_store.BLOBS, []
        put_many = store.put_many

        async def watched(blobs):
            if blobs:
                held.append(await _lock_held(db))
            await put_many(blobs)

        async def holds():
            return await db.photo_uploads.count_documents({"id": {"$regex": "^hold-"}})

        monkeypatch.setattr(store, "put_many", watched)
        photo = lambda shade: "data:image/jpeg;base64," + base64.b64encode(_jpeg((640, shade))).decode()  # noqa: E731
        body = {"create_key": "one-vehicle", "data": {"mileage": "12", "photos": {"front": photo(480)}}}
        made = (await api.post("/api/drafts/checkpoint", headers=a, json=body)).json()["draft"]
        after = await holds()
        await photo_store.sweep()
        opened = (await api.get(f"/api/drafts/{made['id']}", headers=a)).json()["draft"]["data"]
        # Refused inside the write (another device saved first): its new photo is left for the sweep, held by nothing.
        update = photo_store.stage

        async def raced(prepared, **kw):
            await update(prepared, **kw)
            await db.submission_drafts.update_one({"id": made["id"]}, {"$set": {"updated_at": "later"}})
        monkeypatch.setattr(photo_store, "stage", raced)
        lost = await api.post("/api/drafts/checkpoint", headers=a, json={"create_key": "one-vehicle",
            "id": made["id"], "revision": made["updated_at"], "data": {"photos": {"front": photo(500)}}})
        return held, after, opened == body["data"], lost.status_code, await holds(), await photo_store.sweep()

    held, after, same, lost, left, swept = run(monkeypatch, scenario)
    assert held == [False, False] and after == 0 and same
    assert lost == 409 and left == 0 and swept == 1


def test_in_the_compatible_phase_the_record_holds_the_uploaded_photo_itself(monkeypatch):
    """#552/#570 reviews: until PHOTOS_OFF_RECORD is set, a car submitted by upload references keeps the photos
    themselves on its record (as servers from before #546 read them), never a reference."""
    monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")

    async def scenario(api, tokens, db):
        from core import photo_store
        a = auth(tokens["a"])
        await _ready(db)
        up = await api.post("/api/photo-uploads", headers={**a, "Content-Type": "image/jpeg"}, content=_jpeg())
        r = await api.post("/api/submissions", headers=a, json={**CAR, "photos": {"front": up.json()["ref"]}})
        record = await db.submissions.find_one({"id": r.json()["id"]}, {"_id": 0})
        return record, await photo_store.originals(r.json()["id"])

    record, stored = run(monkeypatch, scenario)
    assert record["photos"]["front"].startswith("data:image/jpeg;base64,")
    assert record["photos"] == stored["photos"]  # the same photo on the record and in the store


@pytest.mark.parametrize("off_record, stage", [("1", 2), ("0", 2), ("1", 1)], ids=["moved", "compatible", "before stage two"])
def test_a_recon_photo_is_sent_by_its_upload(monkeypatch, off_record, stage):
    """#1029: a recon line names a photo uploaded while the dealer worked, with a car photo's checks. No record, manifest
    or answer holds the reference, whichever stage the photo store is in, and submitting does no photo work again."""
    monkeypatch.setenv("PHOTOS_OFF_RECORD", off_record)

    async def scenario(api, tokens, db):
        from core import photo_store
        photo_store._CONFIRMED[0] = stage
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await _ready(db)
        up = lambda body, h=a: api.post("/api/photo-uploads", headers={**h, "Content-Type": "image/jpeg"}, content=body)  # noqa: E731
        dent, scratch, theirs = (await up(_jpeg())).json(), (await up(_jpeg((1200, 1600)))).json(), (await up(_jpeg(), b)).json()
        line = lambda *photos: {"category": "Bodywork", "area": "Rear bumper", "amount_zar": 1500, "photos": list(photos)}  # noqa: E731
        car = lambda *lines, **more: {**CAR, "reconditioning_items": list(lines), **more}  # noqa: E731
        post = lambda body: api.post("/api/submissions", headers=a, json=body)  # noqa: E731
        refused = [(await post(car(line(_on_line(theirs["ref"]))))).status_code, (await post(car(line("upload://" + "0" * 32)))).status_code,
                   (await post(car(line("upload://elsewhere/x.jpg")))).status_code]
        left_after_refusal = await db.photo_uploads.count_documents({"user_id": "ua"})
        copies = []
        with monkeypatch.context() as patch:
            made = photo_store.display_copy
            patch.setattr(photo_store, "display_copy", lambda *args: copies.append(1) or made(*args))
            # The same upload on a car photo and a recon line is one upload, used once by one car.
            r = await post(car(line(_on_line(dent["ref"]), _on_line(scratch["ref"])), line(), photos={"front": dent["ref"]}))
        sub_id = r.json()["id"]
        refused.append((await post(car(line(_on_line(scratch["ref"]))))).status_code)  # used already
        record = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
        manifest = await db.submission_media.find_one({"id": sub_id}, {"_id": 0})
        shown = (await api.get(f"/api/submissions/{sub_id}?light=1", headers=a)).json()["submission"]
        whole = await photo_store.with_originals(record)
        return (refused, left_after_refusal, copies, r, record, manifest, shown, whole,
                await db.photo_uploads.count_documents({"user_id": "ua"}))

    from core import photo_store as ps
    monkeypatch.setattr(ps, "_CONFIRMED", [None])
    refused, left_after_refusal, copies, r, record, manifest, shown, whole, left = run(monkeypatch, scenario)
    assert refused == [400, 400, 422, 400] and left_after_refusal == 2 and r.status_code == 200 and left == 0
    assert "upload:" not in str(record) + str(manifest) + r.text + str(shown)
    assert copies == []
    moved = off_record == "1" and stage == 2
    assert ("photos" in record["reconditioning_items"][0]) is not moved
    assert ("reconditioning_items" in manifest) is (stage == 2)
    photos = whole["reconditioning_items"][0]["photos"]
    assert len(photos) == 2 and whole["reconditioning_items"][0]["photo"] == photos[0] and len(shown["reconditioning_items"][0]["photos"]) == 2
    import base64
    sizes = [Image.open(io.BytesIO(base64.b64decode(p.split(",", 1)[1]))).size for p in photos]
    assert sizes == [(1600, 1200), (1200, 1600)]  # the uploaded photos themselves, in order


def test_a_recon_photo_upload_that_expires_before_the_write_saves_nothing(monkeypatch):
    """#1029: recon uploads are claimed with the car's own, inside the write: gone by then, the car isn't saved."""
    async def scenario(api, tokens, db):
        from core import photo_store
        a = auth(tokens["a"])
        await _ready(db)
        ref = (await api.post("/api/photo-uploads", headers={**a, "Content-Type": "image/jpeg"}, content=_jpeg())).json()["ref"]
        put, before = photo_store.put, await db.submissions.count_documents({})

        async def late(*args, **kw):
            await db.photo_uploads.delete_many({})
            await put(*args, **kw)

        monkeypatch.setattr(photo_store, "put", late)
        r = await api.post("/api/submissions", headers=a, json={**CAR, "reconditioning_items": [
            {"category": "Bodywork", "amount_zar": 1500, "photos": [_on_line(ref)]}]})
        return r, await db.submissions.count_documents({}) - before

    r, saved = run(monkeypatch, scenario)
    assert r.status_code == 400 and "finish uploading" in r.json()["detail"] and saved == 0


@pytest.mark.parametrize("flow", ["create", "resubmit"])
def test_an_older_server_refuses_a_recon_upload_before_saving_and_takes_the_photos(monkeypatch, flow):
    """#1032 review: the upload went to this build, the form then reaches a server from before recon uploads (a deploy or
    a rollback). It must refuse, never save the car without the photo; the app sends the photos with the same key."""
    import base64
    import re
    from models import submission

    async def scenario(api, tokens, db):
        a = {**auth(tokens["a"]), "Idempotency-Key": "one-tap-1234"}
        await _ready(db)
        first, second = _jpeg((800, 600)), _jpeg((600, 800))
        refs = [(await api.post("/api/photo-uploads", headers={**a, "Content-Type": "image/jpeg"}, content=p)).json()["ref"]
                for p in (first, second)]
        path = "/api/submissions"
        if flow == "resubmit":
            old = (await api.post(path, headers=auth(tokens["a"]), json=CAR)).json()["id"]
            path = f"{path}/{old}/resubmit"
        cars = lambda: db.submissions.count_documents({})  # noqa: E731
        form = lambda photos: {**CAR, "reconditioning_items": [  # noqa: E731
            {"category": "Bodywork", "amount_zar": 1500, "photos": photos}]}
        before = await cars()
        with monkeypatch.context() as older:  # the validation of a server without this one line
            older.setattr(submission, "_RECON_UPLOAD", re.compile(r"(?!)"))
            refused = await api.post(path, headers=a, json=form([_on_line(r) for r in refs]))
            after_refusal = await cars()
            originals = ["data:image/jpeg;base64," + base64.b64encode(p).decode() for p in (first, second)]
            taken = await api.post(path, headers=a, json=form(originals))
        new = (taken.json().get("submission") or {}).get("id") or taken.json().get("id")
        kept = (await api.get(f"/api/submissions/{new}/media?original=1", headers=a)).json()["media"]
        return refused, after_refusal - before, taken, await cars() - before, kept["reconditioning_items"][0]["photos"] == originals

    refused, saved_by_refusal, taken, saved, photos_kept = run(monkeypatch, scenario)
    assert refused.status_code == 422 and "must be an uploaded image, not a link" in refused.text  # what the app looks for
    assert saved_by_refusal == 0 and taken.status_code == 200, taken.text
    assert saved == 1 and photos_kept
