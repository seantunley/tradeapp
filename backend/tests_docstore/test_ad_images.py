"""#592: an advertising slot's image lives in the photo store. Lists name it by its own content-hashed route (light=1)
or carry it as before (older apps); the route serves only images a slot names, only to admins, with a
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


async def _book(api, tokens, slot, image, dealership="DB", months=1):
    return await api.put(f"/api/admin/ads/{slot}", headers=auth(tokens["admin"]),
                         json={"dealership_id": dealership, "image_base64": image, "duration_months": months})


def test_lists_name_the_image_and_its_route_serves_it_cacheably(monkeypatch):
    async def scenario(api, tokens, db):
        from routes.ads import AD_CACHE_CONTROL
        booked = await _book(api, tokens, 1, AD)
        row = await db.advertising_slots.find_one({"slot_number": 1}, {"_id": 0})
        b = auth(tokens["admin"])
        light = (await api.get("/api/admin/ads?light=1", headers=b)).json()["slots"][:1]
        old_app = (await api.get("/api/admin/ads", headers=b)).json()["slots"][:1]
        admin_light = (await api.get("/api/admin/ads?light=1", headers=auth(tokens["admin"]))).json()["slots"][0]
        editor = (await api.get("/api/admin/ads/1", headers=auth(tokens["admin"]))).json()["slot"]
        url = light[0]["image_url"]
        relisted = (await api.get("/api/admin/ads?light=1", headers=b)).json()["slots"][0]["image_url"]  # same period
        img = await api.get(url)  # no sign-in header: the grant in the link, as an <img> fetches it
        etag = img.headers["etag"]
        again = await api.get(url, headers={"If-None-Match": etag})
        assert (await api.get(url, headers={"If-None-Match": f'"other", W/{etag}'})).status_code == 304
        assert (await api.get(url, headers={"If-None-Match": etag + "suffix"})).status_code == 200
        await db.users.update_one({"id": "adm"}, {"$inc": {"session_gen": 1}})
        assert (await api.get(url, headers={"If-None-Match": etag})).status_code == 401
        return booked.json(), row, light, old_app, admin_light, editor, img, again, AD_CACHE_CONTROL, relisted

    booked, row, light, old_app, admin_light, editor, img, again, cache, relisted = run(monkeypatch, scenario)
    assert relisted == light[0]["image_url"]  # a 12-hour photo grant: the same URL on the next list read, so the
    # browser reuses its copy (revalidated) instead of downloading again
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
    """A dealer cannot read a booked or expired image, even by hash or conditional request."""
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
        etag = {"If-None-Match": f'"{ended.rsplit("/", 1)[1]}"'}
        codes = {
            "dealer A, running": (await api.get(running, headers=a)).status_code,
            "dealer B, ended": (await api.get(ended, headers=b)).status_code,
            "admin, ended": (await api.get(ended, headers=adm)).status_code,
            "car photo hash": (await api.get(f"/api/ads/images/{car.split('/', 1)[1]}", headers=adm)).status_code,
            "not a hash": (await api.get("/api/ads/images/nope", headers=adm)).status_code,
            "no sign-in": (await api.get(running)).status_code,
            "grant for another path": (await api.get(f"{running}?{grant_for_ended}")).status_code,
            # a revalidation is checked as a first fetch: no 304 without the sign-in, nor for an ended ad
            "revalidation, no sign-in": (await api.get(ended, headers=etag)).status_code,
            "revalidation, dealer B, ended": (await api.get(ended, headers={**b, **etag})).status_code,
            "revalidation, admin": (await api.get(ended, headers={**adm, **etag})).status_code,
        }
        listed = (await api.get("/api/ads/active?light=1", headers=a)).json()["ads"]
        # the same image in an ended slot (found first) and a running one: shown, as the running slot lists it
        await db.advertising_slots.update_one({"slot_number": 2}, {"$set": {"ends_at": "2099-01-01T00:00:00+00:00"}})
        await _book(api, tokens, 1, AD2)
        await db.advertising_slots.update_one({"slot_number": 1}, {"$set": {"ends_at": "2020-01-01T00:00:00+00:00"}})
        codes["same image, one slot running"] = (await api.get(ended, headers=b)).status_code
        return codes, listed

    codes, listed = run(monkeypatch, scenario)
    assert codes == {"dealer A, running": 404, "dealer B, ended": 404, "admin, ended": 200, "car photo hash": 404,
                     "not a hash": 404, "no sign-in": 401, "grant for another path": 401,
                     "revalidation, no sign-in": 401, "revalidation, dealer B, ended": 404, "revalidation, admin": 304,
                     "same image, one slot running": 404}
    assert listed == []


def test_an_older_servers_save_and_a_save_before_stage_two_are_shown_inline(monkeypatch):
    """An older server (rolling deploy, compatible phase) replaces a slot's image but not its reference: the
    reference is stale (its stamp isn't the save's), so lists show the row's own image and the route no longer serves
    the old one. Before stage 2 is recorded, a save keeps the image on the row only and names nothing in the store."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import BLOBS
        b = auth(tokens["admin"])
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        await _book(api, tokens, 1, AD)
        old_url = (await api.get("/api/admin/ads?light=1", headers=b)).json()["slots"][0]["image_url"]
        await db.advertising_slots.update_one({"slot_number": 1}, {"$set": {  # the older server's save
            "image_base64": OLD, "updated_at": "2099-01-01T00:00:00+00:00"}})
        stale = ((await api.get("/api/admin/ads?light=1", headers=b)).json()["slots"][0],
                 (await api.get(old_url)).status_code,
                 (await api.get("/api/admin/ads/1", headers=auth(tokens["admin"]))).json()["slot"]["image_base64"])
        await db.migrations.insert_one({"id": photo_store.CUTOVER, "confirmed": True})  # recorded by #552's build
        photo_store._CONFIRMED[0] = 1
        await _book(api, tokens, 2, AD2)
        legacy = (await db.advertising_slots.find_one({"slot_number": 2}, {"_id": 0}),
                  (await api.get("/api/admin/ads?light=1", headers=b)).json()["slots"][1])
        await db.advertising_slots.delete_many({"slot_number": 1})
        swept = await photo_store.sweep()
        return stale, legacy, swept, await BLOBS.keys()

    from core import photo_store as ps
    monkeypatch.setattr(ps, "_CONFIRMED", [None])
    stale, legacy, swept, left = run(monkeypatch, scenario)
    ad, old_route, editor = stale
    assert ad["image_base64"] == OLD and "image_url" not in ad and old_route == 404 and editor == OLD
    row, listed = legacy
    assert row["image_base64"] == AD2 and "image_ref" not in row and listed["image_base64"] == AD2
    assert swept == 2 and left == set()  # nothing stored for the slot saved before stage 2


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
        light = (await api.get("/api/admin/ads?light=1", headers=auth(tokens["admin"]))).json()["slots"]
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await photo_store.move_existing()
        moved = await db.advertising_slots.find({}, {"_id": 0}).sort("slot_number", 1).to_list(None)
        await trash.move_to_trash(db, "advertising_slots", {"slot_number": 3}, label="ad 3", reason="test")
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back = [await photo_store.restore_inline(), await photo_store.restore_inline()]
        rows = await db.advertising_slots.find({}, {"_id": 0, "slot_number": 1, "image_base64": 1, "image_ref": 1}).sort("slot_number", 1).to_list(None)
        entry = await db.trash.find_one({"collection": "advertising_slots"}, {"_id": 0, "bundle": 1})
        return compatible, light, moved, back, rows, entry["bundle"][0]["documents"][0], await ad_images.uncovered()

    compatible, light, moved, back, rows, trashed, uncovered = run(monkeypatch, scenario)
    assert compatible["image_base64"] == AD and "image_ref" in compatible  # on the row and in the store
    assert light[0]["image_url"] and light[1]["image_base64"] == OLD and "image_url" not in light[1]
    assert all("image_base64" not in s and s["image_ref"] for s in moved)
    assert back[0]["ads"] == 3 and back[1]["ads"] == 0 and back[0]["failed"] == [] and back[0]["uncovered"] == []
    assert rows == [{"slot_number": 1, "image_base64": AD}, {"slot_number": 2, "image_base64": OLD}]  # no references left
    assert trashed["image_base64"] == AD2 and "image_ref" not in trashed and uncovered == []


