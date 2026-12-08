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


def test_upload_then_submit_by_reference(monkeypatch):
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
