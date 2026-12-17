"""#1275: a car's list photo is its Front Quarter photo, the first photo every gallery shows, so a card and the car it
opens start on the same photo. Cars whose list photo was made from Front get it again once, from the stored copy."""
import base64
import io

from PIL import Image
from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def _img(colour: str) -> str:
    out = io.BytesIO()
    Image.new("RGB", (1600, 1200), colour).save(out, format="JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def _colour(data_url: str) -> str:
    with Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1]))) as im:
        r, g, _ = im.convert("RGB").getpixel((10, 10))
    return "red" if r > 200 and g < 40 else "green" if g > 100 and r < 40 else "other"


RED, GREEN = _img("red"), _img("green")  # Front, Front Quarter


def test_a_new_list_photo_is_the_front_quarter():
    from core.storage import thumbnail
    assert _colour(thumbnail({"front": RED, "front_quarter": GREEN})) == "green"
    assert _colour(thumbnail({"front": RED})) == "red"  # no Front Quarter: the next photo in the order


def test_cars_made_with_the_front_first_get_the_front_quarter_once(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import list_photo
        old = list_photo(base64.b64decode(RED.split(",", 1)[1]))  # what the old order made
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": RED, "front_quarter": GREEN}}})
        await db.submissions.insert_one({"id": "sub-c", "dealership_id": "DB", "status": "pending",
                                         "photos": {"front": RED}})
        await photo_store.move_existing()  # photos into the store
        # As cars moved before #1275 are: their list photo made in the old order, Front first.
        await db.submissions.update_many({"id": {"$in": ["sub-b", "sub-c"]}}, {"$set": {"thumbnail": old}})
        before = {s["id"]: s["thumbnail"] for s in await db.submissions.find({}, {"_id": 0, "id": 1, "thumbnail": 1})
                  .to_list(None)}
        changed = [await photo_store.refresh_list_photos(), await photo_store.refresh_list_photos()]
        after = {s["id"]: s["thumbnail"] for s in await db.submissions.find({}, {"_id": 0, "id": 1, "thumbnail": 1})
                 .to_list(None)}
        recorded = await db.migrations.find_one({"id": photo_store.LIST_PHOTO_RUN}, {"_id": 0, "cars": 1})
        return old, before, changed, after, recorded

    old, before, changed, after, recorded = run(monkeypatch, scenario)
    assert before == {"sub-b": old, "sub-c": old}
    assert changed == [1, 0] and recorded == {"cars": 1}  # once: the second start reads one row and stops
    assert _colour(after["sub-b"]) == "green"  # from the stored copy
    assert after["sub-c"] == old  # only a Front photo: already right


def test_a_partial_run_resumes_without_reading_a_good_car_again(monkeypatch):
    """#1277 review: one car's display copy can't be read. The next start retries only that car: the car that already
    succeeded is neither fetched nor encoded again. Then the run is recorded."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import list_photo
        old = list_photo(base64.b64decode(RED.split(",", 1)[1]))
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": RED, "front_quarter": GREEN}}})
        await db.submissions.insert_one({"id": "sub-c", "dealership_id": "DB", "status": "pending",  # its own copy
                                         "photos": {"front": RED, "front_quarter": _img("#00b400")}})
        await photo_store.move_existing()
        await db.submissions.update_many({"id": {"$in": ["sub-b", "sub-c"]}}, {"$set": {"thumbnail": old}})
        media = {r["id"]: r for r in await db[photo_store.MEDIA].find({}, {"_id": 0, "id": 1, "photos": 1}).to_list(None)}
        key = {i: media[i]["photos"]["slots"]["front_quarter"]["display"]["key"] for i in ("sub-b", "sub-c")}
        fetched, encoded, broken = [], [], {key["sub-c"]}
        real_get, real_encode = photo_store.BLOBS.get, photo_store.storage_list_photo

        async def get(k):
            fetched.append(k)
            return None if k in broken else await real_get(k)

        def encode(raw):
            encoded.append(1)
            return real_encode(raw)
        monkeypatch.setattr(photo_store.BLOBS, "get", get)
        monkeypatch.setattr(photo_store, "storage_list_photo", encode)
        first = await photo_store.refresh_list_photos(batch=1)
        mid = await db.migrations.find_one({"id": photo_store.LIST_PHOTO_RUN}, {"_id": 0})
        fetched_first, encoded_first = list(fetched), len(encoded)
        broken.clear()  # the copy is readable again
        second = await photo_store.refresh_list_photos(batch=1)
        done = await db.migrations.find_one({"id": photo_store.LIST_PHOTO_RUN}, {"_id": 0})
        thumbs = {s["id"]: s["thumbnail"] for s in await db.submissions.find(
            {"id": {"$in": ["sub-b", "sub-c"]}}, {"_id": 0, "id": 1, "thumbnail": 1}).to_list(None)}
        return key, first, mid, fetched_first, encoded_first, second, done, fetched, encoded, thumbs

    key, first, mid, fetched_first, encoded_first, second, done, fetched, encoded, thumbs = run(monkeypatch, scenario)
    assert first == 1 and "done_at" not in mid and mid["failed"] == ["sub-c"]
    assert fetched_first.count(key["sub-b"]) == 1 and encoded_first == 1
    assert second == 1 and done["done_at"] and done["failed"] == [] and done["cars"] == 2
    assert fetched.count(key["sub-b"]) == 1  # the good car: fetched once, over both starts
    assert fetched.count(key["sub-c"]) == 2 and len(encoded) == 2  # the failed one retried; one encode each
    assert _colour(thumbs["sub-b"]) == "green" and _colour(thumbs["sub-c"]) == "green"


def test_a_car_moved_after_the_run_is_recorded_gets_the_front_quarter(monkeypatch):
    """#1277 review: the move fails, so the run finds nothing to change and is recorded; the move succeeds on a later
    start. The car's list photo is made again from the photos it moves, so it isn't left on the old Front one."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import list_photo
        old = list_photo(base64.b64decode(RED.split(",", 1)[1]))
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": RED, "front_quarter": GREEN}, "thumbnail": old}})
        real = photo_store._move_one

        async def broken(sub_id):
            if sub_id == "sub-b":
                raise RuntimeError("store unreachable")
            return await real(sub_id)
        monkeypatch.setattr(photo_store, "_move_one", broken)
        await photo_store.move_existing()
        held = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1})
        await photo_store.refresh_list_photos()
        recorded = await db.migrations.find_one({"id": photo_store.LIST_PHOTO_RUN}, {"_id": 0, "id": 1})
        monkeypatch.setattr(photo_store, "_move_one", real)
        await photo_store.move_existing()  # the next start
        after = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1, "thumbnail": 1})
        return held, recorded, after

    held, recorded, after = run(monkeypatch, scenario)
    assert "photos" in held and recorded  # still on the record when the run was recorded
    assert "photos" not in after  # moved on the next start
    assert _colour(after["thumbnail"]) == "green"
