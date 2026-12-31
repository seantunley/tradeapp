"""Photos, vehicle details beside the condition assessment, and who requested the valuation."""
from __future__ import annotations

import asyncio

from core.car_name import model_name
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Table, TableStyle

from core.config import logger
from core.db import db
from core.media_execution import reports as report_pool
from core.pdf_support import _fmt_zar
from core.vin import police_vin
from models.submission import area_word
from .theme import (
    BLOCK_GAP, CONTENT_W_MM, HALF_W_MM, MUTED, PAPER, WARNING_BG, WARNING_TEXT, esc, fmt_date, kv_table, section, side_by_side,
    val_style, value_cell,
)
from .context import PdfContext
from .images import as_rlimage
from .panels import fault_count
from .service import recon_total

PHOTO_KEYS = ["front_quarter", "front", "driver_side", "passenger_side", "rear", "interior"]
PHOTOS_PER_ROW = 3
PHOTO_GAP_MM = 3.0


def vin_cell(vin) -> Paragraph:
    """The VIN; under one the police assigned, the badge and note the app shows (redesign/PoliceVin.tsx, #1632)."""
    if not police_vin(vin):
        return value_cell(vin, mono=True)
    return Paragraph(
        f'<font name="Courier">{esc(vin)}</font><br/>'
        f'<font name="Helvetica-Bold" size="7.5" color="{"#" + WARNING_TEXT.hexval()[2:]}" '
        f'backColor="{"#" + WARNING_BG.hexval()[2:]}">&nbsp;Police Assigned VIN&nbsp;</font><br/>'
        f'<font size="7" color="{MUTED_HEX}">The police gave this car a new VIN. Reports on it may not show history '
        'recorded under its original VIN.</font>', val_style)


async def add_photos(ctx: PdfContext) -> None:
    """The six main photos as a grid of equal tiles, three to a row, each cropped to the same 3:2 shape."""
    photos = ctx.sub.get("photos") or {}
    w = (CONTENT_W_MM - PHOTO_GAP_MM * (PHOTOS_PER_ROW - 1)) / PHOTOS_PER_ROW
    h = w * 2 / 3

    async def tile(key):
        raw = await ctx.images.fetch(photos.get(key))
        return await report_pool.run(as_rlimage, raw, w, h, fill=True) if raw else None

    # Keep document order, limit the extra live raster to one per build and
    # drain each pair before propagating a failure. Pool admission still applies.
    keys = [key for key in PHOTO_KEYS if photos.get(key)]
    width = min(2, report_pool.workers)
    tiles = []
    for start in range(0, len(keys), width):
        batch = await asyncio.gather(*(tile(key) for key in keys[start:start + width]), return_exceptions=True)
        for image in batch:
            if isinstance(image, BaseException):
                raise image
            if image:
                tiles.append(image)
    if not tiles:
        return
    # Photo, gap, photo, gap, photo; then a gap row; then the next three.
    widths = [w * mm, PHOTO_GAP_MM * mm] * PHOTOS_PER_ROW
    rows, heights = [], []
    for start in range(0, len(tiles), PHOTOS_PER_ROW):
        if rows:
            rows.append([""] * len(widths))
            heights.append(PHOTO_GAP_MM * mm)
        row = []
        for tile in tiles[start:start + PHOTOS_PER_ROW]:
            row += [tile, ""]
        rows.append(row + [""] * (len(widths) - len(row)))
        heights.append(h * mm)
    grid = Table(rows, colWidths=widths[:-1], rowHeights=heights, hAlign="LEFT", spaceBefore=BLOCK_GAP)
    grid.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    ctx.story.append(grid)


MUTED_HEX = "#" + MUTED.hexval()[2:]
AREAS = (("Mechanical", "mechanical_condition"), ("Cosmetic", "cosmetic_condition"),
         ("Interior", "interior_condition"), ("General", "history_condition"))


