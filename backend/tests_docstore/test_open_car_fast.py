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


def test_light_detail_can_include_the_same_authorised_gallery(monkeypatch):
    from core import photo_store, user_photos
    from test_session_renew import sign_in

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"market_values": {"status": "ok"}}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng", "secret": "private"}})
        await photo_store.save("sub-b", photos={"front": FRONT}, license_disk_photo=DISC)
        await user_photos.save("ub", profile_pic=PIC)
        owner = auth(await sign_in(api, db, "b@example.com"))
        url = "/api/submissions/sub-b"
        light = url + "?light=1&recon_links=1"
        bundled = light + "&gallery=1"

        async def compare():
            record = await api.get(light, headers=owner)
            gallery = await api.get(url + "/media", headers=owner)
            combined = await api.get(bundled, headers=owner)
            assert record.status_code == gallery.status_code == combined.status_code == 200
            assert set(record.json()) == {"submission"}
            assert combined.json() == {**record.json(), **gallery.json()}
            assert not any(value in combined.text for value in (FRONT, DISC, PIC, '"secret"', '"original"'))
            return combined.json()

        before = await compare()
        assert before["submission"]["dealership_province"] == "Gauteng"
        assert before["submission"]["cover_count"] == 0
        link = before["media"]["photos"]["front"]
        assert (await api.get(link)).status_code == 200
        await db.report_orders.insert_one({"id": "r1", "submission_id": "sub-b", "ordered_at": "2026-01-01"})
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "sub-b", "price_zar": 110000})
        summary = {"id": "owner-audio", "created_at": "2026-12-01", "mode": "guided"}
        await db.submission_media.update_one({"id": "sub-b"}, {"$set": {"recordings": [
            {**summary, "dealership_id": "DB", "original": {"key": "private-key"}},
            {**summary, "dealership_id": "DA", "id": "foreign-audio"}]}})
        after = await compare()
        assert after["submission"]["inspection_recordings"] == [summary]
        assert "private-key" not in str(after) and "foreign-audio" not in str(after)
        assert after["submission"]["cover_count"] == 1 and after["submission"]["report_orders"][0]["id"] == "r1"
        assert (await api.get(bundled, headers=auth(tokens["a"]))).status_code == 403
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent = await api.get(bundled, headers=auth(tokens["a"]))
        assert agent.status_code == 200 and "media" not in agent.json()
        assert "owner-audio" not in agent.text and "foreign-audio" not in agent.text
        assert "media" not in (await api.get(bundled, headers=auth(tokens["admin"]))).json()
        await db.submission_media.update_one({"id": "sub-b"}, {"$set": {"photos.slots.front.display.key": "bad"}})
        damaged = await api.get(bundled, headers=owner)
        assert damaged.status_code == 200 and "media" not in damaged.json()
        await photo_store.save("sub-b", photos={"front": FRONT})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": DISC}}})
        legacy = await api.get(bundled, headers=owner)
        assert legacy.status_code == 200 and "media" not in legacy.json() and DISC not in legacy.text
        assert (await api.post("/api/auth/logout", headers=owner)).status_code == 200
        assert (await api.get(link)).status_code == 401
        assert (await api.get(bundled, headers=owner)).status_code == 401

    run(monkeypatch, scenario)


def test_a_car_page_takes_few_trips_whoever_opens_it(monkeypatch, sent):
    """13 round trips before #1444, one after the other: the covers, the names, the province, the recordings and the
    recon photos each took their own, and the freshness of the car's own results read the whole car a second time."""
    from core import photo_store
    from routes import submission_ai
    from test_session_renew import sign_in

    async def scenario(api, tokens, db):
        await photo_store.save("sub-b", photos={"front": FRONT})
        car = {"make_name": "VW", "model_name": "Polo", "derivative_name": "1.0", "year": 2020, "tyre_condition": "Good"}
        made = {"input_fp": submission_ai._result_fp("tyre_estimate", car), "notes": "Fine"}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            **car, "market_values": {"status": "ok"}, "tyre_estimate": made, "reconditioning_items": [{"category": "Tyres"}]}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Zelda", "last_name": "Smit"}}})
        await db.report_orders.insert_one({"id": "r1", "submission_id": "sub-b", "status": "delivered", "ordered_at": "2026-01-01"})
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 110000})
        await db.submission_media.update_one({"id": "sub-b"}, {"$set": {"recordings": [
            {"id": "audio", "created_at": "2026-12-01", "mode": "guided", "dealership_id": "DB", "original": {"key": "k"}}]}})
        owner, admin = auth(await sign_in(api, db, "b@example.com")), auth(tokens["admin"])
        url = "/api/submissions/sub-b?light=1&recon_links=1&gallery=1"

        async def opened(who, trips):
            await api.get(url, headers=who)  # the statements are prepared
            sent.clear()
            answer = await api.get(url, headers=who)
            assert answer.status_code == 200 and len(sent) <= trips, [q[:90] for q in sent]
            return answer.json()["submission"]

        for who, trips in ((owner, 4), (admin, 4)):
            seen = await opened(who, trips)
            assert (seen["cover_count"], seen["highest_cover_by"], seen["dealership_province"]) == (1, "Zelda Smit", "Gauteng")
            assert seen["tyre_estimate"] == made and seen["report_orders"][0]["id"] == "r1"
            assert ("inspection_recordings" in seen) == (who is owner)  # the owner's own, never an admin's view
        # A result from before fingerprints is still checked against the reports, and one whose inputs changed goes.
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"tyre_estimate": {"notes": "Old"}}})
        assert (await opened(owner, 5))["tyre_estimate"]["inputs_unverified"] is True
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"tyre_estimate": made, "tyre_condition": "Worn"}})
        assert "tyre_estimate" not in await opened(owner, 5)

    run(monkeypatch, scenario)


