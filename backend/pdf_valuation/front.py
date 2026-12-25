"""The Trust Report's front page (#1546): the car's photo across the page, the vehicle, its key facts and the seal. Its facts
are the ones the sections inside print, worked out by the same functions, so the two never disagree."""
from __future__ import annotations

from core.car_name import car_name
from core.config import logger
from core.media_execution import reports as report_pool
from core.pdf_support import _resolve_make_logo_path
from core.util import now_utc
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.platypus import Flowable, NextPageTemplate, PageBreak, Paragraph

from .context import PdfContext
from .headings import HEADING
from .images import as_rlimage
from .market import current_values
from .panels import fault_count
from .service import recon_total
from .theme import BORDER, HEADER_BG, HEADER_TEXT, INK, LINE, MARGIN_MM, MUTED, esc, fmt_date, fmt_datetime, rand, styles

PAGE_W, PAGE_H = A4
PHOTO_H = 440.0   # points: the photo's height, the top half of the page
BAND_H = 120.0    # the charcoal band instead, for a car with no photo
LEFT, RIGHT = MARGIN_MM * mm, PAGE_W - MARGIN_MM * mm
FOOT = 34.0       # room for the footer line render.py draws on every page
_ORDER = ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior")


def _style(size, leading, colour=MUTED, font="Helvetica", **more) -> ParagraphStyle:
    return ParagraphStyle("front", parent=styles["Normal"], fontName=font, fontSize=size, leading=leading, textColor=colour, **more)


def key_facts(ctx: PdfContext) -> list:
    """Up to six (label, value) pairs, only what the car's record holds."""
    sub = ctx.sub
    trade, retail, estimated = current_values(ctx)
    source = "Estimated" if estimated else "TransUnion"
    facts = [(f"{source} {what}", rand(v)) for what, v in (("trade", trade), ("retail", retail)) if v is not None]
    if not ctx.unseen:
        facts += [("Overall condition", sub.get("overall_condition")), ("Service history", sub.get("service_history"))]
        faults, recon = fault_count(sub), recon_total(sub)
        facts += [("Faults marked", str(faults) if faults else None), ("Reconditioning", rand(recon) if recon else None)]
    facts += [("Transmission", sub.get("transmission")), ("Fuel type", sub.get("fuel_type")),
              ("Year registered", sub.get("year_registered") or sub.get("year")), ("Colour", sub.get("colour"))]
    return [(label, str(value)) for label, value in facts if value][:6]


