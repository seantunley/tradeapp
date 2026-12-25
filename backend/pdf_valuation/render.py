"""The closing block (seal panel and note), the page header/footer bands, the ReportLab build and the seal."""
from __future__ import annotations

from core.car_name import car_name
from core.media_execution import reports as report_pool
import os
from copy import copy
from functools import lru_cache
from io import BytesIO

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import BaseDocTemplate, Flowable, Frame, KeepTogether, PageTemplate, Paragraph, Spacer

from core import pdf_seal
from core.config import ROOT_DIR
from core.util import now_utc
from .theme import (
    ACCENT, BORDER, CARD_BG, CONTENT_W_MM, FOOTER_BG, FOOTER_TEXT, HEADER_ACCENT, HEADER_BG, HEADER_TEXT, MARGIN_MM, MUTED,
    SECTION_GAP, esc, fmt_datetime, small, styles,
)
from .context import PdfContext
from .market import MARK

REPORT_NAME = "TradeApp Trust Report"
HEADER_BAND_MM = 17.0
FOOTER_BAND_MM = 11.0
_LOGO = str(ROOT_DIR.parent / "mobile" / "assets" / "images" / "logo-tradeapp.png")


def page_doc(buf, title: str, subject: str, *, front: bool = False) -> BaseDocTemplate:
    """An A4 document with room for the page bands and a frame with no padding: a table as wide as the content sits
    exactly on the margins. (SimpleDocTemplate's frame pads 6pt a side, and tables wider than it were centred over
    it: nothing lined up, #489.) `front`: the first page is a whole sheet with no margins (front.py)."""
    doc = BaseDocTemplate(
        buf, pagesize=A4,
        leftMargin=MARGIN_MM * mm, rightMargin=MARGIN_MM * mm,
        topMargin=(HEADER_BAND_MM + 8) * mm, bottomMargin=(FOOTER_BAND_MM + 8) * mm,
        title=title, author="TradeApp", subject=subject,
    )
    if front:
        doc.addPageTemplates(PageTemplate(id="front", frames=[
            Frame(0, 0, A4[0], A4[1], leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0, id="sheet")]))
    doc.addPageTemplates(PageTemplate(id="page", frames=[
        Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, leftPadding=0, rightPadding=0,
              topPadding=0, bottomPadding=0, id="body"),
    ]))
    return doc


@lru_cache(maxsize=1)
def _encoded_logo(path, mtime_ns, size):
    """Only the shipped header artwork. The version arguments invalidate a replaced asset."""
    from reportlab.pdfbase.pdfdoc import PDFImageXObject
    return PDFImageXObject("TradeAppHeader", path, mask="auto")


def _draw_logo(canvas, logo, x, y, height):
    # ReportLab attaches document references to an XObject and its alpha mask.
    # Share only the compressed streams, never a registered object across documents.
    if not canvas.hasForm(logo.name):
        image = copy(logo)
        alpha = getattr(image, "_smask", None)
        if alpha is not None:
            image.smask = canvas._doc.Reference(copy(alpha), canvas._doc.getXObjectName(logo.name + "Alpha"))
            del image._smask
        canvas._doc.addForm(image.name, image)
    canvas.saveState()
    try:
        canvas.translate(x, y)
        canvas.scale(height * logo.width / logo.height, height)
        canvas.doForm(logo.name)
    finally:
        canvas.restoreState()


def draw_header_logo(canvas, x, y, height) -> None:
    """The logo page_canvas holds, on a dark ground, or the wordmark when it can't be drawn."""
    try:
        _draw_logo(canvas, canvas._header_logo, x, y, height)
    except Exception:  # silent-ok: a logo that can't be drawn: the wordmark is drawn instead
        canvas.setFillColor(HEADER_TEXT)
        canvas.setFont("Helvetica-Bold", 11)
        canvas.drawString(x, y + height / 2 - 4, "TRADEAPP")


