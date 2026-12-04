"""Page-one header: submission card, expired / unseen banners, title, the dealer's offer and covers received."""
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
    BORDER, CARD_BG, CONTENT_W_MM, DANGER, DIVIDER, HEADER_BG, PAPER, TEXT_SECONDARY,
    body, section_title, small, styles,
)
from .context import PdfContext


def add_header(ctx: PdfContext) -> None:
    sub, expired, cover_offers, story = ctx.sub, ctx.expired, ctx.cover_offers, ctx.story

    # ============ SUBMISSION COVER CARD (dealer-info hoist) ============
    # Feb 2026 — hoisted from the "REQUESTED BY" section further down.
    # Carries submission reference + vehicle + dealer identity in a
    # prominent card at the top of page 1. The downstream REQUESTED BY
    # section still renders for backward compat.
    # (The in-story dark `hdr` card was removed in Feb 2026 Commit B
    # since the page-frame header band already carries the brand +
    # reference across every page.)
    _cover_year = sub.get("year_registered") or sub.get("year") or sub.get("year_of_production") or ""
    _cover_vehicle = " ".join(
        str(x) for x in [_cover_year, sub.get("make_name"), sub.get("model_name")] if x
    ).strip()
    _cover_ref = sub.get("reference") or (sub.get("id") or "")[:8].upper()
    _cover_submitted = (sub.get("submitted_at") or "")[:10]
    _cover_dealer_name = (sub.get("dealer_name") or sub.get("dealer_first_name") or "").strip()
    _cover_dealership = (sub.get("company_name") or "").strip()
    _cover_left = Paragraph(
        f'<font name="Helvetica" size="7" color="#555555">SUBMISSION</font><br/>'
        f'<font name="Helvetica-Bold" size="14" color="#111111">{_cover_ref}</font>'
        + (f'<br/><font name="Helvetica" size="10" color="#555555">{_cover_vehicle}</font>' if _cover_vehicle else ""),
        ParagraphStyle("coverL", parent=styles["Normal"], leading=15),
    )
    _cover_right_bits = []
    if _cover_dealer_name or _cover_dealership:
        _cover_right_bits.append(
            '<font name="Helvetica" size="7" color="#555555">REQUESTED BY</font>'
        )
        if _cover_dealer_name:
            _cover_right_bits.append(
                f'<font name="Helvetica-Bold" size="10" color="#111111">{_cover_dealer_name}</font>'
            )
        if _cover_dealership:
            _cover_right_bits.append(
                f'<font name="Helvetica" size="9" color="#555555">{_cover_dealership}</font>'
            )
    if _cover_submitted:
        _cover_right_bits.append(
            f'<font name="Helvetica" size="8" color="#888888">Submitted {_cover_submitted}</font>'
        )
    _cover_right = Paragraph(
        '<para align="right">' + "<br/>".join(_cover_right_bits) + '</para>',
        ParagraphStyle("coverR", parent=styles["Normal"], leading=12),
    )
    # Feb 2026 — brand pill (left-most cell when the make has a whitelisted
    # white-on-transparent emblem). On a hit the pill renders as an 11 mm ×
    # 11 mm charcoal badge with the 8 mm emblem centred inside; on a miss
    # the card collapses to the pre-logo 2-col layout for a cleaner look.
    _make_icon_path = _resolve_make_icon_path(sub.get("make_name"))
    if _make_icon_path:
        try:
            _make_emblem = RLImage(_make_icon_path, width=8 * mm, height=8 * mm, mask="auto")
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: _make_emblem = None", exc_info=True)
            _make_emblem = None
    else:
        _make_emblem = None

    if _make_emblem is not None:
        _cover_card = Table(
            [[_make_emblem, _cover_left, _cover_right]],
            colWidths=[16 * mm, 94 * mm, 76 * mm],
        )
        _cover_card.setStyle(TableStyle([
            # Logo pill — dark charcoal 11 mm × 11 mm footprint.
            ("BACKGROUND", (0, 0), (0, 0), HEADER_BG),
            ("ALIGN", (0, 0), (0, 0), "CENTER"),
            ("VALIGN", (0, 0), (0, 0), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (0, 0), 2.5 * mm),
            ("RIGHTPADDING", (0, 0), (0, 0), 2.5 * mm),
            ("TOPPADDING", (0, 0), (0, 0), 1.5 * mm),
            ("BOTTOMPADDING", (0, 0), (0, 0), 1.5 * mm),
            # Rest of the card — unchanged from the 2-col version.
            ("BACKGROUND", (1, 0), (-1, -1), CARD_BG),
            ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
            ("VALIGN", (1, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (1, 0), (-1, -1), 12),
            ("RIGHTPADDING", (1, 0), (-1, -1), 12),
            ("TOPPADDING", (1, 0), (-1, -1), 10),
            ("BOTTOMPADDING", (1, 0), (-1, -1), 10),
        ]))
    else:
        _cover_card = Table(
            [[_cover_left, _cover_right]],
            colWidths=[110 * mm, 76 * mm],
        )
        _cover_card.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), CARD_BG),
            ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 12),
            ("RIGHTPADDING", (0, 0), (-1, -1), 12),
            ("TOPPADDING", (0, 0), (-1, -1), 10),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ]))
    story.append(Spacer(1, 6))
    story.append(_cover_card)

    # ============ EXPIRED SNAPSHOT BANNER ============
    # When the caller requests a PDF for a submission that has moved to
    # the archived bucket, prepend a bold red banner making clear this
    # is a snapshot of historical data — the sub is no longer live.
    if expired:
        archived_iso = sub.get("archived_at") or sub.get("priced_at") or sub.get("submitted_at") or ""
        try:
            archived_display = (
                datetime.fromisoformat(str(archived_iso).replace("Z", "+00:00"))
                .strftime("%d %b %Y")
            ) if archived_iso else ""
        except Exception:  # silent-ok: display fallback for a value that won't format
            archived_display = str(archived_iso or "")
        expired_tbl = Table(
            [[
                Paragraph(
                    "<b>SUBMISSION EXPIRED</b> — Snapshot of the record as it was at archival"
                    + (f" ({archived_display})" if archived_display else "")
                    + ". The live valuation is no longer accessible; re-submit the vehicle for a fresh offer.",
                    ParagraphStyle(
                        "ExpiredBanner",
                        fontName="Helvetica-Bold",
                        fontSize=9,
                        leading=11,
                        textColor=rl_colors.white,
                    ),
                )
            ]],
            colWidths=[CONTENT_W_MM * mm],
        )
        expired_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#B91C1C")),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(Spacer(1, 4))
        story.append(expired_tbl)
        story.append(Spacer(1, 4))
    year = sub.get("year_registered") or sub.get("year") or sub.get("year_of_production") or ""
    title_line = " ".join(str(x) for x in [year, sub.get("make_name"), sub.get("model_name")] if x)
    # Split the subtitle across two lines so a long derivative doesn't fight
    # for horizontal space with the spec bits. Derivative gets its own row,
    # and the compact spec strip (mileage · trans · fuel · colour) goes below.
    derivative = (sub.get("derivative_name") or "").strip()
    spec_bits = [
        f"{int(sub.get('mileage') or 0):,} km" if sub.get("mileage") else None,
        sub.get("transmission"),
        sub.get("fuel_type"),
        sub.get("colour"),
    ]
    spec_line = " · ".join(str(x) for x in spec_bits if x)
    submitted_line = ""
    if sub.get("submitted_by_name"):
        submitted_line = (
            f'<font name="Helvetica" size="8" color="#555555">'
            f'Submitted by <b>{sub.get("submitted_by_name")}</b>'
            + (f' · {sub.get("submitted_by_job_title")}' if sub.get("submitted_by_job_title") else "")
            + (f' · {(sub.get("submitted_at") or "")[:10]}' if sub.get("submitted_at") else "")
            + '</font>'
        )
    title_html = (
        f'<font name="Helvetica-Bold" size="16" color="#111111">{title_line}</font>'
        + (f'<br/><font name="Helvetica" size="9" color="#111111">{derivative}</font>' if derivative else "")
        + (f'<br/><font name="Helvetica" size="8" color="#555555">{spec_line}</font>' if spec_line else "")
        + (f'<br/>{submitted_line}' if submitted_line else "")
    )
    title_p = Paragraph(
        title_html,
        ParagraphStyle("title", parent=styles["Normal"], leading=15, wordWrap="CJK"),
    )
    gen_p = Paragraph(
        f'<para align="right">'
        f'<font name="Helvetica" size="7" color="#555555">Generated<br/>{now_utc()[:19].replace("T", " ")} UTC</font>'
        f'</para>',
        ParagraphStyle("gen", parent=styles["Normal"], leading=10),
    )
    # Narrow the right column and widen the left so the wrapped title has
    # enough room even when the derivative is very long.
    title_tbl = Table([[title_p, gen_p]], colWidths=[152 * mm, 34 * mm])
    title_tbl.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    story.append(title_tbl)

    # ============ UNSEEN VALUATION BANNER ============
    # If the dealer flagged the submission as "vehicle unseen" (i.e. a
    # desktop valuation without physical inspection), we surface a loud,
    # red-outlined banner immediately below the title so nobody — dealer,
    # trader, admin — accidentally treats the Cover Price as an
    # inspection-backed number.
    if sub.get("unseen"):
        unseen_para = Paragraph(
            '<font name="Helvetica-Bold" size="10" color="#B91C1C">'
            "VEHICLE UNSEEN — SUBJECT TO VIEW &amp; LESS TO SPEND"
            "</font><br/>"
            '<font name="Helvetica" size="8" color="#555555">'
            "This valuation is desktop-only. TradeAPP has NOT physically "
            "inspected the vehicle. The final trade cover will be adjusted "
            "at inspection to reflect actual condition."
            "</font>",
            ParagraphStyle("unseen_banner", parent=styles["Normal"], leading=13),
        )
        unseen_tbl = Table(
            [[unseen_para]],
            colWidths=[CONTENT_W_MM * mm],
        )
        unseen_tbl.setStyle(TableStyle([
            ("BOX", (0, 0), (-1, -1), 1.2, DANGER),
            ("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#FEEEEE")),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.append(Spacer(1, 4))
        story.append(unseen_tbl)
        story.append(Spacer(1, 4))

    # ============ MY OFFER CARD ============
    # Feb 2027 — the dealer valuation PDF no longer surfaces the
    # TradeAPP-price/decision. Only the DEALER's latest "My Offer"
    # (`deal.dealer_offer_zar` — the amount they've set as their
    # target sell / pre-purchase offer) is shown here. If no My Offer
    # has been captured yet we render a subtle "MY OFFER — not set"
    # placeholder so the card slot on the layout is preserved and
    # the dealer knows what field to fill in. No history, just the
    # current value.
    deal = sub.get("deal") or {}
    my_offer = deal.get("dealer_offer_zar")
    if my_offer is None:
        # Also check top-level in case the aggregator has hoisted it.
        my_offer = sub.get("dealer_offer_zar")
    my_offer_at = deal.get("dealer_offer_at") or sub.get("dealer_offer_at") or ""
    my_offer_at_txt = my_offer_at[:10] if isinstance(my_offer_at, str) else ""
    if my_offer is not None:
        left = Paragraph(
            f'<font name="Helvetica-Bold" size="7" color="#555555">MY OFFER</font><br/>'
            f'<font name="Helvetica-Bold" size="22" color="#111111">{_fmt_zar(my_offer)}</font>',
            ParagraphStyle("offerL", parent=styles["Normal"], leading=26),
        )
        right_bits = []
        if my_offer_at_txt:
            right_bits.append(
                f'<font name="Helvetica" size="8" color="#555555">Captured {my_offer_at_txt}</font>'
            )
        right = Paragraph(
            '<para align="right">' + ("<br/>".join(right_bits) or "") + '</para>',
            ParagraphStyle("offerR", parent=styles["Normal"], leading=11),
        )
        offer_card = Table([[left, right]], colWidths=[90 * mm, 96 * mm])
        offer_card.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), PAPER),
            ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 12),
            ("RIGHTPADDING", (0, 0), (-1, -1), 12),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.append(offer_card)
    else:
        # No dealer offer captured yet — subtle placeholder card that
        # matches the same footprint so the layout stays consistent.
        placeholder = Paragraph(
            '<para align="center"><font name="Helvetica-Bold" size="10" color="#111111">'
            'MY OFFER — not set yet. Enter it on the vehicle detail page to have it appear here.'
            '</font></para>',
            body,
        )
        placeholder_card = Table([[placeholder]], colWidths=[CONTENT_W_MM * mm])
        placeholder_card.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#FAFAFA")),
            ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.append(placeholder_card)

    # ============ COVERS RECEIVED (Feb 2026) ============
    # Counter-offers from other dealers (Pricing Agents) placed via the
    # Cover flow. Rendered as a compact table — dealer name, dealership,
    # offer amount, date. Collapses to a muted empty-state line when the
    # submission has received no cover offers yet. Admin-only "declined"
    # offers are filtered out at fetch time; the PDF only ever surfaces
    # live counter-offers that the dealer could still act on.
    _cover_rows = cover_offers or []
    story.append(Spacer(1, 10))
    story.append(Paragraph("COVERS RECEIVED", section_title))
    if _cover_rows:
        _co_header = [
            Paragraph('<b>Dealer</b>', small),
            Paragraph('<b>Dealership</b>', small),
            Paragraph('<para align="right"><b>Offer</b></para>', small),
            Paragraph('<para align="right"><b>Received</b></para>', small),
        ]
        _co_body: list = [_co_header]
        for co in _cover_rows:
            _co_name = (co.get("dealer_name") or co.get("dealer_first_name") or "—").strip()
            _co_dship = (co.get("company_name") or co.get("dealership_name") or "").strip()
            _co_amt_raw = co.get("price_zar") if co.get("price_zar") is not None else co.get("amount_zar")
            _co_amt = _fmt_zar(_co_amt_raw) if _co_amt_raw is not None else "—"
            _co_at_src = co.get("created_at") or co.get("placed_at") or co.get("updated_at") or ""
            _co_at = _co_at_src[:10] if isinstance(_co_at_src, str) else ""
            _co_body.append([
                Paragraph(_co_name, body),
                Paragraph(_co_dship, body),
                Paragraph(f'<para align="right">{_co_amt}</para>', body),
                Paragraph(f'<para align="right">{_co_at}</para>', small),
            ])
        _co_tbl = Table(
            _co_body,
            colWidths=[46 * mm, 70 * mm, 36 * mm, 34 * mm],
        )
        _co_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), CARD_BG),
            ("BOX", (0, 0), (-1, -1), 0.4, BORDER),
            ("LINEBELOW", (0, 0), (-1, -1), 0.3, DIVIDER),
            ("TEXTCOLOR", (0, 0), (-1, 0), TEXT_SECONDARY),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("LEFTPADDING", (0, 0), (-1, -1), 8),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        story.append(_co_tbl)
    else:
        story.append(Paragraph(
            '<font color="#888888">No cover offers received yet.</font>',
            small,
        ))
