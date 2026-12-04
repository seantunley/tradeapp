"""Footer text, the page header/footer bands and the final ReportLab build."""
from __future__ import annotations

import asyncio
import os
from io import BytesIO

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

from core.config import ROOT_DIR
from .theme import FOOTER_BG, FOOTER_TEXT, HEADER_ACCENT, HEADER_BG, HEADER_TEXT, small
from .context import PdfContext


async def render(ctx: PdfContext) -> bytes:
    sub, story = ctx.sub, ctx.story
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=12 * mm, rightMargin=12 * mm,
        topMargin=22 * mm, bottomMargin=18 * mm,
        title=f"Valuation {sub.get('reference') or sub.get('id')}",
        author="TradeAPP",
    )

    # ============ FOOTER ============
    story.append(Spacer(1, 6))
    story.append(Paragraph(
        "This document is generated for the dealer's internal record. Offer prices are indicative and "
        "subject to a physical inspection at TradeAPP premises. TradeAPP — Quality Used Cars at Wholesale Prices.",
        small,
    ))

    # ------------------------------------------------------------------
    # Page header + footer
    # ------------------------------------------------------------------
    # NumberedCanvas ensures every page ends up stamped with "Page N of M".
    # Total-page-count requires a two-pass approach — the canvas subclass
    # caches page states in showPage() and only draws the frame during
    # save() when the final total is known.
    from reportlab.pdfgen import canvas as _rl_canvas

    # Feb 2026 — logo path fixed. The asset is shipped under
    # /app/mobile/assets/images/. The previous path pointed at a
    # /app/frontend/... location that was never populated, so the
    # header silently fell back to a text wordmark.
    _logo_path = str(ROOT_DIR.parent / "mobile" / "assets" / "images" / "logo-tradeapp.png")
    _has_logo = os.path.exists(_logo_path)
    _ref = str(sub.get("reference") or sub.get("id") or "")[:24]
    _make_model = " ".join(
        str(x) for x in [sub.get("make_name"), sub.get("model_name")] if x
    ).strip()[:64]

    class NumberedCanvas(_rl_canvas.Canvas):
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
                _rl_canvas.Canvas.showPage(self)
            _rl_canvas.Canvas.save(self)

        def _draw_page_frame(self, total_pages: int):
            page_w, page_h = A4
            # ---- Header band (charcoal #151515 w/ ivory text) ----
            band_top = page_h - 6 * mm
            band_bot = page_h - 18 * mm
            self.setFillColor(HEADER_BG)
            self.rect(0, band_bot, page_w, band_top - band_bot, stroke=0, fill=1)

            if _has_logo:
                try:
                    from reportlab.lib.utils import ImageReader as _IR
                    img = _IR(_logo_path)
                    iw, ih = img.getSize()
                    tgt_h = 9 * mm
                    tgt_w = (iw / ih) * tgt_h
                    self.drawImage(
                        img,
                        12 * mm,
                        band_bot + (band_top - band_bot - tgt_h) / 2,
                        width=tgt_w, height=tgt_h,
                        preserveAspectRatio=True, mask="auto",
                    )
                except Exception:  # silent-ok: display fallback for a value that won't format
                    self.setFillColor(HEADER_TEXT)
                    self.setFont("Helvetica-Bold", 10)
                    self.drawString(12 * mm, band_bot + 4 * mm, "TRADEAPP")
            else:
                self.setFillColor(HEADER_TEXT)
                self.setFont("Helvetica-Bold", 10)
                self.drawString(12 * mm, band_bot + 4 * mm, "TRADEAPP")

            self.setFillColor(HEADER_TEXT)
            self.setFont("Helvetica-Bold", 9)
            self.drawRightString(
                page_w - 12 * mm, band_top - 5 * mm,
                f"VEHICLE VALUATION  ·  {_ref}",
            )
            if _make_model:
                self.setFont("Helvetica", 7.5)
                self.setFillColor(HEADER_ACCENT)
                self.drawRightString(
                    page_w - 12 * mm, band_top - 10 * mm,
                    _make_model,
                )

            # ---- Footer band (charcoal #151515 w/ #B9B9B9 text) ----
            foot_band_h = 12 * mm
            self.setFillColor(FOOTER_BG)
            self.rect(0, 0, page_w, foot_band_h, stroke=0, fill=1)
            self.setFillColor(FOOTER_TEXT)
            self.setFont("Helvetica", 7)
            self.drawString(
                12 * mm, foot_band_h / 2 - 2.5,
                "TradeAPP  ·  Confidential  ·  Values are indicative and subject to physical inspection.",
            )
            self.setFont("Helvetica-Bold", 7)
            self.setFillColor(HEADER_TEXT)
            self.drawRightString(
                page_w - 12 * mm, foot_band_h / 2 - 2.5,
                f"Page {self._pageNumber} of {total_pages}",
            )

    await asyncio.to_thread(doc.build, story, canvasmaker=NumberedCanvas)  # ReportLab layout is CPU-bound
    pdf_bytes = buf.getvalue()

    # ---- (Removed) Kredo CarTrust PDF page-append ----------------------
    # Previously we appended Kredo's original CarTrust PDF pages after
    # the reportlab-generated valuation so the "Ownership History Only"
    # table (which their callback JSON leaves empty) still reached the
    # dealer. Feb 2027 — client asked to strip vendor source info from
    # the exported PDF, so we no longer merge the vendor's branded
    # pages. The ownership timeline is now surfaced natively above via
    # `ownership_summary.timeline`, rendered by reportlab with our
    # brand — no vendor branding, no marketing pages.

    return pdf_bytes
