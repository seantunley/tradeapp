"""The CarTrust report PDF, drawn in TradeAPP's own layout from the vendor's JSON (no vendor branding)."""
from __future__ import annotations


# =============================================================================
# CarTrust — full PDF renderer
# =============================================================================
#
# Kredo's own PDF is compact; dealers need to see every field. This
# helper stitches together the eight pre-structured tables inside the
# callback JSON (``pdf_sections``) into a single monochrome A4
# document using reportlab (already vendored in for the valuation
# PDFs elsewhere in the codebase).
#
# Layout: brand header (submission reference + vehicle summary) →
# per-section title → data table. Empty tables render a friendly
# "No records" line rather than a naked empty grid.
# =============================================================================
def _render_cartrust_pdf_from_json(cartrust_json: str, sub: dict) -> bytes:
    """Build an A4 CarTrust PDF from the rich JSON payload."""
    import io
    import json as _json
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import (
        SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak,
    )

    try:
        payload = _json.loads(cartrust_json) if isinstance(cartrust_json, str) else cartrust_json
    except Exception:
        raise ValueError("cartrust_json is not valid JSON")

    ss = getSampleStyleSheet()
    body = ParagraphStyle(
        name="body", parent=ss["BodyText"],
        fontName="Helvetica", fontSize=9, leading=12, textColor=rl_colors.HexColor("#111111"),
    )
    small = ParagraphStyle(
        name="small", parent=body, fontSize=8, leading=10, textColor=rl_colors.HexColor("#555555"),
    )
    h1 = ParagraphStyle(
        name="h1", parent=ss["Heading1"],
        fontName="Helvetica-Bold", fontSize=18, leading=22, textColor=rl_colors.HexColor("#000000"),
        spaceAfter=4,
    )
    h2 = ParagraphStyle(
        name="h2", parent=ss["Heading2"],
        fontName="Helvetica-Bold", fontSize=12, leading=16, textColor=rl_colors.HexColor("#000000"),
        spaceBefore=10, spaceAfter=4,
    )
    label = ParagraphStyle(
        name="label", parent=body, fontName="Helvetica-Bold", fontSize=9, textColor=rl_colors.HexColor("#333333"),
    )
    value = ParagraphStyle(
        name="value", parent=body, fontName="Helvetica", fontSize=9, textColor=rl_colors.HexColor("#111111"),
    )
    section_head = ParagraphStyle(
        name="sh", parent=body, fontName="Helvetica-Bold", fontSize=8, textColor=rl_colors.HexColor("#FFFFFF"),
        alignment=0,
    )

    story = []

    # --- Header --------------------------------------------------------
    ref = sub.get("reference") or ""
    veh_line = " ".join(str(x) for x in [
        sub.get("year"), sub.get("make_name"), sub.get("derivative_name") or sub.get("model_name")
    ] if x)
    story.append(Paragraph(f"CarTrust Report", h1))
    story.append(Paragraph(f"{ref} · {veh_line}".strip(" ·"), small))
    if sub.get("vin"):
        story.append(Paragraph(f"VIN: {sub['vin']}", small))
    story.append(Spacer(1, 8))

    # --- Sections ------------------------------------------------------
    sections = payload.get("pdf_sections") or {}
    if not sections:
        story.append(Paragraph("No structured CarTrust sections were returned for this vehicle.", body))
    else:
        # A4 content width ≈ 180 mm (with 15 mm margins each side).
        CONTENT_W_MM = 180

        for name, sec in sections.items():
            if not isinstance(sec, dict):
                continue
            cols = sec.get("columns") or []
            rows = sec.get("rows") or []
            heading = sec.get("heading") or name
            story.append(Paragraph(str(heading), h2))

            if not cols:
                story.append(Paragraph(str(rows), body))
                story.append(Spacer(1, 4))
                continue

            # Build the header row + data rows.
            data = [[Paragraph(str(c), section_head) for c in cols]]
            if rows:
                for r in rows:
                    if isinstance(r, dict):
                        data.append([Paragraph(str(r.get(c, "")), value) for c in cols])
                    elif isinstance(r, list):
                        data.append([Paragraph(str(x), value) for x in r])
            else:
                # Placeholder row so an empty section still renders a
                # coherent block instead of a stray table header.
                data.append([Paragraph("No records", small)] + [Paragraph("", value)] * (len(cols) - 1))

            # Equal-width columns.
            col_w = (CONTENT_W_MM / max(1, len(cols))) * mm
            t = Table(data, colWidths=[col_w] * len(cols), repeatRows=1)
            t.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#111111")),
                ("TEXTCOLOR", (0, 0), (-1, 0), rl_colors.HexColor("#FFFFFF")),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, 0), 8),
                ("BOTTOMPADDING", (0, 0), (-1, 0), 6),
                ("TOPPADDING", (0, 0), (-1, 0), 5),
                ("BOTTOMPADDING", (0, 1), (-1, -1), 4),
                ("TOPPADDING", (0, 1), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("GRID", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#CCCCCC")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1),
                 [rl_colors.HexColor("#FFFFFF"), rl_colors.HexColor("#F8F8F8")]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]))
            story.append(t)
            story.append(Spacer(1, 6))

    # Footer note.
    story.append(Spacer(1, 12))
    story.append(Paragraph(
        "Source: Kredo CarTrust. TradeAPP renders every field the CarTrust "
        "callback delivers — please contact your TradeAPP administrator if "
        "any expected data is missing.",
        small,
    ))

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=15 * mm, rightMargin=15 * mm,
        topMargin=15 * mm, bottomMargin=15 * mm,
        title=f"CarTrust {sub.get('reference') or ''}".strip(),
        author="TradeAPP",
    )
    doc.build(story)
    return buf.getvalue()