def test_one_cutover_and_one_way_back_for_every_holder(monkeypatch):
    """Cars' photos, recon lines, drafts and ad slots, live and in the trash, moved by one cutover: the sweep in
    between keeps every byte any of them names, and one way back puts all of them back, verified, with nothing
    uncovered; lost bytes in any holder fail it closed."""
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from core.storage import BLOBS
        from test_draft_photos import DATA
        from test_recon_photos import LINES
        b = auth(tokens["b"])
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")  # everything written where older servers read it first
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": OLD}, "reconditioning_items": LINES}})
        draft = (await api.post("/api/drafts", headers=b, json={"data": DATA})).json()["draft"]["id"]
        await _book(api, tokens, 1, AD)
        await _book(api, tokens, 2, AD2)
        before = {"car": await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1, "reconditioning_items": 1}),
                  "draft": (await db.submission_drafts.find_one({"id": draft}, {"_id": 0}))["data"]}
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await photo_store.move_existing()
        await trash.move_to_trash(db, "advertising_slots", {"slot_number": 2}, label="ad 2", reason="test")
        await trash.move_to_trash(db, "submission_drafts", {"id": draft}, label="d", reason="test")
        named, swept = await BLOBS.keys(), await photo_store.sweep()
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back = await photo_store.restore_inline()
        after = {"car": await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1, "reconditioning_items": 1}),
                 "ad": (await db.advertising_slots.find_one({"slot_number": 1}, {"_id": 0}))}
        bundles = {e["collection"]: e["bundle"][0]["documents"][0]
                   for e in await db.trash.find({}, {"_id": 0, "collection": 1, "bundle": 1}).to_list(None)}
        # lost bytes: an ad saved off-record again, then its original disappears
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        await _book(api, tokens, 1, AD)
        key = (await db.advertising_slots.find_one({"slot_number": 1}, {"_id": 0}))["image_ref"]["original"]["key"]
        await db.photo_blobs.delete_many({"id": key})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        broken = await photo_store.restore_inline()
        return before, named, swept, back, after, bundles, broken

    before, named, swept, back, after, bundles, broken = run(monkeypatch, scenario)
    assert named and swept == 0  # every byte named by a car, a recon line, a draft or an ad, live or trashed, kept
    assert back["restored"] == 1 and back["recon"] == 1 and back["drafts"] == 1 and back["ads"] == 2
    assert back["failed"] == [] and back["uncovered"] == []
    assert after["car"] == before["car"] and after["ad"]["image_base64"] == AD and "image_ref" not in after["ad"]
    assert bundles["submission_drafts"]["data"] == before["draft"] and bundles["advertising_slots"]["image_base64"] == AD2
    assert broken["failed"] == ["ad:1"] and broken["uncovered"] == ["ad:1"]  # fails closed


