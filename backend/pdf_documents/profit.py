"""The profit analysis PDF: purchase, reconditioning, sale and margin for one vehicle."""
from __future__ import annotations

from core.car_name import model_label
import asyncio
from datetime import datetime, timezone
from typing import Optional

from core.config import logger
from core.deals import _compute_deal_profit
from core.pdf_support import _pdf_http, _prefetch_pdf_images


async def _build_profit_pdf(sub: dict, deal: dict) -> bytes:
    """Render a 1-page A4 profit-analysis sheet for a completed deal.

    Vehicle header (year / make / model / VIN / reference / dealership) +
    a front-photo thumbnail (when available), the TradeAPP Cover offer,
    the purchase price, recon cost, cost basis, sale price, and a bold
    profit / loss callout with margin %.
    """
    from io import BytesIO
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.platypus import (
        SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
        Image as RLImage, KeepTogether,
    )
    import base64 as _b64
    from PIL import Image as PILImage

    _prefetched = await _prefetch_pdf_images(sub)

    async def _fetch_bytes(uri: Optional[str]) -> Optional[bytes]:
        if not uri or not isinstance(uri, str):
            return None
        try:
            if uri.startswith("data:"):
                _, _, b64part = uri.partition(",")
                return _b64.b64decode(b64part)
            if uri.startswith("http://") or uri.startswith("https://"):
                if uri in _prefetched:
                    return _prefetched[uri]
                r = await _pdf_http().get(uri)
                r.raise_for_status()
                return r.content
        except Exception as e:
            logger.warning("Profit PDF image fetch failed: %s", e)
        return None

    def _thumb(raw: bytes, max_w_mm: float, max_h_mm: float):
        if not raw:
            return None
        try:
            im = PILImage.open(BytesIO(raw))
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            im.thumbnail((900, 900), PILImage.LANCZOS)
            b = BytesIO()
            im.save(b, format="JPEG", quality=82, optimize=True)
            b.seek(0)
            iw, ih = im.size
            max_w_pt = float(max_w_mm) * mm
            max_h_pt = float(max_h_mm) * mm
            ratio = min(max_w_pt / iw, max_h_pt / ih)
            return RLImage(b, width=iw * ratio, height=ih * ratio)
        except Exception as e:
            logger.warning("Profit PDF thumb failed: %s", e)
            return None

    profit = _compute_deal_profit(deal)
    ref = sub.get("reference") or (sub.get("id") or "")[:8]

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=14 * mm, rightMargin=14 * mm,
        topMargin=16 * mm, bottomMargin=14 * mm,
        title=f"Profit Analysis {ref}",
        author="TradeAPP",
    )
    styles = getSampleStyleSheet()
    BLACK = rl_colors.HexColor("#0A0A0A")
    INK = rl_colors.HexColor("#111111")
    MUTED = rl_colors.HexColor("#6B6B6B")
    LINE = rl_colors.HexColor("#E5E5E5")
    PAPER = rl_colors.HexColor("#F7F7F7")
    OK = rl_colors.HexColor("#1F7A3A")
    DANGER = rl_colors.HexColor("#B91C1C")

    h1 = ParagraphStyle("h1", parent=styles["Heading1"], fontSize=20, leading=24,
                       textColor=BLACK, spaceAfter=2)
    h2 = ParagraphStyle("h2", parent=styles["Heading2"], fontSize=12, leading=15,
                       textColor=INK, spaceBefore=8, spaceAfter=4)
    body = ParagraphStyle("body", parent=styles["BodyText"], fontSize=10, leading=14,
                       textColor=INK)
    muted = ParagraphStyle("muted", parent=body, textColor=MUTED, fontSize=9)
    right = ParagraphStyle("right", parent=body, alignment=TA_RIGHT)

    story = []
    vehicle_title = " ".join([
        str(sub.get("year") or ""),
        str(sub.get("make_name") or ""),
        model_label(sub.get("model_name")),
    ]).strip() or "Vehicle"
    derivative = str(sub.get("derivative_name") or "").strip()
    from core.pdf_support import tradeapp_logo
    logo = tradeapp_logo(9, "light")  # the logo on the white page (#677)
    header_left = [
        *([logo] if logo else []),
        Paragraph("<b>PROFIT ANALYSIS</b>", muted),
        Paragraph(vehicle_title, h1),
    ]
    if derivative:
        header_left.append(Paragraph(derivative, muted))
    header_left.append(Paragraph(
        f"Ref <b>{ref}</b>  ·  VIN <b>{sub.get('vin') or '&mdash;'}</b>", muted,
    ))
    dship = (sub.get("company_name") or sub.get("dealer_name") or "").strip()
    if dship:
        header_left.append(Paragraph(f"Dealership: <b>{dship}</b>", muted))

    front_uri = None
    photos = sub.get("photos") or {}
    if isinstance(photos, dict):
        front_uri = photos.get("front") or photos.get("front_photo") or sub.get("front_photo")
    front_bytes = await _fetch_bytes(front_uri) if front_uri else None
    front_img = _thumb(front_bytes, 58, 40) if front_bytes else None

    if front_img is not None:
        hdr_tbl = Table(
            [[header_left, front_img]],
            colWidths=[110 * mm, 62 * mm],
        )
    else:
        hdr_tbl = Table([[header_left, ""]], colWidths=[172 * mm, 0])
    hdr_tbl.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    story.append(hdr_tbl)
    story.append(Spacer(1, 8))

    fourbuy_cover = sub.get("price")
    if fourbuy_cover is None:
        ap = sub.get("admin_pricing") or {}
        fourbuy_cover = ap.get("offer_to_dealer_zar")
    story.append(Paragraph("TradeAPP Cover", h2))
    story.append(Table(
        [[
            Paragraph("Cover offered", body),
            Paragraph(
                f"<b>R {int(fourbuy_cover or 0):,}</b>".replace(",", " "), right,
            ),
        ]],
        colWidths=[100 * mm, 72 * mm],
        style=TableStyle([
            ("BOX", (0, 0), (-1, -1), 0.5, LINE),
            ("BACKGROUND", (0, 0), (-1, -1), PAPER),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]),
    ))

    def _r(v):
        if v is None:
            return "—"
        try:
            return f"R {int(v):,}".replace(",", " ")
        except Exception:  # silent-ok: display fallback for a value that won't format
            return "—"

    def _dt(iso):
        if not iso:
            return "—"
        try:
            dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
            return dt.strftime("%d %b %Y")
        except Exception:  # silent-ok: display fallback for a value that won't format
            return "—"

    story.append(Paragraph("Deal Summary", h2))
    tbl_rows = [
        ["Dealer offer", _r(deal.get("dealer_offer_zar")), "Offered on", _dt(deal.get("dealer_offer_at"))],
        ["Purchase price", _r(deal.get("purchase_price_zar")), "Bought on", _dt(deal.get("purchased_at"))],
        ["Reconditioning", _r(deal.get("recon_cost_zar")), "", ""],
        ["Total cost basis", _r(profit.get("cost_basis_zar")), "", ""],
        ["Sale price", _r(deal.get("sale_price_zar")), "Sold on", _dt(deal.get("sold_at"))],
    ]
    story.append(Table(
        tbl_rows,
        colWidths=[46 * mm, 42 * mm, 30 * mm, 54 * mm],
        style=TableStyle([
            ("BOX", (0, 0), (-1, -1), 0.5, LINE),
            ("INNERGRID", (0, 0), (-1, -1), 0.4, LINE),
            ("FONTSIZE", (0, 0), (-1, -1), 10),
            ("TEXTCOLOR", (0, 0), (-1, -1), INK),
            ("ALIGN", (1, 0), (1, -1), "RIGHT"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 8),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ("BACKGROUND", (0, 2), (1, 2), PAPER),
        ]),
    ))
    story.append(Spacer(1, 8))

    p_val = profit.get("profit_zar")
    p_color = OK if (p_val is not None and p_val >= 0) else DANGER
    p_label = "Gross Profit" if (p_val is not None and p_val >= 0) else "Loss"
    p_str = _r(p_val) if p_val is not None else "—"
    m_str = f"{profit.get('margin_pct'):.1f}%" if profit.get("margin_pct") is not None else "—"
    profit_tbl = Table(
        [[
            Paragraph(f"<b>{p_label.upper()}</b>", ParagraphStyle(
                "pl", parent=body, textColor=rl_colors.white, fontSize=11,
            )),
            Paragraph(
                f"<font size=22><b>{p_str}</b></font>",
                ParagraphStyle("pv", parent=body, textColor=rl_colors.white,
                              alignment=TA_RIGHT),
            ),
        ], [
            Paragraph("Margin on sale price", ParagraphStyle(
                "ml", parent=body, textColor=rl_colors.HexColor("#DDDDDD"), fontSize=9,
            )),
            Paragraph(f"<b>{m_str}</b>", ParagraphStyle(
                "mv", parent=body, textColor=rl_colors.white, alignment=TA_RIGHT,
                fontSize=12,
            )),
        ]],
        colWidths=[86 * mm, 86 * mm],
        style=TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), p_color),
            ("BOX", (0, 0), (-1, -1), 0, p_color),
            ("LEFTPADDING", (0, 0), (-1, -1), 14),
            ("RIGHTPADDING", (0, 0), (-1, -1), 14),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]),
    )
    story.append(KeepTogether(profit_tbl))
    story.append(Spacer(1, 10))

    now_str = datetime.now(timezone.utc).strftime("%d %b %Y %H:%M UTC")
    story.append(Paragraph(
        f"Issued {now_str} · TradeAPP · Confidential — for the "
        "submitting dealership and TradeAPP admin only.",
        muted,
    ))

    await asyncio.to_thread(doc.build, story)  # ReportLab layout is CPU-bound
    return buf.getvalue()