def test_family_gallery_matches_authorised_links_and_rechecks_changes(monkeypatch):
    from core import photo_store, user_photos
    from test_session_renew import sign_in

    async def scenario(api, tokens, db):
        await photo_store.save("sub-b", photos={"front": FRONT, "rear": DISC}, license_disk_photo=DISC)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"submitted_by_user_id": "staff"}})
        await db.users.insert_one({"id": "staff", "dealership_id": "DB"})
        await user_photos.save("staff", profile_pic=PIC)
        owner = auth(await sign_in(api, db, "b@example.com"))
        url = "/api/submissions/sub-b/media"
        normal = await api.get(url + "?original=0", headers=owner)
        assert normal.status_code == 200
        assert "/people/staff/" in normal.json()["media"]["submitter_profile_pic"]
        collect = photo_store.GalleryAccess.collect

        def inspect(access, row):
            assert "original" not in row["gallery"] and "vin" not in row["gallery"]
            collect(access, row)

        async def unexpected(*args, **kwargs):
            raise AssertionError("The gallery should not need another metadata read")

        with monkeypatch.context() as mp:
            mp.setattr(photo_store.GalleryAccess, "collect", inspect)
            mp.setattr(photo_store, "media_snapshot", unexpected)
            fast = await api.get(url, headers=owner)
            assert fast.status_code == 200 and fast.json() == normal.json()
            stale = await api.get(url, headers={**owner, "X-Session-Family": "other"})
            assert stale.status_code == 409

        assert (await api.get(url + "?original=1", headers=owner)).json()["media"]["photos"]["front"] == FRONT
        await db.users.update_one({"id": "staff"}, {"$set": {"profile_pic": PIC}})
        assert (await api.get(url, headers=owner)).json()["media"]["submitter_profile_pic"] == PIC
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DA", "dealer_id": "ua"}})
        assert (await api.get(url, headers=owner)).status_code == 403
        assert (await api.post("/api/auth/logout", headers=owner)).status_code == 200
        assert (await api.get(url, headers=owner)).status_code == 401

    run(monkeypatch, scenario)


