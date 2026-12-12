"""Numbered body-panel findings. Only the inspection fields, never the private photo slots."""
from functools import lru_cache
from io import BytesIO
import json
import logging
from pathlib import Path

from PIL import Image
from reportlab.graphics import renderPDF
from reportlab.graphics.shapes import Drawing
from reportlab.graphics.svgpath import SvgPath
from reportlab.lib.colors import HexColor
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.platypus import Flowable, KeepTogether

from models.submission import clean_panels, panel_name
from .theme import CONTENT_W_MM, HEADER_BG, section

_ASSETS = Path(__file__).resolve().parents[2] / "mobile" / "assets" / "images"


@lru_cache(maxsize=1)
def _art():
    """Decode once inside the PDF build worker. Cache only public artwork, never a car's findings."""
    layout = json.loads((_ASSETS / "body-panels.json").read_text(encoding="utf-8"))
    with Image.open(_ASSETS / "body-panels.webp") as source:
        source.thumbnail((680, 680), Image.Resampling.LANCZOS)
        matte = Image.new("RGB", source.size, "#151515")
        matte.paste(source, mask=source.getchannel("A"))
        data = BytesIO()
        matte.save(data, format="JPEG", quality=89)
    return layout, data.getvalue()


def _badge(canvas, x, y, number, color):
    canvas.setFillColor(color)
    canvas.setStrokeColor(HEADER_BG)
    canvas.setLineWidth(0.5)
    canvas.circle(x, y, 6.3, fill=1, stroke=1)
    canvas.setFillColor(HEADER_BG)
    canvas.setFont("Helvetica-Bold", 8)
    canvas.drawCentredString(x, y - 2.7, str(number))


class _PanelMap(Flowable):
    def __init__(self, marks):
        super().__init__()
        self.marks = marks
        self.width = CONTENT_W_MM * mm
        self.height = max(226, len(marks) * 29 + 6)

    def draw(self):
        c = self.canv
        layout, jpeg = _art()
        side = 208
        scale = side / layout["size"]
        bottom = (self.height - side) / 2
        c.setFillColor(HEADER_BG)
        c.roundRect(0, bottom - 9, side + 16, side + 18, 6, stroke=0, fill=1)
        c.drawImage(ImageReader(BytesIO(jpeg)), 8, bottom, side, side)
        c.setFillColorRGB(1, 1, 1)
        c.setFont("Helvetica-Bold", 6.5)
        for label, x, y in (("FRONT", 112, bottom + side), ("REAR", 112, bottom - 4),
                            ("L", 7, bottom + side / 2), ("R", 217, bottom + side / 2)):
            c.drawCentredString(x, y, label)

        # The app and PDF read the same paths. SVG measures y from the top.
        y = self.height - 14
        for number, mark in enumerate(self.marks, 1):
            key = mark["panel"]
            shape = layout["panels"][key]
            color = HexColor(layout["colors"][mark["state"] or "reading"])
            overlay = Drawing(side, side)
            overlay.translate(0, side)
            overlay.scale(scale, -scale)
            overlay.add(SvgPath(shape["d"], fillColor=color, fillOpacity=0.37, strokeColor=color, strokeWidth=4))
            renderPDF.draw(overlay, c, 8, bottom)
            mx, my = shape["label"]
            _badge(c, 8 + scale * mx, bottom + side - scale * my, number, color)
            _badge(c, 243, y, number, color)
            c.setFont("Helvetica-Bold", 9)
            c.drawString(256, y - 1, panel_name(key))
            if mark.get("recon_zar"):
                c.drawRightString(self.width - 2, y - 1, f'R {mark["recon_zar"]:,}'.replace(",", " "))
            elif mark["microns"]:
                c.drawRightString(self.width - 2, y - 1, f'{mark["microns"]} µm')
            states = [mark["state"], *mark.get("additional_states", [])]
            c.setFont("Helvetica", 8)
            c.drawString(256, y - 12, ", ".join(filter(None, states)) or ("Recon only" if mark.get("recon_zar") else "Paint reading only"))
            y -= 29


def add_panels(ctx):
    if ctx.unseen or not ctx.sub.get("marked_panels"):
        return
    try:
        marks = clean_panels(ctx.sub["marked_panels"])
    except ValueError:
        logging.getLogger(__name__).warning("Omitting invalid stored panel map from Trust Report")
        return
    if marks:
        ctx.story.append(KeepTogether([section("BODY PANELS", note=f"{len(marks)} marked"), _PanelMap(marks)]))
