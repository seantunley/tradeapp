"""PDF of a single ordered vehicle report (spec, history, CarTrust and the rest), white-labelled."""
from __future__ import annotations

from core.car_name import model_label
from core.sast import sast_date, sast_datetime  # every time shown is SAST (#671)
from core.pdf_support import tradeapp_logo  # the logo in the header (#677)
import asyncio
from typing import Any


async def _build_report_pdf(sub: dict, order: dict) -> bytes:
    """Render a single VIN report as a stand-alone PDF.

    Layout is deliberately provider-styled for the Car Vertical case (dark
    header, blue accent), otherwise a monochrome Lightstone-style layout.
    Content is pulled from `order['result_data']` which the mock generator
    (or a future real API) fills in.
    """
    from io import BytesIO
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import (
        SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    )

    report_type = order.get("type") or "report"
    provider_map = {
        # White-label (RPT-15): the provider is never named on a TradeAPP document.
        "lightstone_verification": ("TradeAPP", rl_colors.HexColor("#111111"), rl_colors.HexColor("#8ec7ff")),
        "lightstone_repair":       ("TradeAPP", rl_colors.HexColor("#111111"), rl_colors.HexColor("#f7c56e")),
        "car_vertical":            ("TradeAPP", rl_colors.HexColor("#0f2540"), rl_colors.HexColor("#00b3ff")),
    }
    provider_name, header_bg, accent = provider_map.get(
        report_type, ("Report", rl_colors.black, rl_colors.grey)
    )

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=16*mm, rightMargin=16*mm,
        topMargin=10*mm, bottomMargin=14*mm,
        title=f"{order.get('name') or report_type} - {sub.get('reference') or ''}",
        author="TradeAPP",
    )
    styles = getSampleStyleSheet()
    body = ParagraphStyle("body", parent=styles["Normal"], fontSize=10, leading=14)
    small = ParagraphStyle("small", parent=styles["Normal"], fontSize=8, leading=11, textColor=rl_colors.grey)
    h_section = ParagraphStyle(
        "h_section", parent=styles["Heading2"],
        fontSize=11, leading=14, textColor=rl_colors.HexColor("#0f2540") if report_type == "car_vertical" else rl_colors.black,
        spaceBefore=12, spaceAfter=6, textTransform="uppercase",
    )
    story = []

    # Header banner
    header_rows = [[
        [*([logo, Spacer(1, 4)] if (logo := tradeapp_logo(10)) else []),  # the logo, not the name in text (#677)
         Paragraph(
            ("" if logo else f"<font color='white' size='16'><b>{provider_name}</b></font><br/>")
            + f"<font color='white' size='9'>{order.get('name') or report_type}</font>",
            body,
        )],
        Paragraph(
            f"<font color='white' size='8'>VIN</font><br/>"
            f"<font color='white' size='10'><b>{order.get('vin') or '—'}</b></font>",
            body,
        ),
    ]]
    header_table = Table(header_rows, colWidths=[125*mm, 55*mm])
    header_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), header_bg),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 14),
        ("RIGHTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, -1), 14),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
    ]))
    story.append(header_table)

    # Accent strip
    strip = Table([[""]], colWidths=[180*mm], rowHeights=[3])
    strip.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), accent)]))
    story.append(strip)

    # Meta row
    meta_rows = [[
        Paragraph(f"<b>{sub.get('year') or ''} {sub.get('make_name') or ''} {model_label(sub.get('model_name'))}</b>", body),
        Paragraph(f"<b>Reference:</b> {sub.get('reference') or sub.get('id', '')[:8]}", small),
        Paragraph(
            f"<b>Report Date:</b> {sast_date(order.get('delivered_at') or order.get('ordered_at'))}",  # SAST (#671)
            small,
        ),
    ]]
    meta_table = Table(meta_rows, colWidths=[70*mm, 55*mm, 55*mm])
    meta_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("LINEBELOW", (0, 0), (-1, -1), 0.5, rl_colors.lightgrey),
    ]))
    story.append(meta_table)

    # Mock disclaimer
    if order.get("mocked"):
        story.append(Spacer(1, 6))
        story.append(Paragraph(
            "<i>MOCK DATA — this dossier is built locally while the real provider APIs are being integrated. Structure mirrors the live provider response.</i>",
            small,
        ))

    data = order.get("result_data") or {}

    # ------------------------------------------------------------------
    # Type-specific rich renderers (JLR OSH, Kredo VIN, BMW factory
    # options). These payloads don't use the generic `summary` +
    # `sections` schema, so without a dedicated branch the whole
    # dossier would render as just the header banner. Structure mirrors
    # the on-screen report cards.
    # ------------------------------------------------------------------
    def _sub_row_style() -> TableStyle:
        return TableStyle([
            ("FONT", (0, 0), (-1, -1), "Helvetica", 9.5),
            ("FONT", (0, 0), (0, -1), "Helvetica-Bold", 9.5),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.lightgrey),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ])

    if report_type == "landrover_osh" and isinstance(data, dict):
        v = data.get("vehicle") or {}
        v_rows = []
        for lbl, k in [
            ("VIN", "vin"), ("Model", "model_name"), ("Model Year", "model_year"),
            ("Engine", "engine"), ("Colour", "colour"),
            ("Warranty Start", "warranty_start_date"),
            ("Registration Country", "registration_country"),
        ]:
            if v.get(k):
                v_rows.append([lbl, Paragraph(str(v[k]), body)])
        if v_rows:
            story.append(Paragraph("VEHICLE", h_section))
            tv = Table(v_rows, colWidths=[45*mm, 130*mm])
            tv.setStyle(_sub_row_style())
            story.append(tv)

        ls = data.get("last_service") or {}
        if isinstance(ls, dict) and any(ls.get(k) for k in
                ("type", "distance", "date", "job_number",
                 "repairer_name", "repairer_location", "service_items")):
            services_local = data.get("services") or []
            ls_title = "LATEST SERVICE DETAIL" if services_local else "LAST SERVICE RECORDED"
            story.append(Paragraph(ls_title, h_section))
            ls_rows = []
            for lbl, key in [
                ("Type", "type"), ("Distance", "distance"), ("Date", "date"),
                ("Job Number", "job_number"),
                ("Repairer", "repairer_name"),
                ("Location", "repairer_location"),
                ("Repairer Type", "repairer_type"),
            ]:
                val = ls.get(key)
                if val:
                    ls_rows.append([lbl, Paragraph(str(val), body)])
            if ls_rows:
                t_ls = Table(ls_rows, colWidths=[45*mm, 130*mm])
                t_ls.setStyle(_sub_row_style())
                story.append(t_ls)
            items = ls.get("service_items") or []
            if isinstance(items, list) and items:
                story.append(Spacer(1, 4))
                story.append(Paragraph("<b>Service items</b>", body))
                for item in items:
                    story.append(Paragraph(f"•&nbsp;&nbsp;{item}", body))

        services = data.get("services") or []
        if services:
            story.append(Paragraph(f"SERVICE HISTORY ({len(services)})", h_section))
            srv_rows = [["Date", "Odometer", "Repairer", "Job No.", "Details"]]
            for s in services:
                odo = s.get("odometer")
                odo_str = "—"
                if odo:
                    odo_str = str(odo).strip()
                    if not odo_str.lower().endswith("km"):
                        odo_str = f"{odo_str} km"
                srv_rows.append([
                    Paragraph(s.get("job_date") or "—", body),
                    Paragraph(odo_str, body),
                    Paragraph(s.get("repairer") or "—", body),
                    Paragraph(s.get("job_number") or "—", body),
                    Paragraph(s.get("details") or "—", body),
                ])
            t_s = Table(srv_rows, colWidths=[22*mm, 22*mm, 50*mm, 22*mm, 62*mm], repeatRows=1)
            ts = _sub_row_style()
            ts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8.5)
            ts.add("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F5F5F5"))
            t_s.setStyle(ts)
            story.append(t_s)

        alerts = data.get("alerts") or []
        if alerts:
            story.append(Paragraph(f"ALERTS ({len(alerts)})", h_section))
            for a in alerts:
                story.append(Paragraph(f"•&nbsp;&nbsp;{a}", body))

        prov_bits = []
        if data.get("captured_at"):
            prov_bits.append(
                f"Captured {sast_datetime(data['captured_at'], str(data['captured_at'])[:19])}"  # SAST (#671)
            )
        # Feb 2027 — source vendor and deep-link intentionally omitted
        # from the exported PDF at the client's request.
        if prov_bits:
            story.append(Spacer(1, 6))
            story.append(Paragraph(" · ".join(prov_bits), small))

    elif report_type == "kredo_vin_history" and isinstance(data, dict):
        # Real Kredo VIN payload shape:
        #   { claim_count, claims: [{ id, creation_date, accident_date,
        #     country, manufacturer, model, mileage_at_claim,
        #     damage_locations: [str], glass_damage }] }
        claims = data.get("claims") or data.get("accident_claims") or []
        claim_count = data.get("claim_count")
        if claim_count is None:
            claim_count = len(claims)
        summary_bits = [f"Claim count: {claim_count}"]
        if data.get("last_claim_date"):
            summary_bits.append(f"Last claim: {data['last_claim_date']}")
        story.append(Paragraph("SUMMARY", h_section))
        story.append(Paragraph(" · ".join(summary_bits), body))

        story.append(Paragraph("ACCIDENT / CLAIM HISTORY", h_section))
        if claims:
            c_rows = [["Date", "Vehicle", "Mileage", "Damage", "Ref"]]
            for cl in claims:
                date_str = cl.get("accident_date") or cl.get("creation_date") or "—"
                mfr = cl.get("manufacturer") or ""
                mdl = cl.get("model") or ""
                vehicle_line = (mfr + " " + mdl).strip() or "—"
                mileage_raw = cl.get("mileage_at_claim")
                try:
                    mileage_num = int(mileage_raw) if mileage_raw not in (None, "") else None
                except (TypeError, ValueError):
                    mileage_num = None
                mileage_str = f"{mileage_num:,} km" if mileage_num is not None else "—"
                locs = list(cl.get("damage_locations") or [])
                if cl.get("glass_damage"):
                    locs.append("Windscreen")
                damage_str = ", ".join(l.replace("-", " ").title() for l in locs) or "—"
                c_rows.append([
                    Paragraph(str(date_str), body),
                    Paragraph(vehicle_line, body),
                    Paragraph(mileage_str, body),
                    Paragraph(damage_str, body),
                    Paragraph(str(cl.get("id") or "—"), body),
                ])
            t_c = Table(c_rows, colWidths=[24*mm, 34*mm, 22*mm, 62*mm, 36*mm], repeatRows=1)
            ts = _sub_row_style()
            ts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8.5)
            ts.add("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F5F5F5"))
            t_c.setStyle(ts)
            story.append(t_c)
        else:
            story.append(Paragraph("No claims recorded for this VIN.", body))

    elif report_type == "bmw_options" and isinstance(data, dict):
        # BMW factory-option list.
        opts = data.get("options") or []
        if data.get("report_date"):
            story.append(Paragraph("SUMMARY", h_section))
            story.append(Paragraph(f"Report date: {data.get('report_date')}", body))
        if opts:
            story.append(Paragraph(f"FACTORY OPTIONS ({len(opts)})", h_section))
            for o in opts:
                code = o.get("code") or ""
                desc = o.get("description") or o.get("name") or ""
                story.append(Paragraph(f"•&nbsp;&nbsp;<b>{code}</b> — {desc}", body))
        elif not data.get("summary") and not data.get("sections"):
            story.append(Paragraph("No factory options returned for this VIN.", body))

    elif report_type == "mb_options" and isinstance(data, dict):
        # Mercedes factory-option list (mbtools.com).
        # Similar to bmw_options but we also surface the chassis / model /
        # year / headunit summary because mbtools returns richer vehicle
        # metadata than Bimmervin.
        veh_bits = []
        if data.get("series"):     veh_bits.append(f"Chassis W{data['series']}")
        if data.get("year"):       veh_bits.append(str(data["year"]))
        if data.get("fuel"):       veh_bits.append(data["fuel"])
        if data.get("is_facelift"): veh_bits.append("Facelift")
        if veh_bits:
            story.append(Paragraph("SUMMARY", h_section))
            story.append(Paragraph(" · ".join(veh_bits), body))
            hu = data.get("headunit") or {}
            hu_bits = []
            if hu.get("generation"):
                hu_bits.append(f"Head Unit: {hu['generation']}")
            if hu.get("navi_region"):
                hu_bits.append(f"Navi region: {hu['navi_region']}")
            if hu_bits:
                story.append(Paragraph(" · ".join(hu_bits), body))

        opts = data.get("options") or []
        if opts:
            with_desc = sum(1 for o in opts if o.get("description"))
            story.append(Paragraph(
                f"FACTORY OPTIONS ({len(opts)} codes, {with_desc} with descriptions)",
                h_section,
            ))
            for o in opts:
                code = o.get("code") or ""
                desc = o.get("description") or ""
                if desc:
                    story.append(Paragraph(f"•&nbsp;&nbsp;<b>{code}</b> — {desc}", body))
                else:
                    story.append(Paragraph(f"•&nbsp;&nbsp;<b>{code}</b>", body))
        else:
            story.append(Paragraph("No factory options returned for this VIN.", body))

    elif report_type == "outvin_spec" and isinstance(data, dict):
        # Outvin multi-make datacard — richer vehicle metadata than
        # Bimmervin/mbtools. Show a header block with model / production
        # date / power etc. before the option list.
        veh_bits: list[str] = []
        if data.get("make"):    veh_bits.append(str(data["make"]))
        if data.get("model"):   veh_bits.append(str(data["model"]))
        if data.get("production_date"): veh_bits.append(f"Built {data['production_date']}")
        if veh_bits:
            story.append(Paragraph("SUMMARY", h_section))
            story.append(Paragraph(" · ".join(veh_bits), body))
            eng_bits: list[str] = []
            if data.get("engine_code"): eng_bits.append(f"Engine {data['engine_code']}")
            if data.get("displacement"): eng_bits.append(f"{data['displacement']}L")
            if data.get("power_kw"): eng_bits.append(f"{data['power_kw']}kW")
            if data.get("fuel_type"): eng_bits.append(str(data["fuel_type"]))
            if data.get("transmission"): eng_bits.append(str(data["transmission"]))
            if data.get("drive_type"): eng_bits.append(str(data["drive_type"]).upper())
            if eng_bits:
                story.append(Paragraph(" · ".join(eng_bits), body))
            trim_bits: list[str] = []
            if data.get("colour"): trim_bits.append(f"Colour: {data['colour']}")
            if data.get("interior"): trim_bits.append(f"Interior: {data['interior']}")
            if trim_bits:
                story.append(Paragraph(" · ".join(trim_bits), body))

        opts = data.get("options") or []
        if opts:
            with_desc = sum(1 for o in opts if o.get("description"))
            story.append(Paragraph(
                f"FACTORY OPTIONS ({len(opts)} codes, {with_desc} with descriptions)",
                h_section,
            ))
            for o in opts:
                code = o.get("code") or ""
                desc = o.get("description") or ""
                if desc:
                    story.append(Paragraph(f"•&nbsp;&nbsp;<b>{code}</b> — {desc}", body))
                else:
                    story.append(Paragraph(f"•&nbsp;&nbsp;<b>{code}</b>", body))
        else:
            story.append(Paragraph("No factory options returned for this VIN.", body))

    elif report_type == "porsche_vin" and isinstance(data, dict):
        # Porsche VIN Decode — rule-based (no vendor). Renders identity
        # rows plus a position-by-position VIN breakdown.
        story.append(Paragraph("DECODED IDENTITY", h_section))
        ident_rows: list[list[Any]] = []
        for lbl, key in [
            ("Model", "model"),
            ("Generation", "generation"),
            ("Model Year", "model_year"),
            ("Type Code", "model_code"),
            ("Vehicle Class", "vehicle_class"),
            ("Market", "market"),
            ("Manufacturer Country", "country"),
            ("Factory", "factory"),
            ("Production Serial", "serial"),
        ]:
            val = data.get(key)
            if val not in (None, ""):
                ident_rows.append([lbl, Paragraph(str(val), body)])
        if data.get("check_digit_valid") is not None:
            cd = "Valid" if data.get("check_digit_valid") else (
                f"Invalid (computed {data.get('check_digit_computed')} vs "
                f"printed {data.get('check_digit')})"
            )
            ident_rows.append(["NA Check Digit", Paragraph(cd, body)])
        if ident_rows:
            t_id = Table(ident_rows, colWidths=[50 * mm, 125 * mm])
            t_id.setStyle(_sub_row_style())
            story.append(t_id)

        story.append(Paragraph("VIN POSITION-BY-POSITION", h_section))
        pos = data.get("positions") or {}
        pos_meta = [
            ("1", "Country of origin (WMI)"),
            ("2", "Manufacturer (P = Porsche)"),
            ("3", "Vehicle class (0 = sports car, 1 = SUV)"),
            ("4-6", "ROW filler or NA body / engine / restraint"),
            ("7", "Model code high (ROW) / era identifier (NA)"),
            ("8", "Model code middle"),
            ("9", "Filler (ROW) / check digit (NA)"),
            ("10", "Model year code"),
            ("11", "Factory / assembly plant"),
            ("12", "Model code low"),
            ("13-17", "Production serial sequence"),
        ]
        pos_rows: list[list[Any]] = [["Position", "Value", "Meaning"]]
        for key, meaning in pos_meta:
            if key == "4-6":
                val = f"{pos.get('4', '')}{pos.get('5', '')}{pos.get('6', '')}"
            elif key == "13-17":
                val = pos.get("13-17") or ""
            else:
                val = pos.get(key) or ""
            pos_rows.append([key, val, Paragraph(meaning, body)])
        t_pos = Table(pos_rows, colWidths=[20 * mm, 25 * mm, 130 * mm], repeatRows=1)
        t_pos.setStyle(TableStyle([
            ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 9),
            ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F1F5F9")),
            ("FONT", (0, 1), (-1, -1), "Helvetica", 9),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.lightgrey),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ]))
        story.append(t_pos)

        warnings = data.get("warnings") or []
        if warnings:
            story.append(Paragraph("NOTES", h_section))
            for w in warnings:
                story.append(Paragraph(f"•&nbsp;&nbsp;{w}", body))

        if data.get("disclaimer"):
            story.append(Spacer(1, 4))
            story.append(Paragraph(f"<i>{data['disclaimer']}</i>", small))

    elif report_type == "ferrari_vin" and isinstance(data, dict):
        # Ferrari VIN Decode — mirrors the Porsche renderer but adds
        # the extra engine / safety / market sub-fields.
        story.append(Paragraph("DECODED IDENTITY", h_section))
        ident_rows: list[list[Any]] = []
        for lbl, key in [
            ("Model", "model"),
            ("Era", "era"),
            ("Model Year", "model_year"),
            ("Type Code", "model_code"),
            ("Engine Code", "engine_code"),
            ("Safety System Code", "safety_code"),
            ("Market", "market"),
            ("Manufacturer Country", "country"),
            ("WMI", "wmi"),
            ("Plant", "plant"),
            ("VIN Layout", "layout"),
            ("Production Serial", "serial"),
        ]:
            val = data.get(key)
            if val not in (None, ""):
                ident_rows.append([lbl, Paragraph(str(val), body)])
        if data.get("check_digit_valid") is not None:
            cd = "Valid" if data.get("check_digit_valid") else (
                f"Invalid (computed {data.get('check_digit_computed')} vs "
                f"printed {data.get('check_digit')})"
            )
            ident_rows.append(["NA Check Digit", Paragraph(cd, body)])
        if ident_rows:
            t_id = Table(ident_rows, colWidths=[50 * mm, 125 * mm])
            t_id.setStyle(_sub_row_style())
            story.append(t_id)

        story.append(Paragraph("VIN POSITION-BY-POSITION", h_section))
        pos = data.get("positions") or {}
        pos_meta = [
            ("1-3", "WMI (world manufacturer identifier)"),
            ("4", "Model or engine (era-dependent)"),
            ("5", "Model or safety system (era-dependent)"),
            ("6", "Engine or model (era-dependent)"),
            ("7", "Safety system or model (era-dependent)"),
            ("8", "Market"),
            ("9", "Check digit (NA) / filler"),
            ("10", "Model year code"),
            ("11", "Assembly plant"),
            ("12-17", "Production serial sequence"),
        ]
        pos_rows: list[list[Any]] = [["Position", "Value", "Meaning"]]
        for key, meaning in pos_meta:
            if key == "1-3":
                val = f"{pos.get('1', '')}{pos.get('2', '')}{pos.get('3', '')}"
            elif key == "12-17":
                val = pos.get("12-17") or ""
            else:
                val = pos.get(key) or ""
            pos_rows.append([key, val, Paragraph(meaning, body)])
        t_pos = Table(pos_rows, colWidths=[20 * mm, 25 * mm, 130 * mm], repeatRows=1)
        t_pos.setStyle(TableStyle([
            ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 9),
            ("BACKGROUND", (0, 0), (-1, 0), rl_colors.HexColor("#F1F5F9")),
            ("FONT", (0, 1), (-1, -1), "Helvetica", 9),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.lightgrey),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ]))
        story.append(t_pos)

        warnings = data.get("warnings") or []
        if warnings:
            story.append(Paragraph("NOTES", h_section))
            for w in warnings:
                story.append(Paragraph(f"•&nbsp;&nbsp;{w}", body))

        if data.get("disclaimer"):
            story.append(Spacer(1, 4))
            story.append(Paragraph(f"<i>{data['disclaimer']}</i>", small))

    # Summary paragraph
    if data.get("summary"):
        story.append(Paragraph("SUMMARY", h_section))
        story.append(Paragraph(data["summary"], body))

    # Sections
    for section_name, section_val in (data.get("sections") or {}).items():
        story.append(Paragraph(section_name.upper(), h_section))
        if isinstance(section_val, list):
            for item in section_val:
                story.append(Paragraph(f"•&nbsp;&nbsp;{item}", body))
        elif isinstance(section_val, dict) and section_val:
            rows = [[str(k), str(v)] for k, v in section_val.items()]
            tbl = Table(rows, colWidths=[70*mm, 105*mm])
            tbl.setStyle(TableStyle([
                ("FONT", (0, 0), (-1, -1), "Helvetica", 9.5),
                ("FONT", (0, 0), (0, -1), "Helvetica-Bold", 9.5),
                ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.lightgrey),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]))
            story.append(tbl)
        story.append(Spacer(1, 4))

    # Footer
    story.append(Spacer(1, 16))
    story.append(Paragraph(
        f"Delivered via TradeAPP · Report Cost: R{order.get('cost_zar', 0):.0f} · Order ID: {order.get('id')}",
        small,
    ))

    await asyncio.to_thread(doc.build, story)  # ReportLab layout is CPU-bound
    return buf.getvalue()
