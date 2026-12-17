"""#546: a display copy is a WebP about 1000 px on the long edge, re-encoded from pixels (no metadata), and an
original's manifest entry rebuilds it exactly. No database needed."""
import base64
import io
import os

from PIL import Image

for _k in ("JWT_SECRET", "ADMIN_PASSWORD"):  # core.config needs these when this test runs alone
    os.environ.setdefault(_k, "test-only")
os.environ.setdefault("DB_NAME", "unused")


def _jpeg(size, **kw) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, "red").save(out, "JPEG", quality=95, **kw)
    return out.getvalue()


def test_display_copy_is_small_and_metadata_free():
    from core.photo_store import display_copy
    exif = Image.Exif()
    exif[0x010E] = "secret description"
    data, typ, w, h = display_copy(_jpeg((1200, 1600), exif=exif.tobytes()))
    assert typ == "image/webp" and (w, h) == (750, 1000) and b"secret" not in data
    assert not dict(Image.open(io.BytesIO(data)).getexif())
    assert display_copy(b"not an image", "image/svg+xml") == (b"not an image", "image/jpeg", None, None)


def test_manifest_entries_keep_every_value_exactly():
    from core.photo_store import _entry, _rebuilt
    jpeg = "data:image/jpeg;base64," + base64.b64encode(_jpeg((40, 30))).decode()
    raw_b64 = base64.b64encode(_jpeg((40, 30))).decode()  # older clients sent base64 without the data: prefix
    for value in (jpeg, raw_b64, "", "javascript:x", "data:text/html;base64,PHNjcmlwdD4=",
                  "https://images.example.com/x/image/upload/a.jpg", jpeg + "\n",
                  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/" + "A" * 620 + "//Z"):  # the old seed placeholder
        blobs: dict = {}
        entry = _entry(value, blobs)
        assert _rebuilt(entry, blobs) == value, value
    blobs = {}
    entry = _entry(jpeg, blobs)
    assert entry["display"]["type"] == "image/webp" and set(blobs) == {entry["original"]["key"], entry["display"]["key"]}


def test_process_upload_keeps_a_clean_phone_jpeg_and_bounds_the_rest():
    """#565: an upload is processed once: the app's own upright JPEG keeps its image data and loses its metadata
    segments (no second compression); a larger or rotated one is re-encoded (upright, at most 2400 px, no metadata);
    anything that isn't a JPEG, PNG or WebP is refused."""
    from core.photo_store import UploadRefused, process_upload
    clean = _jpeg((1600, 1200))
    p = process_upload(clean)
    assert p["original"][0] == clean and p["display"][1] == "image/webp" and p["display_size"] == (1000, 750)
    exif = Image.Exif()
    exif[0x010E] = "secret"
    tagged = _jpeg((1600, 1200), exif=exif.tobytes())
    stripped = process_upload(tagged)["original"][0]
    assert b"secret" not in stripped and len(stripped) < len(tagged) and stripped.endswith(tagged[-1000:])
    assert not dict(Image.open(io.BytesIO(stripped)).getexif())
    exif[0x0112] = 6  # taken sideways: turned upright, so re-encoded
    turned = process_upload(_jpeg((1600, 1200), exif=exif.tobytes()))
    assert Image.open(io.BytesIO(turned["original"][0])).size == (1200, 1600) and b"secret" not in turned["original"][0]
    big = process_upload(_jpeg((3200, 2400), exif=exif.tobytes()))
    assert Image.open(io.BytesIO(big["original"][0])).size == (1800, 2400) and b"secret" not in big["original"][0]
    for junk in (b"GIF89a....", b"<svg onload=alert(1)>"):
        try:
            process_upload(junk)
        except UploadRefused:
            continue
        raise AssertionError(junk)


def test_two_concurrent_misses_of_one_photo_are_counted_once(monkeypatch):
    """Overlapping viewers need just one storage read and one entry in the byte budget."""
    import asyncio
    from core import photo_store

    reads = []

    class SlowBlobs:
        async def get(self, key):
            reads.append(key)
            await asyncio.sleep(0.01)  # both requests are waiting here at once
            return (b"x" * 1000, "image/webp")

    monkeypatch.setattr(photo_store, "BLOBS", SlowBlobs())
    monkeypatch.setattr(photo_store, "_CACHE", photo_store.OrderedDict())
    monkeypatch.setattr(photo_store, "_CACHED", [0])

    async def both():
        return await asyncio.gather(photo_store.display_bytes("display/a"), photo_store.display_bytes("display/a"))

    a, b = asyncio.run(both())
    assert reads == ["display/a"] and not photo_store._READS
    assert a == b and photo_store._CACHED == [1000] and list(photo_store._CACHE) == ["display/a"]


def test_a_cancelled_viewer_does_not_abort_the_other_and_failures_can_retry(monkeypatch):
    import asyncio
    import pytest
    from core import photo_store

    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()
        reads = []

        async def read(key):
            reads.append(key)
            started.set()
            await release.wait()
            if len(reads) == 1:
                raise OSError("storage unavailable")
            return b"ok", "image/webp"

        monkeypatch.setattr(photo_store.BLOBS, "get", read)
        monkeypatch.setattr(photo_store, "_CACHE", photo_store.OrderedDict())
        monkeypatch.setattr(photo_store, "_CACHED", [0])
        key = "display/retry"
        first = asyncio.create_task(photo_store.display_bytes(key))
        await started.wait()
        second = asyncio.create_task(photo_store.display_bytes(key))
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        release.set()
        with pytest.raises(OSError):
            await second
        assert not photo_store._READS
        assert await photo_store.display_bytes(key) == (b"ok", "image/webp")
        assert reads == [key, key]

    asyncio.run(scenario())


def test_photo_and_download_grants_never_reach_the_access_log():
    """#561 review: uvicorn logs each request's path and query; a grant there would be a working link in the logs."""
    import logging
    import core.auth  # noqa: F401  (installs the filter)
    record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1, "%s - \"%s %s HTTP/%s\" %d",
                               ("1.2.3.4:5", "GET", "/api/submissions/s/photos/ab12?access_token=eyJ.a.b&x=1", "1.1", 200),
                               None)
    assert all(f.filter(record) for f in logging.getLogger("uvicorn.access").filters)
    line = record.getMessage()
    assert "eyJ" not in line and "access_token=…&x=1" in line and "/photos/ab12" in line


