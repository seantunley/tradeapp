"""A phone photo must still be upright after decoder scaling and cropping."""
from io import BytesIO

import pytest
from PIL import Image


@pytest.mark.parametrize("width,height,expected", [(60, 40, (900, 600)), (40, 30, (900, 675))])
def test_rotated_jpeg_tile(width, height, expected):
    from pdf_valuation.images import as_rlimage

    source = Image.new("RGB", (2000, 3000), "red")
    source.paste("blue", (0, 1500, 2000, 3000))
    exif = Image.Exif()
    exif[274] = 6  # clockwise, bottom half becomes the left side
    buf = BytesIO()
    source.save(buf, "JPEG", exif=exif)
    tile = as_rlimage(buf.getvalue(), width, height, fill=True)
    with Image.frombytes("RGB", (tile.imageWidth, tile.imageHeight), tile._img.getRGBData()) as image:
        assert image.size == expected
        assert image.getpixel((100, 250))[2] > 240
        assert image.getpixel((800, 250))[0] > 240


def test_uncropped_non_jpeg_preserves_aspect():
    from pdf_valuation.images import as_rlimage

    buf = BytesIO()
    Image.new("RGBA", (800, 1600), "green").save(buf, "PNG")
    tile = as_rlimage(buf.getvalue(), 60, 40)
    assert (tile.imageWidth, tile.imageHeight) == (600, 1200)


def test_tile_decode_uses_the_exif_correct_dimensions(monkeypatch):
    from PIL import JpegImagePlugin
    from pdf_valuation.images import as_rlimage

    sizes = []
    original = JpegImagePlugin.JpegImageFile.draft

    def draft(self, mode, size):
        sizes.append(size)
        return original(self, mode, size)

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "draft", draft)
    for orientation in (1, 3, 5, 6, 7, 8):
        buf = BytesIO()
        exif = Image.Exif()
        exif[274] = orientation
        Image.new("RGB", (1000, 750)).save(buf, "JPEG", exif=exif)
        assert as_rlimage(buf.getvalue(), 60, 40, fill=True)
    assert sizes == [(900, 600)] * 2 + [(600, 900)] * 4


def test_grid_keeps_order_and_propagates_backpressure(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from fastapi import HTTPException
    from pdf_valuation import vehicle

    async def fetch(value):
        if value == "busy":
            raise HTTPException(503, "busy")
        if value == "front":
            await asyncio.sleep(.01)
        return value

    monkeypatch.setattr(vehicle, "as_rlimage", lambda raw, *args, **kwargs: raw)
    photos = {"front": "front", "driver_side": "side", "rear": "rear"}
    ctx = SimpleNamespace(images=SimpleNamespace(fetch=fetch), sub={"photos": photos}, story=[])
    asyncio.run(vehicle.add_photos(ctx))
    assert [value for value in ctx.story[-1]._cellvalues[0] if value] == ["front", "side", "rear"]
    ctx.story.clear()
    photos["driver_side"] = "busy"
    with pytest.raises(HTTPException) as exc:
        asyncio.run(vehicle.add_photos(ctx))
    assert exc.value.status_code == 503
    assert not ctx.story
