"""#592: an advertising slot's image lives in the photo store. Lists name it by its own content-hashed route (light=1)
or carry it as before (older apps); the route serves only images a slot names, to whom the lists show them, with a
browser-cacheable answer and 304s; the one sweep keeps them live and in the trash; and the staged cutover moves them
off the rows exactly, with an exact way back."""
import base64
import io

from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def _img(colour: str, size=(2000, 1250), fmt="JPEG") -> str:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, format=fmt)
    return f"data:image/{fmt.lower()};base64," + base64.b64encode(out.getvalue()).decode()


AD, AD2 = _img("orange"), _img("purple", (800, 500), "PNG")
OLD = _img("teal", (400, 250))  # an image saved by a server from before the store


async def _book(api, tokens, slot, image, dealership="DB"):
    return await api.put(f"/api/admin/ads/{slot}", headers=auth(tokens["admin"]),
                         json={"dealership_id": dealership, "image_base64": image, "duration_months": 1})


def test_lists_name_the_image_and_its_route_serves_it_cacheably(monkeypatch):
    async def scenario(api, tokens, db):
        from routes.ads import AD_CACHE_CONTROL
        booked = await _book(api, tokens, 1, AD)
        row = await db.advertising_slots.find_one({"slot_number": 1}, {"_id": 0})
        b = auth(tokens["b"])
        light = (await api.get("/api/ads/active?light=1", headers=b)).json()["ads"]
        old_app = (await api.get("/api/ads/active", headers=b)).json()["ads"]
        admin_light = (await api.get("/api/admin/ads?light=1", headers=auth(tokens["admin"]))).json()["slots"][0]
        editor = (await api.get("/api/admin/ads/1", headers=auth(tokens["admin"]))).json()["slot"]
        url = light[0]["image_url"]
        img = await api.get(url)  # no sign-in header: the grant in the link, as an <img> fetches it
        etag = img.headers["etag"]
        again = await api.get(url, headers={"If-None-Match": etag})
        return booked.json(), row, light, old_app, admin_light, editor, img, again, AD_CACHE_CONTROL

    booked, row, light, old_app, admin_light, editor, img, again, cache = run(monkeypatch, scenario)
    assert "image_base64" not in row and set(row["image_ref"]) == {"original", "display"}  # off the row, in the store
    assert "image_base64" not in booked["slot"] and booked["slot"]["has_image"]
    assert len(light) == 1 and "image_base64" not in light[0] and light[0]["image_url"].startswith("/api/ads/images/")
    assert "image_base64" not in admin_light and admin_light["image_url"].startswith("/api/ads/images/")
    assert old_app[0]["image_base64"].startswith("data:image/webp;base64,")  # an older app: a data URL, as before
    assert editor["image_base64"] == AD  # the editor gets the original, to send back on save
    assert img.status_code == 200 and img.headers["content-type"] == "image/webp"
    assert img.headers["cache-control"] == cache and etag_ok(img.headers["etag"], light[0]["image_url"])
    shown = Image.open(io.BytesIO(img.content))
    assert shown.size == (1600, 1000) and not dict(shown.getexif())  # 1,600 px display copy, no metadata
    assert again.status_code == 304 and again.content == b"" and again.headers["cache-control"] == cache


def etag_ok(etag: str, url: str) -> bool:
    return etag.strip('"') == url.split("/api/ads/images/", 1)[1].split("?", 1)[0]


def test_the_image_route_serves_only_ad_images_to_whom_the_lists_show_them(monkeypatch):
    """Tenancy: the route serves no other photo store bytes (a car's photo by its hash), a finished ad's image only to
    an admin, a grant only for its own path; any signed-in dealer sees a running ad (ads are for everyone)."""
    async def scenario(api, tokens, db):
        from core import photo_store
        await _book(api, tokens, 1, AD)
        await _book(api, tokens, 2, AD2)
        await db.advertising_slots.update_one({"slot_number": 2}, {"$set": {"ends_at": "2020-01-01T00:00:00+00:00"}})
        await photo_store.save("sub-b", photos={"front": OLD})  # a car's photo: never through this route
        car = (await db.submission_media.find_one({"id": "sub-b"}, {"_id": 0}))["photos"]["slots"]["front"]["display"]["key"]
        slots = (await api.get("/api/admin/ads?light=1", headers=auth(tokens["admin"]))).json()["slots"]
        running, ended = slots[0]["image_url"].split("?")[0], slots[1]["image_url"].split("?")[0]
        grant_for_ended = slots[1]["image_url"].split("?")[1]
        a, b, adm = (auth(tokens[w]) for w in ("a", "b", "admin"))
        codes = {
            "dealer A, running": (await api.get(running, headers=a)).status_code,
            "dealer B, ended": (await api.get(ended, headers=b)).status_code,
            "admin, ended": (await api.get(ended, headers=adm)).status_code,
            "car photo hash": (await api.get(f"/api/ads/images/{car.split('/', 1)[1]}", headers=adm)).status_code,
            "not a hash": (await api.get("/api/ads/images/nope", headers=adm)).status_code,
            "no sign-in": (await api.get(running)).status_code,
            "grant for another path": (await api.get(f"{running}?{grant_for_ended}")).status_code,
        }
        listed = (await api.get("/api/ads/active?light=1", headers=a)).json()["ads"]
        return codes, listed

    codes, listed = run(monkeypatch, scenario)
    assert codes == {"dealer A, running": 200, "dealer B, ended": 404, "admin, ended": 200, "car photo hash": 404,
                     "not a hash": 404, "no sign-in": 401, "grant for another path": 401}
    assert [ad["slot_number"] for ad in listed] == [1]