def test_cover_detail_and_photo_revalidation_read_only_allowed_manifest_fields(monkeypatch):
    """One detail read, then a fresh display-only read for every image, even while the bytes are warm."""
    import asyncio
    from core import photo_store as ps
    from docstore.updates import _project

    async def exercise():
        reads = []
        data = b"x" * 1024
        key = ps._key("display", data)
        digest = key.split("/")[1]
        entry = {"display": {"key": key, "type": "image/webp", "w": 32, "h": 24},
                 "original": {"key": "original/private"}}
        item = {"category": "Bodywork", "amount_zar": 350}
        doc = {"photos": {"slots": {"front": entry, "private": entry, "rear": {"text": "not an image"}}},
               "license_disk_photo": entry, ps.PANEL_PHOTOS: {"slots": {"door": entry}},
               ps.RECON: {"lines": [{"line": ps._line_id(item), "photos": [entry]}]}}

        async def manifest(sub_id, fields):
            assert sub_id == "s"
            reads.append(fields)
            return _project(doc, {f: 1 for f in fields})

        async def unexpected(*args):
            raise AssertionError("a warm copy should not read storage")

        monkeypatch.setattr(ps, "_manifest", manifest)
        monkeypatch.setattr(ps, "_CACHE", ps.OrderedDict({key: (data, "image/webp")}))
        monkeypatch.setattr(ps.BLOBS, "get_many", unexpected)
        sub, links = await ps.cover_media({"id": "s", ps.RECON: [item]}, lambda _: "grant")
        assert len(reads) == 1 and ps.RECON in reads[0] and "photos" not in reads[0]
        assert links["photos"] == {"front": f"/api/submissions/s/photos/{digest}?access_token=grant"}
        assert sub[ps.RECON][0]["photos"] == ["data:image/webp;base64," + base64.b64encode(data).decode()]
        assert await ps.display_ref("s", digest, agent=True) == {"key": key, "field": "photos"}
        assert all(f.endswith(".display") for f in reads[-1])
        del doc["photos"]["slots"]["front"]
        assert await ps.display_ref("s", digest, agent=True) is None
        assert len(reads) == 3  # the same bytes are still on a private slot, disc and panel
        other, _ = await ps.cover_media({"id": "s", ps.RECON: [{"amount_zar": 351}]}, lambda _: "grant")
        assert "photos" not in other[ps.RECON][0]  # an edited line must not inherit a previous photo
        inline = {"id": "s", "photos": {}, ps.RECON: [{"photos": []}]}
        assert await ps.cover_media(inline, lambda _: "grant") == (inline, None)
        assert len(reads) == 4

    asyncio.run(exercise())


