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


def test_every_list_says_when_a_cars_photo_was_made_again(monkeypatch):
    """PR 1463 review: both replacements leave `updated_at` alone, so an app that kept the old photo never asked again."""
    from datetime import datetime, timezone

    from test_api_core import auth
    now = datetime.now(timezone.utc).isoformat()
    front, quarter = RED, GREEN

    async def scenario(api, tokens, db):
        from core import photo_store
        from routes.submission_ai import _fingerprint
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "price": 5, "priced_at": now,
               "created_at": now, "updated_at": now}
        await db.submissions.delete_many({})
        await db.submissions.insert_many([
            {**car, "id": "moved", "thumbnail": "old", "photos": {"front": front, "front_quarter": quarter}},
            {**car, "id": "kept", "thumbnail": "old", "photos": {"front": front}}])

        async def revisions():
            mine, admin = auth(tokens["b"]), auth(tokens["admin"])
            lists = [(await api.post("/api/vehicle-page", headers=mine, json={"history": h, "pictures": False})).json()
                     ["submissions"] for h in (False, True)]
            lists.append((await api.get("/api/stats/deal-outcomes/list?snapshot=1&pictures=0", headers=mine)).json()["pending"])
            lists.append((await api.get("/api/admin/submissions", headers=admin)).json()["submissions"])
            seen = [{r["id"]: (r["updated_at"], r.get("thumbnail_rev")) for r in rows} for rows in lists]
            assert len(seen[0]) == 2 and all(rows == seen[0] for rows in seen), seen
            return seen[0]

        steps = [await revisions()]
        await photo_store.move_existing()  # the photo move makes one list photo again
        steps.append(await revisions())
        await db.submissions.update_one({"id": "moved"}, {"$set": {"thumbnail": "old"}, "$unset": {"thumbnail_rev": ""}})
        await photo_store.refresh_list_photos()  # and so does the front-quarter run
        steps.append(await revisions())
        stored = await db.submissions.find_one({"id": "moved"}, {"_id": 0})
        without = {k: v for k, v in stored.items() if k != "thumbnail_rev"}
        return steps, _colour(stored["thumbnail"]), _fingerprint(stored) == _fingerprint(without)

    (before, moved, refreshed), colour, same_inputs = run(monkeypatch, scenario)
    assert before == {"moved": (now, None), "kept": (now, None)}
    assert moved["moved"][0] == now and len(moved["moved"][1]) == 12 and moved["kept"] == (now, None)
    assert refreshed["moved"][0] == now and refreshed["moved"][1] not in (None, moved["moved"][1])  # from the display copy
    assert refreshed["kept"] == (now, None) and colour == "green"
    assert same_inputs  # AI results don't look stale for it
