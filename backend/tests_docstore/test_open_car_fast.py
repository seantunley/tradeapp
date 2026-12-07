"""#513: a car opens without its photos (light=1) and fetches them from /media, which keeps the full record's access
rules."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

PHOTOS = {"front": "data:image/jpeg;base64," + "A" * 4000, "rear": "data:image/jpeg;base64," + "B" * 4000}


def test_light_record_has_no_photos_and_media_brings_them(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": PHOTOS, "license_disk_photo": "C" * 3000,
                                                                     "thumbnail": "data:image/jpeg;base64,T"}})
        b = auth(tokens["b"])
        full = (await api.get("/api/submissions/sub-b", headers=b)).json()["submission"]
        light = (await api.get("/api/submissions/sub-b?light=1", headers=b)).json()["submission"]
        media = await api.get("/api/submissions/sub-b/media", headers=b)
        other = await api.get("/api/submissions/sub-b/media", headers=auth(tokens["a"]))
        return full, light, media.status_code, media.json(), other.status_code

    full, light, status, media, other = run(monkeypatch, scenario)
    assert full["photos"] == PHOTOS and "license_disk_photo" in full               # the full record is unchanged
    assert "photos" not in light and "license_disk_photo" not in light             # the page opens without them
    assert light["thumbnail"] and light["id"] == "sub-b" and light["reference"] == "TA-9"
    assert status == 200 and media["media"]["photos"] == PHOTOS and "license_disk_photo" in media["media"]
    assert set(media["media"]) <= {"photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo"}
    assert other == 403                                                            # same access check as the record