def test_upload_warms_only_completed_display_and_thumbnail(monkeypatch):
    import asyncio
    import docstore
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from core import photo_store as ps

    @asynccontextmanager
    async def transaction(_db):
        yield
        assert not ps._CACHE  # no cache insertion before commit

    async def exercise():
        uploads = SimpleNamespace(insert_one=AsyncMock(), delete_one=AsyncMock())
        store = SimpleNamespace(put_many=AsyncMock(), get=AsyncMock(), get_many=AsyncMock())
        monkeypatch.setattr(ps, "db", {ps.UPLOADS: uploads})
        monkeypatch.setattr(ps, "BLOBS", store)
        monkeypatch.setattr(ps, "_hold", AsyncMock(return_value="hold-test"))
        monkeypatch.setattr(docstore, "transaction", transaction)
        monkeypatch.setattr(docstore, "lock", AsyncMock())
        monkeypatch.setattr(ps, "_CACHE", ps.OrderedDict())
        monkeypatch.setattr(ps, "_CACHED", [0])
        monkeypatch.setattr(ps, "CACHE_BYTES", 1024 * 1024)
        uploads.insert_one.side_effect = OSError("rejected before commit")
        try:
            await ps.accept_upload(_jpeg((320, 240)), "user", "dealer")
        except OSError:
            pass
        else:
            raise AssertionError("a failed upload must be refused")
        assert not ps._CACHE and ps._CACHED == [0]
        uploads.insert_one.side_effect = None
        result = await ps.accept_upload(_jpeg((320, 240)), "user", "dealer")
        upload = uploads.insert_one.await_args.args[0]
        display = upload["entry"]["display"]["key"]
        thumb = upload["thumb_key"]
        sent = store.put_many.await_args.args[0]
        assert set(ps._CACHE) == {display, thumb}
        assert await ps.display_bytes(display) == sent[display]
        assert await ps.upload_thumbnail({"front": result["ref"]}, {result["ref"]: upload}) == (
            "data:image/jpeg;base64," + base64.b64encode(sent[thumb][0]).decode())
        store.get.assert_not_awaited()
        store.get_many.assert_not_awaited()
        size = len(sent[display][0]) + len(sent[thumb][0])
        assert ps._CACHED == [size]
        ps._remember(display, sent[display])
        ps._remember("original/never", sent[thumb])
        assert ps._CACHED == [size] and set(ps._CACHE) == {display, thumb}
        monkeypatch.setattr(ps, "CACHE_BYTES", size)
        ps._remember("display/new", (b"x" * size, "image/webp"))
        assert ps._CACHED == [size] and list(ps._CACHE) == ["display/new"]

    asyncio.run(exercise())


def test_report_uses_only_missing_keys_and_never_primes_corrupt_displays(monkeypatch):
    import asyncio
    from core import photo_store as ps
    from unittest.mock import AsyncMock

    async def exercise():
        first, second = (b"first", "image/webp"), (b"second", "image/webp")
        a, b = (ps._key("display", data) for data, _ in (first, second))
        slots = {"front": {"display": {"key": a, "type": first[1]}},
                 "rear": {"display": {"key": b, "type": second[1]}}}
        monkeypatch.setattr(ps, "_manifest", AsyncMock(return_value={"photos": {"slots": slots}}))
        reads = AsyncMock(side_effect=[{b: (b"wrong", second[1])}, {b: second}])
        monkeypatch.setattr(ps.BLOBS, "get_many", reads)
        monkeypatch.setattr(ps, "_CACHE", ps.OrderedDict())
        monkeypatch.setattr(ps, "_CACHED", [0])
        monkeypatch.setattr(ps, "CACHE_BYTES", 1024)
        ps._remember(a, first)
        _, load = await ps.cover_pdf_inputs({"id": "s"})
        try:
            await load()
        except ps.Incomplete:
            pass
        else:
            raise AssertionError("a changed display copy must not be used")
        assert set(ps._CACHE) == {a}
        assert set((await load())["photos"]) == {"front", "rear"}
        assert await ps.display_bytes(b) == second
        assert [c.args[0] for c in reads.await_args_list] == [{b}, {b}]
        assert ps._CACHED == [len(first[0]) + len(second[0])]

    asyncio.run(exercise())
