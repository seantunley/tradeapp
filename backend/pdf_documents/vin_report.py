"""PDF of a standalone VIN report order (spec, accident history or options), white-labelled."""
from __future__ import annotations

from io import BytesIO
from core.sast import sast_datetime  # every time shown is SAST (#671)
from core.pdf_support import tradeapp_logo  # the logo in the header (#677)
from typing import Any

from xml.sax.saxutils import escape

from pdf_safety import white_label


def _esc(v: Any) -> str:
    """A value from the order or its report, printed as text: never read as markup or a link (#437 review)."""
    return escape("" if v is None else str(v))


# The Service History report's parts, as the dealer reads them (core.cover_view.service_history_view).
SERVICE_HISTORY_PARTS = {"history": "service records", "vehicle": "vehicle details"}


def _build_vin_report_pdf(order: dict) -> bytes:
    """Render a completed VIN report order as a single-file PDF.

    The layout is deliberately simple + consistent across all four
    vendors so dealers get a predictable printable document:
        1. Dark brand header with report title + VIN
        2. Meta grid — Make, Report Type, Ordered By, Ordered At, Cost
        3. Body — vendor-specific structured tables (claims list for
           Kredo; factory-option tables for Bimmervin/MBTools/Outvin)
    """
    from core.sast import sast_date
    from pdf_valuation.factory_options import OPTIONS_REPORTS, options_report_pdf
    if order.get("report_type") in OPTIONS_REPORTS:  # the Trust Report's design and options section (#840)
        rd = dict(order.get("result_data") or {})
        # Older VIN orders (#843 review): a plain-text option is its description, with no code.
        for k in ("options", "factory_options", "equipment"):
            if isinstance(rd.get(k), list):
                rd[k] = [{"code": "", "description": o.strip()} if isinstance(o, str) else o
                         for o in rd[k] if not isinstance(o, str) or o.strip()]
        build_rows = []
        if OPTIONS_REPORTS[order["report_type"]] != "outvin":  # that block prints its own model and build date
            build = rd.get("build_date") or rd.get("first_registration")
            build_rows = [("Model", " ".join(str(x) for x in (rd.get("model"), rd.get("series"), rd.get("type_key"))
                                             if x)),
                          ("Build / first registration", sast_date(build, str(build)[:10]) if build else "")]
            # Every build field the old VIN renderer printed (#843 review): the decoder's known fields, then the
            # rest of its summary block (at most 8, as before).
            summary = rd.get("summary") or rd.get("header") or rd.get("vehicle") or {}
            summary = summary if isinstance(summary, dict) else {}
            known = {"colour_code": "Paint code", "fabric_code": "Trim code", "engine_number": "Engine number",
                     "engine_type": "Engine", "transmission": "Gearbox", "fa_version": "FA version"}
            build_rows += [(label, str(rd.get(k) or summary.get(k) or "")) for k, label in known.items()]
            build_rows += [(str(k).replace("_", " ").capitalize(), str(v))
                           for k, v in list(summary.items())[:8]
                           if k not in known and v not in (None, "", []) and not isinstance(v, (dict, list))]
        return options_report_pdf(
            order["report_type"], rd, vehicle=str(order.get("make") or rd.get("make") or ""), vin=order.get("vin") or "",
            reference="", report_date=sast_date(order.get("completed_at") or order.get("ordered_at")),
            build_rows=build_rows)
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import (
        SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
        KeepTogether, PageBreak,
    )

    styles = getSampleStyleSheet()
    body = ParagraphStyle("body", parent=styles["Normal"], fontSize=10, leading=13)
    small = ParagraphStyle("small", parent=styles["Normal"], fontSize=8, leading=11, textColor=rl_colors.grey)
    h_section = ParagraphStyle(
        "h_section", parent=styles["Heading2"],
        fontSize=11, leading=14, textColor=rl_colors.HexColor("#0F172A"),
        spaceBefore=10, spaceAfter=6, textTransform="uppercase",
    )

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=15 * mm, rightMargin=15 * mm,
        topMargin=12 * mm, bottomMargin=15 * mm,
        title=f"{white_label(order.get('report_label')) or 'VIN Report'} · {order.get('vin') or ''}",
        author="TradeAPP",
    )
    story: list = []

    # ---- Brand header ----
    header_rows = [[
        [*([logo] if (logo := tradeapp_logo(10)) else []),  # the logo, not the name in text (#677)
         Paragraph(
            f"<font color='white' size='16'><b>{'VIN REPORT' if logo else 'TRADEAPP VIN REPORT'}</b></font><br/>"
            f"<font color='white' size='10'>{_esc(white_label(order.get('report_label') or order.get('report_type')))}</font>",
            body,
        )],
        Paragraph(
            "<font color='white' size='8'>VIN</font><br/>"
            f"<font color='white' size='11'><b>{_esc(order.get('vin') or '—')}</b></font>",
            body,
        ),
    ]]
    header_tbl = Table(header_rows, colWidths=[120 * mm, 60 * mm])
    header_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#0F172A")),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 12),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(header_tbl)

    # Accent strip
    strip = Table([[""]], colWidths=[180 * mm], rowHeights=[3])
    strip.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#22C55E"))]))
    story.append(strip)
    story.append(Spacer(1, 4 * mm))

    # ---- Meta grid ----
    ordered_at = (order.get("ordered_at") or "")
    if hasattr(ordered_at, "isoformat"):
        ordered_at = ordered_at.isoformat()
    ordered_at_display = sast_datetime(ordered_at, str(ordered_at)[:19].replace("T", " "))  # SAST (#671)
    cost = int(order.get("cost_zar") or 0)
    cost_display = f"R{cost}" if cost > 0 else "Free"
    meta = [
        [Paragraph("<b>MAKE</b>", small), Paragraph(_esc(order.get("make") or "—"), body)],
        [Paragraph("<b>REPORT TYPE</b>", small), Paragraph(_esc(white_label(order.get("report_label") or order.get("report_type")) or "—"), body)],
        [Paragraph("<b>ORDERED BY</b>", small), Paragraph(_esc(order.get("ordered_by_name") or "—"), body)],
        [Paragraph("<b>ORDERED AT</b>", small), Paragraph(ordered_at_display, body)],
        [Paragraph("<b>COST</b>", small), Paragraph(cost_display, body)],
    ]
    meta_tbl = Table(meta, colWidths=[45 * mm, 135 * mm])
    meta_tbl.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("BACKGROUND", (0, 0), (0, -1), rl_colors.HexColor("#F1F5F9")),
        ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
    ]))
    story.append(meta_tbl)
    story.append(Spacer(1, 6 * mm))

    # ---- Body — per report type ----
    rd = order.get("result_data") or {}
    rtype = order.get("report_type") or ""

    def _kv_table(pairs: list[tuple[str, Any]]) -> Table:
        rows = [[Paragraph(f"<b>{_esc(k)}</b>", small), Paragraph(_esc(v) if v is not None else "—", body)]
                for k, v in pairs]
        t = Table(rows, colWidths=[55 * mm, 125 * mm])
        t.setStyle(TableStyle([
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
        ]))
        return t

    if rtype == "vin_history":
        claims = rd.get("claims") or []
        story.append(Paragraph(f"Claims on file: {len(claims)}", h_section))
        if not claims:
            story.append(Paragraph(
                "No accident or insurance claim history recorded for this VIN.",
                body,
            ))
        else:
            hdr = [
                Paragraph("<b>Date</b>", small),
                Paragraph("<b>Vehicle</b>", small),
                Paragraph("<b>Mileage</b>", small),
                Paragraph("<b>Damage</b>", small),
            ]
            rows = [hdr]
            for c in claims:
                veh = f"{c.get('manufacturer') or ''} {c.get('model') or ''}".strip() or "—"
                mileage = c.get("mileage_at_claim")
                mileage_txt = f"{int(mileage):,} km" if mileage not in (None, "") else "—"
                dmg = ", ".join(c.get("damage_locations") or []) or ("Glass" if c.get("glass_damage") else "—")
                rows.append([
                    Paragraph(_esc(str(c.get("accident_date") or c.get("creation_date") or "—")[:10]), body),
                    Paragraph(_esc(veh), body),
                    Paragraph(_esc(mileage_txt), body),
                    Paragraph(_esc(dmg), body),
                ])
            t = Table(rows, colWidths=[28 * mm, 68 * mm, 30 * mm, 54 * mm], repeatRows=1)
            t.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F1F5F9")),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]))
            story.append(t)
    elif rtype == "porsche_vin":
        # Porsche VIN Decode — no options / equipment list (that would
        # require the option label from the actual car). We render the
        # decoded identity fields plus a position-by-position VIN
        # breakdown so the dealer can see exactly what each digit means.
        pairs: list[tuple[str, Any]] = [
            ("Model", rd.get("model")),
            ("Generation", rd.get("generation") or "—"),
            ("Model Year", rd.get("model_year") or "—"),
            ("Type Code", rd.get("model_code") or "—"),
            ("Vehicle Class", rd.get("vehicle_class") or "—"),
            ("Market", rd.get("market") or "—"),
            ("Manufacturer Country", rd.get("country") or "—"),
            ("Factory", rd.get("factory") or "—"),
            ("Production Serial", rd.get("serial") or "—"),
        ]
        if rd.get("check_digit_valid") is not None:
            pairs.append((
                "NA Check Digit",
                "Valid" if rd.get("check_digit_valid") else f"Invalid (computed {rd.get('check_digit_computed')} vs printed {rd.get('check_digit')})",
            ))
        story.append(Paragraph("Decoded identity", h_section))
        story.append(_kv_table(pairs))
        story.append(Spacer(1, 4 * mm))

        # VIN-position breakdown
        story.append(Paragraph("VIN position-by-position", h_section))
        pos = rd.get("positions") or {}
        pos_rows = [[
            Paragraph("<b>Position</b>", small),
            Paragraph("<b>Character(s)</b>", small),
            Paragraph("<b>Meaning</b>", small),
        ]]
        pos_meta = [
            ("1", "Country of origin (WMI)"),
            ("2", "Manufacturer (P = Porsche)"),
            ("3", "Vehicle class (0 = sports car, 1 = SUV)"),
            ("4-6", "ROW filler or NA body / engine / restraint"),
            ("7", "Model code high (ROW) / era identifier (NA)"),
            ("8", "Model code middle"),
            ("9", "ROW filler / NA check digit"),
            ("10", "Model year code"),
            ("11", "Factory / assembly plant"),
            ("12", "Model code low"),
            ("13-17", "Production serial sequence"),
        ]
        for key, meaning in pos_meta:
            if key == "4-6":
                val = f"{pos.get('4', '')}{pos.get('5', '')}{pos.get('6', '')}"
            elif key == "13-17":
                val = pos.get("13-17") or ""
            else:
                val = pos.get(key) or ""
            pos_rows.append([
                Paragraph(_esc(key), body),
                Paragraph(_esc(val), body),
                Paragraph(_esc(meaning), body),
            ])
        t = Table(pos_rows, colWidths=[22 * mm, 30 * mm, 128 * mm], repeatRows=1)
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F1F5F9")),
            ("LEFTPADDING", (0, 0), (-1, -1), 5),
            ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ]))
        story.append(t)

        if rd.get("warnings"):
            story.append(Spacer(1, 4 * mm))
            story.append(Paragraph("Notes", h_section))
            for w in rd["warnings"]:
                story.append(Paragraph(f"• {_esc(w)}", body))

        story.append(Spacer(1, 4 * mm))
        story.append(Paragraph(
            f"<font color='#64748B'>{_esc(rd.get('disclaimer') or '')}</font>",
            small,
        ))
    elif rtype == "ferrari_vin":
        # Ferrari VIN Decode — same shape as porsche_vin but with the
        # extra engine / safety / market codes surfaced separately
        # because Ferrari's VDS carries three distinct sub-fields.
        pairs: list[tuple[str, Any]] = [
            ("Model", rd.get("model")),
            ("Era", rd.get("era") or "—"),
            ("Model Year", rd.get("model_year") or "—"),
            ("Type Code", rd.get("model_code") or "—"),
            ("Engine Code", rd.get("engine_code") or "—"),
            ("Safety System Code", rd.get("safety_code") or "—"),
            ("Market", rd.get("market") or "—"),
            ("Manufacturer Country", rd.get("country") or "—"),
            ("WMI", rd.get("wmi") or "—"),
            ("Plant", rd.get("plant") or "—"),
            ("VIN Layout", rd.get("layout") or "—"),
            ("Production Serial", rd.get("serial") or "—"),
        ]
        if rd.get("check_digit_valid") is not None:
            pairs.append((
                "NA Check Digit",
                "Valid" if rd.get("check_digit_valid") else f"Invalid (computed {rd.get('check_digit_computed')} vs printed {rd.get('check_digit')})",
            ))
        story.append(Paragraph("Decoded identity", h_section))
        story.append(_kv_table(pairs))
        story.append(Spacer(1, 4 * mm))

        story.append(Paragraph("VIN position-by-position", h_section))
        pos = rd.get("positions") or {}
        pos_rows = [[
            Paragraph("<b>Position</b>", small),
            Paragraph("<b>Character(s)</b>", small),
            Paragraph("<b>Meaning</b>", small),
        ]]
        pos_meta = [
            ("1-3", "WMI (world manufacturer identifier)"),
            ("4", "Model or engine (era-dependent)"),
            ("5", "Model or safety system (era-dependent)"),
            ("6", "Engine or model (era-dependent)"),
            ("7", "Safety system or model (era-dependent)"),
            ("8", "Market"),
            ("9", "Check digit (NA cars) / filler"),
            ("10", "Model year code"),
            ("11", "Assembly plant"),
            ("12-17", "Production serial sequence"),
        ]
        for key, meaning in pos_meta:
            if key == "1-3":
                val = f"{pos.get('1', '')}{pos.get('2', '')}{pos.get('3', '')}"
            elif key == "12-17":
                val = pos.get("12-17") or ""
            else:
                val = pos.get(key) or ""
            pos_rows.append([
                Paragraph(_esc(key), body),
                Paragraph(_esc(val), body),
                Paragraph(_esc(meaning), body),
            ])
        t = Table(pos_rows, colWidths=[22 * mm, 30 * mm, 128 * mm], repeatRows=1)
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F1F5F9")),
            ("LEFTPADDING", (0, 0), (-1, -1), 5),
            ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ]))
        story.append(t)

        if rd.get("warnings"):
            story.append(Spacer(1, 4 * mm))
            story.append(Paragraph("Notes", h_section))
            for w in rd["warnings"]:
                story.append(Paragraph(f"• {_esc(w)}", body))

        story.append(Spacer(1, 4 * mm))
        story.append(Paragraph(
            f"<font color='#64748B'>{_esc(rd.get('disclaimer') or '')}</font>",
            small,
        ))
    elif rtype == "kredo_service_history":
        # From core.cover_view.service_history_view, which the route passes (#434): each part's sections as label and
        # value rows, already cleaned.
        parts = rd.get("reports") if isinstance(rd.get("reports"), dict) else {}
        unavailable = [p for p in (rd.get("unavailable") or []) if p in SERVICE_HISTORY_PARTS]
        shown = False
        for name in ("history", "vehicle"):
            for sec in (parts.get(name) or {}).get("sections") or []:
                story.append(Paragraph(_esc(sec.get("title") or "Details"), h_section))
                story.append(_kv_table([(r.get("label") or "—", r.get("value")) for r in sec.get("rows") or []]))
                story.append(Spacer(1, 4 * mm))
                shown = True
        for name in unavailable:  # a part that failed is said, never shown as empty
            story.append(Paragraph(f"The {SERVICE_HISTORY_PARTS[name]} couldn't be retrieved for this VIN. Please "
                                   "contact TradeAPP if you need them.", body))
        if not shown and not unavailable:
            story.append(Paragraph("No service records came back for this VIN.", body))
        if rd.get("shortened"):
            story.append(Paragraph("Part of this report could not be shown in full. Contact TradeAPP if you need it.",
                                   small))
    else:
        # OEM datacard style — build meta first, then options table.
        summary = rd.get("summary") or rd.get("header") or rd.get("vehicle") or {}
        model_line = " ".join(str(x) for x in [rd.get("model"), rd.get("series"), rd.get("type_key")] if x)
        build = rd.get("build_date") or rd.get("first_registration")
        story.append(Paragraph("Vehicle build data", h_section))
        pairs: list[tuple[str, Any]] = []
        if model_line:
            pairs.append(("Model", model_line))
        if build:
            pairs.append(("Build / First Reg", str(build)[:10]))
        # Common Outvin/MBTools fields
        for k in ("colour_code", "fabric_code", "engine_number", "engine_type", "transmission", "fa_version"):
            v = rd.get(k) or (summary.get(k) if isinstance(summary, dict) else None)
            if v:
                pairs.append((k.replace("_", " ").title(), v))
        # Anything from summary block
        if isinstance(summary, dict):
            for k, v in list(summary.items())[:8]:
                if v not in (None, "", []) and (k, v) not in pairs:
                    pairs.append((str(k).replace("_", " ").title(), v))
        if pairs:
            story.append(_kv_table(pairs))
            story.append(Spacer(1, 4 * mm))

        # Options / equipment table
        options = rd.get("options") or rd.get("factory_options") or rd.get("equipment") or []
        if isinstance(options, list) and options:
            story.append(Paragraph(f"Factory options ({len(options)})", h_section))
            rows = [[
                Paragraph("<b>Code</b>", small),
                Paragraph("<b>Description</b>", small),
            ]]
            for opt in options[:400]:
                if isinstance(opt, dict):
                    code = opt.get("code") or opt.get("option_code") or opt.get("id") or "—"
                    desc = opt.get("description") or opt.get("name") or opt.get("label") or ""
                    rows.append([
                        Paragraph(_esc(code), body),
                        Paragraph(_esc(desc), body),
                    ])
                else:
                    rows.append([Paragraph("—", body), Paragraph(_esc(opt), body)])
            t = Table(rows, colWidths=[30 * mm, 150 * mm], repeatRows=1)
            t.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F1F5F9")),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]))
            story.append(t)
        elif not pairs:
            story.append(Paragraph("No structured data returned by the vendor.", body))

    # Footer note
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph(
        "<font color='#64748B'>Prepared by TradeAPP · Data provided by third-party vendors.</font>",
        small,
    ))

    doc.build(story)
    buf.seek(0)
    return buf.read()
