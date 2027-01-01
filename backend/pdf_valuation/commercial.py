"""The offer and the internal cover schedule, rendered before the report is sealed."""
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, Spacer, Table, TableStyle

from core.pdf_support import _fmt_zar
from .context import PdfContext
from .theme import ACCENT, BLOCK_GAP, BORDER, CARD_BG, CONTENT_W_MM, SECTION_GAP, body, data_table, esc, fmt_date, fmt_datetime, page_title, price_big, subhead


def add_customer_offer(ctx: PdfContext) -> None:
    name = (ctx.dealership or {}).get("name") or ctx.sub.get("company_name")
    intro = f"Vehicle purchase offer from {esc(name)}." if name else "Vehicle purchase offer from your dealership."
    details = [Paragraph("OFFER TO PURCHASE", subhead), Paragraph(intro, body)]
    if ctx.offer_at:
        details.append(Paragraph(f"Offer recorded {esc(fmt_date(ctx.offer_at))}.", body))
    details.append(Paragraph("Subject to confirmation of the vehicle’s condition and details.", body))
    amount = Paragraph(_fmt_zar(ctx.offer_zar), ParagraphStyle("offerAmount", parent=price_big, alignment=TA_RIGHT))
    card = Table([[details, amount]], colWidths=[(CONTENT_W_MM - 56) * mm, 56 * mm], hAlign="LEFT", spaceBefore=BLOCK_GAP)
    card.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), CARD_BG), ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
        ("LINEBEFORE", (0, 0), (0, -1), 2.2, ACCENT), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 12), ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
    ]))
    ctx.story.append(card)


def add_cover_schedule(ctx: PdfContext) -> None:
    """The covers from TradeApp dealers, then those from dealers outside it (#1635): each only when it was asked for."""
    ctx.story.append(PageBreak())
    if ctx.cover_offers is not None or ctx.external_covers is None:
        _schedule(ctx, "COVERS RECEIVED", "Each row shows the latest price and status of a recorded cover.",
                  ctx.cover_offers or [], "Placed by", "First placed (SAST)")
        if ctx.external_covers:
            ctx.story.append(Spacer(1, 2 * SECTION_GAP))
    if ctx.external_covers:
        _schedule(ctx, "EXTERNAL COVERS", "Covers from dealers outside TradeApp, recorded by this dealership.",
                  ctx.external_covers, "Person", "Recorded (SAST)")


def _schedule(ctx: PdfContext, title: str, intro: str, covers: list, person: str, placed: str) -> None:
    ctx.story.extend([
        page_title(title),
        Paragraph("Dealer file · Internal use only. " + intro,
                  ParagraphStyle("coverIntro", parent=body, alignment=TA_LEFT, spaceAfter=10, keepWithNext=bool(covers))),
    ])
    if not covers:
        ctx.story.append(Paragraph("No covers were received for this vehicle.", body))
        return
    rows = [[c["dealership"], c["person"], fmt_datetime(c["placed_at"]), c["status"], _fmt_zar(c["price_zar"])] for c in covers]
    ctx.story.append(data_table(["Dealership", person, placed, "Status", "Cover price"],
                                rows, [48, 40, 43, 23, 28], right=(4,)))
