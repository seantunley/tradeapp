"""TradeAPP's own ownership report PDF (#390): the sections of the vendor's stored PDF and callback JSON, drawn in
our layout with no vendor name or branding, plus the car's tyre estimate and recalls when they have been run and
are still current."""
from __future__ import annotations

from core.car_name import model_label
from xml.sax.saxutils import escape

from pdf_safety import white_label


class ReportEmpty(ValueError):
    """Neither the stored PDF nor the callback JSON holds a fact to print: the dealer is told so, never handed an
    empty-looking report."""


# =============================================================================
# Ownership report renderer
# =============================================================================
#
# Dealers never receive the vendor's own (branded) PDF. Its sections are read
# from the stored PDF's text at render time (services.cartrust_ownership), so
# old orders get this report too. The callback JSON's ``pdf_sections`` rows are
# merged into the PDF section with the same heading (a row whose values the
# PDF's text already carries is not printed twice) or added as their own
# section. Every line and cell has its branding removed and owner identifiers
# and contact details hidden (report_text). What could not be read (a corrupt
# PDF, scanned pages, a source past the reading limits) is said at the top.
#
# Layout: header (reference + vehicle) → notes → one titled block per section →
# tyre estimate → recalls and known issues → report limitations → footer.
# =============================================================================
def _heading_key(text) -> str:
    return "".join(ch for ch in str(text).lower() if ch.isalnum())


def ownership_sections(cartrust_json=None, vendor_pdf: bytes | None = None,
                       finance: bool = True) -> tuple[list[dict], list[str], list[str]]:
    """The report's sections ``[{"heading", "lines", "tables": [(columns, rows)]}]``, its legal limitation lines and
    its notes, from both sources. ``finance`` False: without the title holders and financial interest, which the
    dealer hasn't bought (#1479). Raises ReportEmpty when neither has a fact."""
    from services.cartrust_ownership import _json_sections, _pdf_extract_sections, without_finance

    notes: set[str] = set()
    pdf_secs: list[dict] = []
    if vendor_pdf is not None:
        pdf_secs, pdf_notes = _pdf_extract_sections(vendor_pdf)
        notes |= pdf_notes
    json_secs = _json_sections(cartrust_json, notes)
    if not finance:
        pdf_secs, json_secs = without_finance(pdf_secs), without_finance(json_secs)
    merged: dict[str, dict] = {}
    legal: list[str] = []
    for s in pdf_secs:
        if s["legal"]:
            legal += s["lines"]
            continue
        m = merged.setdefault(_heading_key(s["heading"]), {"heading": s["heading"], "lines": [], "tables": []})
        m["lines"] += s["lines"]
    for s in json_secs:
        m = merged.setdefault(_heading_key(s["heading"]), {"heading": s["heading"], "lines": [], "tables": []})
        seen = " ".join(m["lines"]).lower()
        rows = [r for r in s["rows"] if not (seen and all(c.lower() in seen for c in r if c))]
        if rows or not m["lines"]:
            m["tables"].append((s["columns"], rows))
    sections = list(merged.values())
    if not any(s["lines"] or any(rows for _, rows in s["tables"]) for s in sections):
        raise ReportEmpty("no facts in the stored PDF or callback JSON")
    return sections, legal, sorted(notes)