async def add_vehicle(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ DETAILS + CONDITION (two columns) ============
    vmr = sub.get("variant_manufacture_range") or {}
    vmr_txt = None
    if vmr.get("min") or vmr.get("max"):
        lo, hi = vmr.get("min"), vmr.get("max")
        vmr_txt = f"{lo} – {hi}" if lo and hi and lo != hi else f"{lo or hi}"
    v_rows = [
        ["Make", sub.get("make_name")],
        ["Model", model_name(sub.get("model_name"), sub.get("derivative_name"), sub.get("make_name"))],
        ["Derivative", sub.get("derivative_name")],
    ]
    if vmr_txt:
        # "Model year run" mirrors the on-screen block: it helps buyers spot model-year carry-overs.
        v_rows.append(["Model year run", vmr_txt])
    v_rows.extend([
        ["Year registered", str(sub.get("year_registered") or sub.get("year") or "—")],
        ["Year produced", str(sub.get("year_of_production") or sub.get("year") or "—")],
        ["Mileage", f"{int(sub.get('mileage') or 0):,} km"],
        ["Transmission", sub.get("transmission")],
        ["Fuel type", sub.get("fuel_type")],
        ["Colour", sub.get("colour")],
        ["VIN", vin_cell(sub.get("vin"))],
        ["Engine number", value_cell(sub.get("engine_number"), mono=True)],
    ])
    if ctx.cover_agent:
        v_rows.extend([label, value_cell(value, mono=True)] for label, value in (
            ("Plate", sub.get("license_number")),
            ("M&M code", sub.get("tu_values_mm_code") or sub.get("mm_code")),
        ) if value)

    # Condition assessment (#1037): the dealer's own word, the four areas and the recorded facts, never a score. The
    # old weighted score couldn't pass 9.0 and ignored damage. An "unseen" vehicle was never inspected: no ratings,
    # damage or paint entries, so the PDF doesn't imply an inspection took place.
    word = sub.get("overall_condition")
    c_rows: list = []
    if not ctx.unseen:
        if word:
            c_rows.append(["Overall condition", Paragraph(
                f'<b>{esc(word)}</b><br/><font size="7" color="{MUTED_HEX}">As rated by the dealer</font>',
                ParagraphStyle("overall", parent=val_style, fontSize=11, leading=13))])
        c_rows.extend([label, area_word(sub.get(key))] for label, key in AREAS if sub.get(key) is not None)
        c_rows.append(["Accident damage", "Yes" if sub.get("accident_damage") else "None"])
        if sub.get("accident_damage") and sub.get("accident_damage_types"):
            c_rows.append(["Damage types", ", ".join(sub.get("accident_damage_types") or [])])
        c_rows.append(["Paint evidence", "Yes" if sub.get("paint_evidence") else "None"])
        if sub.get("paint_evidence") and sub.get("paint_quality"):
            c_rows.append(["Paint quality", sub.get("paint_quality")])
        # A car nobody rated (a public lead) was never asked about faults or repairs: "None" would claim it was.
        rated = bool(word) or any(sub.get(key) is not None for _label, key in AREAS)
        faults, recon = fault_count(sub), recon_total(sub)
        if faults or (rated and faults is not None):
            c_rows.append(["Faults marked", f"{faults}, listed below" if faults else "None marked"])
        if recon or rated:
            c_rows.append(["Reconditioning", _fmt_zar(recon) if recon else "None listed"])

    if not c_rows:
        story.append(section("VEHICLE DETAILS"))
        story.append(kv_table(v_rows))
    else:
        t_c = kv_table(c_rows, HALF_W_MM, 40)
        if word:  # the dealer's word reads as the headline of the column
            t_c.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), PAPER),
                ("LEFTPADDING", (0, 0), (0, 0), 6),
                ("TOPPADDING", (0, 0), (-1, 0), 7), ("BOTTOMPADDING", (0, 0), (-1, 0), 7),
            ]))
        story.append(side_by_side(
            [section("VEHICLE DETAILS", HALF_W_MM), kv_table(v_rows, HALF_W_MM, 34)],
            [section("CONDITION ASSESSMENT", HALF_W_MM), t_c],
        ))


async def add_requester(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story
    # The dealer user who submitted the valuation and their dealership: the reader knows exactly who to phone,
    # email or invoice. The live user record wins; the names stored on the submission are the fallback for old
    # submissions.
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
    submitter_full_name = (
        f"{submitter_dinfo.get('first_name') or ''} {submitter_dinfo.get('last_name') or ''}".strip()
        or sub.get("submitted_by_name")
        or "—"
    )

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

    dealer_rows = [[label, value] for label, value in [
        ("Name", submitter_full_name),
        ("Position", submitter_dinfo.get("job_title") or sub.get("submitted_by_job_title")),
        ("Email", submitter_user.get("email")),
        ("Phone", submitter_dinfo.get("phone")),
        ("Requested on", fmt_date(sub.get("created_at") or sub.get("submitted_at"))),
    ] if value]
    dship_rows = [[label, value] for label, value in [
        ("Name", dship.get("name") or sub.get("company_name")),
        ("Address", dship.get("address")),
        ("Phone", dship.get("phone")),
        ("Email", dship.get("email")),
        ("VAT number", dship.get("vat_no")),
        ("Registration", dship.get("company_reg_no")),
    ] if value]

    if dealer_rows and dship_rows:
        story.append(side_by_side(
            [section("REQUESTED BY", HALF_W_MM), kv_table(dealer_rows, HALF_W_MM, 34)],
            [section("DEALERSHIP", HALF_W_MM), kv_table(dship_rows, HALF_W_MM, 34)],
        ))
    elif dealer_rows or dship_rows:
        story.append(section("REQUESTED BY" if dealer_rows else "DEALERSHIP"))
        story.append(kv_table(dealer_rows or dship_rows))
