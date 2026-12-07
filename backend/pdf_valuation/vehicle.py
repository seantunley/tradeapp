"""Photos, vehicle details beside the condition assessment, and who requested the valuation."""
from __future__ import annotations

from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

from core.config import logger
from core.db import db
from .theme import CONTENT_W_MM, INK, PAPER, row_style, section_title, small, value_cell
from .context import PdfContext
from .images import as_rlimage


async def add_vehicle(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ PHOTOS (single row of 6, no labels) ============
    # Feb 2027 Change 15: added `front_quarter` as the first slot so
    # the PDF renders 6 photos instead of 5. Row cap bumped from 5 to
    # 6 to accommodate the new slot — each cell is now ~31mm wide vs
    # the previous ~37mm, which stays readable on A4 but is tighter.
    # If this becomes cramped we'll switch to a 3×2 grid in a follow-up.
    photos = sub.get("photos") or {}
    photo_keys = ["front_quarter", "front", "driver_side", "passenger_side", "rear", "interior"]
    loaded_photos: list[bytes] = []
    for key in photo_keys:
        raw = await ctx.images.fetch(photos.get(key))
        if raw:
            loaded_photos.append(raw)
    if loaded_photos:
        # Divide the content width evenly across up to 6 photos with a small
        # gap between each. 186mm content – (n-1)*2mm gaps = per-cell width.
        n = min(6, len(loaded_photos))
        gap_mm = 1.5
        cell_w_mm = (CONTENT_W_MM - (n - 1) * gap_mm) / n
        cell_h_mm = cell_w_mm * 0.75  # gentle landscape ratio
        row_cells: list = []
        for raw in loaded_photos[:6]:
            img = as_rlimage(raw, cell_w_mm, cell_h_mm)
            if img:
                row_cells.append(img)
        if row_cells:
            col_widths = []
            for i in range(len(row_cells)):
                col_widths.append(cell_w_mm * mm)
                if i < len(row_cells) - 1:
                    col_widths.append(gap_mm * mm)
            # Interleave photos with empty spacer cells for the gaps.
            interleaved: list = []
            for i, cell in enumerate(row_cells):
                interleaved.append(cell)
                if i < len(row_cells) - 1:
                    interleaved.append("")
            photo_row = Table([interleaved], colWidths=col_widths)
            photo_row.setStyle(TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]))
            story.append(Spacer(1, 6))
            story.append(photo_row)

    # ============ DETAILS + CONDITION (side-by-side 2 columns) ============

    # LEFT column: Vehicle details + identity (VIN / engine).
    vmr = sub.get("variant_manufacture_range") or {}
    vmr_txt = None
    if vmr.get("min") or vmr.get("max"):
        lo, hi = vmr.get("min"), vmr.get("max")
        vmr_txt = f"{lo}—{hi}" if lo and hi and lo != hi else f"{lo or hi}"
    v_rows = [
        ["Make", value_cell(sub.get("make_name") or "—")],
        ["Model", value_cell(sub.get("model_name") or "—")],
        ["Derivative", value_cell(sub.get("derivative_name") or "—")],
    ]
    if vmr_txt:
        # "Model Year Run" mirrors the on-screen block placed just above
        # Year Reg / Year Prod — helps buyers spot MY-variant carry-overs.
        v_rows.append(["Model Year Run", value_cell(vmr_txt)])
    v_rows.extend([
        ["Year Reg.", value_cell(str(sub.get("year_registered") or sub.get("year") or "—"))],
        ["Year Prod.", value_cell(str(sub.get("year_of_production") or sub.get("year") or "—"))],
        ["Mileage", value_cell(f"{int(sub.get('mileage') or 0):,} km")],
        ["Transmission", value_cell(sub.get("transmission") or "—")],
        ["Fuel Type", value_cell(sub.get("fuel_type") or "—")],
        ["Colour", value_cell(sub.get("colour") or "—")],
        ["VIN", value_cell(sub.get("vin") or "—", mono=True)],
        ["Engine No.", value_cell(sub.get("engine_number") or "—", mono=True)],
    ])
    # Rebalance columns so the value cell has more room to wrap.
    v_label_w = 26 * mm
    v_value_w = 66 * mm
    t_v = Table(v_rows, colWidths=[v_label_w, v_value_w])
    ts_v = row_style()
    t_v.setStyle(ts_v)

    # RIGHT column: Condition assessment. Overall score inlined at the top.
    # ------------------------------------------------------------------
    # When the submission is flagged as "vehicle unseen", the dealer has
    # NOT physically inspected the car — none of the ratings, damage or
    # paint entries are meaningful. Drop the entire right column so the
    # PDF doesn't imply an inspection took place.
    unseen = bool(sub.get("unseen"))

    m = sub.get("mechanical_condition")
    c = sub.get("cosmetic_condition")
    i_ = sub.get("interior_condition")
    h_ = sub.get("history_condition")
    c_rows: list = []
    if not unseen:
        if m is not None:
            overall = round(
                (m or 0) * 0.30 + (c or 0) * 0.25 + (i_ or 0) * 0.25 + (h_ or 0) * 0.20, 1,
            )
            c_rows.append(["Overall Condition", value_cell(f"{overall} / 10")])
            c_rows.extend([
                ["Mechanical (30%)", value_cell(f"{m} / 10")],
                ["Cosmetic (25%)", value_cell(f"{c} / 10")],
                ["Interior (25%)", value_cell(f"{i_} / 10")],
                ["General (20%)", value_cell(f"{h_} / 10")],
            ])
        c_rows.append(["Accident Damage", value_cell("Yes" if sub.get("accident_damage") else "None")])
        if sub.get("accident_damage") and sub.get("accident_damage_types"):
            c_rows.append(["Damage Types", value_cell(", ".join(sub.get("accident_damage_types") or []))])
        c_rows.append(["Paint Evidence", value_cell("Yes" if sub.get("paint_evidence") else "None")])
        if sub.get("paint_evidence") and sub.get("paint_quality"):
            c_rows.append(["Paint Quality", value_cell(sub.get("paint_quality"))])
    c_label_w = 34 * mm
    c_value_w = 58 * mm
    if unseen or not c_rows:
        # Full-width Vehicle Details only — no Condition Assessment column.
        hdr_left = Paragraph("VEHICLE DETAILS", section_title)
        two_col = Table(
            [[hdr_left], [t_v]],
            colWidths=[CONTENT_W_MM * mm],
        )
        two_col.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ("TOPPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ]))
        story.append(Spacer(1, 4))
        story.append(two_col)
    else:
        t_c = Table(c_rows, colWidths=[c_label_w, c_value_w])
        ts_c = row_style()
        # Emphasise the "Overall Condition" row when present.
        if m is not None:
            ts_c.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 9)
            ts_c.add("TEXTCOLOR", (1, 0), (1, 0), INK)
            ts_c.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
        t_c.setStyle(ts_c)
        # Titled headers above each column, then the two tables side-by-side.
        hdr_left = Paragraph("VEHICLE DETAILS", section_title)
        hdr_right = Paragraph("CONDITION ASSESSMENT", section_title)
        two_col = Table(
            [[hdr_left, hdr_right], [t_v, t_c]],
            colWidths=[92 * mm, 92 * mm],
        )
        two_col.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (0, -1), 4),
            ("LEFTPADDING", (1, 0), (1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ]))
        story.append(Spacer(1, 4))
        story.append(two_col)

    # ============ REQUESTED BY ============
    # Full contact block for the dealer user who submitted the
    # valuation + the dealership they belong to. Rendered as two side-
    # by-side info cards under the vehicle details so the PDF is a
    # complete, self-contained audit record — the reader knows exactly
    # who they need to phone / email / invoice.
    #
    # Historical fields on the submission (`submitted_by_name`,
    # `submitted_by_job_title`) are used as a fallback so old
    # submissions still render nicely; live user record wins when
    # available.
    submitter_id = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    submitter_user: dict = {}
    submitter_dinfo: dict = {}
    if submitter_id:
        try:
            u = ctx.submitter if ctx.submitter is not None else await db.users.find_one(
                {"id": submitter_id},
                {"_id": 0, "email": 1, "dealer_info": 1, "profile_pic": 1, "role": 1},
            )
            if u:
                submitter_user = u
                submitter_dinfo = u.get("dealer_info") or {}
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: pass", exc_info=True)
            pass
    submitter_first = submitter_dinfo.get("first_name") or ""
    submitter_last = submitter_dinfo.get("last_name") or ""
    submitter_full_name = (
        (f"{submitter_first} {submitter_last}").strip()
        or sub.get("submitted_by_name")
        or "—"
    )
    submitter_title = (
        submitter_dinfo.get("job_title")
        or sub.get("submitted_by_job_title")
        or ""
    )
    submitter_email = submitter_user.get("email") or ""
    submitter_phone = submitter_dinfo.get("phone") or ""

    dship: dict = {}
    if sub.get("dealership_id"):
        try:
            dship = ctx.dealership if ctx.dealership is not None else await db.dealerships.find_one(
                {"id": sub["dealership_id"]},
                {"_id": 0, "name": 1, "address": 1, "vat_no": 1, "company_reg_no": 1, "phone": 1, "email": 1},
            ) or {}
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: dship = {}", exc_info=True)
            dship = {}
    dship_name = dship.get("name") or sub.get("company_name") or ""
    dship_addr = dship.get("address") or ""
    dship_vat = dship.get("vat_no") or ""
    dship_reg = dship.get("company_reg_no") or ""
    dship_phone = dship.get("phone") or ""
    dship_email = dship.get("email") or ""

    def _kv(label: str, value: str):
        if not value:
            return None
        return [
            Paragraph(
                f'<font name="Helvetica" size="8" color="#555555">{label.upper()}</font>',
                small,
            ),
            value_cell(value),
        ]

    dealer_rows = [row for row in [
        _kv("Requested by", submitter_full_name),
        _kv("Position", submitter_title),
        _kv("Email", submitter_email),
        _kv("Phone", submitter_phone),
        _kv("Requested on", (sub.get("created_at") or sub.get("submitted_at") or "")[:10]),
    ] if row]

    dship_rows = [row for row in [
        _kv("Dealership", dship_name),
        _kv("Address", dship_addr),
        _kv("Phone", dship_phone),
        _kv("Email", dship_email),
        _kv("VAT No.", dship_vat),
        _kv("Reg. No.", dship_reg),
    ] if row]

    if dealer_rows or dship_rows:
        story.append(Spacer(1, 6))
        hdr_left_req = Paragraph("REQUESTED BY", section_title)
        hdr_right_req = Paragraph("DEALERSHIP", section_title)

        # Left / right sub-tables. If one side is empty we still lay it
        # out as two columns for visual balance — the empty side just
        # doesn't have rows.
        left_body = Table(dealer_rows, colWidths=[26 * mm, 60 * mm]) if dealer_rows else Spacer(1, 0)
        right_body = Table(dship_rows, colWidths=[26 * mm, 60 * mm]) if dship_rows else Spacer(1, 0)
        if isinstance(left_body, Table):
            left_body.setStyle(row_style())
        if isinstance(right_body, Table):
            right_body.setStyle(row_style())

        req_wrap = Table(
            [[hdr_left_req, hdr_right_req], [left_body, right_body]],
            colWidths=[92 * mm, 92 * mm],
        )
        req_wrap.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (0, -1), 4),
            ("LEFTPADDING", (1, 0), (1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ]))
        story.append(req_wrap)
