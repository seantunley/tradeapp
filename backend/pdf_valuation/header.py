"""Page-one opening: the report card (vehicle, reference, who asked) and the expired / unseen banners. The report
carries no offer, cover or summary figures: the valuation comes first and drives the covers (owner, 7 December 2026)."""
from __future__ import annotations

from datetime import datetime

from reportlab.lib import colors as rl_colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Image as RLImage, Paragraph, Table, TableStyle

from core.config import logger
from core.pdf_support import _resolve_make_icon_path
from core.util import now_utc
from .theme import (
    BLOCK_GAP, BORDER, CARD_BG, CONTENT_W_MM, DANGER, HEADER_BG, esc, fmt_date, fmt_datetime, styles,
)
from .context import PdfContext


def add_header(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ REPORT CARD ============
    # The vehicle, the reference and who asked for the valuation, once (they used to be printed twice, #489).
    year = sub.get("year_registered") or sub.get("year") or sub.get("year_of_production") or ""
    title_line = " ".join(str(x) for x in [year, sub.get("make_name"), sub.get("model_name")] if x)
    derivative = (sub.get("derivative_name") or "").strip()
    spec_line = "  ·  ".join(str(x) for x in [
        f"{int(sub.get('mileage') or 0):,} km" if sub.get("mileage") else None,
        sub.get("transmission"), sub.get("fuel_type"), sub.get("colour"),
    ] if x)
    left = Paragraph(
        '<font name="Helvetica-Bold" size="7" color="#555555">TRADEAPP TRUST REPORT</font><br/>'
        f'<font name="Helvetica-Bold" size="17" color="#111111">{esc(title_line)}</font>'
        + (f'<br/><font name="Helvetica" size="10" color="#111111">{esc(derivative)}</font>' if derivative else "")
        + (f'<br/><font name="Helvetica" size="8.5" color="#555555">{esc(spec_line)}</font>' if spec_line else ""),
        ParagraphStyle("cardL", parent=styles["Normal"], leading=16, wordWrap="CJK"),
    )

    ref = sub.get("reference") or (sub.get("id") or "")[:8].upper()
    requester = (sub.get("dealer_name") or sub.get("submitted_by_name") or sub.get("dealer_first_name") or "").strip()
    dealership = (sub.get("company_name") or "").strip()
    right_bits = [
        '<font name="Helvetica-Bold" size="7" color="#555555">REFERENCE</font>',
        f'<font name="Helvetica-Bold" size="13" color="#111111">{esc(ref)}</font>',
    ]
    if requester:
        right_bits.append(f'<font name="Helvetica" size="8.5" color="#111111">Requested by <b>{esc(requester)}</b></font>')
    if dealership:
        right_bits.append(f'<font name="Helvetica" size="8.5" color="#555555">{esc(dealership)}</font>')
    if sub.get("submitted_at"):
        right_bits.append(f'<font name="Helvetica" size="8" color="#555555">Submitted {fmt_date(sub["submitted_at"])}</font>')
    right_bits.append(f'<font name="Helvetica" size="8" color="#555555">Issued {fmt_datetime(now_utc())}</font>')
    right = Paragraph('<para align="right">' + "<br/>".join(right_bits) + "</para>",
                      ParagraphStyle("cardR", parent=styles["Normal"], leading=14.5))

    # The make's emblem on a charcoal block, when we hold one for this make.
    emblem = None
    icon_path = _resolve_make_icon_path(sub.get("make_name"))
    if icon_path:
        try:
            emblem = RLImage(icon_path, width=10 * mm, height=10 * mm, mask="auto")
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: emblem = None", exc_info=True)
    meta_w = 62.0
    if emblem is not None:
        card = Table([[emblem, left, right]], colWidths=[18 * mm, (CONTENT_W_MM - 18 - meta_w) * mm, meta_w * mm])
        text_from = 1
    else:
        card = Table([[left, right]], colWidths=[(CONTENT_W_MM - meta_w) * mm, meta_w * mm])
        text_from = 0
    card_style = [
        ("BACKGROUND", (0, 0), (-1, -1), CARD_BG),
        ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("VALIGN", (-1, 0), (-1, 0), "TOP"),
        ("LEFTPADDING", (text_from, 0), (-1, -1), 12), ("RIGHTPADDING", (text_from, 0), (-1, -1), 12),
        ("TOPPADDING", (text_from, 0), (-1, -1), 11), ("BOTTOMPADDING", (text_from, 0), (-1, -1), 12),
    ]
    if emblem is not None:
        card_style += [("BACKGROUND", (0, 0), (0, 0), HEADER_BG), ("ALIGN", (0, 0), (0, 0), "CENTER"),
                       ("LEFTPADDING", (0, 0), (0, 0), 0), ("RIGHTPADDING", (0, 0), (0, 0), 0)]
    card.setStyle(TableStyle(card_style))
    story.append(card)

    def banner(html: str, background, box=None) -> None:
        t = Table([[Paragraph(html, ParagraphStyle("banner", parent=styles["Normal"], leading=13))]],
                  colWidths=[CONTENT_W_MM * mm], spaceBefore=BLOCK_GAP)
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), background),
            *([("BOX", (0, 0), (-1, -1), 1.2, box)] if box else []),
            ("LEFTPADDING", (0, 0), (-1, -1), 12), ("RIGHTPADDING", (0, 0), (-1, -1), 12),
            ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.append(t)

    # ============ EXPIRED SNAPSHOT BANNER ============
    # A PDF asked for after the submission moved to the archive is a snapshot of historical data: say so.
    if ctx.expired:
        archived_iso = sub.get("archived_at") or sub.get("priced_at") or sub.get("submitted_at") or ""
        try:
            archived_display = (
                datetime.fromisoformat(str(archived_iso).replace("Z", "+00:00")).strftime("%d %b %Y")
            ) if archived_iso else ""
        except Exception:
            archived_display = str(archived_iso or "")
        banner(
            '<font name="Helvetica-Bold" size="9" color="#FFFFFF">'
            "SUBMISSION EXPIRED — Snapshot of the record as it was at archival"
            + (f" ({esc(archived_display)})" if archived_display else "")
            + ". The live valuation is no longer accessible; re-submit the vehicle for a fresh offer.</font>",
            rl_colors.HexColor("#B91C1C"),
        )

    # ============ UNSEEN VALUATION BANNER ============
    # A desktop valuation without a physical inspection: nobody may read the cover price as inspection-backed.
    if sub.get("unseen"):
        banner(
            '<font name="Helvetica-Bold" size="10" color="#B91C1C">'
            "VEHICLE UNSEEN — SUBJECT TO VIEW &amp; LESS TO SPEND</font><br/>"
            '<font name="Helvetica" size="8" color="#555555">'
            "This valuation is desktop-only. TradeAPP has NOT physically inspected the vehicle. The final trade "
            "cover will be adjusted at inspection to reflect actual condition.</font>",
            rl_colors.HexColor("#FEEEEE"), box=DANGER,
        )

