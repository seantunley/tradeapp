"""#1036: each photo in the Trust Report carries the view it is stored under, at its own bottom right."""
import asyncio
import base64
import io
from types import SimpleNamespace

from PIL import Image
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate

from pdf_valuation.images import PdfImages
from pdf_valuation.vehicle import add_photos


def photo(size) -> str:
    out = io.BytesIO()
    Image.new("RGB", size, (90, 120, 160)).save(out, "JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def test_each_photo_is_named_for_its_own_place():
    import pdfplumber
    photos = {"rear": photo((900, 1600)), "front_quarter": photo((1600, 900)), "driver_side": photo((1600, 1200))}
    ctx = SimpleNamespace(sub={"photos": photos}, images=PdfImages({}), story=[])
    asyncio.run(add_photos(ctx))
    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=A4).build(ctx.story)
    with pdfplumber.open(io.BytesIO(out.getvalue())) as doc:
        page = doc.pages[0]
        tiles = sorted(page.images, key=lambda i: i["x0"])
        names = [page.crop((t["x0"], t["top"], t["x1"], t["bottom"])).extract_text() for t in tiles]
        assert names == ["Front Quarter", "Driver's Side", "Rear"]  # only the photos there are, in the app's order
        for t in tiles:
            words = page.crop((t["x0"], t["top"], t["x1"], t["bottom"])).extract_words()
            assert t["x1"] - words[-1]["x1"] < 12 and t["bottom"] - words[-1]["bottom"] < 12
