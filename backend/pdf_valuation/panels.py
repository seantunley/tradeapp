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
from reportlab.lib.textsplit import wordSplit
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.platypus import Flowable, KeepTogether

from core.cover_view import redact_contacts
from models.submission import DETAILING, MECHANICAL, OTHER_PARTS, WHEEL_PARTS, clean_panels, panel_name
from .theme import CONTENT_W_MM, HEADER_BG, section

_ASSETS = Path(__file__).resolve().parents[2] / "mobile" / "assets" / "images"


@lru_cache(maxsize=1)
def _layout():
    return json.loads((_ASSETS / "body-panels.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=3)
def _art(view):
    """Decode once inside the PDF build worker. Cache only public artwork, never a car's findings."""
    layout = _layout()
    filename = "body-panels.webp" if view == "panels" else f"condition-{view}.webp"
    with Image.open(_ASSETS / filename) as source:
        source = source.convert("RGBA")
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


def _lines(mark, width):
    states = [mark["state"], *mark.get("additional_states", [])]
    detail = ", ".join(filter(None, states))
    if mark.get("other"):
        detail += " - " + redact_contacts(mark["other"])
    if mark["microns"]:
        detail = " · ".join(filter(None, (detail, f'{mark["microns"]} µm')))
    if "tread_mm" in mark:
        detail = " · ".join(filter(None, (detail, f'Tread {mark["tread_mm"]:.1f} mm')))
    # Wrap even a long unbroken description without interpreting it as report markup.
    return [line for text in simpleSplit(detail or "Recon only", "Helvetica", 8, width)
            for _, line in wordSplit(text, width, "Helvetica", 8)]


class _PanelMap(Flowable):
    def __init__(self, marks, view, offset):
        super().__init__()
        self.marks = marks
        self.view, self.offset = view, offset
        self.width = CONTENT_W_MM * mm
        self.diagram = view in ("panels", "interior", "dashboard")
        self.left = 256 if self.diagram else 22
        self.lines = [_lines(mark, self.width - self.left - 4) for mark in marks]
        self.height = max(226 if self.diagram else 0, sum(19 + len(lines) * 10 for lines in self.lines) + 6)

    def draw(self):
        c = self.canv
        layout = _layout()
        if self.diagram:
            layout, jpeg = _art(self.view)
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
                if self.view != "dashboard":
                    c.drawCentredString(x, y, label)

        # The app and PDF read the same paths. SVG measures y from the top.
        y = self.height - 14
        for number, (mark, lines) in enumerate(zip(self.marks, self.lines), self.offset + 1):
            key = mark["panel"]
            color = HexColor(layout["colors"].get(mark["state"] or "reading", "#FFBC43"))
            if self.diagram:
                shape = layout[self.view][key]
                overlay = Drawing(side, side)
                overlay.translate(0, side)
                overlay.scale(scale, -scale)
                overlay.add(SvgPath(shape["d"], fillColor=color, fillOpacity=0.37, strokeColor=color, strokeWidth=4))
                renderPDF.draw(overlay, c, 8, bottom)
                mx, my = shape["label"]
                _badge(c, 8 + scale * mx, bottom + side - scale * my, number, color)
            _badge(c, self.left - 13, y, number, color)
            c.setFont("Helvetica-Bold", 9)
            c.drawString(self.left, y - 1, panel_name(key))
            if mark.get("recon_zar"):
                c.drawRightString(self.width - 2, y - 1, f'R {mark["recon_zar"]:,}'.replace(",", " "))
            c.setFont("Helvetica", 8)
            for line in lines:
                c.drawString(self.left, y - 12, line)
                y -= 10
            y -= 19


def fault_count(sub: dict):
    """How many parts the sections below list with a fault (#1037): not an all-clear, a measurement on its own or a
    detailing service. None when the stored marks are invalid, as those sections are then left out."""
    try:
        marks = clean_panels(sub.get("marked_panels"))
    except ValueError:
        return None
    return sum(1 for m in marks if m["state"] not in (None, "No issues found") and m["panel"] not in DETAILING)


def add_panels(ctx):
    if ctx.unseen or not ctx.sub.get("marked_panels"):
        return
    try:
        marks = clean_panels(ctx.sub["marked_panels"])
    except ValueError:
        logging.getLogger(__name__).warning("Omitting invalid stored panel map from Trust Report")
        return
    if marks:
        layout = {**_layout(), "wheels": WHEEL_PARTS, "mechanical": MECHANICAL, "detailing": DETAILING,
                  "other": OTHER_PARTS}
        offset = 0
        for view, title in (("panels", "BODY PANELS"), ("interior", "INTERIOR"), ("dashboard", "FRONT CABIN"),
                            ("wheels", "TYRES & RIMS"), ("mechanical", "MECHANICAL"), ("detailing", "DETAILING"),
                            ("other", "OTHER FINDINGS")):
            group = [mark for mark in marks if mark["panel"] in layout[view]]
            # Bound each indivisible block even when every part has a finding.
            limit = 6 if any(m.get("other") for m in group) else 12
            for start in range(0, len(group), limit):
                rows = group[start:start + limit]
                ctx.story.append(KeepTogether([section(title, note=f"{len(group)} marked"), _PanelMap(rows, view, offset)]))
                offset += len(rows)
