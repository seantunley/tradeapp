"""#590, #592: records that name photo bytes in their own row (a draft's `media`, an advertising slot's `image_ref`)
and a car's recon line photos (#591, lists in its manifest) are known to the one sweep, live and in the trash, and their
trash moves are ordered with it. Every build of the stack carries this, so none sweeps bytes another build names."""
from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_the_sweep_keeps_what_drafts_ads_and_recon_lines_name(monkeypatch):
    async def scenario(api, tokens, db):
        import trash
        from core import photo_store
        from core.storage import BLOBS
        names = ("draft", "trashed-draft", "ad", "trashed-ad", "recon", "in-draft-data", "unused")
        keys = {n: f"original/{n}" for n in names}
        for k in keys.values():
            await BLOBS.put(k, b"x", "image/jpeg")
        entry = lambda n: {"original": {"key": keys[n], "prefix": ""}}  # noqa: E731
        await db.submission_drafts.insert_many([
            # a dealer's own `data` is never trusted to name bytes: only the server-written `media` counts
            {"id": "d1", "dealer_id": "ub", "data": {"x": entry("in-draft-data")}, "media": [{"at": ["photos", "front"], "entry": entry("draft")}]},
            {"id": "d2", "dealer_id": "ub", "data": {}, "media": [{"at": ["license_disk_photo"], "entry": entry("trashed-draft")}]}])
        await trash.move_to_trash(db, "submission_drafts", {"id": "d2"}, label="d2", reason="test")
        await db.advertising_slots.insert_many([{"slot_number": 1, "image_ref": entry("ad")},
                                                {"slot_number": 2, "image_ref": entry("trashed-ad")}])
        await trash.move_to_trash(db, "advertising_slots", {"slot_number": 2}, label="ad 2", reason="test")
        await db.submission_media.insert_one({"id": "car-r", "reconditioning_items": {"lines": [{"photos": [entry("recon")]}]}})
        swept = await photo_store.sweep()
        # R2's way back certifies every reference through the same helpers (#593): live, and each trash entry's
        from core import r2
        live, _pdfs, entries = await r2.references()
        trashed = set()
        for entry_id in entries:
            trashed |= photo_store._bundle_keys(await db.trash.find_one({"id": entry_id}, {"_id": 0, "bundle": 1}))
        return swept, await BLOBS.keys(), keys, live | trashed

    swept, left, keys, certified = run(monkeypatch, scenario)
    kept = {keys[n] for n in ("draft", "trashed-draft", "ad", "trashed-ad", "recon")}
    assert swept == 2 and left == kept and certified == kept


def test_stage_two_writers_wait_for_a_cutover_recorded_by_a_build_whose_sweep_knows_them(monkeypatch):
    """A sweep from #552's build alone doesn't know drafts', ads' or recon lines' references, so they are written only
    once the cutover is recorded by a build that does (old servers drained): one recorded by #552's build, or none,
    keeps them off. Confirming again with this build turns them on; the way back turns them off."""
    async def scenario(api, tokens, db):
        from core import photo_store
        await db.migrations.insert_one({"id": photo_store.CUTOVER, "confirmed": True})  # recorded by #552's build
        photo_store._CONFIRMED[0] = await photo_store.cutover_version()  # what load_cutover reads on a server
        old = (photo_store.off_record(), photo_store.refs_on(), await photo_store.stage2_recorded())
        await photo_store.confirm_cutover("test", {})
        photo_store._CONFIRMED[0] = await photo_store.cutover_version()  # what load_cutover reads on a server
        new = (photo_store.off_record(), photo_store.refs_on(), await photo_store.stage2_recorded())
        await photo_store.withdraw_cutover()
        back = (photo_store.off_record(), photo_store.refs_on(), await photo_store.stage2_recorded())
        return old, new, back

    from core import photo_store as ps
    monkeypatch.setattr(ps, "_CONFIRMED", [None])
    monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
    old, new, back = run(monkeypatch, scenario)
    assert old == (True, False, False)  # #552's cutover: its own photos off records, stage 2 still off
    assert new == (True, True, True) and back == (False, False, False)

def test_original_inspection_reads_one_slot_and_refuses_nonowners(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        from core.storage import BLOBS
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_one({"id": "inspect", "dealer_id": "ub", "dealership_id": "db"})
        await BLOBS.put("original/inspect-front", b"front", "image/jpeg")
        await BLOBS.put("original/inspect-rear", b"rear", "image/jpeg")
        await db.submission_media.insert_one({"id": "inspect", "photos": {"slots": {
            "front": {"original": {"key": "original/inspect-front", "prefix": "data:image/jpeg;base64,"}},
            "rear": {"original": {"key": "original/inspect-rear", "prefix": "data:image/jpeg;base64,"}},
        }}})
        got = []
        original_get = BLOBS.get
        async def get(key):
            got.append(key)
            return await original_get(key)
        monkeypatch.setattr(BLOBS, "get", get)
        url = "/api/submissions/inspect/original-photo/front"
        headers = lambda who: {"Authorization": "Bearer " + tokens[who]}  # noqa: E731
        # Use the canonical fixture's own submission dealership; don't rely on a guessed group.
        owner = await db.users.find_one({"id": "ub"})
        await db.submissions.update_one({"id": "inspect"}, {"$set": {"dealership_id": owner.get("dealership_id")}})
        refused = await api.get(url, headers=headers("a"))
        assert refused.status_code == 404 and not got
        ok = await api.get(url, headers=headers("b"))
        assert ok.status_code == 200
        assert ok.json() == {"photo": "data:image/jpeg;base64,ZnJvbnQ="}
        assert "no-store" in ok.headers["cache-control"]
        assert got == ["original/inspect-front"]
        disc = await api.get("/api/submissions/inspect/original-photo/license_disk_photo", headers=headers("b"))
        assert disc.status_code == 404
        await db.submissions.update_one({"id": "inspect"}, {"$set": {"photos": {"rear": "data:image/jpeg;base64,cmVhcg=="}}})
        assert (await api.get(url, headers=headers("b"))).status_code == 404
        assert got == ["original/inspect-front"]
    run(monkeypatch, scenario)
