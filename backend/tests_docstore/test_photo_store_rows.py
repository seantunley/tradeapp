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
        return swept, await BLOBS.keys(), keys

    swept, left, keys = run(monkeypatch, scenario)
    assert swept == 2 and left == {keys[n] for n in ("draft", "trashed-draft", "ad", "trashed-ad", "recon")}
