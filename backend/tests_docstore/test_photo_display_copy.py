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