def test_family_photo_checks_the_current_vehicle_and_public_slot_with_the_session(monkeypatch):
    import docstore
    from core import photo_store
    from test_session_renew import sign_in

    async def scenario(api, tokens, db):
        await photo_store.save("sub-b", photos={"front": FRONT, "rear": DISC, "private": DISC}, license_disk_photo=DISC)
        token = await sign_in(api, db, "b@example.com")
        media = (await api.get("/api/submissions/sub-b/media", headers=auth(token))).json()["media"]
        link = media["photos"]["front"]
        bare = link.split("?")[0]
        snapshots = []
        collect = photo_store.PhotoAccess.collect

        def capture(access, row):
            collect(access, row)
            snapshots.append(access.rows)

        async def unexpected(*args, **kwargs):
            raise AssertionError("A normal session photo should need no second metadata read")

        with monkeypatch.context() as mp:
            mp.setattr(photo_store.PhotoAccess, "collect", capture)
            mp.setattr(docstore, "read_together", unexpected)
            image = await api.get(bare, headers=auth(token))
            assert image.status_code == 200
            conditional = {"If-None-Match": image.headers["etag"]}
            assert (await api.get(link, headers=conditional)).status_code == 304
            assert (await api.get(link.replace("sub-b", "sub-a"), headers=conditional)).status_code == 401
            assert len(snapshots) == 2
            car, manifest = snapshots[0]
            assert "vin" not in car and set(manifest) == {"id", "photos"}
            slots = manifest["photos"]["slots"]
            assert set(slots) == {"front"} and set(slots["front"]) == {"display"}
            assert set(slots["front"]["display"]) == {"key", "type"}

        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DA", "dealer_id": "ua"}})
        assert (await api.get(link, headers=conditional)).status_code == 403
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DB", "dealer_id": "ub"}})
        await photo_store.save("sub-b", photos={"front": DISC})
        assert (await api.get(link, headers=conditional)).status_code == 404

    run(monkeypatch, scenario)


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
        again = (await api.get("/api/submissions/sub-b/media", headers=auth(tokens["b"]))).json()["media"]
        front, disc = owner[2]["photos"]["front"], owner[2]["license_disk_photo"]
        bare = lambda u: u.split("?")[0]  # noqa: E731
        files = {  # an <img> sends no header: the link's grant is the only sign-in
            "front": await api.get(front), "disc": await api.get(disc)}
        etag = files["front"].headers["etag"]
        files |= {  # the browser asks again on every view; the server checks access, then sends no bytes
            "revalidated": await api.get(front, headers={"If-None-Match": etag}),
            "revalidated, other dealer": await api.get(bare(front), headers={**a, "If-None-Match": etag}),
            "grant on another path": await api.get(bare(disc) + "?" + front.split("?")[1]),
            "no grant": await api.get(bare(front)),
            "unknown": await api.get("/api/submissions/sub-b/photos/" + "0" * 40, headers=auth(tokens["b"])),
            "other dealer": await api.get(bare(front), headers=a)}
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent, agent_original = await read("a"), await read("a", "?original=1")
        files["agent front"] = await api.get(agent[2]["photos"]["front"])
        files["agent disc"] = await api.get(bare(disc), headers=a)  # the disc's own path, as a cover agent
        return not_moved, moved, record, denied, missing, owner, admin, original, again, files, agent, agent_original

    not_moved, moved, record, denied, missing, owner, admin, original, again, files, agent, agent_original = \
        run(monkeypatch, scenario)
    assert not_moved["photos"] == PHOTOS and not_moved["license_disk_photo"] == DISC  # before the move: as stored
    assert moved == [1, 0] and not set(MEDIA) & set(record) and record["thumbnail"] == FRONT
    assert denied == [403, 403] and missing == [404, 404]
    for full, light, _ in (owner, admin, agent):
        assert full == light and not set(MEDIA) & set(full) and full["reference"] == "TA-9"
    media = owner[2]
    assert set(media) == {*MEDIA, "photo_details"} and set(admin[2]) == set(media)
    assert again == media  # the same links all period: a reopened car's photos revalidate instead of downloading
    # display copies are their own files at hashed links: WebP, 1000 px on the long edge
    assert media["photos"]["front"].startswith("/api/submissions/sub-b/photos/")
    assert {(d["slot"], d["w"], d["h"]) for d in media["photo_details"]} == {("front", 1000, 750), (None, 1000, 750)}
    assert media["photos"]["rear"] == PHOTOS["rear"]  # a value that isn't an image is kept as it is
    for name in ("front", "disc", "agent front"):
        r = files[name]
        assert r.status_code == 200 and r.headers["content-type"] == "image/webp", name
        assert Image.open(io.BytesIO(r.content)).size == (1000, 750)
    # #561 review: a car photo is kept by the viewer's browser but checked with the server on every view (a sign-out
    # or lost access is seen at once); the licence disc is never kept at all
    assert files["front"].headers["cache-control"] == files["agent front"].headers["cache-control"] == "private, no-cache"
    assert files["disc"].headers["cache-control"] == "private, no-store, max-age=0" and "etag" not in files["disc"].headers
    assert files["revalidated"].status_code == 304 and files["revalidated"].content == b""
    assert files["revalidated"].headers["cache-control"] == "private, no-cache"
    assert files["revalidated, other dealer"].status_code == 403
    assert [files[k].status_code for k in ("grant on another path", "no grant", "unknown", "other dealer", "agent disc")] \
        == [401, 401, 404, 403, 404]
    assert files["unknown"].headers["cache-control"] == "private, no-store, max-age=0"
    assert original[2]["photos"] == PHOTOS and original[2]["license_disk_photo"] == DISC  # Edit & Re-submit: as uploaded
    for _, _, m in (agent, agent_original):  # the cover-agent allowlist: real images only, never the disc or an original
        assert set(m) == {"photos", "submitter_profile_pic", "photo_details"} and set(m["photos"]) == {"front"}
        assert [d["slot"] for d in m["photo_details"]] == ["front"]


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
    skip = ("tyre_estimate", "thumbnail", "thumbnail_rev")  # re-stamped; and the move made the missing list thumbnail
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
        from routes import cartrust
        recovered = await cartrust._disc_photo("sub-b")  # the plate recovery reads it from the real store (#597)
        return r.status_code, r.json(), record, await photo_store.originals("sub-b"), recovered

    status, body, record, stored, recovered = run(monkeypatch, scenario)
    assert status == 200 and "license_disk_photo" not in body["submission"] and "license_disk_photo" not in record
    assert stored == {"license_disk_photo": DISC} and recovered == DISC


# What the seed script stores (#145): a real small JPEG, and the older JPEG-shaped placeholder no decoder can read.
SEEDED = _img("JPEG", "grey", (320, 200))
PLACEHOLDER = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/" + "A" * 620 + "//Z"


