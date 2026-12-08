"""#590: a draft's photos (car photos, the licence disc, recon line photos) live in the photo store. The row names them;
opening a draft gives its data exactly as saved, to the drafting dealer only; the list carries none; the one sweep
keeps them live and in the trash; and the staged cutover keeps older servers and apps working, with an exact way back."""
import base64
import io

from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def _img(colour: str, size=(1200, 900)) -> str:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, format="JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


FRONT, REAR, DISC, DENT = _img("red"), _img("navy"), _img("blue", (800, 500)), _img("grey", (640, 480))
DATA = {"make_name": "Kia", "model_name": "Rio", "year_registered": 2021, "mileage": "12 000",
        "photos": {"front": FRONT, "rear": REAR, "interior": ""}, "license_disk_data": DISC,
        "recon_items": [{"category": "Bodywork", "amount": "1 500", "photos": [DENT, DENT], "area": "Rear bumper"},
                        {"category": "Tyres", "amount": "900", "photos": [], "photo": DENT}]}
HEAVY = ("photos", "license_disk_data", "license_disk_photo", "recon_items")


def test_a_draft_keeps_its_photos_in_the_store_and_opens_exactly_as_saved(monkeypatch):
    async def scenario(api, tokens, db):
        from core.storage import BLOBS
        b = auth(tokens["b"])
        saved = await api.post("/api/drafts", headers=b, json={"data": DATA})
        draft_id = saved.json()["draft"]["id"]
        row = await db.submission_drafts.find_one({"id": draft_id}, {"_id": 0})
        blobs = len(await BLOBS.keys())
        again = await api.post("/api/drafts", headers=b, json={"id": draft_id, "data": DATA})  # the autosave again
        opened = (await api.get(f"/api/drafts/{draft_id}", headers=b)).json()["draft"]
        listed = (await api.get("/api/drafts", headers=b)).json()["drafts"]
        return saved, row, blobs, again, len(await BLOBS.keys()), opened, listed

    saved, row, blobs, again, blobs_after, opened, listed = run(monkeypatch, scenario)
    assert saved.status_code == again.status_code == 200
    # the row keeps no photo bytes: None where each was, and the server-written references
    assert row["data"]["photos"] == {"front": None, "rear": None, "interior": ""} and row["data"]["license_disk_data"] is None
    assert row["data"]["recon_items"][0]["photos"] == [None, None] and row["data"]["recon_items"][1]["photo"] is None
    assert len(row["media"]) == 6 and row["media_at"] == row["updated_at"]
    assert all(set(m["entry"]) == {"original"} for m in row["media"])  # originals only: no display copies for drafts
    assert blobs == 4 and blobs_after == 4  # FRONT, REAR, DISC, DENT: each stored once, however often it is saved
    assert FRONT not in str(saved.json()) and FRONT not in str(again.json())  # the answer doesn't send them back
    assert opened["data"] == DATA and "media" not in opened and "media_at" not in opened  # exactly as saved
    assert [d["id"] for d in listed] == [opened["id"]] and listed[0]["label"] == "2021 Kia Rio"
    assert not set(HEAVY) & set(listed[0]["data"]) and "media" not in listed[0] and listed[0]["data"]["mileage"] == "12 000"