def page_canvas(heading: str, subheading: str, footer: str, *, dealer_file: bool = False, front: bool = False):
    """A canvas class that stamps every page with TradeAPP's bands: the charcoal header (logo, heading, subheading)
    and the footer (footer text, "Page N of M"). Shared by the Trust Report and the vehicle report PDFs (#840).
    `front`: the Trust Report's own pages (#1546), a photo page first, then a plain heading and footer on white."""
    class NumberedCanvas(rl_canvas.Canvas):
        # The page total is only known at the end, so pages are held in showPage() and the bands drawn in save().
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._saved_page_states: list = []
            # The canvas is constructed during doc.build, on the report worker.
            try:
                stat = os.stat(_LOGO)
                self._header_logo = _encoded_logo(_LOGO, stat.st_mtime_ns, stat.st_size)
            except Exception:  # silent-ok: the text wordmark remains available
                self._header_logo = None

        def showPage(self):
            self._saved_page_states.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._saved_page_states)
            for state in self._saved_page_states:
                self.__dict__.update(state)
                self._draw_page_frame(total)
                rl_canvas.Canvas.showPage(self)
            rl_canvas.Canvas.save(self)

        def _wordmark(self, y):
            self.setFillColor(HEADER_TEXT)
            self.setFont("Helvetica-Bold", 11)
            self.drawString(MARGIN_MM * mm, y, "TRADEAPP")

        def _draw_plain_frame(self, page_w, page_h, left, right, total_pages: int):
            first = self._pageNumber == 1  # its photo and title are the heading
            if not first:
                line = page_h - HEADER_BAND_MM * mm
                self.setFillColor(HEADER_BG)
                self.setFont("Helvetica-Bold", 10)
                self.drawString(left, line + 8, subheading)
                self.setFont("Helvetica", 9)
                self.setFillColor(MUTED)
                self.drawRightString(right, line + 8, heading)
                self.setStrokeColor(HEADER_BG)
                self.setLineWidth(1.4)
                self.line(left, line, right, line)
            if dealer_file:  # on every page, clear of the figures
                self.setFillColor(HEADER_TEXT if first else HEADER_BG)
                self.setFont("Helvetica-Bold", 9)
                self.drawCentredString(page_w / 2, page_h - (20 if first else HEADER_BAND_MM * mm + 14), "CONFIDENTIAL — DEALER USE ONLY")
            self.setFillColor(MUTED)
            self.setFont("Helvetica", 7)
            self.drawString(left, 18, footer)
            self.drawRightString(right, 18, f"Page {self._pageNumber} of {total_pages}")

        def _draw_page_frame(self, total_pages: int):
            page_w, page_h = A4
            left, right = MARGIN_MM * mm, page_w - MARGIN_MM * mm
            if front:
                self._draw_plain_frame(page_w, page_h, left, right, total_pages)
                return
            # ---- Header band: charcoal to the top edge of the page, a fine green rule beneath ----
            band_h = HEADER_BAND_MM * mm
            band_bot = page_h - band_h
            self.setFillColor(HEADER_BG)
            self.rect(0, band_bot, page_w, band_h, stroke=0, fill=1)
            self.setFillColor(ACCENT)
            self.rect(0, band_bot - 1.2, page_w, 1.2, stroke=0, fill=1)

            if self._header_logo is not None:
                try:
                    tgt_h = 12.5 * mm  # owner, 8 Dec 2026: bigger (the green logo; the band is 17)
                    _draw_logo(self, self._header_logo, left, band_bot + (band_h - tgt_h) / 2, tgt_h)
                except Exception:  # silent-ok: a logo that can't be drawn: the wordmark is drawn instead
                    self._wordmark(band_bot + band_h / 2 - 4)
            else:
                self._wordmark(band_bot + band_h / 2 - 4)

            self.setFillColor(HEADER_TEXT)
            self.setFont("Helvetica-Bold", 9)
            self.drawRightString(right, band_bot + band_h / 2 + 1.5, heading)
            if subheading:
                self.setFont("Helvetica", 7.5)
                self.setFillColor(HEADER_ACCENT)
                self.drawRightString(right, band_bot + band_h / 2 - 8, subheading)

            if dealer_file:
                # In the 8 mm gap above the frame so no figures or signature get obscured.
                self.setFillColor(HEADER_BG)
                self.setFont("Helvetica-Bold", 9)
                self.drawCentredString(page_w / 2, band_bot - 5.3 * mm, "CONFIDENTIAL — DEALER USE ONLY")

            # ---- Footer band ----
            foot_h = FOOTER_BAND_MM * mm
            self.setFillColor(FOOTER_BG)
            self.rect(0, 0, page_w, foot_h, stroke=0, fill=1)
            self.setFillColor(FOOTER_TEXT)
            self.setFont("Helvetica", 7)
            self.drawString(left, foot_h / 2 - 2.5, footer)
            self.setFont("Helvetica-Bold", 7)
            self.setFillColor(HEADER_TEXT)
            self.drawRightString(right, foot_h / 2 - 2.5, f"Page {self._pageNumber} of {total_pages}")

    return NumberedCanvas


