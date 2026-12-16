"""#591: a car's recon line photos live in its photo manifest (core/photo_store), not on the record. The car page (every
app, old and new) gets display copies on the lines; a cover agent through the allowlist; the reconditioning PDF and
Edit & Re-submit the originals, exactly, so a stored PDF's fingerprint doesn't change. The staged cutover moves them
off existing records (AI results stay current) and the way back puts them back exactly, live and in the trash."""
import base64
import io

from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def _img(colour: str, size=(1600, 1200)) -> str:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, format="JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


DENT, SCRATCH = _img("grey"), _img("brown", (1200, 1600))
LINES = [{"category": "Bodywork", "label": "Bodywork", "area": "Rear bumper", "amount_zar": 1500.0,
          "photos": [DENT, SCRATCH], "photo": DENT},
         {"category": "Tyres", "label": "Tyres", "area": None, "amount_zar": 900.0, "photos": [], "photo": None},
         {"category": "Glass", "label": "Glass", "amount_zar": 300.0}]  # an older line: no photo keys at all
BARE = [{k: v for k, v in line.items() if k not in ("photos", "photo")} for line in LINES]


def _webp(v):
    return isinstance(v, str) and v.startswith("data:image/webp;base64,")


def test_a_new_car_keeps_its_recon_photos_in_the_store_and_each_viewer_gets_its_view(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        from test_lifecycle import CAR
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "Bea", "last_name": "B", "phone": "0820000000"},
                                                         "company_info": {"company_name": "B Motors"}}})
        recon = [{"category": "Bodywork", "amount_zar": 1500, "area": "Rear bumper", "photos": [DENT, SCRATCH]}]
        new = await api.post("/api/submissions", headers=auth(tokens["b"]), json={**CAR, "reconditioning_items": recon})
        sub_id = new.json()["id"]
        record = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
        manifest = await db.submission_media.find_one({"id": sub_id}, {"_id": 0})
        owner = (await api.get(f"/api/submissions/{sub_id}?light=1", headers=auth(tokens["b"]))).json()["submission"]
        original = (await api.get(f"/api/submissions/{sub_id}/media?original=1", headers=auth(tokens["b"]))).json()["media"]
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a = auth(tokens["a"])
        agent = (await api.get(f"/api/submissions/{sub_id}", headers=a)).json()["submission"]
        cover = (await api.get(f"/api/cover/submissions/{sub_id}", headers=a)).json()["submission"]
        agent_original = (await api.get(f"/api/submissions/{sub_id}/media?original=1", headers=a)).json()["media"]
        rebuilt = await photo_store.with_originals(record)
        return new.status_code, record, manifest, owner, original, agent, cover, agent_original, rebuilt

    status, record, manifest, owner, original, agent, cover, agent_original, rebuilt = run(monkeypatch, scenario)
    assert status == 200
    line = record["reconditioning_items"][0]
    assert "photos" not in line and "photo" not in line and line["amount_zar"] == 1500  # nothing heavy on the record
    assert len(manifest["reconditioning_items"]["lines"][0]["photos"]) == 2
    shown = owner["reconditioning_items"][0]
    assert all(_webp(p) for p in shown["photos"]) and _webp(shown["photo"]) and len(shown["photos"]) == 2
    assert original["reconditioning_items"][0]["photos"] == [DENT, SCRATCH] and original["reconditioning_items"][0]["photo"] == DENT
    for view in (agent, cover):  # the cover agent's allowlist, on display copies
        assert all(_webp(p) for p in view["reconditioning_items"][0]["photos"])
    assert "reconditioning_items" not in agent_original and DENT not in str(agent_original)  # never an original
    assert rebuilt["reconditioning_items"][0]["photos"] == [DENT, SCRATCH]  # the PDF's inputs: as uploaded