def test_the_sweep_keeps_an_ads_image_live_and_in_the_trash(monkeypatch):
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from core.storage import BLOBS
        adm = auth(tokens["admin"])
        await _book(api, tokens, 1, AD2)
        await _book(api, tokens, 1, AD)  # a new image: the old one's bytes are named by nothing
        replaced = await photo_store.sweep()
        await api.delete("/api/admin/ads/1", headers=adm)  # cleared: to the trash, its reference with it
        trashed = await photo_store.sweep()
        entry = await db.trash.find_one({"collection": "advertising_slots"}, {"_id": 0, "id": 1})
        await trash.restore(db, entry["id"])
        editor = (await api.get("/api/admin/ads/1", headers=adm)).json()["slot"]
        return replaced, trashed, editor, len(await BLOBS.keys())

    replaced, trashed, editor, left = run(monkeypatch, scenario)
    assert replaced == 2 and trashed == 0 and editor["image_base64"] == AD and left == 2


def test_older_servers_and_apps_during_the_staged_cutover_and_the_way_back(monkeypatch):
    """Compatible phase: a save keeps the image on the row too (an older server reads it); a row an older server saved
    (no reference) is still listed and shown to a current app, inline. The recorded cutover moves images off exactly;
    the way back puts them back exactly, live and trashed, and reports nothing uncovered."""
    async def scenario(api, tokens, db):
        import trash
        from core import ad_images, photo_store
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        await _book(api, tokens, 1, AD)
        compatible = await db.advertising_slots.find_one({"slot_number": 1}, {"_id": 0})
        await db.advertising_slots.insert_one({"slot_number": 2, "dealership_id": "DA", "dealership_name": "A Motors",
                                               "image_base64": OLD, "image_bytes": 9, "ends_at": "2099-01-01T00:00:00+00:00"})
        await db.advertising_slots.insert_one({"slot_number": 3, "dealership_id": "DA", "image_base64": AD2,
                                               "image_bytes": 9, "ends_at": "2099-01-01T00:00:00+00:00"})
        light = (await api.get("/api/ads/active?light=1", headers=auth(tokens["a"]))).json()["ads"]
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await photo_store.move_existing()
        moved = await db.advertising_slots.find({}, {"_id": 0}).sort("slot_number", 1).to_list(None)
        await trash.move_to_trash(db, "advertising_slots", {"slot_number": 3}, label="ad 3", reason="test")
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back = [await photo_store.restore_inline(), await photo_store.restore_inline()]
        rows = await db.advertising_slots.find({}, {"_id": 0, "slot_number": 1, "image_base64": 1}).sort("slot_number", 1).to_list(None)
        entry = await db.trash.find_one({"collection": "advertising_slots"}, {"_id": 0, "bundle": 1})
        return compatible, light, moved, back, rows, entry["bundle"][0]["documents"][0], await ad_images.uncovered()

    compatible, light, moved, back, rows, trashed, uncovered = run(monkeypatch, scenario)
    assert compatible["image_base64"] == AD and "image_ref" in compatible  # on the row and in the store
    assert light[0]["image_url"] and light[1]["image_base64"] == OLD and "image_url" not in light[1]
    assert all("image_base64" not in s and s["image_ref"] for s in moved)
    assert back[0]["ads"] == 3 and back[1]["ads"] == 0 and back[0]["failed"] == [] and back[0]["uncovered"] == []
    assert rows == [{"slot_number": 1, "image_base64": AD}, {"slot_number": 2, "image_base64": OLD}]
    assert trashed["image_base64"] == AD2 and uncovered == []
