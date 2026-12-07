"""#513: a car opens without its photos (light=1) and fetches them from /media, which keeps the full record's access
rules and view: owner, admin and a cover agent from another dealership each get exactly their full record's media."""
import base64
import io

from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

MEDIA = ("photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo")


def _img(fmt: str, colour: str) -> str:
    out = io.BytesIO()
    Image.new("RGB", (4, 4), colour).save(out, format=fmt)
    return f"data:image/{fmt.lower()};base64,{base64.b64encode(out.getvalue()).decode()}"


FRONT, DISC, PIC = _img("JPEG", "red"), _img("JPEG", "blue"), _img("PNG", "green")
PHOTOS = {"front": FRONT, "rear": "data:image/jpeg;base64,QkJCQg=="}  # rear isn't a real image: an agent never sees it


def test_light_and_media_split_the_full_record_for_every_viewer(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": PHOTOS, "license_disk_photo": DISC, "thumbnail": FRONT, "market_values": {"status": "ok"}}})
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PIC, "cover_photo": "https://evil.example/x.jpg"}})

        async def read(who):
            h = auth(tokens[who])
            full = (await api.get("/api/submissions/sub-b", headers=h)).json()["submission"]
            light = (await api.get("/api/submissions/sub-b?light=1", headers=h)).json()["submission"]
            media = (await api.get("/api/submissions/sub-b/media", headers=h)).json()["media"]
            return full, light, media

        a = auth(tokens["a"])  # another dealership, not a cover agent: refused like the full record
        denied = [(await api.get(p, headers=a)).status_code for p in ("/api/submissions/sub-b", "/api/submissions/sub-b/media")]
        missing = [(await api.get(p, headers=a)).status_code for p in ("/api/submissions/nope", "/api/submissions/nope/media")]
        owner, admin = await read("b"), await read("admin")
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        return denied, missing, owner, admin, await read("a")

    denied, missing, owner, admin, agent = run(monkeypatch, scenario)
    assert denied == [403, 403] and missing == [404, 404]
    for full, light, media in (owner, admin, agent):
        assert light == {k: v for k, v in full.items() if k not in MEDIA}            # light = full minus the media
        assert media == {k: full[k] for k in MEDIA if k in full}                     # /media = exactly full's media
        assert light["reference"] == "TA-9"
    full, light, media = owner
    assert light["thumbnail"] == FRONT
    assert media == {"photos": PHOTOS, "license_disk_photo": DISC, "submitter_profile_pic": PIC,
                     "submitter_cover_photo": "https://evil.example/x.jpg"}
    assert admin[2] == media
    full, _, media = agent  # the cover-agent allowlist: real images only, never the licence disc
    assert set(media) == {"photos", "submitter_profile_pic"} and set(media["photos"]) == {"front"}
    assert "license_disk_photo" not in full and "submitter_cover_photo" not in full
