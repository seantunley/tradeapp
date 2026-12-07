"""NaTIS ownership history and the ordered VIN reports."""
from __future__ import annotations

from reportlab.lib import colors as rl_colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, Spacer, Table, TableStyle

from core.pdf_support import _fmt_zar
from .theme import BLACK, INK, LINE, MUTED, PAPER, body, row_style, section_title, small, styles, value_cell
from .context import PdfContext


def add_ownership_history(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ OWNERSHIP HISTORY (NaTIS registered owners) ============
    # Feb 2027 — natively render the per-owner timeline captured from
    # NaTIS instead of embedding the vendor's raw PDF page. Same data,
    # our layout, no vendor branding leaks into the export.
    kct_report = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    from services.cartrust_store import open_summary
    ownership_summary = open_summary(kct_report.get("ownership_summary")) or {}  # stored sealed (#466)
    timeline = ownership_summary.get("timeline") if isinstance(ownership_summary, dict) else None
    if isinstance(timeline, list) and timeline:
        story.append(Paragraph("OWNERSHIP HISTORY", section_title))
        owner_rows = [["#", "Registered Owner", "Kind", "Date"]]
        for idx, entry in enumerate(timeline[:20], start=1):
            if not isinstance(entry, dict):
                continue
            name = str(entry.get("name") or "Unknown owner").strip()
            kind = (entry.get("kind") or "").upper()
            iso = entry.get("date_iso") or ""
            owner_rows.append([str(idx), value_cell(name), kind, iso[:10]])
        t_owner = Table(owner_rows, colWidths=[10 * mm, 108 * mm, 30 * mm, 38 * mm])
        t_owner.setStyle(TableStyle([
            ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 7),
            ("TEXTCOLOR", (0, 0), (-1, 0), MUTED),
            ("BACKGROUND", (0, 0), (-1, 0), PAPER),
            ("FONT", (0, 1), (-1, -1), "Helvetica", 8),
            ("LINEBELOW", (0, 0), (-1, -1), 0.35, LINE),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(t_owner)
        count = ownership_summary.get("count") or len(timeline)
        last_change = ownership_summary.get("last_change") or ""
        meta_bits = [f"{count} owners on record"]
        if last_change:
            meta_bits.append(f"last change {last_change}")
        story.append(Spacer(1, 3))
        story.append(Paragraph(" · ".join(meta_bits), small))


def add_vin_reports(ctx: PdfContext) -> None:
    reports, story = ctx.reports, ctx.story

    # ============ VIN REPORTS ============
    if reports:
        story.append(Paragraph("ORDERED VIN REPORTS", section_title))

        # Feb 2027 — vendor names must be stripped from the report
        # label on the PDF (e.g. "Accident / Claim History (Kredo VIN)"
        # → "Accident / Claim History"). Legacy reports still hold the
        # old name string, so we filter here at render time.
        import re as _re_vendor
        _VENDOR_PATTERN = _re_vendor.compile(
            r"\s*\((?:Kredo[^)]*|Bimmervin[^)]*|MBTools[^)]*|Outvin[^)]*)\)",
            flags=_re_vendor.I,
        )
        def _strip_vendor(name: str) -> str:
            if not name:
                return ""
            return _VENDOR_PATTERN.sub("", str(name)).strip()

        rep_rows = [["Report", "Cost", "Status", "Ordered"]]
        for r in reports:
            rep_rows.append([
                value_cell(_strip_vendor(r.get("name") or r.get("type"))),
                _fmt_zar(r.get("cost_zar")),
                (r.get("status") or "pending").upper(),
                (r.get("ordered_at") or "")[:10],
            ])
        t_rep = Table(rep_rows, colWidths=[90 * mm, 30 * mm, 34 * mm, 32 * mm])
        t_rep.setStyle(TableStyle([
            ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8),
            ("BACKGROUND", (0, 0), (-1, 0), BLACK),
            ("TEXTCOLOR", (0, 0), (-1, 0), rl_colors.white),
            ("FONT", (0, 1), (-1, -1), "Helvetica", 8),
            ("LINEBELOW", (0, 0), (-1, -1), 0.35, LINE),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(t_rep)

        # Full delivered mock/real report bodies stay on their own page.
        for r in reports:
            data = r.get("result_data")
            if not data or (r.get("status") or "").lower() != "delivered":
                continue
            # Skip the `bmw_options` report body — its content is
            # already fully rendered above in "FACTORY FITTED VEHICLE
            # OPTIONS" (sourced from the submission's cached
            # `bimmer_spec`, which is the same payload). Rendering it a
            # second time added a blank page with just a header (there
            # was no branch for `bmw_options` in the per-report body
            # switch below), which read as a duplicated / half-broken
            # section. The report is still listed in the "ORDERED VIN
            # REPORTS" summary table above so the dealer can see it was
            # delivered — we just don't re-print the same 52 rows.
            if r.get("type") in ("bmw_options", "mb_options", "outvin_spec"):
                # Same rationale for all three factory-option report types:
                # the full option list is already rendered above in the
                # dedicated "FACTORY FITTED VEHICLE OPTIONS" section
                # (sourced from `bimmer_spec` / `mb_spec` / `outvin_spec`
                # mirrored onto the submission). Skipping avoids a
                # duplicate, half-broken page for each report.
                continue
            story.append(PageBreak())
            story.append(Paragraph(
                _strip_vendor(r.get("name") or r.get("type") or "REPORT").upper(),
                ParagraphStyle(
                    "repHdr", parent=styles["Heading2"], fontSize=14,
                    textColor=INK, spaceAfter=6,
                ),
            ))
            if r.get("mocked"):
                story.append(Paragraph(
                    "MOCK DATA — will be replaced by the real provider response once integrated.",
                    small,
                ))
                story.append(Spacer(1, 4))

            # -------- JLR OSH — vehicle + services + alerts --------
            if r.get("type") == "landrover_osh" and isinstance(data, dict):
                v = data.get("vehicle") or {}
                vrows = []
                for lbl, k in [
                    ("VIN", "vin"), ("Model", "model_name"), ("Model Year", "model_year"),
                    ("Engine", "engine"), ("Colour", "colour"),
                    ("Warranty Start", "warranty_start_date"),
                    ("Registration Country", "registration_country"),
                ]:
                    if v.get(k):
                        vrows.append([lbl, value_cell(str(v[k]))])
                if vrows:
                    story.append(Paragraph("VEHICLE DETAILS", section_title))
                    t_v = Table(vrows, colWidths=[46 * mm, 140 * mm])
                    t_v.setStyle(row_style())
                    story.append(t_v)

                # Latest service — dedicated panel that mirrors the on-
                # screen "Latest Service Detail" card, including the
                # Service Items bullet list which was previously never
                # rendered on the PDF.
                ls = data.get("last_service") or {}
                if isinstance(ls, dict) and any(ls.get(k) for k in
                        ("type", "distance", "date", "job_number",
                         "repairer_name", "repairer_location", "service_items")):
                    services_local = data.get("services") or []
                    ls_title = "LATEST SERVICE DETAIL" if services_local else "LAST SERVICE RECORDED"
                    story.append(Spacer(1, 4))
                    story.append(Paragraph(ls_title, section_title))
                    ls_rows: list = []
                    for lbl, key in [
                        ("Type", "type"), ("Distance", "distance"), ("Date", "date"),
                        ("Job Number", "job_number"),
                        ("Repairer", "repairer_name"),
                        ("Location", "repairer_location"),
                        ("Repairer Type", "repairer_type"),
                    ]:
                        val = ls.get(key)
                        if val:
                            ls_rows.append([lbl, value_cell(str(val))])
                    if ls_rows:
                        t_ls = Table(ls_rows, colWidths=[46 * mm, 140 * mm])
                        t_ls.setStyle(row_style())
                        story.append(t_ls)
                    items = ls.get("service_items") or []
                    if isinstance(items, list) and items:
                        story.append(Spacer(1, 2))
                        story.append(Paragraph("<b>Service items</b>", body))
                        for item in items:
                            story.append(Paragraph(f"•  {item}", small))

                services = data.get("services") or []
                if services:
                    story.append(Paragraph(f"SERVICE HISTORY ({len(services)})", section_title))
                    srv_rows = [["Date", "Odometer", "Repairer", "Job No.", "Details"]]
                    for s in services:
                        odo = s.get("odometer")
                        odo_str = "—"
                        if odo:
                            odo_str = str(odo).strip()
                            # Some JLR pages return "84089 km" already suffixed;
                            # only append the unit when it's a bare number so we
                            # don't emit "84089 km km" in the PDF cell.
                            if not odo_str.lower().endswith("km"):
                                odo_str = f"{odo_str} km"
                        srv_rows.append([
                            value_cell(s.get("job_date") or "—"),
                            value_cell(odo_str),
                            value_cell(s.get("repairer") or "—"),
                            value_cell(s.get("job_number") or "—"),
                            value_cell(s.get("details") or "—"),
                        ])
                    t_s = Table(srv_rows, colWidths=[22 * mm, 24 * mm, 52 * mm, 24 * mm, 64 * mm], repeatRows=1)
                    ts = row_style()
                    ts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 7)
                    ts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
                    t_s.setStyle(ts)
                    story.append(t_s)

                alerts = data.get("alerts") or []
                if alerts:
                    story.append(Paragraph(f"ALERTS ({len(alerts)})", section_title))
                    for a in alerts:
                        story.append(Paragraph(f"• {a}", body))

                # Provenance footer — captured timestamp + a clickable
                # deep link back to the JLR OSH page for auditability.
                prov_bits: list[str] = []
                if data.get("captured_at"):
                    prov_bits.append(
                        f"Captured {str(data['captured_at'])[:19].replace('T', ' ')} UTC"
                    )
                # Feb 2027 — client asked to keep the SOURCE of VIN-linked
                # reports off the PDF. Removed `Source: <vendor>` and any
                # deep-link back to the vendor's portal.
                if prov_bits:
                    prov_style = ParagraphStyle(
                        "prov", parent=small, textColor=MUTED, fontSize=6.5, leading=8,
                    )
                    story.append(Spacer(1, 3))
                    story.append(Paragraph(" · ".join(prov_bits), prov_style))
                continue  # skip the generic renderer for this report

            # -------- Kredo VIN history — accident/claim list --------
            if r.get("type") == "kredo_vin_history" and isinstance(data, dict):
                claims = data.get("claims") or data.get("accident_claims") or []
                summary_bits = []
                if data.get("claim_count") is not None:
                    summary_bits.append(f"Claim count: {data['claim_count']}")
                elif claims:
                    summary_bits.append(f"Claim count: {len(claims)}")
                if data.get("last_claim_date"):
                    summary_bits.append(f"Last claim: {data['last_claim_date']}")
                if summary_bits:
                    story.append(Paragraph(" · ".join(summary_bits), body))
                if claims:
                    rows = [["Date", "Vehicle", "Mileage", "Damage", "Ref"]]
                    for c in claims:
                        date_str = c.get("accident_date") or c.get("creation_date") or "—"
                        mfr = c.get("manufacturer") or ""
                        mdl = c.get("model") or ""
                        vehicle_line = (mfr + " " + mdl).strip() or "—"
                        mileage_raw = c.get("mileage_at_claim")
                        try:
                            mileage_num = int(mileage_raw) if mileage_raw not in (None, "") else None
                        except (TypeError, ValueError):
                            mileage_num = None
                        mileage_str = f"{mileage_num:,} km" if mileage_num is not None else "—"
                        locs = list(c.get("damage_locations") or [])
                        if c.get("glass_damage"):
                            locs.append("Windscreen")
                        damage_str = ", ".join(
                            l.replace("-", " ").title() for l in locs
                        ) or "—"
                        rows.append([
                            value_cell(str(date_str)),
                            value_cell(vehicle_line),
                            value_cell(mileage_str),
                            value_cell(damage_str),
                            value_cell(str(c.get("id") or "—")),
                        ])
                    t_c = Table(rows, colWidths=[22 * mm, 32 * mm, 22 * mm, 68 * mm, 42 * mm], repeatRows=1)
                    ts = row_style()
                    ts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 7)
                    ts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
                    t_c.setStyle(ts)
                    story.append(t_c)
                else:
                    story.append(Paragraph("No claims recorded for this VIN.", body))
                continue

            # -------- Fallback: existing generic renderer --------
            if data.get("summary"):
                story.append(Paragraph(data["summary"], body))
                story.append(Spacer(1, 4))
            for section_name, section_val in (data.get("sections") or {}).items():
                story.append(Paragraph(f"<b>{section_name}</b>", body))
                if isinstance(section_val, list):
                    for item in section_val:
                        story.append(Paragraph(f"• {item}", small))
                elif isinstance(section_val, dict):
                    sec_rows = [[str(k), str(v)] for k, v in section_val.items()]
                    if sec_rows:
                        st = Table(sec_rows, colWidths=[55 * mm, 123 * mm])
                        st.setStyle(row_style())
                        story.append(st)
                story.append(Spacer(1, 3))