def test_negotiated_links_are_owner_only_and_recheck_binding_before_304(monkeypatch):
    from core import photo_store as ps

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            ps.RECON: BARE, "market_values": {"status": "ok"}}})
        await ps.put("sub-b", await ps.prepare_recon(LINES))
        old = "/api/submissions/sub-b?light=1"
        linked = old + "&recon_links=1"
        b, a = auth(tokens["b"]), auth(tokens["a"])

        async def lines(url, headers):
            response = await api.get(url, headers=headers)
            assert response.status_code == 200
            return response.json()["submission"][ps.RECON]

        legacy = await lines(old, b)
        assert _webp(legacy[0]["photo"])
        with monkeypatch.context() as patch:
            async def no_blobs(keys):
                assert not set(keys), "a linked detail read fetched photo bytes"
                return {}

            patch.setattr(ps.BLOBS, "get_many", no_blobs)
            first = await lines(linked, b)
            assert first == await lines(linked, b)
            assert (await lines(linked, auth(tokens["admin"])))[0]["photo"].startswith("/api/submissions/")
        url = first[0]["photo"]
        assert url == first[0]["photos"][0] and len(first[0]["photos"]) == 2
        assert first[1]["photo"] is None and first[1]["photos"] == []
        assert "data:image/" not in str(first)
        photo = await api.get(url)
        assert photo.status_code == 200 and photo.headers["cache-control"] == "private, no-cache"
        assert photo.content == base64.b64decode(legacy[0]["photo"].split(",", 1)[1])
        conditional = {"If-None-Match": photo.headers["etag"]}
        again = await api.get(url, headers=conditional)
        assert again.status_code == 304 and again.content == b""
        for answer in (photo, again):
            assert answer.headers["cache-control"] == "private, no-cache"
            assert answer.headers["etag"] == photo.headers["etag"]
            assert "set-cookie" not in answer.headers
            assert {v.strip().lower() for v in answer.headers.get("vary", "").split(",")} <= {"", "accept-encoding", "origin"}
        path = url.split("?")[0]
        assert (await api.get(path, headers=conditional)).status_code == 401
        assert (await api.get(path, headers={**conditional, **a})).status_code == 403
        other = first[0]["photos"][1].split("?")[0]
        assert (await api.get(other + "?" + url.split("?")[1])).status_code == 401
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        assert _webp((await lines(linked, a))[0]["photo"])  # unchanged cover allowlist
        assert (await api.get(path, headers={**conditional, **a})).status_code == 404
        assert (await api.get("/api/submissions/sub-b/media?original=1", headers=b)).json()["media"][ps.RECON] == LINES
        with monkeypatch.context() as patch:
            patch.setattr(ps, "_CONFIRMED", [1])
            assert _webp((await lines(linked, b))[0]["photo"])
            assert (await api.get(url, headers=conditional)).status_code == 404
        with monkeypatch.context() as patch:
            patch.setenv("PHOTOS_OFF_RECORD", "0")
            assert _webp((await lines(linked, b))[0]["photo"])
        # Inline writes by an older server and line edits both displace the old reference.
        for changed in ({**BARE[0], "photo": SCRATCH}, {**BARE[0], "amount_zar": 12}):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {ps.RECON: [changed]}})
            assert (await lines(linked, b))[0].get("photo") == changed.get("photo")
            assert (await api.get(url, headers=conditional)).status_code == 404
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {ps.RECON: BARE}})
        await db.users.update_one({"id": "ub"}, {"$inc": {"session_gen": 1}})
        revoked = await api.get(url, headers=conditional)
        assert revoked.status_code == 401 and "no-store" in revoked.headers["cache-control"]

    run(monkeypatch, scenario)