def test_old_and_new_servers_side_by_side_and_the_way_back(monkeypatch):
    """#552 review: during a deploy's overlap or after a rollback an older server writes photos onto the record; this
    build then reads the record's own value first (media, PDFs) and the next move takes it into the store. Moving and
    restoring are exact (a valuation PDF's fingerprint is the same before, after and back), and seeded or
    undecodable legacy photos move without loss or a crash."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from routes import submission_pdfs
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": SEEDED, "rear": PLACEHOLDER, "left": ""}, "license_disk_photo": DISC, "thumbnail": FRONT}})
        owner = await db.users.find_one({"id": "ub"}, {"_id": 0})
        fp = lambda: submission_pdfs._valuation("sub-b", owner)  # noqa: E731
        before = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        fps = [(await fp())[1]]
        await photo_store.move_existing()
        fps.append((await fp())[1])
        moved = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        # an older server attaches a new disc photo the old way, on the record
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"license_disk_photo": FRONT}})
        overlap = ((await api.get("/api/submissions/sub-b/media", headers=auth(tokens["b"]))).json()["media"],
                   await photo_store.with_originals(await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})))
        await photo_store.move_existing()
        stored_disc = (await photo_store.originals("sub-b"))["license_disk_photo"]
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"license_disk_photo": DISC}})  # as it was
        await photo_store.move_existing()
        restored = [await photo_store.restore_inline(), await photo_store.restore_inline()]
        back = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        fps.append((await fp())[1])
        return before, moved, overlap, stored_disc, restored, back, fps

    before, moved, overlap, stored_disc, restored, back, fps = run(monkeypatch, scenario)
    assert "photos" not in moved and "license_disk_photo" not in moved
    media, rebuilt = overlap
    assert media["license_disk_photo"] == FRONT and rebuilt["license_disk_photo"] == FRONT  # the record's own value
    assert rebuilt["photos"] == before["photos"] and stored_disc == FRONT  # and the next move stores it
    assert [r["restored"] for r in restored] == [1, 0] and back == before  # the way back: the record exactly
    assert restored[0]["failed"] == restored[0]["uncovered"] == []  # verified: safe to deploy an older build
    assert fps[0] == fps[1] == fps[2]  # the valuation PDF is built from the same inputs throughout


def test_dealer_startup_skips_original_photos_without_changing_profile_or_admin(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import auth as routes
        reads = []
        original = routes._own_pictures

        async def tracked(user, *, full_record=False):
            reads.append(user["id"])
            return await original(user, full_record=full_record)

        monkeypatch.setattr(routes, "_own_pictures", tracked)
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": PIC, "cover_photo": FRONT, "referral_code": "DEALER"}})
        dealer = auth(tokens["a"])
        launch = (await api.get("/api/auth/me?startup=1", headers=dealer)).json()["user"]
        assert reads == []
        profile = (await api.get("/api/auth/me", headers=dealer)).json()["user"]
        assert profile == {**launch, "profile_pic": PIC, "cover_photo": FRONT}
        assert "profile_pic" not in launch and "cover_photo" not in launch
        assert (await api.get("/api/auth/me?startup=1", headers=auth(tokens["admin"]))).status_code == 200
        assert reads == ["ua", "adm"]
        assert (await api.get("/api/auth/me?startup=1")).status_code == 401

    run(monkeypatch, scenario)


def test_people_pictures_live_in_the_photo_store_and_show_as_links(monkeypatch):
    """#585: a dealer's profile picture and cover photo move off their user record into the photo store. A car page and
    the covers list show them as photo links in the car's context (revalidated on every view); a cover agent gets the
    submitter's real images, as the record's allowlist gives them; the Profile screen, the admin's editor and the
    valuation PDF get them as uploaded; the way back restores the record exactly."""
    PROFILE, COVER = _img("JPEG", "green", (1206, 1206)), _img("JPEG", "navy", (1205, 678))

    async def scenario(api, tokens, db):
        from core import user_photos
        from routes import submission_pdfs
        b, a, adm = auth(tokens["b"]), auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PROFILE, "cover_photo": COVER}})
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": PROFILE}})
        await db.cover_offers.insert_one({"id": "cov-1", "submission_id": "sub-b", "agent_user_id": "ua", "status": "active",
                                          "price_zar": 100000, "dealership_id": "DA"})
        owner = await db.users.find_one({"id": "ub"}, {"_id": 0})
        before = await db.users.find_one({"id": "ub"}, {"_id": 0})
        fps = [(await submission_pdfs._valuation("sub-b", owner))[1]]
        moved = await user_photos.move_existing()
        record = await db.users.find_one({"id": "ub"}, {"_id": 0})
        fps.append((await submission_pdfs._valuation("sub-b", owner))[1])
        media = (await api.get("/api/submissions/sub-b/media", headers=b)).json()["media"]
        pic = await api.get(media["submitter_profile_pic"])
        again = await api.get(media["submitter_profile_pic"], headers={"If-None-Match": pic.headers["etag"]})
        bare = media["submitter_profile_pic"].split("?")[0]
        refused = {"other dealer": (await api.get(bare, headers=a)).status_code,
                   "someone else": (await api.get(bare.replace("/people/ub/", "/people/adm/"), headers=b)).status_code}
        covers = (await api.get("/api/submissions/sub-b/covers", headers=b)).json()["covers"]
        agent_pic = await api.get(covers[0]["agent_profile_pic"])
        me = (await api.get("/api/auth/me", headers=b)).json()["user"]
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        as_agent = (await api.get("/api/submissions/sub-b/media", headers=a)).json()["media"]
        agent_view = await api.get(as_agent["submitter_cover_photo"])
        new_pic = _img("JPEG", "maroon", (800, 800))
        saved = await api.post("/api/admin/dealers/ub/photos", headers=adm, json={"profile_pic": new_pic})
        editor = (await api.get("/api/admin/dealers/ub", headers=adm)).json()["dealer"]
        listed = next(d for d in (await api.get("/api/admin/dealers", headers=adm)).json()["dealers"] if d["id"] == "ub")
        await user_photos.save("ub", profile_pic=PROFILE)  # as it was, for the round trip
        restored = await user_photos.restore_inline()
        back = await db.users.find_one({"id": "ub"}, {"_id": 0})
        return (moved, record, fps, media, pic, again, refused, agent_pic, me, as_agent, agent_view, saved.status_code,
                editor, listed, new_pic, restored, before, back)

    (moved, record, fps, media, pic, again, refused, agent_pic, me, as_agent, agent_view, saved, editor, listed,
     new_pic, restored, before, back) = run(monkeypatch, scenario)
    assert moved == 2 and not {"profile_pic", "cover_photo"} & set(record)  # the user record stays small
    assert fps[0] == fps[1]  # the valuation PDF is built from the same picture
    assert media["submitter_profile_pic"].startswith("/api/submissions/sub-b/people/ub/photos/")
    assert pic.status_code == 200 and pic.headers["content-type"] == "image/webp"
    assert pic.headers["cache-control"] == "private, no-cache" and Image.open(io.BytesIO(pic.content)).size == (1000, 1000)
    assert again.status_code == 304 and again.content == b""  # a reopen: no picture bytes
    assert refused == {"other dealer": 403, "someone else": 404}
    assert agent_pic.status_code == 200  # the covering dealer's picture, for the car's owner
    assert me["profile_pic"] == PROFILE and me["cover_photo"] == COVER  # the Profile screen: as uploaded
    assert set(as_agent) == {"submitter_profile_pic", "submitter_cover_photo"}  # real images: both, as today
    assert agent_view.status_code == 200 and agent_view.headers["content-type"] == "image/webp"
    assert saved == 200 and editor["profile_pic"] == new_pic and editor["cover_photo"] == COVER
    assert listed["has_photos"] is True and "profile_pic" not in listed and "cover_photo" not in listed
    pics = ("profile_pic", "cover_photo")
    assert restored["restored"] == 2 and restored["failed"] == restored["uncovered"] == []
    assert {k: back[k] for k in pics} == {k: before[k] for k in pics}  # the way back: exactly


def test_the_compatible_phase_keeps_every_photo_where_older_servers_read_it(monkeypatch):
    """#552 review, staged cutover: until PHOTOS_OFF_RECORD is set, a new car and a new disc photo are kept on the record
    (as servers from before #546 read them) and in the store, so an older server in the overlap or after a rollback
    sees every photo, and nothing needs restoring."""
    monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")

    async def scenario(api, tokens, db):
        from core import photo_store
        from routes import licence_disc
        from test_lifecycle import CAR
        monkeypatch.setattr(licence_disc, "_parse_license_disk_string", lambda raw: {"vin": "WVWZZZ1KZAW000009"})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        new = await api.post("/api/submissions", headers=auth(tokens["a"]), json={**CAR, "photos": {"front": FRONT}})
        car = await db.submissions.find_one({"id": new.json()["id"]}, {"_id": 0})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"vin": "TBC"}})
        await api.patch("/api/submissions/sub-b/license-disk", headers=auth(tokens["b"]),
                        json={"license_disk_data": "%MVL1CC%", "license_disk_photo": DISC})
        disc = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "license_disk_photo": 1})
        stored = [await photo_store.originals(new.json()["id"]), await photo_store.originals("sub-b")]
        return car, disc, stored, await photo_store.uncovered()

    car, disc, stored, uncovered = run(monkeypatch, scenario)
    assert car["photos"] == {"front": FRONT} and stored[0]["photos"] == {"front": FRONT}  # on the record and stored
    assert disc == {"license_disk_photo": DISC} and stored[1] == {"license_disk_photo": DISC}
    assert uncovered == []  # an older server sees every photo: nothing to restore


def test_the_way_back_fails_closed(monkeypatch):
    """#552 review: a photo whose bytes are missing is never half put back; the car is reported and the rollback says
    it is not safe. A car in the trash gets its photos back in the trash entry, so an older server restores it whole."""
    async def scenario(api, tokens, db):
        from core import photo_store
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": FRONT}, "license_disk_photo": DISC}})
        await db.submissions.insert_one({"id": "sub-t", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-T",
                                         "photos": {"front": SEEDED}})
        await photo_store.move_existing()
        await api.delete("/api/admin/submissions/sub-t", headers=auth(tokens["admin"]))  # to the trash, manifest too
        doc = await db.submission_media.find_one({"id": "sub-b"}, {"_id": 0})
        await db.photo_blobs.delete_many({"id": doc["license_disk_photo"]["original"]["key"]})  # lost bytes
        broken = await photo_store.restore_inline()
        record = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        entry = await db.trash.find_one({"collection": "submissions"}, {"_id": 0, "bundle": 1})
        return broken, record, entry

    broken, record, entry = run(monkeypatch, scenario)
    assert broken["failed"] == ["sub-b"] and broken["uncovered"] == ["sub-b"]  # not safe: the script exits 1
    assert "photos" not in record and "license_disk_photo" not in record  # nothing half put back
    trashed = next(p for p in entry["bundle"] if p["collection"] == "submissions")["documents"][0]
    assert broken["trash"] == 1 and trashed["photos"] == {"front": SEEDED}  # the trashed car has its photos again


def test_an_older_app_reads_the_api_as_before_in_the_compatible_phase(monkeypatch):
    """#552 review, old client / new API: until the cutover, a read without light=1 (as apps before #513 make it) gets
    the photos, the disc and the submitter's pictures from the record exactly as before; the current app's light=1 +
    /media flow gets them too. After the cutover a read is light whatever is asked (the other tests)."""
    monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": PHOTOS, "license_disk_photo": DISC,
                                                                   "market_values": {"status": "ok"}}})
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PIC}})
        old = (await api.get("/api/submissions/sub-b", headers=b)).json()["submission"]
        light = (await api.get("/api/submissions/sub-b?light=1", headers=b)).json()["submission"]
        media = (await api.get("/api/submissions/sub-b/media", headers=b)).json()["media"]
        return old, light, media

    old, light, media = run(monkeypatch, scenario)
    assert old["photos"] == PHOTOS and old["license_disk_photo"] == DISC and old["submitter_profile_pic"] == PIC
    assert not set(MEDIA) & set(light) and media["photos"] == PHOTOS and media["license_disk_photo"] == DISC


def test_the_one_sweep_keeps_every_kind_of_photo_bytes_still_named(monkeypatch):
    """#587 review: one sweep for every holder of photo bytes: a car's manifest, a trashed car's, a person's pictures,
    a trashed person's, and an upload not used yet (photo and thumbnail). An expired upload's bytes and bytes nothing
    names are deleted; a rollback (records restored, manifests kept) changes nothing for it."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import BLOBS
        names = ("live", "trashed", "user", "trashed-user", "upload", "thumb", "expired", "unused")
        keys = {n: f"original/{n}" for n in names}
        for k in keys.values():
            await BLOBS.put(k, b"x", "image/jpeg")
        entry = lambda n: {"original": {"key": keys[n], "prefix": ""}}  # noqa: E731
        await db.submission_media.insert_one({"id": "car-1", "photos": {"slots": {"front": entry("live")}}})
        await db.trash.insert_one({"id": "t1", "collection": "submissions", "bundle": [
            {"collection": "submission_media", "documents": [{"id": "car-2", "license_disk_photo": entry("trashed")}]}]})
        await db.user_media.insert_one({"id": "u1", "profile_pic": entry("user"), "cover_photo": None})
        await db.trash.insert_one({"id": "t2", "collection": "users", "bundle": [
            {"collection": "user_media", "documents": [{"id": "u2", "cover_photo": entry("trashed-user")}]}]})
        await db.photo_uploads.insert_many([{"id": "up1", "entry": entry("upload"), "thumb_key": keys["thumb"]},
                                            {"id": "up2", "entry": entry("expired"), "thumb_key": keys["expired"]}])
        await db.photo_uploads.delete_one({"id": "up2"})  # its time ran out
        swept = await photo_store.sweep()
        left = await BLOBS.keys()
        await photo_store.restore_inline()
        again = await photo_store.sweep()
        return swept, left, again, await BLOBS.keys(), keys

    swept, left, again, after, keys = run(monkeypatch, scenario)
    assert swept == 2 and left == {keys[n] for n in ("live", "trashed", "user", "trashed-user", "upload", "thumb")}
    assert again == 0 and after == left


def test_the_destructive_move_needs_the_recorded_cutover(monkeypatch):
    """#552 review: moving photos off records (and sweeping) runs only after an operator states every precondition
    (old servers drained, backup taken, rollback rehearsed) with PHOTOS_OFF_RECORD set; the rollback script withdraws
    the confirmation, so no restart moves them again."""
    import os
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
    import photos_back_on_records
    import photos_cutover

    async def scenario(api, tokens, db):
        from core import photo_store
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": PHOTOS}})
        codes = [await photos_cutover.main(["--old-servers-drained", "--backup-taken"])]  # one precondition missing
        unconfirmed = await photo_store.cutover_confirmed()
        codes.append(await photos_cutover.main(["--old-servers-drained", "--backup-taken", "--rollback-rehearsed"]))
        moved = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1})
        confirmed = await photo_store.cutover_confirmed()
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        codes.append(await photos_back_on_records.main())  # refused while the flag is set
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        codes.append(await photos_back_on_records.main())
        back = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        flag_alone = photo_store.off_record()  # the flag without the recorded cutover: writes stay on records
        return codes, unconfirmed, moved, confirmed, back, await photo_store.cutover_confirmed(), flag_alone

    from core import photo_store as ps
    monkeypatch.setattr(ps, "_CONFIRMED", [None])  # this process's copy of the marker, put back after the test
    codes, unconfirmed, moved, confirmed, back, still, flag_alone = run(monkeypatch, scenario)
    assert codes == [1, 0, 1, 0] and not unconfirmed and confirmed and moved == {} and back == {"photos": PHOTOS}
    assert not still and not flag_alone  # the rollback withdrew the confirmation, and writes follow it