class FrontPage(Flowable):
    """The whole first page, edge to edge. `seal`: the SealPanel to print at its foot, set by render()."""

    def __init__(self, ctx: PdfContext, photo, banners: list, photo_h: float):
        super().__init__()
        self.ctx, self.photo, self.banners, self.photo_h, self.seal = ctx, photo, banners, photo_h, None
        self.width, self.height = PAGE_W, PAGE_H - 1

    def wrap(self, avail_w, avail_h):
        return self.width, self.height

    def _text(self, html: str, style, x: float, top: float, width: float) -> float:
        """Draw a paragraph with its top edge at `top`; returns the y under it."""
        p = Paragraph(html, style)
        _, h = p.wrap(width, PAGE_H)
        p.drawOn(self.canv, x, top - h)
        return top - h

    def draw(self):
        from .render import draw_header_logo
        c, sub = self.canv, self.ctx.sub
        ref = str(sub.get("reference") or (sub.get("id") or "")[:8].upper())
        top = self.photo_h if self.photo else BAND_H
        c.setFillColor(HEADER_BG)
        c.rect(0, PAGE_H - top, PAGE_W, top, stroke=0, fill=1)
        if self.photo:
            c.drawImage(ImageReader(self.photo), 0, PAGE_H - top, PAGE_W, top)
        draw_header_logo(c, LEFT, PAGE_H - 74, 42)
        c.setFillColor(HEADER_TEXT)
        c.setFont("Helvetica-Bold", 11)
        c.drawRightString(RIGHT, PAGE_H - 50, ref)

        y, width = PAGE_H - top - 24, RIGHT - LEFT
        title_w = width - self._make_logo(y)
        y = self._text("TradeApp Trust Report", _style(10, 13, font="Helvetica-Bold"), LEFT, y, title_w) - 4
        title = car_name(sub.get("year_registered") or sub.get("year") or sub.get("year_of_production") or "",
                         sub.get("make_name"), sub.get("model_name")).upper() or "VEHICLE"
        size = max(20.0, min(34.0, 34.0 * title_w / max(1.0, stringWidth(title, HEADING, 34))))
        y = self._text(esc(title), _style(size, size * 1.22, INK, HEADING), LEFT, y, title_w) - 5
        spec = "  ·  ".join(str(x).strip() for x in (
            sub.get("derivative_name"), f"{int(sub['mileage']):,} km".replace(",", " ") if sub.get("mileage") else None,
            sub.get("colour")) if x and str(x).strip())
        if spec:
            y = self._text(esc(spec), _style(11.5, 15), LEFT, y, width)
        y = self._facts(y - 14)
        for banner in self.banners:
            _, h = banner.wrap(width, PAGE_H)
            banner.drawOn(c, LEFT, y - 8 - h)
            y -= 8 + h
        self._foot(ref)

    def _make_logo(self, top: float) -> float:
        """The make's logo at the right of the title (#685). Returns the width it takes."""
        path = _resolve_make_logo_path(self.ctx.sub.get("make_name"))
        if not path:
            return 0
        try:
            self.canv.drawImage(path, RIGHT - 52, top - 54, 52, 52, mask="auto", preserveAspectRatio=True)
            return 66
        except Exception:
            logger.warning("Trust Report front page: the make's logo could not be drawn", exc_info=True)
            return 0

    def _facts(self, y: float) -> float:
        c, gap = self.canv, 18.0
        w = (RIGHT - LEFT - 2 * gap) / 3
        facts = key_facts(self.ctx)
        for start in range(0, len(facts), 3):
            low = y
            for i, (label, value) in enumerate(facts[start:start + 3]):
                x = LEFT + i * (w + gap)
                c.setStrokeColor(BORDER)
                c.setLineWidth(0.7)
                c.line(x, y, x + w, y)
                under = self._text(esc(label), _style(8.5, 11), x, y - 7, w)
                low = min(low, self._text(esc(value), _style(12, 15, INK, "Helvetica-Bold"), x, under - 1, w))
            y = low - 9
        return y

    def _foot(self, ref: str) -> None:
        c, sub = self.canv, self.ctx.sub
        dealership = ((self.ctx.dealership or {}).get("name") or sub.get("company_name") or "").strip()
        person = (sub.get("dealer_name") or sub.get("submitted_by_name") or sub.get("dealer_first_name") or "").strip()
        asked = "  ·  ".join(x for x in (
            f"Requested by <b>{esc(', '.join(dict.fromkeys(x for x in (person, dealership) if x)))}</b>" if person or dealership else "",
            f"Submitted {esc(fmt_date(sub['submitted_at']))}" if sub.get("submitted_at") else "",
            f"Issued {esc(fmt_datetime(now_utc()))}") if x)
        y = FOOT + 14
        if self.seal is not None:
            _, h = self.seal.wrap(RIGHT - LEFT, PAGE_H)
            self.seal.drawOn(c, LEFT, y)
            y += h + 10
        p = Paragraph(asked, _style(8.5, 12))
        _, h = p.wrap(RIGHT - LEFT, PAGE_H)
        p.drawOn(c, LEFT, y)
        c.setStrokeColor(LINE if self.seal is not None else HEADER_BG)
        c.setLineWidth(0.7 if self.seal is not None else 1.4)
        c.line(LEFT, y + h + 8, RIGHT, y + h + 8)


async def add_front(ctx: PdfContext, banners: list) -> None:
    """The front page, then the ordinary pages. The photo is the first the car has, in the report's own order."""
    photos = ctx.sub.get("photos") or {}
    photo = None
    # Each banner takes its room from the photo, never from the facts or the seal.
    photo_h = PHOTO_H - sum(banner.wrap(RIGHT - LEFT, PAGE_H)[1] + 8 for banner in banners)
    for key in _ORDER:
        raw = await ctx.images.fetch(photos[key]) if photos.get(key) else None
        image = await report_pool.run(as_rlimage, raw, PAGE_W / mm, photo_h / mm, fill=True, width_px=1400, shade=True) if raw else None
        if image is not None:
            photo = image.source
            break
    ctx.front = FrontPage(ctx, photo, banners, photo_h)
    ctx.story += [ctx.front, NextPageTemplate("page"), PageBreak()]
