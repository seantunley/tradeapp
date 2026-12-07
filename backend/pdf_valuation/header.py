"""Page-one opening: the report card (vehicle, reference, who asked), the expired / unseen banners and the key
figures (the dealer's own offer, the best cover, the market guide)."""
from __future__ import annotations

from datetime import datetime

from reportlab.lib import colors as rl_colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Image as RLImage, Paragraph, Spacer, Table, TableStyle

from core.config import logger
from core.pdf_support import _fmt_zar, _resolve_make_icon_path
from core.util import now_utc
from .theme import (
    BLOCK_GAP, BORDER, CARD_BG, CONTENT_W_MM, DANGER, HEADER_BG, data_table, esc, fmt_date, fmt_datetime, section,
    small, stat_tiles, styles,
)
from .context import PdfContext


def cover_amount(co: dict):
    return co.get("price_zar") if co.get("price_zar") is not None else co.get("amount_zar")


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

    # ============ KEY FIGURES ============
    # The dealer's own latest offer (never TradeAPP's price or decision), the best cover on the table, and the
    # market guide's trade and retail values when they were captured.
    deal = sub.get("deal") or {}
    my_offer = deal.get("dealer_offer_zar")
    if my_offer is None:
        my_offer = sub.get("dealer_offer_zar")
    my_offer_at = deal.get("dealer_offer_at") or sub.get("dealer_offer_at") or ""
    tiles = [(
        "My offer", _fmt_zar(my_offer) if my_offer is not None else None,
        (f"Captured {fmt_date(my_offer_at)}" if my_offer_at else "") if my_offer is not None
        else "Enter it on the vehicle's page",
    )]
    amounts = [a for a in (cover_amount(c) for c in ctx.cover_offers or []) if a is not None]
    if amounts:
        tiles.append(("Highest cover", _fmt_zar(max(amounts)),
                      f"{len(amounts)} cover{'s' if len(amounts) != 1 else ''} received"))
    mv = sub.get("market_values") or {}
    if isinstance(mv, dict) and mv.get("status") == "ok":
        tiles.append(("Trade value", _fmt_zar(mv.get("trade_price_zar")), "Market guide"))
        tiles.append(("Retail value", _fmt_zar(mv.get("retail_price_zar")), "Market guide"))
    story.append(Spacer(1, BLOCK_GAP))
    story.append(stat_tiles(tiles))


def add_covers(ctx: PdfContext) -> None:
    """Covers received: live counter-offers from other dealers (declined ones are filtered out by the caller).
    The covering dealer is named with a phone number, so the owner can contact them (covers are not blind)."""
    story = ctx.story
    story.append(section("COVERS RECEIVED"))
    covers = ctx.cover_offers or []
    if not covers:
        story.append(Paragraph("No cover offers received yet.", small))
        return
    rows = []
    for co in covers:
        label = [p.strip() for p in str(co.get("agent_label") or "").split("·")]
        name = (co.get("agent_name") or co.get("dealer_name") or co.get("dealer_first_name") or label[0] or "").strip()
        dship = (co.get("agent_dealership_name") or co.get("company_name") or co.get("dealership_name")
                 or (label[1] if len(label) > 1 else "") or "").strip()
        amount = cover_amount(co)
        rows.append([
            name, dship, co.get("agent_phone") or "",
            Paragraph(f'<para align="right"><b>{_fmt_zar(amount) if amount is not None else "—"}</b></para>',
                      ParagraphStyle("coverAmt", parent=styles["Normal"], fontName="Helvetica", fontSize=9, leading=11)),
            fmt_date(co.get("created_at") or co.get("placed_at") or co.get("updated_at")),
        ])
    story.append(data_table(["Dealer", "Dealership", "Phone", "Offer", "Received"], rows,
                            [38, CONTENT_W_MM - 38 - 32 - 34 - 26, 32, 34, 26], right=(3, 4)))