def test_people_pictures_follow_the_person_and_the_relationship(monkeypatch):
    """#587 review: a covering dealer's picture is shown with a car only while their cover is on it; a person moved to
    the trash takes their pictures with them (whoever deletes them), keeps the bytes while they can be restored, and
    loses them when purged; an admin can't give pictures to a deleted dealer (no manifest without its person)."""
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store, user_photos
        from core.storage import BLOBS
        b, adm = auth(tokens["b"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": _img("JPEG", "olive", (600, 600))}})
        await db.cover_offers.insert_one({"id": "cov-1", "submission_id": "sub-b", "agent_user_id": "ua", "status": "active",
                                          "price_zar": 100000, "dealership_id": "DA"})
        await user_photos.move_existing()
        link = (await api.get("/api/submissions/sub-b/covers", headers=b)).json()["covers"][0]["agent_profile_pic"]
        codes = [(await api.get(link)).status_code]
        await db.cover_offers.delete_one({"id": "cov-1"})  # the cover is gone: so is the reason to show the picture
        codes.append((await api.get(link)).status_code)
        keys = photo_store._keys(await db.user_media.find_one({"id": "ua"}, {"_id": 0}))
        entry = await trash.move_to_trash(db, "users", {"id": "ua"}, label="ua", reason="test")
        in_trash = [await db.user_media.count_documents({"id": "ua"}), await photo_store.sweep(), keys <= await BLOBS.keys()]
        refused = (await api.post("/api/admin/dealers/ua/photos", headers=adm, json={"profile_pic": FRONT})).status_code
        orphan = await db.user_media.count_documents({"id": "ua"})
        await trash.purge(db, entry["id"], "test")
        await photo_store.sweep()
        purged = keys & await BLOBS.keys()
        return codes, in_trash, refused, orphan, purged

    codes, in_trash, refused, orphan, purged = run(monkeypatch, scenario)
    assert codes == [200, 404]  # shown with the car only while the cover is on it
    assert in_trash == [0, 0, True]  # manifest to the trash with the person; its bytes kept while restorable
    assert refused == 404 and orphan == 0 and purged == set()  # no manifest for a deleted dealer; purged: bytes gone


def test_the_sweep_is_ordered_with_every_reference_transfer(monkeypatch):
    """#552 review: a photo manifest moving between live and the trash (a delete, a restore) holds the sweep's lock, as
    a photo write does, so the sweep, which reads live and trash under that lock, never sees a transfer half done (live
    read before a restore commits, trash after) and never deletes bytes still named. Against real Postgres: each
    transfer is paused mid-way and a sweep started then waits for it, and keeps every byte it brings."""
    import asyncio
    import docstore

    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from core.storage import BLOBS
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": FRONT}, "license_disk_photo": DISC}})
        await photo_store.move_existing()
        keys = photo_store._keys(await db.submission_media.find_one({"id": "sub-b"}, {"_id": 0}))
        reached, release = asyncio.Event(), asyncio.Event()
        real_insert, real_delete = docstore.Collection.insert_many, docstore.Collection.delete_many

        async def paused(real, self, *a, **kw):
            if self.name == "submission_media":  # mid-transfer: the manifest written or removed, not committed
                reached.set()
                await release.wait()
            return await real(self, *a, **kw)
        monkeypatch.setattr(docstore.Collection, "insert_many", lambda self, *a, **kw: paused(real_insert, self, *a, **kw))
        monkeypatch.setattr(docstore.Collection, "delete_many", lambda self, *a, **kw: paused(real_delete, self, *a, **kw))

        async def during(transfer):
            reached.clear()
            release.clear()
            moving = asyncio.ensure_future(transfer)
            await reached.wait()
            await BLOBS.put("original/unnamed", b"x" * 400, "image/jpeg")  # with nothing to delete it never waits (#1499)
            sweeping = asyncio.ensure_future(photo_store.sweep())
            await asyncio.sleep(0.5)
            waited = not sweeping.done()  # it deletes nothing until the transfer has committed
            release.set()
            result, swept = await moving, await sweeping
            return waited, swept, keys <= await BLOBS.keys(), result

        deleted = await during(trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="sub-b", reason="test"))
        restored = await during(trash.restore(db, deleted[3]["id"]))
        live = await db.submission_media.count_documents({"id": "sub-b"})
        return deleted, restored, live

    deleted, restored, live = run(monkeypatch, scenario)
    assert deleted[:3] == (True, 1, True) and restored[:3] == (True, 1, True)  # waited, deleted only the unnamed one
    assert live == 1  # the manifest is live again, with every byte it names


def test_the_way_back_certifies_picture_bytes_not_presence(monkeypatch):
    """#587 review: a user record holding an empty or damaged picture (live or in the trash) gets the stored original
    back, verified; a usable value on the record is kept (it may be newer); a picture cleared in the store stays
    cleared; `uncovered` reports a damaged one until then; and the Profile never shows a damaged value over the stored
    original."""
    PROFILE, COVER, NEWER = _img("JPEG", "teal", (300, 300)), _img("JPEG", "plum", (400, 200)), _img("PNG", "gold", (8, 8))
    DAMAGED = "data:image/jpeg;base64,!!not base64!!"
    NOT_IMAGE = "data:image/jpeg;base64,YWJj"  # valid base64 of b"abc": not a picture
    head, data = COVER.split(",", 1)
    TRUNCATED = f"{head},{base64.b64encode(base64.b64decode(data)[: len(base64.b64decode(data)) // 2]).decode()}"

    async def scenario(api, tokens, db):
        import trash
        from core import user_photos
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PROFILE, "cover_photo": COVER}})
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": PROFILE, "cover_photo": COVER}})
        await user_photos.move_existing()
        await user_photos.save("ua", cover_photo=None)  # cleared in the store: nothing to bring back
        # Older servers wrote these meanwhile (or the values were damaged): ub empty and damaged, ua a newer good one.
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": NOT_IMAGE, "cover_photo": DAMAGED}})
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": NEWER}})
        shown = await user_photos.with_originals({"id": "ub", "profile_pic": "", "cover_photo": TRUNCATED})
        gaps = await user_photos.uncovered()
        live = await user_photos.restore_inline()
        ub = await db.users.find_one({"id": "ub"}, {"_id": 0})
        ua = await db.users.find_one({"id": "ua"}, {"_id": 0})
        # The trash: a damaged picture on a trashed record comes back the same way, and is read back.
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": TRUNCATED}})
        entry = await trash.move_to_trash(db, "users", {"id": "ub"}, label="ub", reason="test")
        trash_gaps = await user_photos.uncovered()
        in_trash = await user_photos.restore_inline()
        held = await db[__import__("governance").TRASH_COLLECTION].find_one({"id": entry["id"]}, {"_id": 0, "bundle": 1})
        doc = next(d for p in held["bundle"] if p["collection"] == "users" for d in p["documents"])
        return shown, gaps, live, ub, ua, entry["id"], trash_gaps, in_trash, doc

    shown, gaps, live, ub, ua, entry_id, trash_gaps, in_trash, doc = run(monkeypatch, scenario)
    assert (shown["profile_pic"], shown["cover_photo"]) == (PROFILE, COVER)  # empty or cut short: the original shows
    assert gaps == ["user:ub"]  # damaged or empty: not safe yet; ua (newer good value, cleared cover) is
    assert live["restored"] == 1 and live["failed"] == live["uncovered"] == []
    assert (ub["profile_pic"], ub["cover_photo"]) == (PROFILE, COVER)  # the originals, verified
    assert ua["profile_pic"] == NEWER and not ua.get("cover_photo")  # kept; the cleared one stays cleared
    assert trash_gaps == [f"trash:{entry_id}"]
    assert in_trash["trash"] == 1 and in_trash["failed"] == in_trash["uncovered"] == []
    assert (doc["profile_pic"], doc["cover_photo"]) == (PROFILE, COVER)