def test_a_draft_and_its_disc_are_the_drafting_dealers_alone(monkeypatch):
    """Tenancy: another dealer, an admin and a cover agent can't open the draft; and a dealer can't make their own
    draft name someone else's bytes (only the server writes `media`; references in `data` are just text)."""
    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        draft_id = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]
        disc_key = next(m["entry"]["original"]["key"] for m in
                        (await db.submission_drafts.find_one({"id": draft_id}, {"_id": 0}))["media"] if m["at"] == ["license_disk_data"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        refused = [(await api.get(f"/api/drafts/{draft_id}", headers=auth(tokens[w]))).status_code for w in ("a", "admin")]
        listed = [(await api.get("/api/drafts", headers=auth(tokens[w]))).json()["drafts"] for w in ("a", "admin")]
        fake = {"photos": {"front": {"original": {"key": disc_key, "prefix": "data:image/jpeg;base64,"}}}}
        forged = (await api.post("/api/drafts", headers=auth(tokens["a"]), json={"data": fake, "id": draft_id}))
        mine = (await api.post("/api/drafts", headers=auth(tokens["a"]), json={"data": fake})).json()["draft"]["id"]
        opened = (await api.get(f"/api/drafts/{mine}", headers=auth(tokens["a"]))).json()["draft"]
        return refused, listed, forged.status_code, opened

    refused, listed, forged, opened = run(monkeypatch, scenario)
    assert refused == [404, 404] and listed == [[], []] and forged == 404
    assert DISC not in str(opened) and opened["data"]["photos"]["front"]["original"]["prefix"]  # kept as text, never bytes


def test_the_sweep_keeps_a_drafts_photos_live_and_in_the_trash(monkeypatch):
    """Discarding a draft moves it (and the references) to the trash: the sweep keeps its bytes; a restore brings it
    back whole; a replaced photo's old bytes, and a purged draft's, are swept."""
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from core.storage import BLOBS
        b = auth(tokens["b"])
        draft_id = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]
        await api.post("/api/drafts", headers=b, json={"id": draft_id, "data": {**DATA, "photos": {"front": FRONT}}})
        replaced = await photo_store.sweep()  # REAR is named by nothing now
        await api.delete(f"/api/drafts/{draft_id}", headers=b)
        trashed = await photo_store.sweep()
        entry = await db.trash.find_one({"collection": "submission_drafts"}, {"_id": 0, "id": 1})
        await trash.restore(db, entry["id"])
        opened = (await api.get(f"/api/drafts/{draft_id}", headers=b)).json()["draft"]
        await trash.move_to_trash(db, "submission_drafts", {"id": draft_id}, label="d", reason="test")
        entry = await db.trash.find_one({"collection": "submission_drafts"}, {"_id": 0, "id": 1})
        await trash.purge(db, entry["id"], "test")
        purged = await photo_store.sweep()
        return replaced, trashed, opened, purged, await BLOBS.keys()

    replaced, trashed, opened, purged, left = run(monkeypatch, scenario)
    assert replaced == 1 and trashed == 0 and opened["data"] == {**DATA, "photos": {"front": FRONT}}
    assert purged == 3 and left == set()  # FRONT, DISC, DENT went with the purged draft


def test_older_servers_and_apps_during_the_staged_cutover_and_the_way_back(monkeypatch):
    """Compatible phase: a save keeps the photos in data as well (an older server reads them) and an older server's own
    save (no media written) is never overlaid with stale photos. The recorded cutover moves them out exactly; the way
    back puts them back exactly, live and trashed, and reports nothing uncovered."""
    async def scenario(api, tokens, db):
        from core import draft_photos, photo_store
        b = auth(tokens["b"])
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        keep = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]
        compatible = await db.submission_drafts.find_one({"id": keep}, {"_id": 0})
        # an older server saves another draft with the front photo removed: it rewrites data and updated_at only
        other = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]
        await db.submission_drafts.update_one({"id": other}, {"$set": {
            "data": {**DATA, "photos": {"front": "", "rear": REAR}}, "updated_at": "2099-01-01T00:00:00+00:00"}})
        old_server = (await api.get(f"/api/drafts/{other}", headers=b)).json()["draft"]["data"]["photos"]
        # an older app's list read: no photo bytes, every field it shows
        listed = (await api.get("/api/drafts", headers=b)).json()["drafts"]
        await api.delete(f"/api/drafts/{other}", headers=b)
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await photo_store.move_existing()
        moved = await db.submission_drafts.find_one({"id": keep}, {"_id": 0})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back = [await photo_store.restore_inline(), await photo_store.restore_inline()]
        row = await db.submission_drafts.find_one({"id": keep}, {"_id": 0})
        return compatible, old_server, listed, moved, back, row, await draft_photos.uncovered()

    compatible, old_server, listed, moved, back, row, uncovered = run(monkeypatch, scenario)
    assert compatible["data"] == DATA and len(compatible["media"]) == 6  # kept where older servers read it, and stored
    assert old_server == {"front": "", "rear": REAR}  # the older server's save is its own: no stale photo put back
    assert all(set(d) >= {"id", "label", "updated_at"} and not set(HEAVY) & set(d["data"]) for d in listed)
    assert moved["data"]["photos"]["front"] is None and moved["media_at"] == moved["updated_at"]
    assert back[0]["drafts"] == 1 and back[1]["drafts"] == 0 and back[0]["failed"] == [] and back[0]["uncovered"] == []
    assert row["data"] == DATA and "media" not in row and uncovered == []  # as an older server writes the row


