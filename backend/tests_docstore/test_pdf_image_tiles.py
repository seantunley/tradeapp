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
