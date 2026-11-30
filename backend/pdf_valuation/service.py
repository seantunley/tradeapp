"""Warranty and plans, service history and reconditioning (skipped for unseen vehicles)."""
from __future__ import annotations

from typing import Optional

from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, Spacer, Table, TableStyle

from server import _compute_service_gap, _fmt_zar  # late import: server loads this package last
from .theme import BLACK, DANGER, INK, OK, PAPER, WARN, body, row_style, section_title, small, val_style, value_cell
from .context import PdfContext
from .images import as_rlimage


async def add_service_and_reconditioning(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story
    unseen = ctx.unseen

    # ============ SERVICE + RECONDITIONING (side-by-side) ============
    # When flagged as "unseen", skip this entire block — there was no
    # physical inspection and any service/recon content is either
    # undefined or auto-defaulted, and misleading to include on the PDF.
    srv_block = None
    recon_block = None
    if not unseen:
        # Warranty & Maintenance Plan status (dealer-declared at valuation).
        fw = sub.get("factory_warranty_status")
        mp = sub.get("maintenance_plan_status")
        sp = sub.get("service_plan_status")
        if fw or mp or sp or sub.get("factory_warranty") is not None:
            def _lbl(v: Optional[str], legacy_b: Optional[bool] = None) -> tuple:
                if v == "active": return ("Active", OK)
                if v == "expired": return ("Expired", DANGER)
                if legacy_b is True: return ("Active", OK)
                if legacy_b is False: return ("Expired / None", DANGER)
                return ("Not answered", INK)
            fw_txt, fw_col = _lbl(fw, sub.get("factory_warranty"))
            mp_txt, mp_col = _lbl(mp, None)
            sp_txt, sp_col = _lbl(sp, None)
            fw_style = ParagraphStyle("wfw", parent=val_style, textColor=fw_col, fontName="Helvetica-Bold")
            mp_style = ParagraphStyle("wmp", parent=val_style, textColor=mp_col, fontName="Helvetica-Bold")
            sp_style = ParagraphStyle("wsp", parent=val_style, textColor=sp_col, fontName="Helvetica-Bold")
            warr_rows = [
                ["Factory Warranty", Paragraph(fw_txt, fw_style)],
                ["Maintenance Plan", Paragraph(mp_txt, mp_style)],
                ["Service Plan", Paragraph(sp_txt, sp_style)],
            ]
            t_w = Table(warr_rows, colWidths=[42 * mm, 142 * mm])
            t_w.setStyle(row_style())
            hdr_w = Paragraph("WARRANTY, MAINTENANCE &amp; SERVICE PLAN", section_title)
            warr_table = Table(
                [[hdr_w], [t_w]],
                colWidths=[184 * mm],
            )
            warr_table.setStyle(TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]))
            story.append(Spacer(1, 6))
            story.append(warr_table)

        if sub.get("service_history"):
            srv_rows = [
                ["History", value_cell(sub.get("service_history") or "—")],
                ["Last Service", value_cell(sub.get("last_service_date") if sub.get("last_service_date") and sub.get("last_service_date") != "TBC" else "TBC")],
                ["Service Mileage", value_cell(f"{int(sub.get('last_service_mileage')):,} km" if sub.get("last_service_mileage") else "TBC")],
            ]
            gap = _compute_service_gap(sub)
            months = gap["months_ago"]
            km_since = gap["km_since"]
            if months is not None or km_since is not None:
                time_colour = DANGER if (months is not None and months >= 24) else (WARN if (months is not None and months >= 12) else OK)
                km_colour = DANGER if (km_since is not None and km_since >= 30000) else (WARN if (km_since is not None and km_since >= 15000) else OK)
                time_style = ParagraphStyle("srvT", parent=val_style, textColor=time_colour, fontName="Helvetica-Bold")
                km_style = ParagraphStyle("srvK", parent=val_style, textColor=km_colour, fontName="Helvetica-Bold")
                srv_rows.append(["Time Since", Paragraph(str(gap["label_time"]), time_style)])
                srv_rows.append(["Mileage Since", Paragraph(str(gap["label_km"]), km_style)])
            t_s = Table(srv_rows, colWidths=[30 * mm, 62 * mm])
            t_s.setStyle(row_style())
            srv_block = t_s

        recon_block = None
        recon_items = sub.get("reconditioning_items") or []
        if recon_items:
            # Recon items now render as one full-width block per line so we
            # can attach photos underneath each one. This is separate from
            # the two-column service-history / recon layout below because
            # photos need proper horizontal breathing room.
            recon_block = "RENDER_BELOW"  # sentinel — handled after two_col2

        if srv_block is not None:
            hdr_left = Paragraph("SERVICE HISTORY", section_title)
            two_col2 = Table(
                [[hdr_left], [srv_block]],
                colWidths=[184 * mm],
            )
            two_col2.setStyle(TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]))
            story.append(Spacer(1, 4))
            story.append(two_col2)

        # Recon lines with per-line photo strip (up to 5 thumbs, ~35 mm wide).
        if recon_items:
            story.append(Spacer(1, 6))
            story.append(Paragraph("RECONDITIONING", section_title))
            total = sub.get("reconditioning_total_zar") or sum((r.get("amount_zar") or 0) for r in recon_items)
            recon_head_style = ParagraphStyle(
                "reconHead", parent=body, fontName="Helvetica-Bold", fontSize=10,
                textColor=INK, leading=13,
            )
            for r in recon_items:
                heading = r.get("category") or r.get("label") or "Reconditioning"
                amount = _fmt_zar(r.get("amount_zar") or 0)
                # Grab all photos (new `photos` list first, legacy `photo` next).
                raw_photos = []
                if isinstance(r.get("photos"), list):
                    raw_photos.extend([p for p in r["photos"] if p])
                if r.get("photo") and r["photo"] not in raw_photos:
                    raw_photos.append(r["photo"])
                # Render photo row: 5 slots × 35 mm wide.
                photo_row_widget = None
                if raw_photos:
                    thumbs: list = []
                    for uri in raw_photos[:5]:
                        raw = await ctx.images.fetch(uri)
                        img = as_rlimage(raw, max_w_mm=34, max_h_mm=26) if raw else None
                        thumbs.append(img or Paragraph("", small))
                    # Pad to 5 cells so column widths stay consistent.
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
                    [[Paragraph(heading, recon_head_style), Paragraph(
                        f'<para align="right"><font name="Courier-Bold" size="10">{amount}</font></para>',
                        body,
                    )]],
                    colWidths=[140 * mm, 44 * mm],
                )
                head_row.setStyle(TableStyle([
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("BACKGROUND", (0, 0), (-1, -1), PAPER),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]))
                grouping: list = [head_row]
                if photo_row_widget is not None:
                    grouping.append(photo_row_widget)
                grouping.append(Spacer(1, 4))
                story.append(KeepTogether(grouping))
            # Total row
            total_row = Table(
                [[Paragraph('<font color="#F6F6F4">TOTAL RECONDITIONING</font>', body),
                  Paragraph(f'<para align="right"><font name="Courier-Bold" size="11" color="#F6F6F4">{_fmt_zar(total)}</font></para>', body)]],
                colWidths=[140 * mm, 44 * mm],
            )
            total_row.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, -1), BLACK),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]))
            story.append(total_row)