def test_phone_picture_can_be_returned_unchanged_to_extend_a_booking(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        photo = _img("blue", (4032, 3024))
        before = (await _book(api, tokens, 3, photo)).json()["slot"]
        saved = (await api.get("/api/admin/ads/3", headers=auth(tokens["admin"]))).json()["slot"]
        extended = (await _book(api, tokens, 3, saved["image_base64"])).json()["slot"]
        assert extended["starts_at"] == before["starts_at"]
        assert extended["ends_at"] > before["ends_at"] and extended["duration_months"] == 2
        # Exercise the shared upper bound without allocating an oversized picture.
        monkeypatch.setattr(photo_store, "MAX_PIXELS", 4032 * 3024 - 1)
        assert (await _book(api, tokens, 3, photo)).status_code == 400

    run(monkeypatch, scenario)


def test_a_running_booking_changes_its_picture_alone_and_survives_being_replaced(monkeypatch):
    """#1614: 0 months changes the picture and keeps the dates; another dealership's booking moves the running one to
    the trash, picture included, from where it is restored once the slot is cleared."""
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        assert (await _book(api, tokens, 3, AD, months=0)).status_code == 400  # nothing booked: no dates to keep
        before = (await _book(api, tokens, 3, AD, months=2)).json()["slot"]
        changed = (await _book(api, tokens, 3, AD2, months=0)).json()
        dates = ("starts_at", "ends_at", "duration_months")
        assert [changed["slot"][k] for k in dates] == [before[k] for k in dates] and changed["added_months"] == 0
        assert (await api.get("/api/admin/ads/3", headers=adm)).json()["slot"]["image_base64"] == AD2
        assert (await _book(api, tokens, 3, AD, "DA", months=0)).status_code == 400  # another dealership needs its own months
        assert await db.trash.count_documents({}) == 0 and changed["replaced"] is False

        assert (await _book(api, tokens, 3, AD, "DA")).json()["replaced"] is True
        entry = await db.trash.find_one({"collection": "advertising_slots"}, {"_id": 0, "id": 1})
        assert (await api.post(f"/api/admin/trash/{entry['id']}/restore", headers=adm)).status_code == 409
        await api.delete("/api/admin/ads/3", headers=adm)
        assert (await api.post(f"/api/admin/trash/{entry['id']}/restore", headers=adm)).status_code == 200
        back = (await api.get("/api/admin/ads/3", headers=adm)).json()["slot"]
        assert (back["dealership_id"], back["image_base64"]) == ("DB", AD2) and [back[k] for k in dates] == [before[k] for k in dates]

        # An adjusted end date stays intact when the artwork changes.
        adjusted = "2099-01-02T12:00:00+00:00"
        await db.advertising_slots.update_one({"slot_number": 3}, {"$set": {"ends_at": adjusted}})
        edit = await _book(api, tokens, 3, AD, months=0)
        assert edit.json()["slot"]["ends_at"] == adjusted

        # A booking that has ended is replaced as before.
        await db.advertising_slots.update_one({"slot_number": 3}, {"$set": {"ends_at": "2020-01-01T00:00:00+00:00"}})
        assert (await _book(api, tokens, 3, AD, "DA")).json()["replaced"] is False
    run(monkeypatch, scenario)


def test_a_cleared_advert_is_not_restored_into_a_slot_booked_again(monkeypatch):
    """#1499: the slot would hold two adverts. The entry stays in the trash and goes back once the slot is empty."""
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        await _book(api, tokens, 3, AD)
        await api.delete("/api/admin/ads/3", headers=adm)
        entry = await db.trash.find_one({"collection": "advertising_slots"}, {"_id": 0, "id": 1})
        await _book(api, tokens, 3, AD2, "DA")
        refused = await api.post(f"/api/admin/trash/{entry['id']}/restore", headers=adm)
        rows = await db.advertising_slots.find({"slot_number": 3}, {"_id": 0, "dealership_id": 1}).to_list(None)
        kept = await db.trash.count_documents({"id": entry["id"]})
        await api.delete("/api/admin/ads/3", headers=adm)
        restored = await api.post(f"/api/admin/trash/{entry['id']}/restore", headers=adm)
        now = await db.advertising_slots.find({"slot_number": 3}, {"_id": 0, "dealership_id": 1}).to_list(None)
        return refused, rows, kept, restored.status_code, now

    refused, rows, kept, restored, now = run(monkeypatch, scenario)
    assert refused.status_code == 409 and "slot 3 holds another advert" in refused.json()["detail"]
    assert rows == [{"dealership_id": "DA"}] and kept == 1
    assert restored == 200 and now == [{"dealership_id": "DB"}]


def test_campaigns_are_admin_only_plans_even_inside_the_window(monkeypatch):
    async def scenario(api, tokens, db):
        admin, dealer = auth(tokens["admin"]), auth(tokens["a"])
        path = "/api/admin/ads/11"
        campaign = {"advertiser": "Repair Works", "headline": "Wheel repairs",
                    "placement": "recon_footer", "start": "2026-12-01", "end": "2027-01-31",
                    "state": "planned", "action": "Get a quote"}
        payload = {"campaign": campaign, "revision": None, "image_base64": AD}
        assert (await api.put(path, headers=dealer, json=payload)).status_code == 403
        assert (await api.get(path, headers=dealer)).status_code == 403
        for change in ({"state": "live"}, {"placement": "home"}, {"end": "2026-11-30"},
                       {"headline": " "}, {"url": "https://example.com"}, {"action": "Buy now"}):
            assert (await api.put(path, headers=admin, json={**payload, "campaign": {**campaign, **change}})).status_code == 422
        for bad in ("data:image/jpeg;base64,QQ==", AD.replace("jpeg", "png")):
            assert (await api.put(path, headers=admin, json={**payload, "image_base64": bad})).status_code == 400
        assert (await api.put("/api/admin/ads/1", headers=admin, json=payload)).status_code == 400
        assert (await api.put("/api/admin/ads/61", headers=admin, json=payload)).status_code == 400
        assert (await api.put(path, headers=admin, json=payload)).status_code == 200
        assert (await api.put(path, headers=admin, json=payload)).status_code == 409
        assert (await _book(api, tokens, 11, AD2)).status_code == 400
        await _book(api, tokens, 1, AD2)
        result = (await api.get("/api/admin/ads?light=1", headers=admin)).json()
        assert result["delivery_enabled"] is False and len(result["slots"]) == 10
        plan, = result["campaigns"]
        assert plan["active"] is False and plan["ends_at"] is None and "image_base64" not in plan
        url = plan["image_url"]
        assert (await api.get(url.split("?")[0], headers=dealer)).status_code == 404
        for who in (admin, dealer, auth(tokens["b"])):
            for query in ("", "?light=1"):
                assert (await api.get("/api/ads/active" + query, headers=who)).json() == {"ads": []}
        edit = {"campaign": {**campaign, "state": "paused"}, "revision": plan["updated_at"]}
        assert (await api.put(path, headers=admin, json=edit)).status_code == 200
        assert (await api.put(path, headers=admin, json=edit)).status_code == 409
        assert (await api.get(url)).status_code == 200
        saved = (await api.get(path, headers=admin)).json()["slot"]
        assert saved["image_base64"] == AD and saved["campaign"]["state"] == "paused"
        assert (await api.delete(path, headers=admin)).status_code == 409
        assert (await api.delete(path, params={"revision": plan["updated_at"]}, headers=admin)).status_code == 409
        assert (await api.delete(path, params={"revision": saved["updated_at"]}, headers=admin)).status_code == 200
        assert (await api.get(url)).status_code == 404
        assert (await api.put(path, headers=admin, json=edit)).status_code == 409
        assert (await api.put(path, headers=admin, json={**edit, "revision": None})).status_code == 200

    run(monkeypatch, scenario)


def test_booking_review_rotation_and_test_reports(monkeypatch):
    async def scenario(api, tokens, db):
        import asyncio
        import server
        from datetime import datetime, timedelta
        from core.ad_campaigns import SAST, PLACES
        admin = auth(tokens["admin"])
        second = await db.users.find_one({"id": "adm"}, {"_id": 0})
        second.update(id="reviewer", email="reviewer@example.com")
        await db.users.insert_one(second)
        reviewer = auth(server.sign_token("reviewer", second["email"], "admin", amr=("pwd", "otp")))
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Gauteng"}})
        await db.dealer_groups.insert_one({"id": "north", "name": "North", "dealership_ids": ["DA"]})
        path = "/api/admin/ads/"
        today = datetime.now(SAST).date()
        campaign = {"placement": "cover_inline", "advertiser": "Transport", "profile_id": 61, "headline": "Move stock",
                    "action": "Learn more", "destination": "https://example.com/stock.html", "priority": 5, "daily_cap": 1,
                    "province": "Gauteng", "group_id": "north", "state": "planned", "start": str(today),
                    "end": str(today + timedelta(days=1))}
        profile = {"name": "Transport", "kind": "partner", "domain": "example.com", "status": "approved"}
        rate = {"placement": "cover_inline", "daily_cents": 101, "capacity": 1}

        async def save(n, data, revision=None, status=200):
            r = await api.put(path + str(n), headers=admin, json={**data, "revision": revision})
            assert r.status_code == status, r.text
            if status == 200:
                return r.json()["slot"]["updated_at"]

        async def decide(n, revision, action, who=admin, status=200, note=""):
            r = await api.post(path + str(n) + "/review", headers=who,
                               json={"revision": revision, "decision": action, "note": note})
            assert r.status_code == status, r.text
            if status == 200:
                return r.json()["slot"]["updated_at"]

        profile_rev = await save(61, {"profile": profile, "image_base64": AD2})
        for n, key in enumerate(PLACES, 161):
            rev = await save(n, {"rate": {**rate, "placement": key}})
            if key == "cover_inline":
                rate_rev = rev
        await save(11, {"campaign": {**campaign, "destination": "https://other.example"}}, status=400)
        await save(11, {"campaign": {**campaign, "destination": "https://example.com/stock?a=1"}}, status=422)
        await save(11, {"campaign": {**campaign, "destination": "https://example.com/../stock"}}, status=422)
        rev = await save(11, {"campaign": campaign, "image_base64": AD})
        pending = await decide(11, rev, "submit")
        await decide(11, pending, "approve", status=403)
        await decide(11, pending, "return", reviewer, 400)
        returned = await decide(11, pending, "return", reviewer, note="Check dates")
        pending = await decide(11, returned, "submit")
        booked = await decide(11, pending, "approve", reviewer)
        await save(61, {"profile": profile}, profile_rev, 409)
        await save(11, {"campaign": campaign}, booked, 409)
        assert (await api.delete(path + "11", headers=admin, params={"revision": booked})).status_code == 409
        other = await save(12, {"campaign": {**campaign, "priority": 1}})
        pending = await decide(12, other, "submit")
        await decide(12, pending, "approve", reviewer, 409)
        rate_rev = await save(165, {"rate": {**rate, "capacity": 2, "daily_cents": 300}}, rate_rev)
        await decide(12, pending, "approve", reviewer, 409)
        pending = await decide(12, pending, "return", reviewer, note="Reprice")
        other = await decide(12, pending, "submit")
        await decide(12, other, "approve", reviewer)
        await save(165, {"rate": rate}, rate_rev, 409)
        listing = (await api.get(path[:-1] + "?light=1", headers=admin)).json()
        assert listing["profiles"][0]["image_url"] and len(listing["rates"]) == 8
        assert sorted(p["booking"]["total_cents"] for p in listing["campaigns"]) == [202, 600]
        assert (await api.get("/api/ads/active", headers=auth(tokens["a"]))).json() == {"ads": []}

        async def simulate(site="DA", event="next", ticket="", status=200):
            r = await api.post(path + "tools/preview", headers=admin, json={
                "placement": "cover_inline", "dealership_id": site, "event": event, "ticket": ticket})
            assert r.status_code == status, r.text
            return r.json()

        assert (await simulate("DB"))["selected"] is None
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        assert (await simulate("DB"))["selected"] is None  # right province, wrong group
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Free State"}})
        assert (await simulate())["selected"] is None  # right group, wrong province
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Gauteng"}})
        first = await simulate()
        assert first["selected"] == 11
        await simulate(event="click", ticket=first["ticket"], status=409)
        await asyncio.sleep(1.05)
        for event in ("impression", "engagement", "click"):
            assert (await simulate(event=event, ticket=first["ticket"]))["recorded"]
            assert not (await simulate(event=event, ticket=first["ticket"]))["recorded"]
        assert (await simulate())["selected"] == 12
        reports = (await api.get(path + "tools/reports", headers=admin)).json()["reports"]
        assert next(p for p in reports if p["slot_number"] == 11)["metrics"][str(today)] == {
            "impression": 1, "engagement": 1, "click": 1}
        paused = await decide(11, booked, "pause")
        resumed = await decide(11, paused, "resume")
        # Today's final day still counts. Yesterday's peak must block neither a reduction nor a new approval.
        for end, status in ((today, 409), (today - timedelta(days=1), 200)):
            for number in (11, 12):
                await db.advertising_slots.update_one({"slot_number": number}, {"$set": {
                    "campaign.start": str(today - timedelta(days=2)), "campaign.end": str(end)}})
            await save(165, {"rate": rate}, rate_rev, status)
        fresh = await save(13, {"campaign": campaign})
        await decide(13, await decide(13, fresh, "submit"), "approve", reviewer)
        released = await decide(11, resumed, "release")
        await save(11, {"campaign": campaign}, released)

    run(monkeypatch, scenario)