def test_before_stage_two_is_recorded_a_draft_is_saved_exactly_as_before(monkeypatch):
    """A cutover recorded by #552's build alone (its sweep doesn't know drafts): a save keeps the photos in data, names
    nothing in the store and stores no bytes; references from an earlier stage-2 save are dropped; nothing moves."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import BLOBS
        b = auth(tokens["b"])
        draft_id = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]  # stage 2 on
        await db.migrations.insert_one({"id": photo_store.CUTOVER, "confirmed": True})  # recorded by #552's build
        photo_store._CONFIRMED[0] = 1
        await api.post("/api/drafts", headers=b, json={"id": draft_id, "data": DATA})
        new = (await api.post("/api/drafts", headers=b, json={"data": {**DATA, "photos": {"front": REAR}}})).json()["draft"]["id"]
        await photo_store.move_existing()
        rows = {d["id"]: d for d in await db.submission_drafts.find({}, {"_id": 0}).to_list(None)}
        opened = (await api.get(f"/api/drafts/{new}", headers=b)).json()["draft"]["data"]
        return rows[draft_id], rows[new], opened, await BLOBS.keys()

    from core import photo_store as ps
    monkeypatch.setattr(ps, "_CONFIRMED", [None])
    old, new, opened, blobs = run(monkeypatch, scenario)
    assert old["data"] == DATA and "media" not in old and "media_at" not in old
    assert new["data"]["photos"] == {"front": REAR} and "media" not in new and opened["photos"] == {"front": REAR}
    assert blobs == set()  # the earlier save's bytes were named by nothing once it was saved again: swept


def test_one_way_back_for_cars_recon_lines_and_drafts_together(monkeypatch):
    """Every holder moved by one cutover and put back by one rollback: a car's recon lines and a draft, live and in the
    trash; the sweep in between deletes nothing any of them names; lost bytes in any holder fail it closed."""
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from core.storage import BLOBS
        from test_recon_photos import LINES
        b = auth(tokens["b"])
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        live = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]
        gone = (await api.post("/api/drafts", headers=b, json={"data": {**DATA, "photos": {"front": REAR}}})).json()["draft"]["id"]
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": LINES}})
        await db.submissions.insert_one({"id": "sub-t", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-T",
                                         "reconditioning_items": LINES})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await photo_store.move_existing()
        await api.delete(f"/api/drafts/{gone}", headers=b)
        await trash.move_to_trash(db, "submissions", {"id": "sub-t"}, label="t", reason="test")
        named = await BLOBS.keys()
        swept = await photo_store.sweep()
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back = await photo_store.restore_inline()
        draft = await db.submission_drafts.find_one({"id": live}, {"_id": 0, "data": 1})
        car = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "reconditioning_items": 1})
        bundles = {e["collection"]: e["bundle"][0]["documents"][0]
                   for e in await db.trash.find({}, {"_id": 0, "collection": 1, "bundle": 1}).to_list(None)}
        # lost bytes: a draft saved off-record again, then one of its blobs disappears
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await api.post("/api/drafts", headers=b, json={"id": live, "data": DATA})
        key = (await db.submission_drafts.find_one({"id": live}, {"_id": 0}))["media"][0]["entry"]["original"]["key"]
        await db.photo_blobs.delete_many({"id": key})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        broken = await photo_store.restore_inline()
        return named, swept, back, draft, car, bundles, broken, live

    named, swept, back, draft, car, bundles, broken, live = run(monkeypatch, scenario)
    from test_recon_photos import LINES
    assert named and swept == 0  # every byte named by a live or trashed car, recon line or draft is kept
    assert back["recon"] == 1 and back["drafts"] == 2 and back["failed"] == [] and back["uncovered"] == []
    assert draft["data"] == DATA and car["reconditioning_items"] == LINES
    assert bundles["submissions"]["reconditioning_items"] == LINES
    assert bundles["submission_drafts"]["data"]["photos"] == {"front": REAR}
    assert broken["failed"] == [f"draft:{live}"] and broken["uncovered"] == [f"draft:{live}"]  # fails closed