def test_a_picture_the_way_back_cant_check_fails_it_closed_and_the_move_keeps_good_originals(monkeypatch):
    """#587 re-review: a web link on the record that isn't the stored picture can't be checked, so the way back fails
    closed for that person (nothing written, not certified); and moving pictures off records again (a restart, or a
    second cutover after a rollback) never overwrites a good stored original with an empty or damaged record value,
    while a whole newer picture on the record is stored."""
    PROFILE, COVER, NEWER = _img("JPEG", "teal", (300, 300)), _img("JPEG", "plum", (400, 200)), _img("PNG", "gold", (8, 8))
    LINK = "https://images.example.com/someone-else.jpg"

    async def scenario(api, tokens, db):
        from core import user_photos
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PROFILE, "cover_photo": COVER}})
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": PROFILE, "cover_photo": COVER}})
        await user_photos.move_existing()
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": LINK}})
        closed = await user_photos.restore_inline()
        ub = await db.users.find_one({"id": "ub"}, {"_id": 0})
        # The move again: ua's record now holds an empty profile picture and a damaged cover; ub a newer whole one.
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": None, "cover_photo": "data:image/jpeg;base64,YWJj"}})
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": NEWER}, "$unset": {"cover_photo": ""}})
        await user_photos.move_existing()
        return (closed, ub, await user_photos.originals("ua"), await user_photos.originals("ub"),
                await db.users.find_one({"id": "ua"}, {"_id": 0}), await db.users.find_one({"id": "ub"}, {"_id": 0}))

    closed, ub, ua_store, ub_store, ua_rec, ub_rec = run(monkeypatch, scenario)
    assert "user:ub" in closed["failed"] and "user:ub" in closed["uncovered"]  # not safe: the script exits 1
    assert ub["profile_pic"] == LINK and "cover_photo" not in ub  # fail closed: nothing written for ub
    assert ua_store == {"profile_pic": PROFILE, "cover_photo": COVER}  # never overwritten by empty or damaged
    assert ub_store == {"profile_pic": NEWER, "cover_photo": COVER}  # a whole newer picture is stored
    assert not {"profile_pic", "cover_photo"} & (set(ua_rec) | set(ub_rec))  # the records hold no pictures again