class SealPanel(Flowable):
    """The visible seal: a mark, who sealed the document and when, and how to check it. It remembers where on
    which page it was drawn, so the signature can be attached to exactly that rectangle (core/pdf_seal)."""

    HEIGHT = 25 * mm

    def __init__(self, reference: str, sealed_at: str):
        super().__init__()
        self.width = CONTENT_W_MM * mm
        self.height = self.HEIGHT
        self.page: int | None = None
        self.box: tuple | None = None
        self.text = Paragraph(
            '<font name="Helvetica-Bold" size="10" color="#111111">DIGITALLY SEALED BY TRADEAPP</font><br/>'
            f'<font name="Helvetica" size="8.5" color="#111111">{esc(reference)}  ·  Sealed {esc(sealed_at)}</font><br/>'
            '<font name="Helvetica" size="7.5" color="#555555">This document carries a certified digital signature. '
            "Any change made after it was issued breaks the seal. To check it, open the document in Adobe Acrobat "
            "Reader and look at the signature panel.</font>",
            ParagraphStyle("seal", parent=styles["Normal"], leading=12),
        )

    def wrap(self, avail_w, avail_h):
        return self.width, self.height

    def draw(self):
        c = self.canv
        x, y = c.absolutePosition(0, 0)
        self.page, self.box = c.getPageNumber() - 1, (x, y, x + self.width, y + self.height)
        c.setFillColor(CARD_BG)
        c.setStrokeColor(BORDER)
        c.setLineWidth(0.6)
        c.rect(0, 0, self.width, self.height, stroke=1, fill=1)
        c.setFillColor(HEADER_BG)
        c.rect(0, 0, 2.2, self.height, stroke=0, fill=1)
        # The mark: a charcoal disc, a fine ring inside it, a tick in the logo's green.
        r = 8.5 * mm
        cx, cy = 7 * mm + r, self.height / 2
        c.circle(cx, cy, r, stroke=0, fill=1)
        c.setStrokeColor(HEADER_ACCENT)
        c.setLineWidth(0.5)
        c.circle(cx, cy, r - 2.2, stroke=1, fill=0)
        c.setStrokeColor(ACCENT)
        c.setLineWidth(2.6)
        c.setLineCap(1)
        c.setLineJoin(1)
        tick = c.beginPath()
        tick.moveTo(cx - 0.42 * r, cy - 0.02 * r)
        tick.lineTo(cx - 0.10 * r, cy - 0.34 * r)
        tick.lineTo(cx + 0.46 * r, cy + 0.32 * r)
        c.drawPath(tick, stroke=1, fill=0)
        text_x = 7 * mm + 2 * r + 6 * mm
        _, h = self.text.wrap(self.width - text_x - 6 * mm, self.height)
        self.text.drawOn(c, text_x, (self.height - h) / 2)


