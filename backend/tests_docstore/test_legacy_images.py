"""#148, part 1: photos records name by a Cloudinary link are copied into our own photo store (core/legacy_images),
with a fake download (no real Cloudinary call). Every holder is swapped in place (a car's photos and panel photos
keeping their other keys, a person's pictures, an ad slot, a trashed car's manifest), a Cloudinary thumbnail is made
again from the imported photo, a link Cloudinary no longer has is left and counted, nothing that isn't an image is
kept, only Cloudinary links of the shape the app shows are ever fetched, and the inventory counts what is left."""
import base64
import io

from PIL import Image

import core.legacy_images as legacy_images  # imported before the test database is patched in, so it gets it too
from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

CDN = "https://res.cloudinary.com/tradeapp/image/upload/v1/cars/"
FRONT, REAR, FACE, AD, GONE, PDF, TRASHED = (CDN + n for n in (
    "front.jpg", "rear.png", "face.jpg", "ad.jpg", "gone.jpg", "doc.pdf", "old.jpg"))


def _bytes(colour, fmt="JPEG", size=(1600, 1200)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, format=fmt)
    return out.getvalue()


FILES = {FRONT: _bytes("red"), REAR: _bytes("blue", "PNG"), FACE: _bytes("green", size=(300, 300)),
         AD: _bytes("orange", size=(2000, 1250)), PDF: b"%PDF-1.4 not a photo", TRASHED: _bytes("grey")}


def _fake(calls):
    async def fetch(link):
        calls.append(link)
        if link not in FILES:
            raise legacy_images.Gone()
        return FILES[link]
    return fetch


def test_every_holder_is_imported_in_place_and_what_is_left_is_counted(monkeypatch):
    async def scenario(api, tokens, db):
        import docstore
        from core import photo_store
        await photo_store.tables()
        capture = {"user_id": "ua", "at": "2026-01-01", "take_on": True}
        await db.submission_media.insert_one({"id": "sub-b", "photos": {"slots": {
            "front": {"url": FRONT}, "rear": {"url": REAR}, "interior": {"url": GONE}, "driver_side": {"url": PDF}}},
            "panel_photos": {"slots": {"bonnet": {"url": FRONT, "capture": capture}}}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"thumbnail": FRONT}})
        await db.user_media.insert_one({"id": "ub", "profile_pic": {"url": FACE}, "cover_photo": None})
        await docstore.prepare(db, ["advertising_slots", "trash"])
        await db.advertising_slots.insert_one({"slot_number": 1, "image_ref": {"url": AD}, "image_ref_at": "t"})
        await db.trash.insert_one({"id": "tr-1", "collection": "submissions", "bundle": [
            {"collection": "submissions", "documents": [{"id": "sub-old", "photos": {"front": TRASHED}}]},
            {"collection": "submission_media", "documents": [{"id": "sub-old", "photos": {"slots": {
                "front": {"url": TRASHED}}}}]}]})
        before = await legacy_images.inventory()
        calls = []
        first = await legacy_images.import_all(_fake(calls))
        again = await legacy_images.import_all(_fake(calls2 := []))
        media = await db.submission_media.find_one({"id": "sub-b"}, {"_id": 0})
        shown = await photo_store.originals("sub-b", ("photos",))
        sub = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "thumbnail": 1})
        person = await db.user_media.find_one({"id": "ub"}, {"_id": 0})
        ad = await db.advertising_slots.find_one({"slot_number": 1}, {"_id": 0})
        trash = await db.trash.find_one({"id": "tr-1"}, {"_id": 0})
        swept = await photo_store.sweep()  # the one sweep keeps every imported file: live and in the trash
        restored = await photo_store.rebuild_values({"t": trash["bundle"][1]["documents"][0]["photos"]["slots"]["front"]})
        after = await legacy_images.inventory()
        return before, calls, first, calls2, again, media, shown, sub, person, ad, trash, swept, restored, after

    before, calls, first, calls2, again, media, shown, sub, person, ad, trash, swept, restored, after = \
        run(monkeypatch, scenario)
    assert before["submission_media"]["rows"] == 1 and set(before["submission_media"]["fields"]) == {"photos", "panel_photos"}
    assert {"submissions", "user_media", "advertising_slots", "trash"} <= set(before)
    # The car names FRONT twice (a photo and a panel photo): one download for both.
    assert sorted(calls) == sorted([FRONT, REAR, GONE, PDF, FACE, AD, TRASHED])
    assert "submissions" not in after  # the list thumbnail no longer names Cloudinary
    slots = media["photos"]["slots"]
    assert set(slots["front"]) == {"original", "display"} and slots["front"]["display"]["type"] == "image/webp"
    assert slots["rear"]["original"]["prefix"] == "data:image/png;base64,"
    assert slots["interior"] == {"url": GONE} and slots["driver_side"] == {"url": PDF}  # gone, not an image: left
    bonnet = media["panel_photos"]["slots"]["bonnet"]
    assert bonnet["capture"]["user_id"] == "ua" and bonnet["original"] == slots["front"]["original"]
    assert base64.b64decode(shown["photos"]["front"].split(",", 1)[1]) == FILES[FRONT]  # byte for byte
    assert sub["thumbnail"].startswith("data:image/jpeg;base64,")  # made again from the imported photo
    assert set(person["profile_pic"]) == {"original", "display"} and person["cover_photo"] is None
    assert set(ad["image_ref"]) == {"original", "display"} and ad["image_ref"]["display"]["w"] == 1600
    assert ad["image_ref_at"] == "t"  # the row's own stamps untouched
    assert trash["bundle"][0]["documents"][0]["photos"]["front"] == TRASHED  # the record itself: as deleted
    assert restored["t"].startswith("data:image/jpeg;base64,") and swept >= 0
    assert first["links"] == {"imported": 5, "gone": 1, "not_image": 1}
    assert first["rows"] == {"submission_media": 1, "user_media": 1, "advertising_slots": 1, "trash": 1}
    assert sorted(calls2) == sorted([GONE, PDF]) and again["rows"] == {}  # done rows aren't read again
    assert after["submission_media"] == {"rows": 1, "fields": {"photos": 1}}  # the two left, counted
    assert "user_media" not in after and "advertising_slots" not in after


def test_only_cloudinary_image_links_of_the_shape_shown_are_fetched():
    ok = CDN + "a.jpg"
    assert legacy_images.legacy_link(ok) == ok
    for bad in ("http://res.cloudinary.com/x/image/upload/a.jpg", "https://evil.example/x/image/upload/a.jpg",
                "https://res.cloudinary.com.evil.example/x/image/upload/a.jpg", ok + "?x=1", ok + "#f",
                "https://user@res.cloudinary.com/x/image/upload/a.jpg", "https://res.cloudinary.com:8443/x/image/upload/a.jpg",
                "https://res.cloudinary.com/x/raw/upload/a.jpg", None, 5, "data:image/png;base64,AAAA"):
        assert legacy_images.legacy_link(bad) is None, bad
    assert legacy_images.links_in({"a": [{"url": ok}, {"url": "https://evil.example/a.jpg"}], "b": {"url": ok, "original": {}}}) == {ok}


def test_only_images_are_kept():
    import pytest
    assert legacy_images._decoded(_bytes("red")).startswith("data:image/jpeg;base64,")
    assert legacy_images._decoded(_bytes("red", "GIF")).startswith("data:image/jpeg;base64,")  # other images: JPEG
    with pytest.raises(legacy_images.NotImage):
        legacy_images._decoded(b"%PDF-1.4")