def test_only_whole_pictures_become_stored_originals_and_a_damaged_one_certifies_nothing(monkeypatch):
    """#587 re-review: a malformed admin upload is refused before anything changes, so a good stored original stays;
    a damaged stored original (written before this check) can't be restored or certified, so the way back fails closed;
    and a different web link on a record never replaces a stored original on a move (it stays, for reconciling)."""
    PROFILE, COVER = _img("JPEG", "teal", (300, 300)), _img("JPEG", "plum", (400, 200))
    NOT_IMAGE, LINK = "data:image/jpeg;base64,YWJj", "https://images.example.com/legacy.jpg"

    async def scenario(api, tokens, db):
        from core import user_photos
        adm = auth(tokens["admin"])
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": PROFILE, "cover_photo": COVER}})
        await user_photos.move_existing()
        refused = await api.post("/api/admin/dealers/ub/photos", headers=adm, json={"profile_pic": NOT_IMAGE})
        kept = await user_photos.originals("ub")
        # A damaged original from before this check: stored as text, and the record holds the very same value.
        await db.user_media.update_one({"id": "ub"}, {"$set": {"cover_photo": {"text": NOT_IMAGE}}})
        await db.users.update_one({"id": "ub"}, {"$set": {"cover_photo": NOT_IMAGE}})
        gaps = await user_photos.uncovered()
        back = await user_photos.restore_inline()
        # A different web link on the record over a stored original: the move keeps both as they are.
        await db.users.update_one({"id": "ub"}, {"$set": {"profile_pic": LINK}, "$unset": {"cover_photo": ""}})
        await db.user_media.update_one({"id": "ub"}, {"$unset": {"cover_photo": ""}})
        await user_photos.move_existing()
        return (refused.status_code, kept, gaps, back, await user_photos.originals("ub"),
                await db.users.find_one({"id": "ub"}, {"_id": 0, "profile_pic": 1}))

    refused, kept, gaps, back, after, record = run(monkeypatch, scenario)
    assert refused == 422 and kept == {"profile_pic": PROFILE, "cover_photo": COVER}  # nothing changed
    assert "user:ub" in gaps  # a damaged original certifies nothing
    assert "user:ub" in back["failed"] and "user:ub" in back["uncovered"]  # fail closed: the script exits 1
    assert after == {"profile_pic": PROFILE}  # the stored original stays
    assert record == {"profile_pic": LINK}  # the link stays on the record, flagged for reconciling