class FrontSeal(SealPanel):
    """The same seal on the front page's white paper: the words at the left, the mark at the right."""

    HEIGHT = 58

    def __init__(self, reference: str, sealed_at: str):
        super().__init__(reference, sealed_at)
        self.text = Paragraph(
            '<font name="Helvetica-Bold" size="11" color="#111111">Digitally sealed by TradeApp</font><br/>'
            f'<font name="Helvetica" size="8.5" color="#111111">{esc(reference)}  ·  Sealed {esc(sealed_at)}</font><br/>'
            '<font name="Helvetica" size="7.5" color="#555555">This document carries a certified digital signature. '
            "Any change made after it was issued breaks the seal. To check it, open the document in Adobe Acrobat "
            "Reader and look at the signature panel.</font>",
            ParagraphStyle("frontSeal", parent=styles["Normal"], leading=12),
        )

    def draw(self):
        c, r = self.canv, 23
        x, y = c.absolutePosition(0, 0)
        self.page, self.box = c.getPageNumber() - 1, (x, y, x + self.width, y + self.height)
        c.setStrokeColor(HEADER_BG)
        c.setLineWidth(1.4)
        c.line(0, self.height, self.width, self.height)
        cx, cy = self.width - r, self.height / 2 - 3
        c.setFillColor(MARK)
        c.circle(cx, cy, r, stroke=0, fill=1)
        c.setStrokeColor(HEADER_TEXT)
        c.setLineWidth(4)
        c.setLineCap(1)
        c.setLineJoin(1)
        tick = c.beginPath()
        tick.moveTo(cx - 0.42 * r, cy - 0.02 * r)
        tick.lineTo(cx - 0.10 * r, cy - 0.34 * r)
        tick.lineTo(cx + 0.46 * r, cy + 0.32 * r)
        c.drawPath(tick, stroke=1, fill=0)
        _, h = self.text.wrap(self.width - 2 * r - 24, self.height)
        self.text.drawOn(c, 0, self.height - h - 8)


async def render(ctx: PdfContext) -> bytes:
    sub, story = ctx.sub, ctx.story
    ref = str(sub.get("reference") or sub.get("id") or "")[:24]
    buf = BytesIO()
    report_name = "TradeApp Cover Certificate" if ctx.certificate else REPORT_NAME
    doc = page_doc(buf, f"{report_name} {ref}", report_name, front=ctx.front is not None)

    # ============ CLOSING BLOCK ============
    # Kept with the last thing before it, so it is never alone on an otherwise empty final page.
    # Decided before anything is drawn (#492 review): the certificate is opened and checked here, so a page never
    # says "sealed" for a certificate that cannot sign (SealError: nothing is built), and a server that must seal
    # never builds an unsealed report.
    if pdf_seal.required():
        raise pdf_seal.SealError("This server must seal its reports and no sealing certificate is configured.")
    kind = FrontSeal if ctx.front is not None else SealPanel
    panel = kind(ref, fmt_datetime(now_utc())) if pdf_seal.signer() is not None else None
    if ctx.front is not None:
        ctx.front.seal = panel  # on the front page, not after the terms (#1546)
    inspection_note = (
        "Vehicle details and values are subject to confirmation by physical inspection. "
        if ctx.customer_copy or ctx.dealer_file else
        "Offer prices are indicative and subject to a physical inspection at TradeApp premises. "
    )
    closing = [
        Spacer(1, SECTION_GAP),
        *([panel, Spacer(1, 6)] if panel and ctx.front is None else []),
        Paragraph(
            ("" if ctx.customer_copy else "This document is prepared for the dealer's internal record. ")
            + inspection_note
            + "TradeApp — Quality Used Cars at Wholesale Prices.",
            small,
        ),
    ]
    story[-1:] = [KeepTogether([*story[-1:], *closing])]

    make_model = car_name(None, sub.get("make_name"), sub.get("model_name"))[:64]
    sealed = panel is not None
    footer = ("TradeApp  ·  " + ("Cover certificate · Private use only  ·  " if ctx.certificate else "Dealer file · Internal use only  ·  " if ctx.dealer_file else "Confidential  ·  ")
              + ("Digitally sealed  ·  " if sealed else "") + "Values are indicative and subject to physical inspection.")
    canvas = page_canvas(f"{report_name.upper()}  ·  {ref}", make_model, footer, dealer_file=ctx.dealer_file, front=ctx.front is not None)
    await report_pool.run(doc.build, story, canvasmaker=canvas)  # ReportLab layout is CPU-bound
    pdf = buf.getvalue()
    # Vendor PDFs are never appended (client, Feb 2027): the ownership timeline is printed natively above.
    if panel is not None:
        # Certified with no changes allowed, the signature attached to the panel the page shows (#489). seal()
        # verifies its result and raises otherwise: the pages say "sealed", so an unsealed copy must never leave here.
        if panel.box is None:
            raise pdf_seal.SealError("The seal panel was not drawn.")
        pdf = await pdf_seal.seal(pdf, page=panel.page or 0, box=panel.box)
    return pdf
