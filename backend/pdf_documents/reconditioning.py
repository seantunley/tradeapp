"""The reconditioning sheet PDF: every reconditioning item with photos and the total."""
from __future__ import annotations

from core.car_name import model_label
from core.sast import sast_date  # every time shown is SAST (#671)
from core.media_execution import reports as report_pool
from datetime import datetime, timezone
from typing import Optional
from xml.sax.saxutils import escape

from fastapi import HTTPException
from core.config import logger
from core.pdf_support import _fmt_zar, _pdf_http, _prefetch_pdf_images


async def _build_reconditioning_pdf(sub: dict) -> bytes:
    """Render a dealer-facing "Reconditioning Requirement Sheet" PDF.

    A simple, self-contained sheet the dealer downloads AFTER they've
    confirmed the deal is done — hands to their workshop / detailer with
    all recon line items, estimated pricing and the photos taken on the
    valuation walk-around.

    Layout:
      - Black header band (TradeAPP monochrome, brand + reference).
      - Vehicle summary block (year make derivative + VIN + mileage + colour).
      - Recon line items — one block per item with heading, estimated
        cost, and up to 5 thumbnails.
      - Total row.
    """
    from io import BytesIO
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import (
        SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
        Image as RLImage, KeepTogether,
    )
    import base64 as _b64
    from PIL import Image as PILImage

    INK = rl_colors.HexColor("#111111")
    PAPER = rl_colors.HexColor("#F5F3EE")
    BLACK = rl_colors.HexColor("#000000")
    MUTED = rl_colors.HexColor("#666666")

    _prefetched = await _prefetch_pdf_images(sub)

    async def _fetch(uri: str) -> Optional[bytes]:
        if not uri or not isinstance(uri, str):
            return None
        try:
            if uri.startswith("data:"):
                _, _, b64part = uri.partition(",")
                return await report_pool.run(_b64.b64decode, b64part)
            if uri.startswith("http://") or uri.startswith("https://"):
                if uri in _prefetched:
                    return _prefetched[uri]
                r = await _pdf_http().get(uri)
                r.raise_for_status()
                return r.content
        except HTTPException:
            raise  # backpressure must never produce an incomplete report
        except Exception as e:
            logger.warning("recon PDF image fetch failed for %s: %s", uri[:80], e)
        return None

    def _thumb(raw: bytes, max_w_mm: float, max_h_mm: float):
        if not raw:
            return None
        try:
            im = PILImage.open(BytesIO(raw))
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            im.thumbnail((1200, 1200), PILImage.LANCZOS)
            out = BytesIO()
            im.save(out, format="JPEG", quality=82, optimize=True)
            out.seek(0)
            iw, ih = im.size
            max_w_pt = float(max_w_mm) * mm
            max_h_pt = float(max_h_mm) * mm
            ratio = min(max_w_pt / iw, max_h_pt / ih)
            return RLImage(out, width=iw * ratio, height=ih * ratio)
        except Exception as e:
            logger.warning("recon PDF image render failed: %s", e)
            return None

    ref = sub.get("reference") or sub.get("id") or ""
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=12 * mm, rightMargin=12 * mm,
        topMargin=14 * mm, bottomMargin=14 * mm,
        title=f"Reconditioning {ref}",
        author="TradeApp",
    )
    styles = getSampleStyleSheet()
    body = ParagraphStyle("body", parent=styles["Normal"], fontName="Helvetica",
                          fontSize=9.5, textColor=INK, leading=13)
    small = ParagraphStyle("small", parent=body, fontSize=8, textColor=MUTED, leading=11)
    h_title = ParagraphStyle("h_title", parent=body, fontName="Helvetica-Bold",
                             fontSize=16, textColor=INK, leading=20)
    section_title = ParagraphStyle("section", parent=body, fontName="Helvetica-Bold",
                                   fontSize=10.5, textColor=INK, leading=14, spaceAfter=4)
    label = ParagraphStyle("label", parent=small, fontName="Helvetica-Bold", textColor=INK)

    story: list = []

    # ---- Header band ----
    from core.pdf_support import tradeapp_logo
    logo = tradeapp_logo(10)  # the logo, not the name in text (#677)
    header_left = [
        logo or Paragraph('<font name="Helvetica-Bold" size="11" color="#F6F6F4">TRADEAPP</font>', body),
        Spacer(1, 4),
        Paragraph('<font size="8" color="#DDDDDD">Reconditioning Requirement Sheet</font>', body),
    ]
    header_right = Paragraph(
        f'<para align="right"><font name="Helvetica-Bold" size="11" color="#F6F6F4">{ref}</font>'
        f'<br/><font size="8" color="#DDDDDD">'
        f'{sast_date(datetime.now(timezone.utc))}</font></para>',  # SAST (#671)
        body,
    )
    header = Table([[header_left, header_right]], colWidths=[110 * mm, 76 * mm])
    header.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), BLACK),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    story.append(header)
    story.append(Spacer(1, 8))

    # ---- Vehicle summary ----
    year = sub.get("year") or sub.get("year_registered") or ""
    make = sub.get("make_name") or ""
    deriv = sub.get("derivative_name") or model_label(sub.get("model_name"))
    title_line = f"{year} {make}".strip()
    story.append(Paragraph(title_line or "Vehicle", h_title))
    if deriv:
        story.append(Paragraph(deriv, body))
    story.append(Spacer(1, 6))

    def _fmt_km(v):
        try:
            return f"{int(v):,} km" if v is not None else "—"
        except Exception:  # silent-ok: display fallback for a value that won't format
            return str(v) if v else "—"

    veh_rows = [
        [Paragraph("Reference", label), Paragraph(ref or "—", body),
         Paragraph("VIN", label), Paragraph(sub.get("vin") or "—", body)],
        [Paragraph("Mileage", label), Paragraph(_fmt_km(sub.get("mileage")), body),
         Paragraph("Colour", label), Paragraph(sub.get("colour") or "—", body)],
        [Paragraph("Transmission", label), Paragraph(sub.get("transmission") or "—", body),
         Paragraph("Fuel", label), Paragraph(sub.get("fuel_type") or "—", body)],
    ]
    t_veh = Table(veh_rows, colWidths=[26 * mm, 66 * mm, 26 * mm, 68 * mm])
    t_veh.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("BACKGROUND", (0, 0), (-1, -1), PAPER),
        ("LINEBELOW", (0, 0), (-1, -2), 0.5, rl_colors.HexColor("#E2DED7")),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(t_veh)
    story.append(Spacer(1, 10))

    # ---- Recon items ----
    recon = sub.get("reconditioning_items") or []
    if not recon:
        story.append(Paragraph("RECONDITIONING", section_title))
        story.append(Paragraph(
            "No reconditioning items were captured for this valuation.",
            body,
        ))
    else:
        story.append(Paragraph("RECONDITIONING REQUIREMENTS", section_title))
        head_style = ParagraphStyle("reconHead", parent=body, fontName="Helvetica-Bold",
                                    fontSize=10, textColor=INK, leading=13)
        for r in recon:
            heading = r.get("category") or r.get("label") or "Reconditioning"
            if r.get("body_panel") and r.get("area"):  # which panel, as on the Trust Report (#1499)
                heading += f" · {escape(r['area'])}"
            amount = _fmt_zar(r.get("amount_zar") or 0)
            # Photos: prefer `photos` list, fall back to legacy `photo`.
            raw_photos: list = []
            if isinstance(r.get("photos"), list):
                raw_photos.extend([p for p in r["photos"] if p])
            if r.get("photo") and r["photo"] not in raw_photos:
                raw_photos.append(r["photo"])
            photo_row_widget = None
            if raw_photos:
                thumbs: list = []
                for uri in raw_photos[:5]:
                    raw = await _fetch(uri)
                    img = await report_pool.run(_thumb, raw, max_w_mm=34, max_h_mm=26) if raw else None
                    thumbs.append(img or Paragraph("", small))
                while len(thumbs) < 5:
                    thumbs.append(Paragraph("", small))
                photo_row_widget = Table([thumbs], colWidths=[36 * mm] * 5)
                photo_row_widget.setStyle(TableStyle([
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 1),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 1),
                    ("TOPPADDING", (0, 0), (-1, -1), 2),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                ]))
            head_row = Table(
                [[Paragraph(heading, head_style),
                  Paragraph(f'<para align="right"><font name="Courier-Bold" size="10">{amount}</font></para>', body)]],
                colWidths=[140 * mm, 46 * mm],
            )
            head_row.setStyle(TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("BACKGROUND", (0, 0), (-1, -1), PAPER),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]))
            # Supplier row: rendered directly beneath the heading. Uses the
            # snapshot captured on the recon item at assignment time (`item.supplier`)
            # so PDFs remain stable even if the supplier is later edited or
            # deleted from the dealership's list.
            supplier = r.get("supplier") or None
            if supplier and supplier.get("name"):
                parts = [f'<b>Supplier:</b> {supplier.get("name") or "—"}']
                if supplier.get("contact_name"):
                    parts.append(supplier["contact_name"])
                if supplier.get("contact_phone"):
                    parts.append(supplier["contact_phone"])
                supplier_line = " · ".join(parts)
                supplier_para = Paragraph(supplier_line, body)
            else:
                supplier_para = Paragraph(
                    '<font color="#888888"><i>No supplier has been selected to carry out this work.</i></font>',
                    body,
                )
            supplier_row = Table(
                [[supplier_para]],
                colWidths=[186 * mm],
            )
            supplier_row.setStyle(TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]))
            grouping: list = [head_row, supplier_row]
            if photo_row_widget is not None:
                grouping.append(photo_row_widget)
            grouping.append(Spacer(1, 6))
            story.append(KeepTogether(grouping))

        total = sub.get("reconditioning_total_zar") or sum(
            (x.get("amount_zar") or 0) for x in recon
        )
        total_row = Table(
            [[Paragraph('<font color="#F6F6F4">TOTAL RECONDITIONING</font>', body),
              Paragraph(
                  f'<para align="right"><font name="Courier-Bold" size="11" color="#F6F6F4">{_fmt_zar(total)}</font></para>',
                  body,
              )]],
            colWidths=[140 * mm, 46 * mm],
        )
        total_row.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), BLACK),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 8),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(total_row)

    story.append(Spacer(1, 12))
    story.append(Paragraph(
        "Estimates are based on the dealer's own capture at valuation. "
        "Confirm final costs with your reconditioning partner before commencing work.",
        small,
    ))

    await report_pool.run(doc.build, story)  # ReportLab layout is CPU-bound
    return buf.getvalue()