def test_the_cutover_moves_recon_photos_exactly_and_the_way_back_restores_them(monkeypatch):
    """The move copies, verifies and only then takes the photos off the lines; the reconditioning PDF is built from the
    same inputs before, after and back; an AI result current before stays current; an older app's full read keeps
    showing recon photos (display copies); a car in the trash gets them back in its trash entry; nothing uncovered."""
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from routes import submission_ai as ai, submission_pdfs
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": LINES, "deal": {"done": True},
                                                                   "market_values": {"status": "ok"}}})
        # a car with an AI result made while the photos were on its lines (its stamp changes, so the PDF's inputs do)
        await db.submissions.insert_one({"id": "sub-ai", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-A",
                                         "reconditioning_items": LINES})
        rec = await db.submissions.find_one({"id": "sub-ai"}, {"_id": 0})
        fp_now = ai._input_fp(rec, await ai._reports(rec))
        await db.submissions.update_one({"id": "sub-ai"}, {"$set": {"tyre_estimate": {"input_fp": fp_now, "estimate": {}}}})
        ai_before = await db.submissions.find_one({"id": "sub-ai"}, {"_id": 0, "tyre_estimate": 1})
        await db.submissions.insert_one({"id": "sub-t", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-T",
                                         "reconditioning_items": LINES})
        owner = await db.users.find_one({"id": "ub"}, {"_id": 0})
        fp = lambda: submission_pdfs._reconditioning("sub-b", owner)  # noqa: E731
        before = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        fps = [(await fp())[1]]
        await photo_store.move_existing()
        await photo_store.move_existing()  # idempotent: the second finds nothing to move
        after = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        fps.append((await fp())[1])
        ai_after = await db.submissions.find_one({"id": "sub-ai"}, {"_id": 0})
        shown = await ai.current_ai_results(dict(ai_after))
        old_app = (await api.get("/api/submissions/sub-b", headers=auth(tokens["b"]))).json()["submission"]
        await trash.move_to_trash(db, "submissions", {"id": "sub-t"}, label="t", reason="test")
        kept = await photo_store.sweep()
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back = [await photo_store.restore_inline(), await photo_store.restore_inline()]
        restored = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        fps.append((await fp())[1])
        entry = await db.trash.find_one({"collection": "submissions"}, {"_id": 0, "bundle": 1})
        trashed = next(p for p in entry["bundle"] if p["collection"] == "submissions")["documents"][0]
        ai_back = await db.submissions.find_one({"id": "sub-ai"}, {"_id": 0, "tyre_estimate": 1})
        return before, after, fps, (ai_before, ai_after, shown, ai_back), old_app, kept, back, restored, trashed

    before, after, fps, stamps, old_app, kept, back, restored, trashed = run(monkeypatch, scenario)
    ai_before, ai_after, shown, ai_back = stamps
    assert after["reconditioning_items"] == BARE
    assert ai_after["tyre_estimate"]["input_fp"] != ai_before["tyre_estimate"]["input_fp"]
    assert "tyre_estimate" in shown and ai_back == ai_before  # re-stamped by the move: still current; and back
    lines = old_app["reconditioning_items"]
    assert [len(x.get("photos", [])) for x in lines] == [2, 0, 0] and _webp(lines[0]["photo"]) and lines[1]["photo"] is None
    assert "photos" not in lines[2]  # a line that had no photo keys gets none
    assert fps[0] == fps[1] == fps[2]  # the reconditioning PDF: same inputs throughout
    assert kept == 0  # the trashed car's recon photos are still named
    assert back[0]["recon"] == 2 and back[1]["recon"] == 0 and back[0]["failed"] == [] and back[0]["uncovered"] == []
    assert restored == before
    assert trashed["reconditioning_items"] == LINES


def test_an_older_app_and_server_in_the_compatible_phase(monkeypatch):
    """Until the cutover, a new car keeps its recon photos on the record too (as older servers read them) and in the
    store; an older app's full read gets them exactly as before; nothing needs restoring."""
    monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")

    async def scenario(api, tokens, db):
        from core import photo_store
        from test_lifecycle import CAR
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "Bea", "last_name": "B", "phone": "0820000000"},
                                                         "company_info": {"company_name": "B Motors"}}})
        recon = [{"category": "Bodywork", "amount_zar": 1500, "photos": [DENT]}]
        sub_id = (await api.post("/api/submissions", headers=auth(tokens["b"]), json={**CAR, "reconditioning_items": recon})).json()["id"]
        record = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
        old = (await api.get(f"/api/submissions/{sub_id}", headers=auth(tokens["b"]))).json()["submission"]
        stored = await photo_store.with_recon({"id": sub_id, "reconditioning_items": photo_store.recon_without_photos(
            record["reconditioning_items"])}, original=True)
        return record, old, stored, await photo_store.uncovered()

    record, old, stored, uncovered = run(monkeypatch, scenario)
    assert record["reconditioning_items"][0]["photos"] == [DENT] and record["reconditioning_items"][0]["photo"] == DENT
    assert old["reconditioning_items"][0]["photos"] == [DENT]  # exactly as before
    assert stored["reconditioning_items"][0]["photos"] == [DENT] and uncovered == []  # and in the store


