"""#513 and #546: a car's record carries no photos; they live in core/photo_store and a car page fetches their
display copies from /media, which keeps the record's access rules: owner, admin and a cover agent from another
dealership each get their own view (an agent: real images only, never the disc, never an original). The start-up move
copies, verifies and only then removes the photos from a record; it is idempotent and a PDF's inputs don't change."""
import base64
import io

from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

MEDIA = ("photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo")


def _img(fmt: str, colour: str, size=(1600, 1200)) -> str:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, format=fmt)
    return f"data:image/{fmt.lower()};base64,{base64.b64encode(out.getvalue()).decode()}"


FRONT, DISC, PIC = _img("JPEG", "red"), _img("JPEG", "blue"), _img("PNG", "green", (4, 4))
PHOTOS = {"front": FRONT, "rear": "data:image/jpeg;base64,QkJCQg=="}  # rear isn't a real image: an agent never sees it


def _size(data_url: str) -> tuple:
    return Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1]))).size


def test_the_record_has_no_photos_and_media_gives_each_viewer_its_view(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": PHOTOS, "license_disk_photo": DISC, "thumbnail": FRONT, "market_values": {"status": "ok"}}})
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PIC, "cover_photo": "https://evil.example/x.jpg"}})
        not_moved = (await api.get("/api/submissions/sub-b/media", headers=auth(tokens["b"]))).json()["media"]
        moved = [await photo_store.move_existing(), await photo_store.move_existing()]  # the second finds nothing
        record = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})

        async def read(who, query=""):
            h = auth(tokens[who])
            full = (await api.get("/api/submissions/sub-b", headers=h)).json()["submission"]
            light = (await api.get("/api/submissions/sub-b?light=1", headers=h)).json()["submission"]
            media = (await api.get(f"/api/submissions/sub-b/media{query}", headers=h)).json()["media"]
            return full, light, media

        a = auth(tokens["a"])  # another dealership, not a cover agent: refused like the record
        denied = [(await api.get(p, headers=a)).status_code for p in ("/api/submissions/sub-b", "/api/submissions/sub-b/media")]
        missing = [(await api.get(p, headers=a)).status_code for p in ("/api/submissions/nope", "/api/submissions/nope/media")]
        owner, admin, original = await read("b"), await read("admin"), await read("b", "?original=1")
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent, agent_original = await read("a"), await read("a", "?original=1")
        return not_moved, moved, record, denied, missing, owner, admin, original, agent, agent_original

    not_moved, moved, record, denied, missing, owner, admin, original, agent, agent_original = run(monkeypatch, scenario)
    assert not_moved["photos"] == PHOTOS and not_moved["license_disk_photo"] == DISC  # before the move: as stored
    assert moved == [1, 0] and not set(MEDIA) & set(record) and record["thumbnail"] == FRONT
    assert denied == [403, 403] and missing == [404, 404]
    for full, light, _ in (owner, admin, agent):
        assert full == light and not set(MEDIA) & set(full) and full["reference"] == "TA-9"
    media = owner[2]
    assert set(media) == set(MEDIA) and admin[2] == media
    # display copies: WebP, 1000 px on the long edge; a value that isn't an image is kept as it is
    assert media["photos"]["front"].startswith("data:image/webp;base64,") and _size(media["photos"]["front"]) == (1000, 750)
    assert media["photos"]["rear"] == PHOTOS["rear"]
    assert media["license_disk_photo"].startswith("data:image/webp;base64,")
    assert original[2]["photos"] == PHOTOS and original[2]["license_disk_photo"] == DISC  # Edit & Re-submit: as uploaded
    for _, _, m in (agent, agent_original):  # the cover-agent allowlist: real images only, never the disc or an original
        assert set(m) == {"photos", "submitter_profile_pic"} and set(m["photos"]) == {"front"}
        assert m["photos"]["front"].startswith("data:image/webp;base64,") and _size(m["photos"]["front"]) == (1000, 750)


def test_a_pdf_is_built_from_the_same_inputs_after_the_move(monkeypatch):
    """with_originals gives back exactly what the record held, so a stored PDF's fingerprint doesn't change; and an
    AI result made while the disc photo counted as an input stays current after the move."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from routes import submission_ai as ai
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {**PHOTOS, "left": ""}, "license_disk_photo": DISC}})
        before = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        reports = await ai._reports(before)
        old_fp = ai._input_fp(before, reports, skip=ai._NOT_INPUTS - {"license_disk_photo"})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"tyre_estimate": {"input_fp": old_fp, "estimate": {}},
                                                                   "ad_blurb": {"input_fp": "stale"}}})
        before = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        await photo_store.move_existing()
        after = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        rebuilt = await photo_store.with_originals(after)
        shown = await ai.current_ai_results(dict(after))
        return before, after, rebuilt, shown

    before, after, rebuilt, shown = run(monkeypatch, scenario)
    assert "photos" not in after
    skip = ("tyre_estimate", "thumbnail")  # re-stamped; and the move gave the record its missing list thumbnail
    assert {k: v for k, v in rebuilt.items() if k not in skip} == {k: v for k, v in before.items() if k not in skip}
    assert after["thumbnail"].startswith("data:image/jpeg")
    assert "tyre_estimate" in shown and "ad_blurb" not in shown  # current stays current; stale stays hidden


def test_a_new_car_and_a_new_disc_photo_go_to_the_store(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        from routes import licence_disc
        monkeypatch.setattr(licence_disc, "_parse_license_disk_string", lambda raw: {"vin": "WVWZZZ1KZAW000009"})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"vin": "TBC"}})
        r = await api.patch("/api/submissions/sub-b/license-disk", headers=auth(tokens["b"]),
                            json={"license_disk_data": "%MVL1CC%", "license_disk_photo": DISC})
        record = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        return r.status_code, r.json(), record, await photo_store.originals("sub-b")

    status, body, record, stored = run(monkeypatch, scenario)
    assert status == 200 and "license_disk_photo" not in body["submission"] and "license_disk_photo" not in record
    assert stored == {"license_disk_photo": DISC}
