"""TradeAPP's own ownership report PDF (#390): every section of the vendor's stored PDF and callback JSON, drawn in
our layout with no vendor name or branding, plus the car's tyre estimate and recalls when they have been run."""
from __future__ import annotations

from xml.sax.saxutils import escape

from pdf_safety import white_label


# =============================================================================
# Ownership report renderer
# =============================================================================
#
# Dealers never receive the vendor's own (branded) PDF. Its sections are read
# from the stored PDF's text at render time (services.cartrust_ownership), so
# old orders get this report too; the callback JSON's ``pdf_sections`` tables
# add whatever the PDF did not carry. A corrupt or missing PDF just leaves its
# sections out.
#
# Layout: header (reference + vehicle) → one titled table per section → tyre
# estimate → recalls and known issues → footer note. Monochrome A4.
# =============================================================================
def _heading_key(text) -> str:
    return "".join(ch for ch in str(text).lower() if ch.isalnum())


def render_ownership_report(sub: dict, cartrust_json=None, vendor_pdf: bytes | None = None) -> bytes:
    """Build the A4 ownership report from the stored vendor PDF and/or callback JSON, and the submission's tyre
    estimate and recalls (absent on a standalone VIN order)."""
    import io
    import json as _json
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

    from core.pdf_support import _fmt_zar
    from services.cartrust_ownership import _OWNER_ROW, _pdf_extract_sections

    payload = {}
    if cartrust_json:
        try:
            payload = _json.loads(cartrust_json) if isinstance(cartrust_json, str) else cartrust_json
        except Exception:
            payload = {}
    if not isinstance(payload, dict):
        payload = {}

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
    h3 = ParagraphStyle(name="h3", parent=body, fontName="Helvetica-Bold", spaceBefore=6, spaceAfter=2)
    value = ParagraphStyle(
        name="value", parent=body, fontName="Helvetica", fontSize=9, textColor=rl_colors.HexColor("#111111"),
    )
    section_head = ParagraphStyle(
        name="sh", parent=body, fontName="Helvetica-Bold", fontSize=8, textColor=rl_colors.HexColor("#FFFFFF"),
        alignment=0,
    )
    CONTENT_W = 180 * mm  # A4 less 15 mm margins each side

    def text(s, style=value):
        return Paragraph(escape(white_label(s)), style)

    def table(rows, header=None, widths=None):
        """A bordered, zebra-striped table; ``header`` is an optional dark column-header row."""
        ncols = max(len(r) for r in ([header] if header else []) + rows)
        rows = [list(r) + [""] * (ncols - len(r)) for r in rows]
        data = ([[text(c, section_head) for c in header]] if header else []) + [[text(c) for c in r] for r in rows]
        t = Table(data, colWidths=widths or [CONTENT_W / ncols] * ncols, repeatRows=1 if header else 0)
        style = [
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ("GRID", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#CCCCCC")),
            ("ROWBACKGROUNDS", (0, 1 if header else 0), (-1, -1),
             [rl_colors.HexColor("#FFFFFF"), rl_colors.HexColor("#F8F8F8")]),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ]
        if header:
            style.append(("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#111111")))
        t.setStyle(TableStyle(style))
        story.append(t)
        story.append(Spacer(1, 6))

    story = []

    # --- Header --------------------------------------------------------
    ref = sub.get("reference") or ""
    veh_line = " ".join(str(x) for x in [
        sub.get("year"), sub.get("make_name"), sub.get("derivative_name") or sub.get("model_name")
    ] if x)
    story.append(Paragraph("Ownership Report", h1))
    story.append(text(f"{ref} · {veh_line}".strip(" ·"), small))
    if sub.get("vin"):
        story.append(text(f"VIN: {sub['vin']}", small))
    story.append(Spacer(1, 8))

    # --- Sections from the vendor's stored PDF --------------------------
    rendered: set[str] = set()
    for sec in (_pdf_extract_sections(vendor_pdf) if vendor_pdf else []):
        story.append(text(sec["heading"], h2))
        rendered.add(_heading_key(white_label(sec["heading"])))
        owners = [m for m in map(_OWNER_ROW.match, sec["lines"]) if m]
        others = [ln for ln in sec["lines"] if not _OWNER_ROW.match(ln)]
        if owners:  # the vendor's column header above its owner rows: our owner table has its own
            above = sec["lines"].index(owners[0].string) - 1
            if above >= 0 and "date" in sec["lines"][above].lower() and not any(ch.isdigit() for ch in sec["lines"][above]):
                others.remove(sec["lines"][above])
        if others:
            table([[ln] for ln in others])
        if owners:
            table([[m.group("name").strip(), f"{m.group('kind').title()} owner", m.group("date")] for m in owners],
                  header=["Owner", "Status", "Date"], widths=[100 * mm, 45 * mm, 35 * mm])

    # --- Sections from the callback JSON the PDF did not carry -----------
    for name, sec in (payload.get("pdf_sections") or {}).items():
        if not isinstance(sec, dict):
            continue
        heading = white_label(sec.get("heading") or name)
        if _heading_key(heading) in rendered:
            continue
        rendered.add(_heading_key(heading))
        cols = sec.get("columns") or []
        rows = sec.get("rows") or []
        story.append(text(heading, h2))
        if not cols:
            story.append(text(rows, body))
            story.append(Spacer(1, 4))
            continue
        data = []
        for r in rows:
            if isinstance(r, dict):
                data.append([r.get(c, "") for c in cols])
            elif isinstance(r, list):
                data.append(r)
        # Placeholder row so an empty section still renders a coherent block.
        table(data or [["No records"] + [""] * (len(cols) - 1)], header=cols)

    if not rendered:
        story.append(Paragraph("No ownership report sections were returned for this vehicle.", body))

    # --- Tyre replacement estimate (a car submission's, when run) ---------
    tyre = (sub.get("tyre_estimate") or {}).get("estimate") if isinstance(sub.get("tyre_estimate"), dict) else None
    if isinstance(tyre, dict) and tyre:
        def _range(r):
            if not isinstance(r, dict):
                return None
            if r.get("low") is not None and r.get("high") is not None:
                return f"{_fmt_zar(r['low'])} to {_fmt_zar(r['high'])}"
            return _fmt_zar(r["typical"]) if r.get("typical") is not None else None
        brands = tyre.get("recommended_brands")
        rows = [
            ["Tyre size", tyre.get("tyre_spec")],
            ["Price per tyre", _range(tyre.get("per_tyre_range_zar"))],
            ["Set of four", _range(tyre.get("set_of_four_zar"))],
            ["Fitment and balancing", tyre.get("fitment_and_balance_zar") is not None
             and _fmt_zar(tyre.get("fitment_and_balance_zar"))],
            ["Total replacement", tyre.get("total_replacement_estimate_zar") is not None
             and _fmt_zar(tyre.get("total_replacement_estimate_zar"))],
            ["Suggested brands", ", ".join(str(b) for b in brands) if isinstance(brands, list) else brands],
            ["Notes", tyre.get("notes")],
        ]
        story.append(Paragraph("Tyre replacement estimate", h2))
        table([r for r in rows if r[1]], widths=[50 * mm, 130 * mm])
        story.append(Paragraph("An estimate of South African retail prices: confirm at a fitment centre.", small))

    # --- Recalls and known issues (a car submission's, when run) ----------
    ins = (sub.get("vehicle_insights") or {}).get("insights") if isinstance(sub.get("vehicle_insights"), dict) else None
    if isinstance(ins, dict):
        story.append(Paragraph("Recalls and known issues", h2))
        story.append(Paragraph("Confirm recall status with the manufacturer by VIN.", small))

        def _item(it):
            if not isinstance(it, dict):
                return str(it)
            bits = [it.get("title"), it.get("summary") or it.get("description")]
            line = " — ".join(str(b) for b in bits if b)
            extra = [str(x) for x in (it.get("year_range"), it.get("typical_cost_zar")) if x]
            return f"{line} ({', '.join(extra)})" if extra else line

        for title, items, none in (
            ("Recalls", ins.get("recalls"), "No recalls reported for this vehicle."),
            ("Known issues", ins.get("common_issues") or ins.get("known_issues"), "No known issues reported."),
            ("Checks before buying", ins.get("buying_checklist") or ins.get("recommendations"), None),
        ):
            items = [_item(it) for it in (items or []) if it]
            if not items and not none:
                continue
            story.append(Paragraph(title, h3))
            for it in items or [none]:
                story.append(text(f"• {it}" if items else it, body))

    # Footer note.
    story.append(Spacer(1, 12))
    story.append(Paragraph(
        "TradeAPP shows every field the ownership report "
        "delivers — please contact your TradeAPP administrator if "
        "any expected data is missing.",
        small,
    ))

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=15 * mm, rightMargin=15 * mm,
        topMargin=15 * mm, bottomMargin=15 * mm,
        title=f"Ownership report {sub.get('reference') or ''}".strip(),
        author="TradeAPP",
    )
    doc.build(story)
    return buf.getvalue()