def test_before_stage_two_is_recorded_recon_photos_stay_on_the_lines_only(monkeypatch):
    """A cutover recorded by #552's build alone (whose sweep doesn't know recon lines): a new car's recon photos are
    written exactly as before, on its lines, and nothing names them in the store; the stage-2 move doesn't run."""
    async def scenario(api, tokens, db):
        from core import photo_store
        from test_lifecycle import CAR
        await db.migrations.insert_one({"id": photo_store.CUTOVER, "confirmed": True})  # recorded by #552's build
        photo_store._CONFIRMED[0] = 1
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "Bea", "last_name": "B", "phone": "0820000000"},
                                                         "company_info": {"company_name": "B Motors"}}})
        recon = [{"category": "Bodywork", "amount_zar": 1500, "photos": [DENT]}]
        sub_id = (await api.post("/api/submissions", headers=auth(tokens["b"]), json={**CAR, "reconditioning_items": recon})).json()["id"]
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": LINES}})
        await photo_store.move_existing()
        new = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reconditioning_items": 1})
        old = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "reconditioning_items": 1})
        return new, old, await db.submission_media.find({}, {"_id": 0, "reconditioning_items": 1}).to_list(None)

    from core import photo_store as ps
    monkeypatch.setattr(ps, "_CONFIRMED", [None])
    new, old, manifests = run(monkeypatch, scenario)
    assert new["reconditioning_items"][0]["photos"] == [DENT] and old["reconditioning_items"] == LINES
    assert not any("reconditioning_items" in m for m in manifests)


def test_a_lines_photos_never_show_on_another_line(monkeypatch):
    """The manifest binds each line's photos to the line they were written from (place and fingerprint). Submitted
    lines don't change, but if a writer (even an older server) reordered, removed or edited them, no photo would show
    on another line: it shows on none, and the way back reports the car instead of guessing."""
    async def scenario(api, tokens, db):
        from core import photo_store
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": LINES}})
        await photo_store.move_existing()
        b = auth(tokens["b"])
        views = {}
        for name, lines in (("reordered", [BARE[1], BARE[0], BARE[2]]), ("removed", BARE[1:]),
                            ("edited", [{**BARE[0], "amount_zar": 99.0}, *BARE[1:]]), ("supplier", [{**BARE[0], "supplier": {"id": "s1"}}, *BARE[1:]])):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": lines}})
            shown = (await api.get("/api/submissions/sub-b?light=1", headers=b)).json()["submission"]["reconditioning_items"]
            back = await photo_store.restore_inline()
            after = (await db.submissions.find_one({"id": "sub-b"}, {"_id": 0}))["reconditioning_items"]
            views[name] = (shown, back, after)
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reconditioning_items": BARE}})  # as moved
        return views

    views = run(monkeypatch, scenario)
    for name in ("reordered", "removed", "edited"):  # the Bodywork line's two photos: shown on no line, put on none
        shown, back, after = views[name]
        assert not any(x.get("photos") or x.get("photo") for x in shown), name
        assert not any(x.get("photos") or x.get("photo") for x in after), name
        assert back["uncovered"] == ["sub-b"], name  # and the way back says it is not safe
    shown, back, after = views["supplier"]  # assigning a supplier changes nothing
    assert len(shown[0]["photos"]) == 2 and back["recon"] == 1 and back["uncovered"] == []
    assert after[0]["photos"] == [DENT, SCRATCH] and after[0]["supplier"] == {"id": "s1"}
