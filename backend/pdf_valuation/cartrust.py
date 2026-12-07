"""CarTrust results stored on the submission by the vendor callback."""
from __future__ import annotations

from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, Spacer, Table

from core.config import logger
from .theme import INK, PAPER, body, row_style, section_title, small, styles, value_cell
from .context import PdfContext


def add_cartrust(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # -------- CarTrust callback data (lives on the submission, not report_orders) --------
    kct = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    ct_payload = kct.get("callback_payload") or {}
    from core import field_crypto
    ct_json_raw = field_crypto.open_text(ct_payload.get("cartrust_json") if ct_payload else None,
                                         field_crypto.CARTRUST_JSON)  # sealed at rest (#466)
    ct_data = None
    if isinstance(ct_json_raw, str):
        try:
            import json as _pdf_json
            ct_data = _pdf_json.loads(ct_json_raw)
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: ct_data = None", exc_info=True)
            ct_data = None
    elif isinstance(ct_json_raw, dict):
        ct_data = ct_json_raw

    if ct_data:
        story.append(PageBreak())
        story.append(Paragraph(
            "OWNERSHIP REPORT",
            ParagraphStyle("ctHdr", parent=styles["Heading2"], fontSize=14, textColor=INK, spaceAfter=6),
        ))

        # Vehicle confirmation block. CarTrust returns this as
        # `{heading, columns, rows}` — reuse the generic table renderer.
        vconf = ct_data.get("vehicle_confirmation") or ct_data.get("vehicle") or {}
        if isinstance(vconf, dict) and vconf:
            if isinstance(vconf.get("rows"), list) and isinstance(vconf.get("columns"), list):
                # defer to the generic table renderer defined below.
                pass
            else:
                story.append(Paragraph("VEHICLE CONFIRMATION", section_title))
                vc_rows = [
                    [str(k).replace("_", " ").title(), value_cell(str(v))]
                    for k, v in vconf.items() if v not in (None, "", [])
                ]
                if vc_rows:
                    t_vc = Table(vc_rows, colWidths=[52 * mm, 132 * mm])
                    t_vc.setStyle(row_style())
                    story.append(t_vc)

        # Accident/claims from CarTrust
        claims = (
            ct_data.get("accident_claims")
            or ct_data.get("claims")
            or (ct_data.get("accident_history") or {}).get("claims")
            or []
        )
        if isinstance(claims, list) and claims:
            story.append(Paragraph(f"ACCIDENT / CLAIM HISTORY ({len(claims)})", section_title))
            rows = [["Date", "Damage", "Mileage", "Insurer / Type"]]
            for c in claims:
                if not isinstance(c, dict):
                    continue
                rows.append([
                    value_cell(str(c.get("accident_date") or c.get("date") or "—")),
                    value_cell(str(c.get("damage") or c.get("area") or c.get("description") or "—")),
                    value_cell(f"{c.get('odometer')} km" if c.get("odometer") else "—"),
                    value_cell(str(c.get("insurer") or c.get("type") or "—")),
                ])
            t_c = Table(rows, colWidths=[24 * mm, 76 * mm, 24 * mm, 62 * mm], repeatRows=1)
            ts = row_style()
            ts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 7)
            ts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
            t_c.setStyle(ts)
            story.append(t_c)

        # CarTrust returns a `pdf_sections` dict where each entry is a
        # `{heading, columns, rows}` table — CarTrust's own idea of how
        # the section should render. Use those as the primary content
        # and only fall back to per-key dumps for anything not covered.
        pdf_sections = ct_data.get("pdf_sections")
        rendered_headings: set[str] = set()
        if isinstance(pdf_sections, dict):
            for _name, section in pdf_sections.items():
                if not isinstance(section, dict):
                    continue
                heading = str(section.get("heading") or _name)
                cols = section.get("columns")
                rows = section.get("rows")
                if not (isinstance(cols, list) and isinstance(rows, list) and cols):
                    continue
                story.append(Paragraph(heading.upper(), section_title))
                header = [Paragraph(f"<b>{c}</b>", small) for c in cols]
                tbl_rows = [header]
                for r in rows:
                    if not isinstance(r, dict):
                        continue
                    row = []
                    for c in cols:
                        val = r.get(c)
                        if val is None:
                            for kc in (c.lower(), c.replace(" ", ""), c.replace(" ", "").lower()):
                                if kc in r:
                                    val = r[kc]
                                    break
                        row.append(value_cell(str(val) if val is not None else "—"))
                    tbl_rows.append(row)
                if len(tbl_rows) > 1:
                    col_w_mm = 184.0 / len(cols)
                    t_g = Table(tbl_rows, colWidths=[col_w_mm * mm] * len(cols), repeatRows=1)
                    ts = row_style()
                    ts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
                    ts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 7)
                    t_g.setStyle(ts)
                    story.append(t_g)
                rendered_headings.add(heading.upper())
                story.append(Spacer(1, 2))

        # Skip flat sections whose data is already represented in a
        # pdf_sections table.
        skip = {"pdf_sections", "accident_claims_payload"}
        if "VEHICLE CONFIRMATION" in rendered_headings:
            skip.update({"vehicle_confirmation", "vehicle", "user_input"})
        if any("ACCIDENT" in h for h in rendered_headings):
            skip.update({"accident_claims", "claims", "accident_history", "accident", "all_accidents"})
        if "MICRODOT VERIFICATION" in rendered_headings:
            skip.add("microdot")
        if "FINANCIAL INTEREST" in rendered_headings:
            skip.add("financial_interest")
        if "POLICE INTEREST" in rendered_headings:
            skip.add("police_interest")

        for k, v in ct_data.items():
            if k in skip:
                continue
            if v in (None, "", [], {}):
                continue
            story.append(Paragraph(str(k).replace("_", " ").upper(), section_title))
            if isinstance(v, dict):
                rows = [[str(kk).replace("_", " ").title(), value_cell(str(vv))]
                        for kk, vv in v.items() if vv not in (None, "", [])]
                if rows:
                    t_g = Table(rows, colWidths=[52 * mm, 132 * mm])
                    t_g.setStyle(row_style())
                    story.append(t_g)
            elif isinstance(v, list):
                for item in v[:20]:
                    story.append(Paragraph(f"• {item}", body))
            else:
                story.append(Paragraph(str(v), body))
            story.append(Spacer(1, 2))
