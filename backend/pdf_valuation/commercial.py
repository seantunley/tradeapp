"""The offer and the internal cover schedule, rendered before the report is sealed."""
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, Table, TableStyle

from core.pdf_support import _fmt_zar
from .context import PdfContext
from .market import MARK
from .headings import page_title
from .theme import (
    BLOCK_GAP, BORDER, CARD_BG, CONTENT_W_MM, body, data_table, esc, fmt_date, fmt_datetime, price_big,
    subhead,
)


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
        ("LINEBEFORE", (0, 0), (0, -1), 2.2, MARK), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 12), ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
    ]))
    ctx.story.append(card)


def add_cover_schedule(ctx: PdfContext) -> None:
    covers = ctx.cover_offers or []
    ctx.story.extend([
        PageBreak(), page_title("COVERS RECEIVED"),
        Paragraph("Dealer file · Internal use only. Each row shows the latest price and status of a recorded cover.",
                  ParagraphStyle("coverIntro", parent=body, alignment=TA_LEFT, spaceAfter=10, keepWithNext=bool(covers))),
    ])
    if not covers:
        ctx.story.append(Paragraph("No covers were received for this vehicle.", body))
        return
    rows = [[c["dealership"], c["person"], fmt_datetime(c["placed_at"]), c["status"], _fmt_zar(c["price_zar"])] for c in covers]
    ctx.story.append(data_table(["Dealership", "Placed by", "First placed (SAST)", "Status", "Cover price"],
                                rows, [48, 40, 43, 23, 28], right=(4,)))