def render_ownership_report(sub: dict, cartrust_json=None, vendor_pdf: bytes | None = None,
                            finance: bool = True) -> bytes:
    """Build the A4 ownership report from the stored vendor PDF and/or callback JSON, and the submission's tyre
    estimate and recalls (the caller passes only current ones; absent on a standalone VIN order). ``finance``: see
    ownership_sections. Raises ReportEmpty when there is nothing to report."""
    import io
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

    from core.pdf_support import _fmt_zar
    from services.cartrust_ownership import _OWNER_ROW, report_text, role_of

    sections, legal, notes = ownership_sections(cartrust_json, vendor_pdf, finance)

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
    note = ParagraphStyle(name="note", parent=body, fontName="Helvetica-Bold")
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
        data = ([[text(c, section_head) for c in header] + [""] * (ncols - len(header))] if header else []) \
            + [[text(c) for c in r] for r in rows]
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
        sub.get("year"), sub.get("make_name"), sub.get("derivative_name") or model_label(sub.get("model_name"))
    ] if x)
    story.append(Paragraph("Ownership Report", h1))
    story.append(text(report_text(f"{ref} · {veh_line}".strip(" ·")), small))
    if sub.get("vin"):
        story.append(text(f"VIN: {sub['vin']}", small))
    story.append(Spacer(1, 8))

    # --- What could not be read -------------------------------------------
    for n in notes:
        story.append(text(n, note))
    if notes:
        story.append(Spacer(1, 6))

    # --- The sections (PDF lines, then the JSON rows under the same heading) --
    for sec in sections:
        story.append(text(sec["heading"], h2))
        lines = sec["lines"]
        owners = [m for m in map(_OWNER_ROW.match, lines) if m]
        others = [ln for ln in lines if not _OWNER_ROW.match(ln)]
        if owners:  # the vendor's column header above its owner rows: our owner table has its own
            above = lines.index(owners[0].string) - 1
            if above >= 0 and "date" in lines[above].lower() and not any(ch.isdigit() for ch in lines[above]):
                others.remove(lines[above])
        if others:
            table([[ln] for ln in others])
        if owners:
            table([[m.group("name").strip(),  # owners and title holders (#1087)
                    f"{m.group('kind').title()} {'title holder' if role_of(m) == 'title_holder' else 'owner'}",
                    m.group("date")] for m in owners],
                  header=["Name", "Status", "Date"], widths=[100 * mm, 45 * mm, 35 * mm])
        for cols, rows in sec["tables"]:
            if not rows:
                rows = [["No records"]]
            table(rows, header=cols or None)

    # --- Tyre replacement estimate (a car submission's, when run and current) --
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

    # --- Recalls and known issues (a car submission's, when run and current) --
    ins = (sub.get("vehicle_insights") or {}).get("insights") if isinstance(sub.get("vehicle_insights"), dict) else None
    if isinstance(ins, dict):
        story.append(Paragraph("Recalls and known issues", h2))
        # Always printed: this is general guidance, never an official recall check (insights["verified"] is False).
        story.append(Paragraph("General guidance, not an official recall check: confirm recall status with the "
                               "manufacturer by VIN.", small))

        def _item(it):
            if not isinstance(it, dict):
                return str(it)
            bits = [it.get("title"), it.get("summary") or it.get("description")]
            line = " — ".join(str(b) for b in bits if b)
            extra = [str(x) for x in (it.get("year_range"), it.get("typical_cost_zar")) if x]
            return f"{line} ({', '.join(extra)})" if extra else line

        for title, items, none in (
            ("Recalls", ins.get("recalls"), "No recall information on file."),
            ("Known issues", ins.get("common_issues") or ins.get("known_issues"), None),
            ("Checks before buying", ins.get("buying_checklist") or ins.get("recommendations"), None),
        ):
            items = [_item(it) for it in (items if isinstance(items, list) else []) if it]
            if not items and not none:
                continue
            story.append(Paragraph(title, h3))
            for it in items or [none]:
                story.append(text(f"• {it}" if items else it, body))

    # --- The source's legal limitations, branding removed ----------------
    # For the owner and supplier to approve (#390 review): the wording is the source's, only its names removed.
    if legal:
        story.append(Paragraph("Report limitations", h2))
        for ln in legal:
            story.append(text(ln, small))

    # Footer note.
    story.append(Spacer(1, 12))
    story.append(Paragraph(
        "Compiled by TradeApp from the ownership records returned for this vehicle. If anything you expected is "
        "missing, contact TradeApp.",
        small,
    ))

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=15 * mm, rightMargin=15 * mm,
        topMargin=15 * mm, bottomMargin=15 * mm,
        title=report_text(f"Ownership report {sub.get('reference') or ''}"),
        author="TradeApp", subject="", creator="TradeApp",
    )
    doc.build(story)
    return buf.getvalue()
