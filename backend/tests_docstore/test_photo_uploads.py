"""#565: a photo is uploaded as its own bytes while the dealer works, processed once (type sniffed, upright, no
metadata, display copy and thumbnail made), and the submission names it by `upload:<id>`: only the uploader's own,
for their dealership, used once."""
import io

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
    import pytest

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
