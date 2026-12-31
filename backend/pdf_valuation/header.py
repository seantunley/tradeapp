"""Page-one opening: the report card (vehicle, reference, who asked) and the expired / unseen banners."""
from __future__ import annotations

from core.car_name import car_name

from reportlab.lib import colors as rl_colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.platypus import Image as RLImage, Paragraph, Table, TableStyle

from core.config import logger
from core.pdf_support import _resolve_make_icon_path, _resolve_make_logo_path
from core.util import now_utc
from .theme import (
    BLOCK_GAP, BORDER, CARD_BG, CONTENT_W_MM, DANGER, HEADER_BG, body, esc, fmt_date, fmt_datetime, styles,
)
from .context import PdfContext


def add_header(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ REPORT CARD ============
    # The vehicle, the reference and who asked for the valuation, once (they used to be printed twice, #489).
    year = sub.get("year_registered") or sub.get("year") or sub.get("year_of_production") or ""
    title_line = car_name(year, sub.get("make_name"), sub.get("model_name"))
    derivative = (sub.get("derivative_name") or "").strip()
    spec_line = "  ·  ".join(str(x) for x in [
        f"{int(sub.get('mileage') or 0):,} km" if sub.get("mileage") else None,
        sub.get("transmission"), sub.get("fuel_type"), sub.get("colour"),
    ] if x)
    ref = sub.get("reference") or (sub.get("id") or "")[:8].upper()
    requester = (sub.get("dealer_name") or sub.get("submitted_by_name") or sub.get("dealer_first_name") or "").strip()
    # The name the dealership block prints, so one report never shows two (#1499).
    dealership = ((ctx.dealership or {}).get("name") or sub.get("company_name") or "").strip()

    # Both halves are set on the same lines, top to bottom: label beside label, the vehicle beside the reference,
    # then each detail line beside its neighbour (one style per line, shared by the two halves).
    def line(size, leading, colour="#555555", bold=False):
        return ParagraphStyle("cardLine", parent=styles["Normal"], fontName="Helvetica-Bold" if bold else "Helvetica",
                              fontSize=size, leading=leading, textColor=rl_colors.HexColor(colour), wordWrap="CJK")
    label, headline = line(7, 11, bold=True), line(17, 22, "#111111", bold=True)
    details = [line(10, 15, "#111111"), line(8.5, 13), line(8.5, 13), line(8.5, 13)]
    meta_w = 62.0
    reference_width = meta_w * mm - 25  # the column's two 12-point paddings, with a point to spare
    ref_size = max(10, min(17, reference_width * 17 / max(1, stringWidth(str(ref), "Helvetica-Bold", 17))))

    def column(label_text, headline_text, lines, align, headline_style=headline):
        cells = [Paragraph(label_text, label), Paragraph(esc(headline_text), headline_style)]
        cells += [Paragraph(html, style) for html, style in zip(lines, details)]
        for p in cells:
            p.style = ParagraphStyle("cardCell", parent=p.style, alignment=align)
        return cells

    left = column("TRADEAPP COVER CERTIFICATE" if ctx.certificate else "TRADEAPP TRUST REPORT", title_line, [esc(x) for x in (derivative, spec_line) if x], 0)
    right = column("REFERENCE", ref, [
        *([f"Requested by <b>{esc(requester)}</b>"] if requester else []),
        *([esc(dealership)] if dealership else []),
        *([f"Submitted {fmt_date(sub['submitted_at'])}"] if sub.get("submitted_at") else []),
        f"Issued {fmt_datetime(now_utc())}",
    ], 2, line(ref_size, 22, "#111111", bold=True))

    # The make's logo: in colour on a white block when we hold one (#685), else its white emblem on a charcoal block.
    emblem = None
    logo_path = _resolve_make_logo_path(sub.get("make_name"))
    icon_path = logo_path or _resolve_make_icon_path(sub.get("make_name"))
    if icon_path:
        try:
            side = (13 if logo_path else 10) * mm
            emblem = RLImage(icon_path, width=side, height=side, mask="auto")
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: emblem = None", exc_info=True)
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
        ("VALIGN", (text_from, 0), (-1, 0), "TOP"),
        ("LEFTPADDING", (text_from, 0), (-1, -1), 12), ("RIGHTPADDING", (text_from, 0), (-1, -1), 12),
        ("TOPPADDING", (text_from, 0), (-1, -1), 11), ("BOTTOMPADDING", (text_from, 0), (-1, -1), 12),
    ]
    if emblem is not None:
        card_style += [("BACKGROUND", (0, 0), (0, 0), rl_colors.white if logo_path else HEADER_BG), ("ALIGN", (0, 0), (0, 0), "CENTER"),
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

    if ctx.left_out:  # on page one, so a missing report never reads as a clean one (owner, 31 Dec 2026, #1649)
        story.append(Paragraph(f"Reports left out by the dealer: {esc(', '.join(ctx.left_out))}.",
                               ParagraphStyle("leftOut", parent=body, spaceBefore=6)))

    if ctx.certificate:
        from core.pdf_support import _fmt_zar
        cover = ctx.certificate
        banner(
            '<font name="Helvetica-Bold" size="13">Submitted cover: '
            + esc(_fmt_zar(cover["price_zar"])) + '</font><br/>'
            + 'Covering dealership: <b>' + esc(cover["dealership"]) + '</b><br/>'
            + 'Submitted by: ' + esc(cover["person"]) + '<br/>'
            + 'Cover submitted / updated: ' + esc(fmt_datetime(cover["at"])) + '<br/>'
            + 'Certificate reference: ' + esc(cover["id"]) + '<br/>'
            + 'PRIVATE — dealership use only. Do not distribute. Current only at issue; subject to physical inspection.',
            CARD_BG, box=BORDER,
        )

    # ============ EXPIRED SNAPSHOT BANNER ============
    # A PDF asked for after the submission moved to the archive is a snapshot of historical data: say so.
    if ctx.expired:
        from core.deals import archives_at
        from core.sast import sast_date
        archived = archives_at(sub)  # the day it left the lists, by the same rule (#1499); no date when it can't be told
        archived_display = sast_date(archived.isoformat()) if archived else ""  # SAST (#671)
        banner(
            '<font name="Helvetica-Bold" size="9" color="#FFFFFF">'
            "VALUATION EXPIRED — Snapshot of the record as it was at archival"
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
            "This valuation is desktop-only. TradeApp has NOT physically inspected the vehicle. The final trade "
            "cover will be adjusted at inspection to reflect actual condition.</font>",
            rl_colors.HexColor("#FEEEEE"), box=DANGER,
        )

