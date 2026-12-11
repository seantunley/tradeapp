"""The closing block (seal panel and note), the page header/footer bands, the ReportLab build and the seal."""
from __future__ import annotations

from core.car_name import car_name
import asyncio
import os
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
    ACCENT, BORDER, CARD_BG, CONTENT_W_MM, FOOTER_BG, FOOTER_TEXT, HEADER_ACCENT, HEADER_BG, HEADER_TEXT, MARGIN_MM,
    SECTION_GAP, esc, fmt_datetime, small, styles,
)
from .context import PdfContext

REPORT_NAME = "TradeAPP Trust Report"
HEADER_BAND_MM = 17.0
FOOTER_BAND_MM = 11.0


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


async def render(ctx: PdfContext) -> bytes:
    sub, story = ctx.sub, ctx.story
    ref = str(sub.get("reference") or sub.get("id") or "")[:24]
    buf = BytesIO()
    doc = BaseDocTemplate(
        buf, pagesize=A4,
        leftMargin=MARGIN_MM * mm, rightMargin=MARGIN_MM * mm,
        topMargin=(HEADER_BAND_MM + 8) * mm, bottomMargin=(FOOTER_BAND_MM + 8) * mm,
        title=f"{REPORT_NAME} {ref}", author="TradeAPP", subject=REPORT_NAME,
    )
    # A frame with no padding: a table as wide as the content sits exactly on the margins. (SimpleDocTemplate's
    # frame pads 6pt a side, and tables wider than it were centred over it: nothing lined up, #489.)
    doc.addPageTemplates(PageTemplate(id="page", frames=[
        Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, leftPadding=0, rightPadding=0,
              topPadding=0, bottomPadding=0, id="body"),
    ]))

    # ============ CLOSING BLOCK ============
    # Kept with the last thing before it, so it is never alone on an otherwise empty final page.
    # Decided before anything is drawn (#492 review): the certificate is opened and checked here, so a page never
    # says "sealed" for a certificate that cannot sign (SealError: nothing is built), and a server that must seal
    # never builds an unsealed report.
    if pdf_seal.required():
        raise pdf_seal.SealError("This server must seal its reports and no sealing certificate is configured.")
    panel = SealPanel(ref, fmt_datetime(now_utc())) if pdf_seal.signer() is not None else None
    inspection_note = (
        "Vehicle details and values are subject to confirmation by physical inspection. "
        if ctx.customer_copy or ctx.dealer_file else
        "Offer prices are indicative and subject to a physical inspection at TradeAPP premises. "
    )
    closing = [
        Spacer(1, SECTION_GAP),
        *([panel, Spacer(1, 6)] if panel else []),
        Paragraph(
            ("" if ctx.customer_copy else "This document is prepared for the dealer's internal record. ")
            + inspection_note
            + "TradeAPP — Quality Used Cars at Wholesale Prices.",
            small,
        ),
    ]
    story[-1:] = [KeepTogether([*story[-1:], *closing])]

    logo_path = str(ROOT_DIR.parent / "mobile" / "assets" / "images" / "logo-tradeapp.png")
    has_logo = os.path.exists(logo_path)
    make_model = car_name(None, sub.get("make_name"), sub.get("model_name"))[:64]
    sealed = panel is not None

    class NumberedCanvas(rl_canvas.Canvas):
        """Stamps every page with the bands and "Page N of M": the total is only known at the end, so pages are
        held in showPage() and the bands are drawn in save()."""

        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._saved_page_states: list = []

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

        def _draw_page_frame(self, total_pages: int):
            page_w, page_h = A4
            left, right = MARGIN_MM * mm, page_w - MARGIN_MM * mm
            # ---- Header band: charcoal to the top edge of the page, a fine green rule beneath ----
            band_h = HEADER_BAND_MM * mm
            band_bot = page_h - band_h
            self.setFillColor(HEADER_BG)
            self.rect(0, band_bot, page_w, band_h, stroke=0, fill=1)
            self.setFillColor(ACCENT)
            self.rect(0, band_bot - 1.2, page_w, 1.2, stroke=0, fill=1)

            if has_logo:
                try:
                    from reportlab.lib.utils import ImageReader
                    img = ImageReader(logo_path)
                    iw, ih = img.getSize()
                    tgt_h = 12.5 * mm  # owner, 8 Dec 2026: bigger (the green logo; the band is 17)
                    self.drawImage(img, left, band_bot + (band_h - tgt_h) / 2, width=(iw / ih) * tgt_h,
                                   height=tgt_h, preserveAspectRatio=True, mask="auto")
                except Exception:  # silent-ok: a logo that can't be drawn: the wordmark is drawn instead
                    self._wordmark(band_bot + band_h / 2 - 4)
            else:
                self._wordmark(band_bot + band_h / 2 - 4)

            self.setFillColor(HEADER_TEXT)
            self.setFont("Helvetica-Bold", 9)
            self.drawRightString(right, band_bot + band_h / 2 + 1.5, f"{REPORT_NAME.upper()}  ·  {ref}")
            if make_model:
                self.setFont("Helvetica", 7.5)
                self.setFillColor(HEADER_ACCENT)
                self.drawRightString(right, band_bot + band_h / 2 - 8, make_model)

            # ---- Footer band ----
            foot_h = FOOTER_BAND_MM * mm
            self.setFillColor(FOOTER_BG)
            self.rect(0, 0, page_w, foot_h, stroke=0, fill=1)
            self.setFillColor(FOOTER_TEXT)
            self.setFont("Helvetica", 7)
            self.drawString(
                left, foot_h / 2 - 2.5,
                "TradeAPP  ·  " + ("Dealer file · Internal use only  ·  " if ctx.dealer_file else "Confidential  ·  ")
                + ("Digitally sealed  ·  " if sealed else "") + "Values are indicative and subject to physical inspection.",
            )
            self.setFont("Helvetica-Bold", 7)
            self.setFillColor(HEADER_TEXT)
            self.drawRightString(right, foot_h / 2 - 2.5, f"Page {self._pageNumber} of {total_pages}")

    await asyncio.to_thread(doc.build, story, canvasmaker=NumberedCanvas)  # ReportLab layout is CPU-bound
    pdf = buf.getvalue()
    # Vendor PDFs are never appended (client, Feb 2027): the ownership timeline is printed natively above.
    if panel is not None:
        # Certified with no changes allowed, the signature attached to the panel the page shows (#489). seal()
        # verifies its result and raises otherwise: the pages say "sealed", so an unsealed copy must never leave here.
        if panel.box is None:
            raise pdf_seal.SealError("The seal panel was not drawn.")
        pdf = await pdf_seal.seal(pdf, page=panel.page or 0, box=panel.box)
    return pdf
